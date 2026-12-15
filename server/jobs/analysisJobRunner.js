// server/jobs/analysisJobRunner.js
/**
 * Analysis Job Runner – Phase 5 implementation.
 * Handles creation, queuing, execution, cancellation and result persistence
 * for static analysis jobs.
 *
 * Key design decisions
 * --------------------
 * 1. enqueueAnalysisJob() registers the AbortController and jobPromise in the
 *    in-memory maps BEFORE the first await (queue.add is synchronous wrt Map
 *    registration), so a concurrent cancelAnalysisJobForRepository() call that
 *    arrives after Map registration will find the promise and await it.
 *
 * 2. createAndEnqueueAnalysisJob() exposes a single atomic entry point that
 *    upserts the AnalysisJob document and immediately tracks the enqueue
 *    promise in `enqueuePromises`.  Callers (indexingJobRunner) store that
 *    outer promise so that deletion can await it even if cancellation races
 *    queue initialisation.
 *
 * 3. Old-version File/AnalysisResult cleanup runs ONLY after successful
 *    publication and NEVER from an unconditional finally block.
 */

const { getAnalysisQueue } = require('../utils/pQueueAdapter');
const { fetchFileContent } = require('../services/githubContentService');
const analysisService = require('../services/analysisService');
const { analyseFileInWorker, awaitWorkerSettlement } = require('../services/analysisWorkerPool');
const AnalysisJob = require('../models/AnalysisJob');
const AnalysisResult = require('../models/AnalysisResult');
const File = require('../models/File');
const Repository = require('../models/Repository');
const { createAndEnqueueRagJob } = require('./ragJobRunner');
const logger = require('../utils/logger');

let _mockAnalyseFileInWorker = null;
let _mockEnqueueRagJob = null;
function getAnalyseFileInWorker() {
  return _mockAnalyseFileInWorker || analyseFileInWorker;
}
function getEnqueueRagJob() {
  return _mockEnqueueRagJob || createAndEnqueueRagJob;
}

// In-memory tracking --------------------------------------------------------
// jobId (string) -> AbortController
const analysisControllers = new Map();
// jobId (string) -> execution Promise (the queue.add() promise)
const analysisPromises = new Map();
// repositoryId (string) -> Promise<jobId> – tracks entire enqueue operation
// so that cancelAnalysisJobForRepository can await it even before the job
// promise is registered.
const enqueuePromises = new Map();
// repositoryId (string) -> Set<jobId string> – allows immediate abort of all
// controllers for a repo without a DB round-trip.
const repoJobIndex = new Map();

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Create (or find) the AnalysisJob document for a (repository, indexVersion)
 * pair, then enqueue it.  Idempotent: a second call for the same version will
 * reuse the existing document.
 *
 * Returns the jobId ObjectId.
 */
async function createAndEnqueueAnalysisJob(context) {
  const { repositoryId, indexVersionId, commitSha } = context;

  // --- Deletion guard -------------------------------------------------
  // Check BEFORE creating the document or registering any promise.
  const repo = await Repository.findById(repositoryId).select('deletionRequestedAt');
  if (!repo || repo.deletionRequestedAt) {
    logger.info('Analysis skipped – deletion requested for repo %s', repositoryId);
    return null;
  }

  // Upsert the job document (idempotent for same version).
  const job = await AnalysisJob.findOneAndUpdate(
    { repositoryId, indexVersionId },
    { $setOnInsert: { repositoryId, indexVersionId, commitSha, status: 'queued' } },
    { upsert: true, new: true }
  );

  // --- Deletion guard after document creation -------------------------
  // Re-check after the upsert in case deletion was requested in the
  // window between the first check and the document creation.
  const repoAfter = await Repository.findById(repositoryId).select('deletionRequestedAt');
  if (!repoAfter || repoAfter.deletionRequestedAt) {
    logger.info('Analysis skipped after upsert – deletion requested for repo %s', repositoryId);
    // Mark the just-created job as cancelled so it won't block future cleanup.
    await AnalysisJob.findByIdAndUpdate(job._id, { status: 'cancelled', errorMessage: 'Deletion requested' });
    return null;
  }

  // Track the entire enqueue operation so that cancelAnalysisJobForRepository
  // can await it even if the actual queue.add() hasn't been called yet.
  const enqueueOp = enqueueAnalysisJob(job._id, context);
  enqueuePromises.set(String(repositoryId), enqueueOp);
  enqueueOp.finally(() => {
    // Clean up only if this is still the tracked promise for the repo.
    if (enqueuePromises.get(String(repositoryId)) === enqueueOp) {
      enqueuePromises.delete(String(repositoryId));
    }
  });

  return job._id;
}

/**
 * Enqueue an existing AnalysisJob by its _id.
 *
 * The AbortController and execution promise are registered synchronously
 * (before any await) so that concurrent cancellation always finds them.
 */
async function enqueueAnalysisJob(jobId, context) {
  const { repositoryId } = context || {};

  // Register AbortController synchronously BEFORE any await, so a concurrent
  // cancelAnalysisJobForRepository() call that arrives after this line will
  // find the controller in the map.
  const controller = new AbortController();
  analysisControllers.set(String(jobId), controller);

  // Index this jobId under its repositoryId for instant abort without a DB query.
  if (repositoryId) {
    const repoKey = String(repositoryId);
    if (!repoJobIndex.has(repoKey)) repoJobIndex.set(repoKey, new Set());
    repoJobIndex.get(repoKey).add(String(jobId));
  }

  // Create a wrapper promise that is set synchronously as well.
  // We use a deferred pattern: the outer promise resolves when queue.add resolves.
  let resolveOuter, rejectOuter;
  const outerPromise = new Promise((res, rej) => { resolveOuter = res; rejectOuter = rej; });
  analysisPromises.set(String(jobId), outerPromise);
  outerPromise.finally(() => {
    analysisControllers.delete(String(jobId));
    analysisPromises.delete(String(jobId));
    // Clean repoJobIndex entry for this job.
    if (repositoryId) {
      const repoKey = String(repositoryId);
      const jobSet = repoJobIndex.get(repoKey);
      if (jobSet) {
        jobSet.delete(String(jobId));
        if (jobSet.size === 0) repoJobIndex.delete(repoKey);
      }
    }
  });

  // Now get the queue (may await) and dispatch.
  getAnalysisQueue().then(queue => {
    return queue.add(() => runAnalysisJob(jobId, context, controller.signal));
  }).then(resolveOuter, rejectOuter);

  return outerPromise;
}

/**
 * Core analysis execution.
 */
async function runAnalysisJob(jobId, ctx, abortSignal) {
  const { repositoryId, indexVersionId, commitSha, githubOwner, githubRepo } = ctx;

  // Mark running.
  await AnalysisJob.findByIdAndUpdate(jobId, { status: 'running', startedAt: new Date() });
  await Repository.findByIdAndUpdate(repositoryId, {
    analysisStatus: 'running',
    pendingAnalysisVersionId: indexVersionId,
  });

  if (abortSignal.aborted) {
    await _markCancelled(jobId, repositoryId);
    return;
  }

  // -----------------------------------------------------------------------
  // Pre-flight: check 50 MB source cap
  // -----------------------------------------------------------------------
  const files = await File.find(
    { repositoryId, indexVersionId, type: 'blob', path: /\.(js|jsx|ts|tsx)$/i },
    'size blobSha path _id'
  );

  const totalBytes = files.reduce((s, f) => s + (f.size || 0), 0);
  const MAX_SOURCE_BYTES = 50 * 1024 * 1024;
  if (totalBytes > MAX_SOURCE_BYTES) {
    const errMsg = 'Repository source size exceeds 50 MB limit';
    await AnalysisJob.findByIdAndUpdate(jobId, {
      status: 'failed',
      errorCode: 'SOURCE_TOO_LARGE',
      errorMessage: errMsg,
      completedAt: new Date(),
    });
    await Repository.findByIdAndUpdate(repositoryId, {
      analysisStatus: 'failed',
      analysisError: errMsg,
      analysisErrorCode: 'SOURCE_TOO_LARGE',
    });
    return;
  }

  // Build the set of known paths for import resolution.
  const knownPaths = ctx.knownPaths instanceof Set
    ? ctx.knownPaths
    : new Set(files.map(f => f.path));

  // Update total file count.
  await AnalysisJob.findByIdAndUpdate(jobId, { filesTotal: files.length });

  // -----------------------------------------------------------------------
  // Process files sequentially within this job.
  // -----------------------------------------------------------------------
  for (const file of files) {
    if (abortSignal.aborted) break;

    // Check if deletion was requested
    const preCheck = await Repository.findById(repositoryId).select('deletionRequestedAt');
    if (!preCheck || preCheck.deletionRequestedAt) break;

    let source;
    try {
      source = await fetchFileContent(githubOwner, githubRepo, file.blobSha);
    } catch (e) {
      logger.warn('Blob fetch failed for %s: %s', file.path, e.message);
      await AnalysisJob.findByIdAndUpdate(jobId, { $inc: { filesSkipped: 1 } });
      continue;
    }

    if (abortSignal.aborted) break;

    // Parse in worker pool
    let analysis;
    try {
      analysis = await getAnalyseFileInWorker()(source, file.path, knownPaths, { signal: abortSignal });
    } catch (err) {
      if (abortSignal.aborted) break;
      analysis = {
        symbols: [],
        imports: [],
        exports: [],
        calls: [],
        symbolsTruncated: false,
        importsTruncated: false,
        exportsTruncated: false,
        callsTruncated: false,
        parseError: String(err?.message || err),
      };
    }

    if (abortSignal.aborted) break;

    // Re-check deletion before DB write
    const postCheck = await Repository.findById(repositoryId).select('deletionRequestedAt');
    if (!postCheck || postCheck.deletionRequestedAt) break;

    // Upsert result document.
    const language = file.path.split('.').pop().toLowerCase();
    await AnalysisResult.updateOne(
      { repositoryId, indexVersionId, filePath: file.path },
      {
        $set: {
          repositoryId,
          indexVersionId,
          fileId: file._id,
          filePath: file.path,
          language,
          parseError: analysis.parseError || null,
          symbolsTruncated: analysis.symbolsTruncated,
          callsTruncated: analysis.callsTruncated,
          importsTruncated: analysis.importsTruncated,
          exportsTruncated: analysis.exportsTruncated,
          symbols: analysis.symbols,
          imports: analysis.imports,
          exports: analysis.exports,
          calls: analysis.calls,
        },
      },
      { upsert: true }
    );

    await AnalysisJob.findByIdAndUpdate(jobId, {
      $inc: { filesAnalysed: 1, sourceBytesTotal: file.size || 0 },
    });
  }

  const finalCheck = await Repository.findById(repositoryId).select('deletionRequestedAt');
  if (abortSignal.aborted || !finalCheck || finalCheck.deletionRequestedAt) {
    await _markCancelled(jobId, repositoryId);
    return;
  }

  // -----------------------------------------------------------------------
  // Publish: atomic conditional update (only if repo still valid & not deleted)
  // -----------------------------------------------------------------------
  const publishResult = await Repository.findOneAndUpdate(
    {
      _id: repositoryId,
      deletionRequestedAt: { $exists: false },
      pendingAnalysisVersionId: indexVersionId,
    },
    {
      $set: {
        analysisStatus: 'completed',
        activeAnalysisVersionId: indexVersionId,
        analysisError: null,
        analysisErrorCode: null,
      },
      $unset: { pendingAnalysisVersionId: '' },
    },
    { new: true }
  );

  if (!publishResult) {
    // Repository was deleted or version changed – do not mark completed.
    logger.warn('Analysis publish skipped for repo %s (deletion or version mismatch)', repositoryId);
    await AnalysisJob.findByIdAndUpdate(jobId, { status: 'cancelled', completedAt: new Date() });
    return;
  }

  await AnalysisJob.findByIdAndUpdate(jobId, { status: 'completed', completedAt: new Date() });
  logger.info('Analysis completed for repo %s version %s', repositoryId, indexVersionId);

  // -----------------------------------------------------------------------
  // Old-version cleanup – runs ONLY after successful publication.
  // Never inside a finally block.
  // -----------------------------------------------------------------------
  try {
    await _cleanupSupersededVersions(repositoryId, indexVersionId);
  } catch (cleanupErr) {
    // Cleanup failures MUST NOT invalidate the successful publication.
    logger.error('Old-version cleanup failed for repo %s: %s', repositoryId, cleanupErr.message);
  }

  // -----------------------------------------------------------------------
  // Trigger background RAG indexing after successful analysis publication.
  // -----------------------------------------------------------------------
  try {
    await getEnqueueRagJob()({
      repositoryId,
      analysisVersionId: publishResult.activeAnalysisVersionId || indexVersionId,
      indexVersionId: publishResult.activeIndexVersionId || indexVersionId,
      commitSha: publishResult.activeCommitSha || null,
    });
  } catch (ragErr) {
    logger.error('Failed to enqueue RAG job after analysis for repo %s: %s', repositoryId, ragErr.message);
  }
}

// ---------------------------------------------------------------------------
// Cancellation
// ---------------------------------------------------------------------------

/**
 * Cancel any active or queued analysis job for a repository.
 * Awaits both the enqueue operation (if still in progress) and the job
 * execution promise.
 */
async function cancelAnalysisJobForRepository(repositoryId) {
  const repoKey = String(repositoryId);

  // Step 1: Immediately abort all controllers associated with this repository.
  // repoJobIndex is populated synchronously in enqueueAnalysisJob, so this is
  // race-free: a concurrent enqueueAnalysisJob call that has already registered
  // its controller will be aborted here before any DB query completes.
  const knownJobIds = repoJobIndex.get(repoKey);
  if (knownJobIds) {
    for (const jobIdStr of knownJobIds) {
      const controller = analysisControllers.get(jobIdStr);
      if (controller) controller.abort();
    }
  }

  // Step 2: Await any in-progress enqueue operation so that jobs registered
  // after the index scan above are also found and aborted.
  const enqueueOp = enqueuePromises.get(repoKey);
  if (enqueueOp) {
    try { await enqueueOp; } catch (_) {}
  }

  // Step 3: Abort any controller registered during the enqueue op window
  // (second pass after await, in case a new job was registered mid-flight).
  const knownJobIds2 = repoJobIndex.get(repoKey);
  if (knownJobIds2) {
    for (const jobIdStr of knownJobIds2) {
      const controller = analysisControllers.get(jobIdStr);
      if (controller && !controller.signal.aborted) controller.abort();
    }
  }

  // Step 4: Await all running job promises for this repo.
  const promisesToAwait = [];
  const knownJobIds3 = repoJobIndex.get(repoKey);
  if (knownJobIds3) {
    for (const jobIdStr of knownJobIds3) {
      const promise = analysisPromises.get(jobIdStr);
      if (promise) promisesToAwait.push(promise.catch(() => {}));
    }
  }
  await Promise.all(promisesToAwait);

  // Step 5: DB-level cleanup – find any remaining queued/running jobs and mark cancelled.
  const job = await AnalysisJob.findOne({
    repositoryId,
    status: { $in: ['queued', 'running'] },
  });
  if (job) {
    const controller = analysisControllers.get(String(job._id));
    if (controller && !controller.signal.aborted) controller.abort();

    const promise = analysisPromises.get(String(job._id));
    if (promise) {
      try { await promise; } catch (_) {}
    }

    analysisControllers.delete(String(job._id));
    analysisPromises.delete(String(job._id));

    await AnalysisJob.findByIdAndUpdate(job._id, {
      status: 'cancelled',
      errorMessage: 'Cancelled by user',
      completedAt: new Date(),
    });
  }

  // Step 6: Await parser worker termination if any was terminating.
  if (typeof awaitWorkerSettlement === 'function') {
    try { await awaitWorkerSettlement(); } catch (_) {}
  }

  await Repository.findByIdAndUpdate(repositoryId, { analysisStatus: 'cancelled' });
}

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

async function _markCancelled(jobId, repositoryId) {
  await AnalysisJob.findByIdAndUpdate(jobId, { status: 'cancelled', completedAt: new Date() });
  await Repository.findByIdAndUpdate(repositoryId, { analysisStatus: 'cancelled' });
}

/**
 * Delete AnalysisResult and File documents for versions that are no longer
 * referenced by activeAnalysisVersionId or pendingAnalysisVersionId.
 */
async function _cleanupSupersededVersions(repositoryId, publishedVersionId) {
  const repo = await Repository.findById(repositoryId).select(
    'activeIndexVersionId activeAnalysisVersionId pendingIndexVersionId pendingAnalysisVersionId'
  );
  if (!repo) return; // already deleted

  const protectedVersions = new Set(
    [
      repo.activeIndexVersionId,
      repo.activeAnalysisVersionId,
      repo.pendingIndexVersionId,
      repo.pendingAnalysisVersionId,
    ].filter(Boolean)
  );

  // Find all analysis versions for this repo that are no longer protected.
  const orphanJobs = await AnalysisJob.find({
    repositoryId,
    indexVersionId: { $nin: Array.from(protectedVersions) },
    status: { $in: ['completed', 'failed', 'cancelled'] },
  }).select('indexVersionId');

  for (const orphan of orphanJobs) {
    const v = orphan.indexVersionId;
    // Safety: never delete the version we just published.
    if (v === publishedVersionId) continue;

    await AnalysisResult.deleteMany({ repositoryId, indexVersionId: v });
    // Only delete File documents if the index version is also superseded.
    if (!repo.activeIndexVersionId || repo.activeIndexVersionId !== v) {
      await File.deleteMany({ repositoryId, indexVersionId: v });
    }
    await AnalysisJob.deleteMany({
      repositoryId,
      indexVersionId: v,
      status: { $in: ['completed', 'failed', 'cancelled'] },
    });
    logger.info('Cleaned up superseded version %s for repo %s', v, repositoryId);
  }
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------
module.exports = {
  createAndEnqueueAnalysisJob,
  enqueueAnalysisJob,
  cancelAnalysisJobForRepository,
  _setAnalyseFileInWorker: (fn) => {
    _mockAnalyseFileInWorker = fn;
  },
  _setEnqueueRagJob: (fn) => {
    _mockEnqueueRagJob = fn;
  },
  // exposed for tests
  _internal: {
    analysisControllers,
    analysisPromises,
    enqueuePromises,
    repoJobIndex,
  },
};
