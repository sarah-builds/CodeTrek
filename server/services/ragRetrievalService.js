// server/services/ragRetrievalService.js
/**
 * Semantic Retrieval Service – Milestone 5, Phase 3.
 *
 * Embeds a natural-language question using the Gemini embedding service and
 * queries Qdrant strictly scoped to (userId, repositoryId, activeRagVersionId).
 *
 * Guarantees:
 * - Never retrieves vectors from another user, repository, or unpublished version.
 * - Deduplicates overlapping/duplicate chunks from the same file.
 * - Uses bounded top-K and configurable score threshold.
 */

'use strict';

const config = require('../config');
const Repository = require('../models/Repository');
const { embedText } = require('./geminiEmbeddingService');
const { getEmbeddingProvider } = require('./embeddingProvider');
const { searchVectors } = require('./qdrantService');

const DEFAULT_TOP_K = config.ragTopK || 5;
const MAX_TOP_K = 20;
const DEFAULT_SCORE_THRESHOLD = 0.3;

function rangesOverlap(aStart, aEnd, bStart, bEnd) {
  return aStart <= bEnd && bStart <= aEnd;
}

/**
 * Deduplicate hits that share identical contentHash or heavily overlapping
 * line ranges in the same file, preserving highest-scoring hits first.
 */
function deduplicateHits(hits, topK) {
  const selected = [];
  const seenHashes = new Set();

  for (const hit of hits) {
    if (selected.length >= topK) break;
    const p = hit.payload || {};
    if (!p.filePath || typeof p.startLine !== 'number' || typeof p.endLine !== 'number') {
      continue;
    }

    if (p.contentHash && seenHashes.has(p.contentHash)) {
      continue;
    }

    const overlapsExisting = selected.some(
      (existing) =>
        existing.filePath === p.filePath &&
        rangesOverlap(existing.startLine, existing.endLine, p.startLine, p.endLine)
    );
    if (overlapsExisting) {
      continue;
    }

    if (p.contentHash) seenHashes.add(p.contentHash);

    selected.push({
      chunkId: hit.id,
      score: hit.score,
      fileId: p.fileId || null,
      filePath: p.filePath,
      language: p.language || 'text',
      chunkType: p.chunkType || 'line',
      symbolName: p.symbolName || null,
      symbolKind: p.symbolKind || null,
      className: p.className || null,
      symbolNames: Array.isArray(p.symbolNames) ? p.symbolNames : [],
      startLine: p.startLine,
      endLine: p.endLine,
      content: p.content || '',
      commitSha: p.commitSha || null,
      indexVersionId: p.indexVersionId || null,
      analysisVersionId: p.analysisVersionId || null,
      ragVersionId: p.ragVersionId || null,
    });
  }

  return selected;
}

/**
 * Retrieve relevant code chunks for a user's repository question.
 */
async function retrieveRelevantChunks(
  { userId, repositoryId, question, topK = DEFAULT_TOP_K, scoreThreshold = DEFAULT_SCORE_THRESHOLD },
  options = {}
) {
  if (!userId || !repositoryId) {
    const err = new Error('userId and repositoryId are required');
    err.status = 400;
    throw err;
  }

  if (typeof question !== 'string' || question.trim().length === 0) {
    const err = new Error('Question must be a non-empty string');
    err.status = 400;
    throw err;
  }

  const repo = await Repository.findById(repositoryId).lean();
  if (!repo || repo.deletionRequestedAt) {
    const err = new Error('Repository not found');
    err.status = 404;
    throw err;
  }

  if (String(repo.owner) !== String(userId)) {
    const err = new Error('Forbidden');
    err.status = 403;
    throw err;
  }

  if (!repo.activeRagVersionId) {
    const err = new Error('Repository has no published RAG index');
    err.code = 'NoPublishedRagVersion';
    err.status = 404;
    throw err;
  }

  const boundedTopK = Math.max(1, Math.min(Number(topK) || DEFAULT_TOP_K, MAX_TOP_K));
  const searchFn = options.searchVectors || searchVectors;

  let embedFn = options.embedText;
  let collectionName = options.qdrantOptions?.collectionName || repo.activeRagCollection || config.qdrantCollection;

  if (!embedFn) {
    if (repo.activeRagEmbeddingProvider) {
      let provider;
      try {
        provider = getEmbeddingProvider({
          provider: repo.activeRagEmbeddingProvider,
          model: repo.activeRagEmbeddingModel,
          dimensions: repo.activeRagEmbeddingDimensions,
        });
      } catch (e) {
        const err = new Error('Re-index required: unsupported active RAG embedding provider');
        err.code = 'ReindexRequired';
        err.status = 409;
        throw err;
      }

      if (!provider.isConfigured()) {
        const err = new Error(
          `Re-index required: active RAG index uses ${provider.name} (${provider.model}), which is not configured`
        );
        err.code = 'ReindexRequired';
        err.status = 409;
        throw err;
      }
      embedFn = (text, opts) => provider.embedQuery(text, opts);
    } else {
      const provider = getEmbeddingProvider();
      embedFn = provider.isConfigured() ? (text, opts) => provider.embedQuery(text, opts) : embedText;
    }
  }

  const queryVector = await embedFn(question.trim(), {
    taskType: 'RETRIEVAL_QUERY',
    ...(options.embedOptions || {}),
  });

  const strictFilter = {
    must: [
      { key: 'userId', match: { value: String(userId) } },
      { key: 'repositoryId', match: { value: String(repo._id) } },
      { key: 'ragVersionId', match: { value: String(repo.activeRagVersionId) } },
    ],
  };

  const rawHits = await searchFn(
    {
      vector: queryVector,
      filter: strictFilter,
      limit: Math.min(boundedTopK * 2, 40),
      scoreThreshold,
    },
    {
      ...(options.qdrantOptions || {}),
      ...(collectionName ? { collectionName } : {}),
    }
  );

  const chunks = deduplicateHits(rawHits, boundedTopK);

  return {
    repositoryId: String(repo._id),
    repositoryName: repo.name || `${repo.githubOwner}/${repo.githubRepo}`,
    ragVersionId: repo.activeRagVersionId,
    commitSha: repo.activeRagCommitSha || repo.activeCommitSha || null,
    chunks,
  };
}

module.exports = {
  retrieveRelevantChunks,
  deduplicateHits,
  DEFAULT_TOP_K,
  MAX_TOP_K,
  DEFAULT_SCORE_THRESHOLD,
};
