// server/services/qdrantService.js
/**
 * Qdrant Vector Store Service – Milestone 5, Phase 1.
 *
 * Manages Qdrant REST client configuration, `code_chunks` collection creation
 * and dimension validation, idempotent vector upserts with full repository/version
 * isolation metadata, and version-safe cleanup.
 *
 * Security:
 * - Reads QDRANT_URL and QDRANT_API_KEY from config/environment only.
 * - Never logs credentials or exposes them in error messages.
 */

'use strict';

const config = require('../config');
const { extractSafeHost, annotateExternalError } = require('../utils/ragErrorDiagnostics');

// Provide a fetch implementation for Node environments where global fetch may be unavailable.
// Tests may mock global.fetch; if not, fall back to node-fetch.
const fetchImpl = (typeof fetch === 'function') ? fetch : require('node-fetch');

const DEFAULT_COLLECTION = 'code_chunks';
const DEFAULT_VECTOR_SIZE = 768;
const DEFAULT_DISTANCE = 'Cosine';
const DEFAULT_BATCH_SIZE = 100;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_BASE_DELAY_MS = 300;
const RETRYABLE_STATUS_CODES = new Set([429, 500, 502, 503, 504]);

const PAYLOAD_INDEX_FIELDS = [
  { field_name: 'userId', field_schema: 'keyword' },
  { field_name: 'repositoryId', field_schema: 'keyword' },
  { field_name: 'ragVersionId', field_schema: 'keyword' },
  { field_name: 'indexVersionId', field_schema: 'keyword' },
  { field_name: 'filePath', field_schema: 'keyword' },
  { field_name: 'language', field_schema: 'keyword' },
];

function sleep(ms) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Build normalized Qdrant client configuration without exposing secrets.
 */
function createQdrantClientConfig(options = {}) {
  const baseUrl = (options.url ?? config.qdrantUrl ?? '').replace(/\\+$/,'');
  if (!baseUrl) {
    const err = new Error('QDRANT_URL is not configured');
    err.code = 'MissingQdrantUrl';
    throw err;
  }

  const apiKey = options.apiKey ?? config.qdrantApiKey ?? '';
  const collectionName = options.collectionName || config.qdrantCollection || DEFAULT_COLLECTION;

  return {
    baseUrl,
    apiKey,
    collectionName,
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey ? { 'api-key': apiKey } : {}),
    },
  };
}

/**
 * Execute a Qdrant REST request with bounded retries on transient errors.
 */
async function qdrantRequest(clientCfg, method, path, body = undefined, options = {}) {
  // Configuration
  const timeoutMs = options.timeoutMs ?? 30000; // 30 s default
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const url = `${clientCfg.baseUrl}${path}`;
  const serviceHost = extractSafeHost(clientCfg.baseUrl);
  const failureStage = options.failureStage || 'qdrant_upsert';
  const fetchFn = options.fetch || fetchImpl;
  if (typeof fetchFn !== 'function') {
    throw new Error('Fetch implementation is unavailable');
  }

  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFn(url, {
        method,
        headers: clientCfg.headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.ok || (options.allow404 && res.status === 404)) {
        return res;
      }
      const text = typeof res.text === 'function' ? await res.text() : '';
      const err = new Error(`Qdrant request ${method} ${path} failed with status ${res.status}`);
      err.status = res.status;
      err.code = 'QdrantApiError';
      err.responseBody = text.slice(0, 300);
      if (!RETRYABLE_STATUS_CODES.has(res.status) || attempt === maxRetries) {
        throw annotateExternalError(err, {
          failureStage,
          serviceHost,
          retryAttempt: attempt,
        });
      }
      lastError = err;
    } catch (err) {
      clearTimeout(timer);
      if (err.name === 'AbortError') {
        err.code = 'QdrantRequestTimeout';
        err.message = `Qdrant request timed out after ${timeoutMs}ms`;
        if (attempt === maxRetries) {
          throw annotateExternalError(err, {
            failureStage,
            serviceHost,
            retryAttempt: attempt,
          });
        }
        lastError = err;
      } else {
        const isRetryable = err.code === 'QdrantApiError' ? RETRYABLE_STATUS_CODES.has(err.status) : true;
        if (!isRetryable || attempt === maxRetries) {
          throw annotateExternalError(err, {
            failureStage,
            serviceHost,
            retryAttempt: attempt,
            defaultCode: 'QdrantNetworkError',
          });
        }
        lastError = err;
      }
    }
    await sleep(baseDelayMs * Math.pow(2, attempt));
  }
  throw lastError;
}

/**
 * Ensure the target Qdrant collection exists and matches the expected vector size.
 */
async function ensureCollection(options = {}) {
  const clientCfg = createQdrantClientConfig(options);
  const vectorSize = options.vectorSize || config.geminiEmbeddingDimensions || DEFAULT_VECTOR_SIZE;
  const distance = options.distance || DEFAULT_DISTANCE;
  const collectionPath = `/collections/${encodeURIComponent(clientCfg.collectionName)}`;

  const checkRes = await qdrantRequest(clientCfg, 'GET', collectionPath, undefined, {
    ...options,
    allow404: true,
  });

  if (checkRes.status === 404) {
    await qdrantRequest(
      clientCfg,
      'PUT',
      collectionPath,
      {
        vectors: {
          size: vectorSize,
          distance,
        },
      },
      options
    );

    // Create payload indexes for efficient user/repository/version isolation filtering
    for (const idx of PAYLOAD_INDEX_FIELDS) {
      await qdrantRequest(
        clientCfg,
        'PUT',
        `${collectionPath}/index`,
        idx,
        options
      );
    }

    return {
      created: true,
      collectionName: clientCfg.collectionName,
      vectorSize,
      distance,
    };
  }

  const info = await checkRes.json();
  const existingVectors = info?.result?.config?.params?.vectors;
  const existingSize =
    typeof existingVectors?.size === 'number' ? existingVectors.size : null;
  const existingDistance =
    typeof existingVectors?.distance === 'string' ? existingVectors.distance : null;

  if (existingSize !== null && existingSize !== vectorSize) {
    const err = new Error(
      `Qdrant collection '${clientCfg.collectionName}' vector size mismatch: expected ${vectorSize}, found ${existingSize}`
    );
    err.code = 'QdrantCollectionConfigError';
    throw err;
  }

  if (existingDistance && existingDistance.toLowerCase() !== String(distance).toLowerCase()) {
    const err = new Error(
      `Qdrant collection '${clientCfg.collectionName}' distance mismatch: expected ${distance}, found ${existingDistance}`
    );
    err.code = 'QdrantCollectionConfigError';
    throw err;
  }

  return {
    created: false,
    collectionName: clientCfg.collectionName,
    vectorSize: existingSize ?? vectorSize,
    distance: existingVectors?.distance || distance,
  };
}

/**
 * Build a Qdrant point payload from a code chunk and its embedding vector.
 */
function buildPointFromChunk(chunk, vector) {
  if (!chunk || !chunk.chunkId) {
    throw new Error('Chunk must include a deterministic chunkId');
  }
  if (!Array.isArray(vector) || vector.length === 0) {
    throw new Error('Vector must be a non-empty array');
  }

  return {
    id: chunk.chunkId,
    vector,
    payload: {
      userId: String(chunk.userId),
      repositoryId: String(chunk.repositoryId),
      commitSha: chunk.commitSha || null,
      indexVersionId: String(chunk.indexVersionId),
      analysisVersionId: chunk.analysisVersionId ? String(chunk.analysisVersionId) : String(chunk.indexVersionId),
      ragVersionId: chunk.ragVersionId ? String(chunk.ragVersionId) : String(chunk.indexVersionId),
      fileId: String(chunk.fileId),
      filePath: chunk.filePath,
      language: chunk.language,
      chunkType: chunk.chunkType,
      symbolName: chunk.symbolName || null,
      symbolKind: chunk.symbolKind || null,
      className: chunk.className || null,
      symbolNames: Array.isArray(chunk.symbolNames) ? chunk.symbolNames : [],
      startLine: chunk.startLine,
      endLine: chunk.endLine,
      content: chunk.content,
      contentHash: chunk.contentHash,
    },
  };
}

/**
 * Upsert chunk points into Qdrant in bounded batches.
 * Deterministic point IDs ensure retries overwrite rather than duplicating points.
 */
async function upsertChunks(chunksWithVectors, options = {}) {
  if (!Array.isArray(chunksWithVectors)) {
    throw new TypeError('chunksWithVectors must be an array');
  }
  if (chunksWithVectors.length === 0) {
    return { upsertedCount: 0, batches: 0 };
  }

  const clientCfg = createQdrantClientConfig(options);
  const batchSize = Math.max(1, options.batchSize || DEFAULT_BATCH_SIZE);
  const pointsPath = `/collections/${encodeURIComponent(clientCfg.collectionName)}/points?wait=true`;

  const points = chunksWithVectors.map(({ chunk, vector }) =>
    buildPointFromChunk(chunk, vector)
  );

  let batches = 0;
  for (let i = 0; i < points.length; i += batchSize) {
    const batch = points.slice(i, i + batchSize);
    await qdrantRequest(clientCfg, 'PUT', pointsPath, { points: batch }, options);
    batches++;
  }

  return {
    upsertedCount: points.length,
    batches,
  };
}

/**
 * Delete points for a specific repository + ragVersionId (or indexVersionId).
 * Should only be called AFTER a newer version is successfully indexed, or on repository deletion.
 */
async function deleteVersionPoints({ repositoryId, ragVersionId, indexVersionId }, options = {}) {
  const versionKey = ragVersionId ? 'ragVersionId' : 'indexVersionId';
  const versionVal = ragVersionId || indexVersionId;
  if (!repositoryId || !versionVal) {
    throw new Error('repositoryId and ragVersionId (or indexVersionId) are required');
  }

  const clientCfg = createQdrantClientConfig(options);
  const deletePath = `/collections/${encodeURIComponent(clientCfg.collectionName)}/points/delete?wait=true`;

  await qdrantRequest(
    clientCfg,
    'POST',
    deletePath,
    {
      filter: {
        must: [
          { key: 'repositoryId', match: { value: String(repositoryId) } },
          { key: versionKey, match: { value: String(versionVal) } },
        ],
      },
    },
    options
  );

  return {
    deleted: true,
    repositoryId: String(repositoryId),
    [versionKey]: String(versionVal),
  };
}

/**
 * Delete all Qdrant points belonging to a repository (used during repository deletion).
 */
async function deleteRepositoryPoints(repositoryId, options = {}) {
  if (!repositoryId) {
    throw new Error('repositoryId is required');
  }

  const clientCfg = createQdrantClientConfig(options);
  const deletePath = `/collections/${encodeURIComponent(clientCfg.collectionName)}/points/delete?wait=true`;

  // Ensure the active global fetch (which may be mocked in tests) is used if available.
  const requestOptions = { ...options };
  if (typeof global.fetch === 'function') {
    requestOptions.fetch = global.fetch;
  }

  await qdrantRequest(
    clientCfg,
    'POST',
    deletePath,
    {
      filter: {
        must: [{ key: 'repositoryId', match: { value: String(repositoryId) } }],
      },
    },
    requestOptions
  );

  return { deleted: true, repositoryId: String(repositoryId) };
}

/**
 * Count indexed points for a specific repository + ragVersionId (verification step).
 */
async function countVersionPoints({ repositoryId, ragVersionId }, options = {}) {
  if (!repositoryId || !ragVersionId) {
    throw new Error('repositoryId and ragVersionId are required');
  }

  const clientCfg = createQdrantClientConfig(options);
  const countPath = `/collections/${encodeURIComponent(clientCfg.collectionName)}/points/count`;

  const res = await qdrantRequest(
    clientCfg,
    'POST',
    countPath,
    {
      filter: {
        must: [
          { key: 'repositoryId', match: { value: String(repositoryId) } },
          { key: 'ragVersionId', match: { value: String(ragVersionId) } },
        ],
      },
      exact: true,
    },
    { ...options, failureStage: options.failureStage || 'qdrant_verification' }
  );

  const data = await res.json();
  return data?.result?.count ?? 0;
}

/**
 * Search Qdrant collection with strict payload filter.
 */
async function searchVectors({ vector, filter, limit = 10, scoreThreshold }, options = {}) {
  if (!Array.isArray(vector) || vector.length === 0) {
    throw new Error('Query vector must be a non-empty array');
  }

  const clientCfg = createQdrantClientConfig(options);
  const searchPath = `/collections/${encodeURIComponent(clientCfg.collectionName)}/points/search`;

  const body = {
    vector,
    filter,
    limit,
    with_payload: true,
    with_vector: false,
  };
  if (typeof scoreThreshold === 'number') {
    body.score_threshold = scoreThreshold;
  }

  const res = await qdrantRequest(clientCfg, 'POST', searchPath, body, options);
  const data = await res.json();
  const hits = Array.isArray(data?.result) ? data.result : [];

  return hits.map((hit) => ({
    id: hit.id,
    score: hit.score,
    payload: hit.payload || {},
  }));
}

module.exports = {
  createQdrantClientConfig,
  ensureCollection,
  buildPointFromChunk,
  upsertChunks,
  deleteVersionPoints,
  deleteRepositoryPoints,
  countVersionPoints,
  searchVectors,
  DEFAULT_COLLECTION,
  DEFAULT_VECTOR_SIZE,
  DEFAULT_DISTANCE,
};