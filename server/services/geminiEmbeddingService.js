// server/services/geminiEmbeddingService.js
/**
 * Google Gemini Embedding Service – Milestone 5, Phase 1.
 *
 * Generates vector embeddings using the Gemini REST API (`batchEmbedContents`
 * and `embedContent`) with bounded batching, retries, and strict output
 * dimension validation.
 *
 * Security:
 * - Reads GEMINI_API_KEY from config/environment only.
 * - Never logs API keys or exposes them in error messages.
 */

'use strict';

const config = require('../config');
const { extractSafeHost, annotateExternalError } = require('../utils/ragErrorDiagnostics');
const {
  getSharedGeminiTokenLimiter,
  estimateTokens,
  splitTextToMaxTokens,
  sleepWithSignal,
  DEFAULT_MAX_INPUT_TOKENS,
} = require('../utils/geminiTokenLimiter');

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const MAX_GEMINI_BATCH_SIZE = 100;
const DEFAULT_BATCH_SIZE = 20;
const DEFAULT_MAX_BATCH_TOKENS = 4000;
const DEFAULT_MAX_RETRIES = 5;
const DEFAULT_BASE_DELAY_MS = 1000;
const RETRYABLE_STATUS_CODES = new Set([429, 500, 502, 503, 504]);

function sleep(ms) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Validate that a single embedding vector matches the expected dimensions
 * and contains only finite numbers.
 */
function validateEmbeddingVector(vector, expectedDimensions) {
  if (!Array.isArray(vector)) {
    const err = new Error('Embedding response is not an array');
    err.code = 'InvalidEmbeddingResponse';
    throw err;
  }

  if (vector.length !== expectedDimensions) {
    const err = new Error(
      `Embedding dimension mismatch: expected ${expectedDimensions}, received ${vector.length}`
    );
    err.code = 'EmbeddingDimensionMismatch';
    throw err;
  }

  for (let i = 0; i < vector.length; i++) {
    if (typeof vector[i] !== 'number' || !Number.isFinite(vector[i])) {
      const err = new Error(`Embedding vector contains non-finite value at index ${i}`);
      err.code = 'InvalidEmbeddingValue';
      throw err;
    }
  }

  return vector;
}

const DEFAULT_MAX_RETRY_DELAY_MS = 65000;

function parseRetryAfterMs(headerValue) {
  if (!headerValue) return null;
  const seconds = Number(headerValue);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  const dateMs = Date.parse(headerValue);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return null;
}

function parseGoogleRetryDelayMs(retryDelay) {
  if (!retryDelay || typeof retryDelay !== 'string') return null;
  const match = retryDelay.trim().match(/^(\d+(?:\.\d+)?)s$/i);
  if (!match) return null;
  const sec = Number(match[1]);
  return Number.isFinite(sec) && sec >= 0 ? Math.round(sec * 1000) : null;
}

/**
 * Safely extract structured diagnostic fields from a non-2xx Google error response
 * without retaining or logging the full raw response body or any secrets.
 */
function parseGoogleErrorResponse(bodyText, httpStatus, retryAfterHeader = null) {
  const result = {
    httpStatus,
    message: null,
    status: null,
    reasons: [],
    quotaMetric: null,
    quotaId: null,
    quotaLimit: null,
    quotaDimensions: null,
    retryDelay: null,
    retryAfter: retryAfterHeader || null,
  };

  if (!bodyText || typeof bodyText !== 'string') {
    return result;
  }

  let parsed = null;
  try {
    parsed = JSON.parse(bodyText);
  } catch (_) {
    // Non-JSON error body: keep only a bounded safe summary, never full raw body
    result.message = bodyText.trim().slice(0, 200) || null;
    return result;
  }

  const root = Array.isArray(parsed) ? parsed[0] : parsed;
  const errObj = root?.error && typeof root.error === 'object' ? root.error : root;
  if (!errObj || typeof errObj !== 'object') {
    return result;
  }

  if (typeof errObj.message === 'string') {
    result.message = errObj.message.slice(0, 300);
  }
  if (typeof errObj.status === 'string') {
    result.status = errObj.status;
  }

  const details = Array.isArray(errObj.details) ? errObj.details : [];
  for (const detail of details) {
    if (!detail || typeof detail !== 'object') continue;
    if (typeof detail.reason === 'string' && detail.reason) {
      result.reasons.push(detail.reason);
    }
    if (typeof detail.retryDelay === 'string' && !result.retryDelay) {
      result.retryDelay = detail.retryDelay;
    }

    const violations = Array.isArray(detail.violations) ? detail.violations : [detail];
    for (const v of violations) {
      if (!v || typeof v !== 'object') continue;
      if (typeof v.reason === 'string' && v.reason && !result.reasons.includes(v.reason)) {
        result.reasons.push(v.reason);
      }
      if (typeof v.quotaMetric === 'string' && !result.quotaMetric) {
        result.quotaMetric = v.quotaMetric;
      }
      if (typeof v.quotaId === 'string' && !result.quotaId) {
        result.quotaId = v.quotaId;
      }
      const limit = v.quotaLimit ?? v.quotaValue;
      if (limit !== undefined && limit !== null && result.quotaLimit === null) {
        result.quotaLimit = String(limit);
      }
      if (v.quotaDimensions && typeof v.quotaDimensions === 'object' && !result.quotaDimensions) {
        result.quotaDimensions = v.quotaDimensions;
      }
    }
  }

  return result;
}

/**
 * Execute a fetch request with bounded exponential backoff retries, jitter,
 * Retry-After support, and a fresh AbortController + timeout per attempt.
 */
async function fetchWithRetry(url, init, options = {}) {
  const timeoutMs = options.timeoutMs ?? 30000; // 30 seconds default per attempt
  const fetchImpl = options.fetch || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new Error('Global fetch is unavailable');
  }

  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const maxRetryDelayMs = options.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS;
  const externalSignal = options.signal;
  const serviceHost = extractSafeHost(url);

  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (externalSignal?.aborted) {
      const abortErr = new Error('Gemini request aborted');
      abortErr.name = 'AbortError';
      abortErr.code = 'GeminiRequestAborted';
      throw annotateExternalError(abortErr, {
        failureStage: 'gemini_embedding',
        serviceHost,
        retryAttempt: attempt,
      });
    }

    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let retryAfterHeader = null;
    let googleRetryDelay = null;
    try {
      const res = await fetchImpl(url, { ...init, signal: controller.signal });
      if (res.ok) {
        return res;
      }

      retryAfterHeader = typeof res.headers?.get === 'function' ? res.headers.get('retry-after') : null;
      const bodyText = typeof res.text === 'function' ? await res.text() : '';
      const googleError = parseGoogleErrorResponse(bodyText, res.status, retryAfterHeader);
      googleRetryDelay = googleError.retryDelay;

      const statusSuffix = googleError.status ? ` (${googleError.status})` : '';
      const msgSuffix = googleError.message ? `: ${googleError.message}` : '';
      const err = new Error(`Gemini embedding request failed with status ${res.status}${statusSuffix}${msgSuffix}`);
      err.status = res.status;
      err.code = 'GeminiApiError';
      err.googleError = googleError;

      const parsedWaitMs = parseRetryAfterMs(retryAfterHeader) ?? parseGoogleRetryDelayMs(googleRetryDelay);
      const isDailyQuota =
        res.status === 429 &&
        (String(googleError.quotaId || '').includes('PerDay') ||
          String(googleError.message || '').toLowerCase().includes('per day') ||
          (parsedWaitMs !== null && parsedWaitMs > maxRetryDelayMs));

      if (isDailyQuota) {
        err.code = 'EMBEDDING_DAILY_QUOTA';
        err.isDailyQuota = true;
        err.retryAfterDate = parsedWaitMs ? new Date(Date.now() + parsedWaitMs) : null;
        throw annotateExternalError(err, {
          failureStage: 'gemini_embedding',
          serviceHost,
          retryAttempt: attempt,
        });
      }

      if (!RETRYABLE_STATUS_CODES.has(res.status) || attempt === maxRetries) {
        throw annotateExternalError(err, {
          failureStage: 'gemini_embedding',
          serviceHost,
          retryAttempt: attempt,
        });
      }
      lastError = err;
    } catch (err) {
      if (err.isDailyQuota) {
        throw err;
      }
      if (externalSignal?.aborted) {
        const abortErr = new Error('Gemini request aborted');
        abortErr.name = 'AbortError';
        abortErr.code = 'GeminiRequestAborted';
        throw annotateExternalError(abortErr, {
          failureStage: 'gemini_embedding',
          serviceHost,
          retryAttempt: attempt,
        });
      }
      if (err.name === 'AbortError') {
        err.code = 'GeminiRequestTimeout';
        err.message = `Gemini request timed out after ${timeoutMs}ms`;
        if (attempt === maxRetries) {
          throw annotateExternalError(err, {
            failureStage: 'gemini_embedding',
            serviceHost,
            retryAttempt: attempt,
          });
        }
        lastError = err;
      } else {
        const isRetryable =
          err.code === 'GeminiApiError' ? RETRYABLE_STATUS_CODES.has(err.status) : true;

        if (!isRetryable || attempt === maxRetries) {
          throw annotateExternalError(err, {
            failureStage: 'gemini_embedding',
            serviceHost,
            retryAttempt: attempt,
            defaultCode: 'GeminiNetworkError',
          });
        }
        lastError = err;
      }
    } finally {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }

    let delay = 0;
    if (baseDelayMs > 0) {
      const retryAfterMs = parseRetryAfterMs(retryAfterHeader) ?? parseGoogleRetryDelayMs(googleRetryDelay);
      if (retryAfterMs !== null) {
        delay = Math.min(retryAfterMs, maxRetryDelayMs);
      } else {
        const exp = baseDelayMs * Math.pow(2, attempt);
        const jitter = Math.floor(Math.random() * Math.min(250, Math.max(1, baseDelayMs)));
        delay = Math.min(exp + jitter, maxRetryDelayMs);
      }
      if (lastError?.status === 429 && options.tokenLimiter) {
        options.tokenLimiter.recordCooldown(delay);
      }
      if (lastError?.status === 429 && typeof options.onQuotaWait === 'function') {
        try { await options.onQuotaWait(delay); } catch (_) {}
      }
    }
    await sleepWithSignal(delay, externalSignal);
  }

  throw lastError;
}

function averageAndNormalizeVectors(vectors, dimensions) {
  if (vectors.length === 1) return vectors[0];
  const avg = new Array(dimensions).fill(0);
  for (const vec of vectors) {
    for (let i = 0; i < dimensions; i++) {
      avg[i] += vec[i];
    }
  }
  let normSq = 0;
  for (let i = 0; i < dimensions; i++) {
    avg[i] /= vectors.length;
    normSq += avg[i] * avg[i];
  }
  const norm = Math.sqrt(normSq);
  if (norm > 0) {
    for (let i = 0; i < dimensions; i++) {
      avg[i] /= norm;
    }
  }
  return avg;
}

/**
 * Split texts into token-bounded batches, ensuring each individual segment
 * does not exceed maxInputTokens (2,048) without truncating source content,
 * and each batch stays within both maxBatchSize and maxBatchTokens.
 */
function splitIntoTokenBoundedBatches(texts, options = {}) {
  const maxBatchSize = Math.max(
    1,
    Math.min(options.batchSize || DEFAULT_BATCH_SIZE, MAX_GEMINI_BATCH_SIZE)
  );
  const maxInputTokens = Math.max(1, options.maxInputTokens || DEFAULT_MAX_INPUT_TOKENS);
  const maxBatchTokens = Math.max(maxInputTokens, options.maxBatchTokens || DEFAULT_MAX_BATCH_TOKENS);

  const batches = [];
  let currentTexts = [];
  let currentSourceIndices = [];
  let currentTokens = 0;

  texts.forEach((rawText, sourceIndex) => {
    const segments = splitTextToMaxTokens(String(rawText ?? ''), maxInputTokens);
    for (const seg of segments) {
      const textTokens = estimateTokens(seg);
      const wouldExceedCount = currentTexts.length >= maxBatchSize;
      const wouldExceedTokens = currentTexts.length > 0 && currentTokens + textTokens > maxBatchTokens;

      if (wouldExceedCount || wouldExceedTokens) {
        batches.push({
          texts: currentTexts,
          sourceIndices: currentSourceIndices,
          estimatedTokens: currentTokens,
        });
        currentTexts = [];
        currentSourceIndices = [];
        currentTokens = 0;
      }

      currentTexts.push(seg);
      currentSourceIndices.push(sourceIndex);
      currentTokens += textTokens;
    }
  });

  if (currentTexts.length > 0) {
    batches.push({
      texts: currentTexts,
      sourceIndices: currentSourceIndices,
      estimatedTokens: currentTokens,
    });
  }

  return batches;
}

/**
 * Generate embeddings for an array of texts using token-aware rate limiting
 * and bounded batching.
 *
 * @param {string[]} texts
 * @param {object} [options]
 * @returns {Promise<number[][]>}
 */
async function embedTexts(texts, options = {}) {
  if (!Array.isArray(texts)) {
    throw new TypeError('texts must be an array of strings');
  }
  if (texts.length === 0) return [];

  const apiKey = options.apiKey ?? config.geminiApiKey;
  if (!apiKey) {
    const err = new Error('GEMINI_API_KEY is not configured');
    err.code = 'MissingGeminiApiKey';
    throw err;
  }

  const model = options.model || config.geminiEmbeddingModel || 'gemini-embedding-001';
  const dimensions = options.dimensions || config.geminiEmbeddingDimensions || 768;
  const taskType = options.taskType || 'RETRIEVAL_DOCUMENT';
  const limiter = options.tokenLimiter === null ? null : (options.tokenLimiter || getSharedGeminiTokenLimiter());

  const batches = splitIntoTokenBoundedBatches(texts, options);
  const groupedBySource = Array.from({ length: texts.length }, () => []);
  const url = `${GEMINI_API_BASE}/models/${encodeURIComponent(model)}:batchEmbedContents`;

  for (const batch of batches) {
    const requests = batch.texts.map((text) => ({
      model: `models/${model}`,
      content: { parts: [{ text }] },
      taskType,
      outputDimensionality: dimensions,
    }));

    const executeBatch = () =>
      fetchWithRetry(
        url,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify({ requests }),
        },
        { ...options, tokenLimiter: limiter }
      );

    const res = limiter
      ? await limiter.schedule(batch.estimatedTokens, executeBatch, { signal: options.signal })
      : await executeBatch();

    const data = await res.json();
    const embeddings = data?.embeddings;

    if (!Array.isArray(embeddings) || embeddings.length !== batch.texts.length) {
      const err = new Error(
        `Gemini batchEmbedContents returned ${Array.isArray(embeddings) ? embeddings.length : 0} embeddings for batch of ${batch.texts.length}`
      );
      err.code = 'InvalidEmbeddingBatchResponse';
      throw err;
    }

    embeddings.forEach((item, idx) => {
      const validated = validateEmbeddingVector(item?.values, dimensions);
      const sourceIdx = batch.sourceIndices[idx];
      groupedBySource[sourceIdx].push(validated);
    });
  }

  return groupedBySource.map((vecs) => averageAndNormalizeVectors(vecs, dimensions));
}

/**
 * Generate a single embedding vector for one text (e.g., query or single chunk).
 */
async function embedText(text, options = {}) {
  const results = await embedTexts([text], {
    ...options,
    taskType: options.taskType || 'RETRIEVAL_QUERY',
  });
  return results[0];
}

module.exports = {
  embedTexts,
  embedText,
  validateEmbeddingVector,
  parseGoogleErrorResponse,
  parseRetryAfterMs,
  splitIntoTokenBoundedBatches,
  averageAndNormalizeVectors,
  MAX_GEMINI_BATCH_SIZE,
  DEFAULT_BATCH_SIZE,
  DEFAULT_MAX_BATCH_TOKENS,
};
