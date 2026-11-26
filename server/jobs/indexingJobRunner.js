// server/jobs/indexingJobRunner.js
const { getIndexingQueue } = require('../utils/pQueueAdapter');

const Repository = require('../models/Repository');
const IndexingJob = require('../models/IndexingJob');
const File = require('../models/File');
const { logger } = require('../utils/logger');
const { fetchRepoTreeWithFallback, evaluateEntryLimits } = require('../services/githubService');
// Using built-in AbortController (Node >=18)

// Lazy-required to avoid circular dependency at module load time.
// Tests can override this via _setAnalysisRunner().
let _mockAnalysisRunner = null;
function getAnalysisRunner() {
  return _mockAnalysisRunner || require('./analysisJobRunner');
}

// In‑memory map: jobId (string) => AbortController instance
const jobControllers = new Map();
const jobPromises = new Map();
// repositoryId (string) => Promise – tracks the analysis-enqueue operation
// started at the end of a successful indexing run so that cancelJobForRepository
// can await it before proceeding with deletion.
const pendingAnalysisEnqueues = new Map();
// repositoryId (string) => Promise – tracks in-progress indexing enqueue
// operations so that cancelJobForRepository can await them even during queue init.
const indexingEnqueueOps = new Map();

// Lazy queue initialization
let queueInstance = null;
async function getQueueInstance() {
  if (!queueInstance) {
    queueInstance = await getIndexingQueue();
  }
  return queueInstance;
}

/** Enqueue a new indexing job.
 *  jobId: ObjectId of IndexingJob document.
 *  context: { repositoryId, githubOwner, githubRepo, commitSha, treeSha, indexVersionId }
 */
const jobPauses = new Map(); // jobId => Promise used only in tests to pause execution

// Exported for test usage
function addJobPause(jobId, pausePromise) {
  jobPauses.set(String(jobId), pausePromise);
}
function clearJobPause(jobId) {
  jobPauses.delete(String(jobId));
}

// Map and helpers to signal when the worker has started (reached the pause point)
const jobStartedResolvers = new Map(); // jobId => resolver function
function addJobStartedResolver(jobId, resolve) {
  jobStartedResolvers.set(String(jobId), resolve);
}
function clearJobStartedResolver(jobId) {
  jobStartedResolvers.delete(String(jobId));
}

async function enqueueIndexingJob(jobId, context) {
  const { repositoryId } = context || {};

  const controller = new AbortController();
  jobControllers.set(String(jobId), controller);

  let resolveOuter, rejectOuter;
  const outerPromise = new Promise((res, rej) => {
    resolveOuter = res;
    rejectOuter = rej;
  });
  jobPromises.set(String(jobId), outerPromise);

  const cleanup = () => {
    jobControllers.delete(String(jobId));
    jobPromises.delete(String(jobId));
    if (repositoryId && indexingEnqueueOps.get(String(repositoryId)) === outerPromise) {
      indexingEnqueueOps.delete(String(repositoryId));
    }
  };
  outerPromise.finally(cleanup);

  if (repositoryId) {
    indexingEnqueueOps.set(String(repositoryId), outerPromise);
  }

  // Pre-check deletion before queue initialization
  if (repositoryId) {
    const repo = await Repository.findById(repositoryId).select('deletionRequestedAt');
    if (controller.signal.aborted || (repo && repo.deletionRequestedAt)) {
      await IndexingJob.findByIdAndUpdate(jobId, { status: 'cancelled', error: 'Deletion requested or cancelled' });
      resolveOuter();
      return outerPromise;
    }
  }

  try {
    const queue = await getQueueInstance();
    if (controller.signal.aborted) {
      await IndexingJob.findByIdAndUpdate(jobId, { status: 'cancelled', error: 'Cancelled' });
      resolveOuter();
      return outerPromise;
    }
    const exec = queue.add(() => runJob(jobId, context, controller.signal));
    exec.then(resolveOuter, rejectOuter);
  } catch (err) {
    logger.error('Indexing job failed to enqueue: %s', err.message);
    rejectOuter(err);
  }

  return outerPromise;
}


/** Cancel any pending/active job for a repository */
async function cancelJobForRepository(repositoryId) {
  // Await any in-progress indexing enqueue operation
  const enqueueOp = indexingEnqueueOps.get(String(repositoryId));
  if (enqueueOp) {
    const job = await IndexingJob.findOne({
      $or: [{ repository: repositoryId }, { repositoryId }],
      status: { $in: ['queued', 'running'] },
    });
    if (job) {
      const c = jobControllers.get(String(job._id));
      if (c) c.abort();
    }
    try { await enqueueOp; } catch (_) {}
  }

  const job = await IndexingJob.findOne({
    $or: [{ repository: repositoryId }, { repositoryId }],
    status: { $in: ['queued', 'running'] },
  });
  if (job) {
    const controller = jobControllers.get(String(job._id));
    if (controller) controller.abort();
    // Wait for the running job promise to settle before proceeding
    const pendingPromise = jobPromises.get(String(job._id));
    if (pendingPromise) {
      try {
        await pendingPromise;
      } catch (_) {
        // ignore errors – job has been aborted/cancelled
      }
    }
    jobControllers.delete(String(job._id));
    jobPromises.delete(String(job._id));
    await IndexingJob.findByIdAndUpdate(job._id, { status: 'cancelled', error: 'Job cancelled by user' });
  }

  await Repository.findByIdAndUpdate(repositoryId, { indexingStatus: 'cancelled', indexingError: 'Job cancelled' });

  // Also await any analysis-enqueue that may have been started by this job.
  const analysisEnqueue = pendingAnalysisEnqueues.get(String(repositoryId));
  if (analysisEnqueue) {
    try { await analysisEnqueue; } catch (_) {}
    pendingAnalysisEnqueues.delete(String(repositoryId));
  }
}

/** Core job execution */
async function runJob(jobId, ctx, abortSignal) {
  const { repositoryId, githubOwner, githubRepo, commitSha, treeSha, indexVersionId } = ctx;

// Mark job as running and repository as fetching
await Promise.all([
  IndexingJob.findByIdAndUpdate(jobId, { status: 'running' }),
  Repository.findByIdAndUpdate(repositoryId, { indexingStatus: 'fetching' }),
]);

  // Fetch the full tree with fallback handling for truncation
  let rawTree;
  try {
    rawTree = await fetchRepoTreeWithFallback(githubOwner, githubRepo, treeSha);
    // Signal to tests that the worker has reached the controlled point
    const startedResolver = jobStartedResolvers.get(String(jobId));
    if (startedResolver) {
      startedResolver();
      jobStartedResolvers.delete(String(jobId));
    }
    // Test pause point – if a pause promise is registered for this job, await it
    const pause = jobPauses.get(String(jobId));
    if (pause) {
      if (!abortSignal.aborted) {
        await new Promise((resolve) => {
          const onAbort = () => {
            abortSignal.removeEventListener('abort', onAbort);
            resolve();
          };
          abortSignal.addEventListener('abort', onAbort, { once: true });
          Promise.resolve(pause).then(() => {
            abortSignal.removeEventListener('abort', onAbort);
            resolve();
          });
        });
      }
      jobPauses.delete(String(jobId));
    }
  } catch (err) {
    // Propagate error (e.g., TreeTooLarge) to job & repo
    await Promise.all([
      IndexingJob.findByIdAndUpdate(jobId, { status: 'failed', error: err.message }),
      Repository.findByIdAndUpdate(repositoryId, { indexingStatus: 'failed', indexingError: err.message }),
    ]);
    jobControllers.delete(String(jobId));
    return;
  }

  // Abort check before processing large payload
  if (abortSignal.aborted) {
    await Promise.all([
      IndexingJob.findByIdAndUpdate(jobId, { status: 'cancelled', error: 'Aborted before processing' }),
      Repository.findByIdAndUpdate(repositoryId, { indexingStatus: 'failed', indexingError: 'Aborted' }),
    ]);
    jobControllers.delete(String(jobId));
    return;
  }

  // Mark scanning state
  await Promise.all([
    IndexingJob.findByIdAndUpdate(jobId, { status: 'scanning' }),
    Repository.findByIdAndUpdate(repositoryId, { indexingStatus: 'scanning' }),
  ]);

  const state = { totalEntries: 0, sourceFileCount: 0, totalSourceSizeKb: 0 };
  const bulkOps = [];

  // Helper to confirm job & repo still valid before each batch write
  async function jobStillValid() {
    const [repo, job] = await Promise.all([
      Repository.findById(repositoryId).select('pendingIndexVersionId deletionRequestedAt'),
      IndexingJob.findById(jobId).select('status indexVersionId'),
    ]);
    if (!repo || repo.deletionRequestedAt) return false; // repo deleted or deletion requested
    if (!['running','scanning'].includes(job?.status)) return false;
    if (String(job?.indexVersionId) !== String(repo.pendingIndexVersionId)) return false; // version mismatch
    return true;
  }

  for (const entry of rawTree) {
    if (abortSignal.aborted) break;
    if (!(await jobStillValid())) break; // stop if repo removed or job cancelled/changed
    state.totalEntries += 1;
    const { eligible, reason } = evaluateEntryLimits(entry, state);
    const doc = {
      repositoryId,
      indexVersionId,
      path: entry.path,
      type: entry.type,
      size: entry.size || null,
      blobSha: entry.sha,
    };
    if (!eligible) doc.skippedReason = reason;
    else if (entry.type === 'blob' && /\.(js|jsx|ts|tsx)$/i.test(entry.path)) {
      const sizeKb = Math.ceil((entry.size || 0) / 1024);
      state.sourceFileCount += 1;
      state.totalSourceSizeKb += sizeKb;
    }
    bulkOps.push({ insertOne: { document: doc } });
    if (bulkOps.length >= 500) {
      await File.bulkWrite(bulkOps);
      bulkOps.length = 0;
    }
  }
  if (bulkOps.length) await File.bulkWrite(bulkOps);

  if (abortSignal.aborted) {
    await Promise.all([
      IndexingJob.findByIdAndUpdate(jobId, { status: 'cancelled', error: 'Aborted during processing' }),
      Repository.findByIdAndUpdate(repositoryId, { indexingStatus: 'cancelled', indexingError: 'Aborted' }),
    ]);
    jobControllers.delete(String(jobId));
    return;
  }

  // Finalize success – update active version fields using atomic conditional update
  const publishedRepo = await Repository.findOneAndUpdate(
    {
      _id: repositoryId,
      deletionRequestedAt: { $exists: false },
    },
    {
      indexingStatus: 'completed',
      indexedAt: new Date(),
      activeCommitSha: commitSha,
      activeTreeSha: treeSha,
      activeIndexVersionId: indexVersionId,
      $unset: { pendingIndexVersionId: 1 },
      indexingError: undefined,
    },
    { new: true }
  );

  if (!publishedRepo) {
    await IndexingJob.findByIdAndUpdate(jobId, { status: 'cancelled', error: 'Repository deletion requested' });
    jobControllers.delete(String(jobId));
    return;
  }

  await IndexingJob.findByIdAndUpdate(jobId, { status: 'completed', updatedAt: new Date() });
  jobControllers.delete(String(jobId));

  // -----------------------------------------------------------------------
  // Trigger analysis asynchronously – do NOT await the full analysis run.
  // Check for deletion before scheduling.
  // -----------------------------------------------------------------------
  const freshRepo = await Repository.findById(repositoryId).select('deletionRequestedAt');
  if (freshRepo && !freshRepo.deletionRequestedAt) {
    const analysisContext = {
      repositoryId,
      indexVersionId,
      commitSha,
      githubOwner,
      githubRepo,
    };
    // Track the enqueue operation so cancelJobForRepository can await it.
    const enqueueOp = getAnalysisRunner()
      .createAndEnqueueAnalysisJob(analysisContext)
      .catch(err => {
        logger.error('Failed to enqueue analysis after indexing: %s', err.message);
      });
    pendingAnalysisEnqueues.set(String(repositoryId), enqueueOp);
    enqueueOp.finally(() => {
      if (pendingAnalysisEnqueues.get(String(repositoryId)) === enqueueOp) {
        pendingAnalysisEnqueues.delete(String(repositoryId));
      }
    });
    // Intentionally NOT awaiting enqueueOp – indexing is already completed.
  } else {
    logger.info('Skipping analysis trigger for repo %s – deletion requested', repositoryId);
  }
}

module.exports = {
  enqueueIndexingJob,
  cancelJobForRepository,
  addJobPause,
  clearJobPause,
  addJobStartedResolver,
  clearJobStartedResolver,
  // Exposed for tests to inject a mock analysis runner
  _setAnalysisRunner: (mockRunner) => {
    _mockAnalysisRunner = mockRunner;
  },
  _pendingAnalysisEnqueues: pendingAnalysisEnqueues,
  _indexingEnqueueOps: indexingEnqueueOps,
  _jobControllers: jobControllers,
  _jobPromises: jobPromises,
};
