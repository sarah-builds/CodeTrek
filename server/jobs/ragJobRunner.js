// server/jobs/ragJobRunner.js
/**
 * Background RAG Job Runner – Milestone 5, Phase 2.
 *
 * Orchestrates chunking -> Gemini embedding -> Qdrant upsert -> verification ->
 * atomic version publication -> superseded-vector cleanup.
 *
 * Version safety & deletion guarantees:
 * - Never destroys previous activeRagVersionId on failure or cancellation.
 * - Older jobs cannot publish over a newer pendingRagVersionId.
 * - Partial/unpublished vectors are cleaned up on failure/cancellation.
 * - Superseded vectors are deleted ONLY after successful publication.
 * - Repository deletion aborts active RAG work and awaits settlement.
 */

'use strict';

const config = require('../config');
const { getRagQueue } = require('../utils/pQueueAdapter');
const Repository = require('../models/Repository');
const RagJob = require('../models/RagJob');
const { chunkRepositoryActiveVersion } = require('../services/codeChunkingService');
const { embedTexts } = require('../services/geminiEmbeddingService');
const { getEmbeddingProvider } = require('../services/embeddingProvider');
const { getCachedVectors, setCachedVectors, buildCacheKey } = require('../services/embeddingCacheService');
const {
  ensureCollection,
  upsertChunks,
  countVersionPoints,
  deleteVersionPoints,
} = require('../services/qdrantService');
const logger = require('../utils/logger');
const { extractSafeErrorDiagnostics } = require('../utils/ragErrorDiagnostics');

const ragControllers = new Map(); // jobId -> AbortController
const ragPromises = new Map(); // jobId -> Promise
const enqueuePromises = new Map(); // repoId -> Promise
const repoJobIndex = new Map(); // repoId -> Set<jobId>

function isRagConfigured() {
  if (!config.qdrantUrl) return false;
  try {
    return getEmbeddingProvider().isConfigured();
  } catch (_) {
    return Boolean(config.geminiApiKey);
  }
}

function buildRagVersionId(analysisVersionId, indexVersionId) {
  if (analysisVersionId === indexVersionId) return String(indexVersionId);
  return `${analysisVersionId}:${indexVersionId}`;
}

/**
 * Create (or reuse) a RagJob and enqueue it for background execution.
 * Returns null if RAG is not configured (unless options.force is true) or repo is deleting.
 */
async function createAndEnqueueRagJob(context, options = {}) {
  const { repositoryId, analysisVersionId, indexVersionId, commitSha } = context;

  if (!isRagConfigured() && !options.force) {
    logger.debug('RAG indexing skipped (GEMINI_API_KEY or QDRANT_URL not configured)');
    if (repositoryId) {
      await Repository.updateOne(
        { _id: repositoryId, activeRagVersionId: { $exists: false } },
        { $set: { ragStatus: 'skipped', ragErrorCode: 'RagNotConfigured' } }
      );
    }
    return null;
  }

  if (!repositoryId || !analysisVersionId || !indexVersionId) {
    throw new Error('repositoryId, analysisVersionId, and indexVersionId are required');
  }

  const repoKey = String(repositoryId);
  const outerPromise = (async () => {
    const repo = await Repository.findById(repositoryId).select(
      'owner deletionRequestedAt activeRagVersionId'
    );
    if (!repo || repo.deletionRequestedAt) {
      return null;
    }

    const ragVersionId = options.ragVersionId || buildRagVersionId(analysisVersionId, indexVersionId);

    // If a different RAG job is currently active/queued for this repo, cancel it first
    // Pass skipEnqueueAwait: true so we do not deadlock awaiting our own outerPromise.
    const existingActive = await RagJob.findOne({
      repositoryId,
      status: { $in: ['queued', 'running'] },
      ragVersionId: { $ne: ragVersionId },
    });
    if (existingActive) {
      await cancelRagJobForRepository(repositoryId, {
        skipRepoStatusUpdate: true,
        skipEnqueueAwait: true,
      });
    }

    let job = await RagJob.findOne({ repositoryId, ragVersionId });
    if (job && ['queued', 'running'].includes(job.status)) {
      if (ragPromises.has(String(job._id))) {
        return job._id;
      }
      // Orphaned job from an interrupted process – mark failed before re-enqueueing
      job = await RagJob.findByIdAndUpdate(
        job._id,
        {
          $set: {
            status: 'failed',
            errorCode: 'ProcessInterrupted',
            errorMessage: 'Background job interrupted by server restart',
            completedAt: new Date(),
          },
        },
        { new: true }
      );
    }
    if (job && job.status === 'completed' && repo.activeRagVersionId === ragVersionId) {
      return job._id;
    }

    const provider = options.embeddingProvider
      ? getEmbeddingProvider({
          provider: options.embeddingProvider,
          model: options.embeddingModel,
          dimensions: options.embeddingDimensions,
        })
      : getEmbeddingProvider();
    const collectionName = options.qdrantOptions?.collectionName || config.qdrantCollection;

    if (!job) {
      job = await RagJob.create({
        repositoryId,
        userId: repo.owner,
        ragVersionId,
        analysisVersionId,
        indexVersionId,
        commitSha: commitSha || null,
        embeddingProvider: provider.name,
        embeddingModel: provider.model,
        embeddingDimensions: provider.dimensions,
        qdrantCollection: collectionName,
        status: 'queued',
      });
    } else {
      job = await RagJob.findByIdAndUpdate(
        job._id,
        {
          $set: {
            status: 'queued',
            commitSha: commitSha || null,
            embeddingProvider: provider.name,
            embeddingModel: provider.model,
            embeddingDimensions: provider.dimensions,
            qdrantCollection: collectionName,
            errorCode: null,
            errorMessage: null,
            completedAt: null,
          },
        },
        { new: true }
      );
    }

    const updatedRepo = await Repository.findOneAndUpdate(
      { _id: repositoryId, deletionRequestedAt: { $exists: false } },
      {
        $set: {
          pendingRagVersionId: ragVersionId,
          ragStatus: 'queued',
          ragStage: 'queued',
          ragError: null,
          ragErrorCode: null,
        },
      },
      { new: true }
    );

    if (!updatedRepo) {
      await RagJob.findByIdAndUpdate(job._id, {
        status: 'cancelled',
        completedAt: new Date(),
      });
      return null;
    }

    logger.info(
      { repositoryId: repoKey, ragVersionId, jobId: String(job._id) },
      'RAG job persisted'
    );

    const enqueuePromise = enqueueRagJob({
      jobId: job._id,
      repositoryId,
      ragVersionId,
      analysisVersionId,
      indexVersionId,
      commitSha: commitSha || null,
      options,
    });

    if (options.waitForCompletion === false) {
      enqueuePromise.catch((err) => {
        logger.error(
          { repositoryId: repoKey, ragVersionId, error: err.message },
          'Background RAG job execution error'
        );
      });
    } else {
      await enqueuePromise;
    }

    return job._id;
  })();

  enqueuePromises.set(repoKey, outerPromise);
  try {
    return await outerPromise;
  } finally {
    if (enqueuePromises.get(repoKey) === outerPromise) {
      enqueuePromises.delete(repoKey);
    }
  }
}

async function enqueueRagJob(context) {
  const { jobId, repositoryId } = context;
  const jobIdStr = String(jobId);
  const repoKey = String(repositoryId);

  const controller = new AbortController();
  ragControllers.set(jobIdStr, controller);
  if (!repoJobIndex.has(repoKey)) repoJobIndex.set(repoKey, new Set());
  repoJobIndex.get(repoKey).add(jobIdStr);

  const queue = await getRagQueue();
  const jobPromise = queue.add(() => _runWithErrorHandling(context, controller.signal));
  ragPromises.set(jobIdStr, jobPromise);

  logger.info(
    {
      repositoryId: repoKey,
      ragVersionId: context.ragVersionId,
      jobId: jobIdStr,
      queueSize: queue.size,
      queuePending: queue.pending,
    },
    'RAG job enqueued'
  );

  jobPromise.finally(() => {
    ragControllers.delete(jobIdStr);
    ragPromises.delete(jobIdStr);
    const set = repoJobIndex.get(repoKey);
    if (set) {
      set.delete(jobIdStr);
      if (set.size === 0) repoJobIndex.delete(repoKey);
    }
  });

  return jobPromise;
}

async function _runWithErrorHandling(context, abortSignal) {
  const { jobId, repositoryId, ragVersionId, options = {} } = context;
  const qdrantCleanupFn = options.deleteVersionPoints || deleteVersionPoints;
  const stageTracker = { stage: 'github_fetch' };

  try {
    await _executeRagJob(context, abortSignal, stageTracker);
  } catch (err) {
    if (abortSignal.aborted || err.name === 'AbortError') {
      await _markCancelled(jobId, repositoryId);
      await _safeDeletePartialVectors(qdrantCleanupFn, repositoryId, ragVersionId, options);
      return;
    }

    const diag = extractSafeErrorDiagnostics(err, stageTracker.stage);
    const resolvedCode = diag.errorCode || 'RagIndexingError';

    logger.error(
      {
        repositoryId: String(repositoryId),
        ragVersionId,
        code: resolvedCode,
        ...diag,
      },
      `RAG job failed: ${diag.errorMessage}`
    );

    await RagJob.findByIdAndUpdate(jobId, {
      status: 'failed',
      errorCode: resolvedCode,
      errorMessage: diag.errorMessage,
      completedAt: new Date(),
    });

    // Preserve activeRagVersionId on failure; only clear pendingRagVersionId
    await Repository.findOneAndUpdate(
      { _id: repositoryId, pendingRagVersionId: ragVersionId },
      {
        $set: {
          ragStatus: 'failed',
          ragStage: diag.failureStage || 'failed',
          ragError: diag.errorMessage,
          ragErrorCode: resolvedCode,
          ragRetryAfter: err.retryAfterDate || null,
        },
        $unset: { pendingRagVersionId: '' },
      }
    );

    await _safeDeletePartialVectors(qdrantCleanupFn, repositoryId, ragVersionId, options);
  }
}

async function _executeRagJob(context, abortSignal, stageTracker = { stage: 'github_fetch' }) {
  const {
    jobId,
    repositoryId,
    ragVersionId,
    analysisVersionId,
    indexVersionId,
    commitSha,
    options = {},
  } = context;

  const ensureCollectionFn = options.ensureCollection || ensureCollection;
  const chunkFn = options.chunkRepositoryActiveVersion || chunkRepositoryActiveVersion;
  const provider = getEmbeddingProvider({
    provider: options.embeddingProvider,
    model: options.embeddingModel,
    dimensions: options.embeddingDimensions,
  });
  const embedFn = options.embedTexts || ((texts, opts) => provider.embedDocuments(texts, opts));
  const upsertFn = options.upsertChunks || upsertChunks;
  const countFn = options.countVersionPoints || countVersionPoints;
  const deleteVersionFn = options.deleteVersionPoints || deleteVersionPoints;
  const collectionName = options.qdrantOptions?.collectionName || config.qdrantCollection;
  const qdrantOpts = { ...(options.qdrantOptions || {}), collectionName };
  const cacheTask = provider.name === 'jina' ? 'retrieval.passage' : 'RETRIEVAL_DOCUMENT';

  const checkAborted = async () => {
    if (abortSignal.aborted) {
      const err = new Error('RAG job aborted');
      err.name = 'AbortError';
      throw err;
    }
    const repo = await Repository.findById(repositoryId).select(
      'deletionRequestedAt pendingRagVersionId'
    );
    if (!repo || repo.deletionRequestedAt) {
      const err = new Error('Repository deleted or deletion requested');
      err.name = 'AbortError';
      throw err;
    }
    if (repo.pendingRagVersionId && repo.pendingRagVersionId !== ragVersionId) {
      const err = new Error('Superseded by newer RAG version');
      err.name = 'AbortError';
      throw err;
    }
  };

  await checkAborted();

  await RagJob.findByIdAndUpdate(jobId, {
    status: 'running',
    startedAt: new Date(),
  });
  await Repository.findOneAndUpdate(
    { _id: repositoryId, pendingRagVersionId: ragVersionId, deletionRequestedAt: { $exists: false } },
    { $set: { ragStatus: 'running', ragStage: 'qdrant_upsert' } }
  );
  logger.info(
    { repositoryId: String(repositoryId), ragVersionId, jobId: String(jobId) },
    'RAG execution started'
  );

  // 1. Ensure Qdrant collection exists and matches configured dimensions
  stageTracker.stage = 'qdrant_upsert';
  await ensureCollectionFn({ ...qdrantOpts, vectorSize: provider.dimensions });
  await checkAborted();

  // 2. Chunk repository using exact published version and blob SHAs
  stageTracker.stage = 'github_fetch';
  await Repository.updateOne({ _id: repositoryId, pendingRagVersionId: ragVersionId }, { $set: { ragStage: 'github_fetch' } });
  const chunkResult = await chunkFn(repositoryId, {
    analysisVersionId,
    indexVersionId,
    commitSha,
    ragVersionId,
    ...(options.chunkOptions || {}),
  });
  const chunks = chunkResult.chunks || [];

  await RagJob.findByIdAndUpdate(jobId, {
    filesProcessed: chunkResult.totalFilesProcessed || 0,
    chunksTotal: chunks.length,
  });
  await checkAborted();

  // 3. Embed & upsert in bounded batches
  const batchSize = Math.max(1, options.batchSize || 20);
  let totalEmbedded = 0;
  let totalUpserted = 0;

  for (let i = 0; i < chunks.length; i += batchSize) {
    await checkAborted();
    const batch = chunks.slice(i, i + batchSize);

    let vectors;
    if (options.useCache !== false) {
      const cachedMap = await getCachedVectors({
        items: batch,
        provider: provider.name,
        model: provider.model,
        dimensions: provider.dimensions,
        task: cacheTask,
      });

      const missIndices = [];
      const missTexts = [];
      vectors = new Array(batch.length);

      batch.forEach((c, idx) => {
        const { cacheKey } = buildCacheKey({
          content: c.content,
          contentHash: c.contentHash,
          provider: provider.name,
          model: provider.model,
          dimensions: provider.dimensions,
          task: cacheTask,
        });
        const hitVec = cachedMap.get(cacheKey);
        if (hitVec) {
          vectors[idx] = hitVec;
        } else {
          missIndices.push(idx);
          missTexts.push(c.content);
        }
      });

      if (missTexts.length > 0) {
        stageTracker.stage = 'gemini_embedding';
        await Repository.updateOne({ _id: repositoryId, pendingRagVersionId: ragVersionId }, { $set: { ragStage: 'gemini_embedding' } });
        const missVectors = await embedFn(missTexts, {
          taskType: 'RETRIEVAL_DOCUMENT',
          signal: abortSignal,
          onQuotaWait: async () => {
            stageTracker.stage = 'quota_wait';
            await Repository.updateOne(
              { _id: repositoryId, pendingRagVersionId: ragVersionId },
              { $set: { ragStage: 'quota_wait' } }
            );
          },
          ...(options.embedOptions || {}),
        });

        const toCache = [];
        missIndices.forEach((origIdx, mIdx) => {
          vectors[origIdx] = missVectors[mIdx];
          toCache.push({
            content: batch[origIdx].content,
            contentHash: batch[origIdx].contentHash,
            vector: missVectors[mIdx],
          });
        });
        await setCachedVectors({
          entries: toCache,
          provider: provider.name,
          model: provider.model,
          dimensions: provider.dimensions,
          task: cacheTask,
        });
      }
    } else {
      const texts = batch.map((c) => c.content);
      stageTracker.stage = 'gemini_embedding';
      await Repository.updateOne({ _id: repositoryId, pendingRagVersionId: ragVersionId }, { $set: { ragStage: 'gemini_embedding' } });
      vectors = await embedFn(texts, {
        taskType: 'RETRIEVAL_DOCUMENT',
        signal: abortSignal,
        onQuotaWait: async () => {
          stageTracker.stage = 'quota_wait';
          await Repository.updateOne(
            { _id: repositoryId, pendingRagVersionId: ragVersionId },
            { $set: { ragStage: 'quota_wait' } }
          );
        },
        ...(options.embedOptions || {}),
      });
    }

    totalEmbedded += vectors.length;
    await checkAborted();

    const pairs = batch.map((chunk, idx) => ({ chunk, vector: vectors[idx] }));
    stageTracker.stage = 'qdrant_upsert';
    await Repository.updateOne({ _id: repositoryId, pendingRagVersionId: ragVersionId }, { $set: { ragStage: 'qdrant_upsert' } });
    const upsertRes = await upsertFn(pairs, qdrantOpts);
    totalUpserted += upsertRes.upsertedCount ?? pairs.length;

    await RagJob.findByIdAndUpdate(jobId, {
      chunksEmbedded: totalEmbedded,
      vectorsUpserted: totalUpserted,
    });
  }

  await checkAborted();

  // 4. Verify vectors were actually indexed in Qdrant before publishing
  if (chunks.length > 0) {
    stageTracker.stage = 'qdrant_verification';
    await Repository.updateOne({ _id: repositoryId, pendingRagVersionId: ragVersionId }, { $set: { ragStage: 'qdrant_verification' } });
    const indexedCount = await countFn(
      { repositoryId, ragVersionId },
      qdrantOpts
    );
    if (indexedCount < chunks.length) {
      const err = new Error(
        `Qdrant verification mismatch: expected ${chunks.length} vectors, found ${indexedCount}`
      );
      err.code = 'RagVerificationFailed';
      err.failureStage = 'qdrant_verification';
      throw err;
    }
  }

  // 5. Atomic conditional publication (only if pendingRagVersionId still matches & not deleting)
  stageTracker.stage = 'publication';
  const publishResult = await Repository.findOneAndUpdate(
    {
      _id: repositoryId,
      deletionRequestedAt: { $exists: false },
      pendingRagVersionId: ragVersionId,
    },
    {
      $set: {
        ragStatus: 'completed',
        ragStage: 'completed',
        activeRagVersionId: ragVersionId,
        activeRagAnalysisVersionId: analysisVersionId,
        activeRagIndexVersionId: indexVersionId,
        activeRagCommitSha: commitSha || null,
        activeRagEmbeddingProvider: provider.name,
        activeRagEmbeddingModel: provider.model,
        activeRagEmbeddingDimensions: provider.dimensions,
        activeRagCollection: collectionName,
        ragIndexedAt: new Date(),
        ragError: null,
        ragErrorCode: null,
        ragRetryAfter: null,
      },
      $unset: { pendingRagVersionId: '' },
    },
    { new: true }
  );

  if (!publishResult) {
    logger.warn(
      { repositoryId: String(repositoryId), ragVersionId },
      'RAG publish skipped due to deletion or newer pending version'
    );
    await RagJob.findByIdAndUpdate(jobId, { status: 'cancelled', completedAt: new Date() });
    await _safeDeletePartialVectors(deleteVersionFn, repositoryId, ragVersionId, options);
    return;
  }

  await RagJob.findByIdAndUpdate(jobId, {
    status: 'completed',
    completedAt: new Date(),
  });
  logger.info(
    { repositoryId: String(repositoryId), ragVersionId, chunksTotal: chunks.length },
    'RAG indexing completed and published'
  );

  // 6. Clean up superseded RAG vectors ONLY after successful publication
  try {
    await _cleanupSupersededRagVersions(repositoryId, ragVersionId, deleteVersionFn, options);
  } catch (cleanupErr) {
    logger.error(
      { repositoryId: String(repositoryId), error: cleanupErr.message },
      'Superseded RAG version cleanup failed'
    );
  }
}

async function _cleanupSupersededRagVersions(repositoryId, publishedRagVersionId, deleteVersionFn, options) {
  const repo = await Repository.findById(repositoryId).select(
    'activeRagVersionId pendingRagVersionId'
  );
  if (!repo) return;

  const protectedVersions = new Set(
    [repo.activeRagVersionId, repo.pendingRagVersionId, publishedRagVersionId].filter(Boolean)
  );

  const orphanJobs = await RagJob.find({
    repositoryId,
    ragVersionId: { $nin: Array.from(protectedVersions) },
    status: { $in: ['completed', 'failed', 'cancelled'] },
  }).select('ragVersionId');

  for (const orphan of orphanJobs) {
    if (orphan.ragVersionId === publishedRagVersionId) continue;
    await deleteVersionFn(
      { repositoryId, ragVersionId: orphan.ragVersionId },
      options.qdrantOptions || {}
    );
    await RagJob.deleteMany({
      repositoryId,
      ragVersionId: orphan.ragVersionId,
      status: { $in: ['completed', 'failed', 'cancelled'] },
    });
  }
}

async function _safeDeletePartialVectors(deleteVersionFn, repositoryId, ragVersionId, options) {
  try {
    await deleteVersionFn(
      { repositoryId, ragVersionId },
      options.qdrantOptions || {}
    );
  } catch (_) {
    // Best-effort cleanup; never mask the primary error
  }
}

async function _markCancelled(jobId, repositoryId) {
  await RagJob.findByIdAndUpdate(jobId, {
    status: 'cancelled',
    completedAt: new Date(),
  });
  await Repository.findOneAndUpdate(
    { _id: repositoryId },
    { $set: { ragStatus: 'cancelled' }, $unset: { pendingRagVersionId: '' } }
  );
}

/**
 * Cancel any active or queued RAG job for a repository and await settlement.
 */
async function cancelRagJobForRepository(repositoryId, opts = {}) {
  const repoKey = String(repositoryId);

  const knownJobIds = repoJobIndex.get(repoKey);
  if (knownJobIds) {
    for (const jobIdStr of knownJobIds) {
      const controller = ragControllers.get(jobIdStr);
      if (controller) controller.abort();
    }
  }

  const enqueueOp = enqueuePromises.get(repoKey);
  if (enqueueOp && !opts.skipEnqueueAwait) {
    try { await enqueueOp; } catch (_) {}
  }

  const knownJobIds2 = repoJobIndex.get(repoKey);
  if (knownJobIds2) {
    for (const jobIdStr of knownJobIds2) {
      const controller = ragControllers.get(jobIdStr);
      if (controller && !controller.signal.aborted) controller.abort();
    }
    const promises = Array.from(knownJobIds2)
      .map((id) => ragPromises.get(id))
      .filter(Boolean);
    if (promises.length > 0) {
      await Promise.allSettled(promises);
    }
  }

  const dbActiveJobs = await RagJob.find({
    repositoryId,
    status: { $in: ['queued', 'running'] },
  });
  for (const job of dbActiveJobs) {
    await RagJob.findByIdAndUpdate(job._id, {
      status: 'cancelled',
      errorMessage: 'Cancelled',
      completedAt: new Date(),
    });
  }

  if (!opts.skipRepoStatusUpdate) {
    await Repository.findOneAndUpdate(
      { _id: repositoryId },
      { $set: { ragStatus: 'cancelled' }, $unset: { pendingRagVersionId: '' } }
    );
  }
}

/**
 * Recover any queued/running RagJob records orphaned by a previous server restart.
 * - Orphaned `queued` jobs for valid non-deleting repos are re-enqueued into ragQueue.
 * - Orphaned `running` jobs are marked failed (ProcessInterrupted) without deleting any published activeRagVersionId.
 */
async function recoverInterruptedRagJobs(options = {}) {
  const staleJobs = await RagJob.find({ status: { $in: ['queued', 'running'] } }).sort({ createdAt: 1 });
  let recoveredCount = 0;

  for (const job of staleJobs) {
    const jobIdStr = String(job._id);
    const repoKey = String(job.repositoryId);
    if (ragPromises.has(jobIdStr) || enqueuePromises.has(repoKey)) {
      continue;
    }

    const repo = await Repository.findById(job.repositoryId).select(
      'activeRagVersionId pendingRagVersionId deletionRequestedAt'
    );

    if (
      job.status === 'queued' &&
      repo &&
      !repo.deletionRequestedAt &&
      (isRagConfigured() || options.force)
    ) {
      await Repository.updateOne(
        { _id: job.repositoryId, deletionRequestedAt: { $exists: false } },
        { $set: { pendingRagVersionId: job.ragVersionId, ragStatus: 'queued', ragStage: 'queued' } }
      );
      const p = enqueueRagJob({
        jobId: job._id,
        repositoryId: job.repositoryId,
        ragVersionId: job.ragVersionId,
        analysisVersionId: job.analysisVersionId,
        indexVersionId: job.indexVersionId,
        commitSha: job.commitSha || null,
        options,
      });
      p.catch((err) => {
        logger.error(
          { repositoryId: repoKey, ragVersionId: job.ragVersionId, error: err.message },
          'Recovered queued RAG job failed'
        );
      });
      recoveredCount += 1;
      continue;
    }

    await RagJob.findByIdAndUpdate(job._id, {
      $set: {
        status: 'failed',
        errorCode: 'ProcessInterrupted',
        errorMessage: 'Background job interrupted by server restart',
        completedAt: new Date(),
      },
    });

    if (repo && repo.pendingRagVersionId === job.ragVersionId) {
      await Repository.updateOne(
        { _id: job.repositoryId, pendingRagVersionId: job.ragVersionId },
        {
          $set: {
            ragStatus: repo.activeRagVersionId ? 'completed' : 'failed',
            ragStage: 'failed',
            ragErrorCode: 'ProcessInterrupted',
            ragError: 'Background job interrupted by server restart',
          },
          $unset: { pendingRagVersionId: '' },
        }
      );
    }
    recoveredCount += 1;
  }

  return recoveredCount;
}

module.exports = {
  createAndEnqueueRagJob,
  enqueueRagJob,
  cancelRagJobForRepository,
  recoverInterruptedRagJobs,
  isRagConfigured,
  buildRagVersionId,
  _internal: {
    ragControllers,
    ragPromises,
    enqueuePromises,
    repoJobIndex,
  },
};
