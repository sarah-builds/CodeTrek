// server/services/jinaEmbeddingService.js
/**
 * Jina AI Embeddings API v3 Service.
 *
 * Verified against Jina Embeddings API docs:
 * - Endpoint: POST https://api.jina.ai/v1/embeddings
 * - Auth: Authorization: Bearer <JINA_API_KEY>
 * - Model: jina-embeddings-v3 (supports Matryoshka dimensions e.g. 768)
 * - Tasks: 'retrieval.passage' (indexing) and 'retrieval.query' (querying)
 */

'use strict';

const config = require('../config');
const { extractSafeHost, annotateExternalError } = require('../utils/ragErrorDiagnostics');
const {
  getSharedEmbeddingLimiter,
  sleepWithSignal,
} = require('../utils/geminiTokenLimiter');
const {
  validateEmbeddingVector,
  splitIntoTokenBoundedBatches,
  averageAndNormalizeVectors,
  parseRetryAfterMs,
} = require('./geminiEmbeddingService');

const JINA_API_URL = 'https://api.jina.ai/v1/embeddings';
const DEFAULT_JINA_MODEL = 'jina-embeddings-v3';
const DEFAULT_JINA_BATCH_SIZE = 32;
const DEFAULT_JINA_MAX_BATCH_TOKENS = 8000;
const DEFAULT_MAX_RETRIES = 4;
const DEFAULT_BASE_DELAY_MS = 1000;
const DEFAULT_MAX_RETRY_DELAY_MS = 65000;
const RETRYABLE_STATUS_CODES = new Set([429, 500, 502, 503, 504]);

function parseJinaErrorResponse(bodyText, httpStatus, retryAfterHeader = null) {
  const result = {
    httpStatus,
    message: null,
    status: null,
    retryAfter: retryAfterHeader || null,
  };
  if (!bodyText || typeof bodyText !== 'string') return result;
  try {
    const parsed = JSON.parse(bodyText);
    const detail = parsed?.detail || parsed?.error?.message || parsed?.message;
    if (typeof detail === 'string') {
      result.message = detail.slice(0, 300);
    }
    if (typeof parsed?.error?.status === 'string') {
      result.status = parsed.error.status;
    }
  } catch (_) {
    result.message = bodyText.trim().slice(0, 200) || null;
  }
  return result;
}

async function fetchJinaWithRetry(url, init, options = {}) {
  const timeoutMs = options.timeoutMs ?? 30000;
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
      const abortErr = new Error('Jina request aborted');
      abortErr.name = 'AbortError';
      abortErr.code = 'JinaRequestAborted';
      throw annotateExternalError(abortErr, {
        failureStage: 'jina_embedding',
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
      const jinaError = parseJinaErrorResponse(bodyText, res.status, retryAfterHeader);
      const msgSuffix = jinaError.message ? `: ${jinaError.message}` : '';

      const err = new Error(`Jina embedding request failed with status ${res.status}${msgSuffix}`);
      err.status = res.status;
      err.code = 'JinaApiError';
      err.jinaError = jinaError;

      const parsedWaitMs = parseRetryAfterMs(retryAfterHeader);
      const isDailyQuota =
        res.status === 429 &&
        (String(jinaError.message || '').toLowerCase().includes('per day') ||
          (parsedWaitMs !== null && parsedWaitMs > maxRetryDelayMs));

      if (isDailyQuota) {
        err.code = 'EMBEDDING_DAILY_QUOTA';
        err.isDailyQuota = true;
        err.retryAfterDate = parsedWaitMs ? new Date(Date.now() + parsedWaitMs) : null;
        throw annotateExternalError(err, {
          failureStage: 'jina_embedding',
          serviceHost,
          retryAttempt: attempt,
        });
      }

      if (!RETRYABLE_STATUS_CODES.has(res.status) || attempt === maxRetries) {
        throw annotateExternalError(err, {
          failureStage: 'jina_embedding',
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
        const abortErr = new Error('Jina request aborted');
        abortErr.name = 'AbortError';
        abortErr.code = 'JinaRequestAborted';
        throw annotateExternalError(abortErr, {
          failureStage: 'jina_embedding',
          serviceHost,
          retryAttempt: attempt,
        });
      }
      if (err.name === 'AbortError') {
        err.code = 'JinaRequestTimeout';
        err.message = `Jina request timed out after ${timeoutMs}ms`;
        if (attempt === maxRetries) {
          throw annotateExternalError(err, {
            failureStage: 'jina_embedding',
            serviceHost,
            retryAttempt: attempt,
          });
        }
        lastError = err;
      } else {
        const isRetryable = err.code === 'JinaApiError' ? RETRYABLE_STATUS_CODES.has(err.status) : true;
        if (!isRetryable || attempt === maxRetries) {
          throw annotateExternalError(err, {
            failureStage: 'jina_embedding',
            serviceHost,
            retryAttempt: attempt,
            defaultCode: 'JinaNetworkError',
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

async function embedTexts(texts, options = {}) {
  if (!Array.isArray(texts)) {
    throw new TypeError('texts must be an array of strings');
  }
  if (texts.length === 0) return [];

  const apiKey = options.apiKey ?? config.jinaApiKey;
  if (!apiKey) {
    const err = new Error('JINA_API_KEY is not configured');
    err.code = 'MissingJinaApiKey';
    throw err;
  }

  const model = options.model || (config.embeddingProvider === 'jina' ? config.embeddingModel : DEFAULT_JINA_MODEL) || DEFAULT_JINA_MODEL;
  const dimensions = options.dimensions || config.embeddingDimensions || 768;
  const task = options.task || 'retrieval.passage';
  const limiter = options.tokenLimiter === null ? null : (options.tokenLimiter || getSharedEmbeddingLimiter('jina'));

  const batches = splitIntoTokenBoundedBatches(texts, {
    batchSize: options.batchSize || DEFAULT_JINA_BATCH_SIZE,
    maxBatchTokens: options.maxBatchTokens || DEFAULT_JINA_MAX_BATCH_TOKENS,
    maxInputTokens: options.maxInputTokens,
  });

  const groupedBySource = Array.from({ length: texts.length }, () => []);

  for (const batch of batches) {
    const executeBatch = () =>
      fetchJinaWithRetry(
        JINA_API_URL,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            task,
            dimensions,
            normalized: true,
            input: batch.texts,
          }),
        },
        { ...options, tokenLimiter: limiter }
      );

    const res = limiter
      ? await limiter.schedule(batch.estimatedTokens, executeBatch, { signal: options.signal })
      : await executeBatch();

    const data = await res.json();
    const items = Array.isArray(data?.data) ? [...data.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)) : null;

    if (!items || items.length !== batch.texts.length) {
      const err = new Error(
        `Jina embeddings returned ${items ? items.length : 0} embeddings for batch of ${batch.texts.length}`
      );
      err.code = 'InvalidEmbeddingBatchResponse';
      throw err;
    }

    items.forEach((item, idx) => {
      const validated = validateEmbeddingVector(item?.embedding, dimensions);
      const sourceIdx = batch.sourceIndices[idx];
      groupedBySource[sourceIdx].push(validated);
    });
  }

  return groupedBySource.map((vecs) => averageAndNormalizeVectors(vecs, dimensions));
}

async function embedText(text, options = {}) {
  const results = await embedTexts([text], {
    ...options,
    task: options.task || 'retrieval.query',
  });
  return results[0];
}

module.exports = {
  embedTexts,
  embedText,
  JINA_API_URL,
  DEFAULT_JINA_MODEL,
};
