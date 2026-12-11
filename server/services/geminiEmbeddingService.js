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

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const MAX_GEMINI_BATCH_SIZE = 100;
const DEFAULT_BATCH_SIZE = 50;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_BASE_DELAY_MS = 300;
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

const DEFAULT_MAX_RETRY_DELAY_MS = 15000;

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
    try {
      const res = await fetchImpl(url, { ...init, signal: controller.signal });
      if (res.ok) {
        return res;
      }

      retryAfterHeader = typeof res.headers?.get === 'function' ? res.headers.get('retry-after') : null;
      const bodyText = typeof res.text === 'function' ? await res.text() : '';
      const err = new Error(`Gemini embedding request failed with status ${res.status}`);
      err.status = res.status;
      err.code = 'GeminiApiError';
      err.responseBody = bodyText.slice(0, 300);

      if (!RETRYABLE_STATUS_CODES.has(res.status) || attempt === maxRetries) {
        throw annotateExternalError(err, {
          failureStage: 'gemini_embedding',
          serviceHost,
          retryAttempt: attempt,
        });
      }
      lastError = err;
    } catch (err) {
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
      const retryAfterMs = parseRetryAfterMs(retryAfterHeader);
      if (retryAfterMs !== null) {
        delay = Math.min(retryAfterMs, maxRetryDelayMs);
      } else {
        const exp = baseDelayMs * Math.pow(2, attempt);
        const jitter = Math.floor(Math.random() * Math.min(250, Math.max(1, baseDelayMs)));
        delay = Math.min(exp + jitter, maxRetryDelayMs);
      }
    }
    await sleep(delay);
  }

  throw lastError;
}

/**
 * Generate embeddings for an array of texts using bounded batching.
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
  const batchSize = Math.max(
    1,
    Math.min(options.batchSize || DEFAULT_BATCH_SIZE, MAX_GEMINI_BATCH_SIZE)
  );
  const taskType = options.taskType || 'RETRIEVAL_DOCUMENT';

  const allEmbeddings = [];
  const url = `${GEMINI_API_BASE}/models/${encodeURIComponent(model)}:batchEmbedContents`;

  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize);
    const requests = batch.map((text) => ({
      model: `models/${model}`,
      content: { parts: [{ text: String(text) }] },
      taskType,
      outputDimensionality: dimensions,
    }));

    const res = await fetchWithRetry(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({ requests }),
      },
      options
    );

    const data = await res.json();
    const embeddings = data?.embeddings;

    if (!Array.isArray(embeddings) || embeddings.length !== batch.length) {
      const err = new Error(
        `Gemini batchEmbedContents returned ${Array.isArray(embeddings) ? embeddings.length : 0} embeddings for batch of ${batch.length}`
      );
      err.code = 'InvalidEmbeddingBatchResponse';
      throw err;
    }

    for (const item of embeddings) {
      allEmbeddings.push(validateEmbeddingVector(item?.values, dimensions));
    }
  }

  return allEmbeddings;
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
  MAX_GEMINI_BATCH_SIZE,
  DEFAULT_BATCH_SIZE,
};
