// server/utils/geminiTokenLimiter.js
/**
 * Shared Token-Aware Rate Limiter for Gemini Embeddings.
 *
 * Enforces:
 * - Rolling 60-second input token budget (default 20,000 TPM, safely below the 30,000 TPM free-tier limit).
 * - Single in-flight embedding batch concurrency (maxConcurrent = 1).
 * - Cooldown windows triggered by HTTP 429 Retry-After / retryDelay responses.
 * - AbortSignal-aware waiting so repository deletion/cancellation settles immediately.
 */

'use strict';

const DEFAULT_MAX_TOKENS_PER_WINDOW = 20000;
const DEFAULT_WINDOW_MS = 60000;
const DEFAULT_MAX_INPUT_TOKENS = 2048;
const CHARS_PER_TOKEN_CONSERVATIVE = 3;

/**
 * Conservative token estimator for source code.
 * Overestimates slightly (~3 chars/token) to stay safely under Gemini's 30k TPM limit.
 */
function estimateTokens(text) {
  if (typeof text !== 'string' || text.length === 0) return 0;
  return Math.max(1, Math.ceil(text.length / CHARS_PER_TOKEN_CONSERVATIVE));
}

/**
 * Split a single text input into segments so each segment's estimated token count
 * does not exceed maxTokens (default 2048), preserving 100% of the source text
 * without silent truncation.
 */
function splitTextToMaxTokens(text, maxTokens = DEFAULT_MAX_INPUT_TOKENS) {
  const str = String(text ?? '');
  if (str.length === 0) return [''];
  if (estimateTokens(str) <= maxTokens) {
    return [str];
  }
  const maxChars = Math.max(1, maxTokens * CHARS_PER_TOKEN_CONSERVATIVE);
  const parts = [];
  let offset = 0;
  while (offset < str.length) {
    let end = Math.min(str.length, offset + maxChars);
    if (end < str.length) {
      const lastNewline = str.lastIndexOf('\n', end);
      if (lastNewline > offset + Math.floor(maxChars * 0.5)) {
        end = lastNewline + 1;
      }
    }
    parts.push(str.slice(offset, end));
    offset = end;
  }
  return parts;
}

/**
 * Sleep for `ms` milliseconds, aborting immediately if `signal` is triggered.
 */
function sleepWithSignal(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) {
    const err = new Error('Operation aborted');
    err.name = 'AbortError';
    return Promise.reject(err);
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      const err = new Error('Operation aborted');
      err.name = 'AbortError';
      reject(err);
    };
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

class GeminiTokenLimiter {
  constructor({
    maxTokensPerWindow = DEFAULT_MAX_TOKENS_PER_WINDOW,
    maxRequestsPerWindow = Infinity,
    windowMs = DEFAULT_WINDOW_MS,
    nowFn = () => Date.now(),
  } = {}) {
    this.maxTokensPerWindow = maxTokensPerWindow;
    this.maxRequestsPerWindow = maxRequestsPerWindow;
    this.windowMs = windowMs;
    this.nowFn = nowFn;
    this.ledger = []; // { timestamp, tokens }
    this.cooldownUntil = 0;
    this._tail = Promise.resolve();
  }

  _prune(now) {
    const cutoff = now - this.windowMs;
    while (this.ledger.length > 0 && this.ledger[0].timestamp <= cutoff) {
      this.ledger.shift();
    }
  }

  getUsedTokens(now = this.nowFn()) {
    this._prune(now);
    return this.ledger.reduce((sum, entry) => sum + entry.tokens, 0);
  }

  getUsedRequests(now = this.nowFn()) {
    this._prune(now);
    return this.ledger.length;
  }

  recordCooldown(delayMs) {
    if (!Number.isFinite(delayMs) || delayMs <= 0) return;
    const until = this.nowFn() + delayMs;
    if (until > this.cooldownUntil) {
      this.cooldownUntil = until;
    }
  }

  /**
   * Schedule an embedding batch through the single-concurrency limiter,
   * waiting if the rolling 60s token/request budget or a 429 cooldown is active.
   */
  schedule(estimatedTokens, fn, { signal } = {}) {
    const tokens = Math.max(0, Math.ceil(estimatedTokens || 0));

    const run = async () => {
      while (true) {
        if (signal?.aborted) {
          const err = new Error('Operation aborted');
          err.name = 'AbortError';
          throw err;
        }

        const now = this.nowFn();
        this._prune(now);

        if (this.cooldownUntil > now) {
          await sleepWithSignal(this.cooldownUntil - now, signal);
          continue;
        }

        const used = this.getUsedTokens(now);
        const usedReqs = this.ledger.length;
        const exceedsTokens = used > 0 && used + tokens > this.maxTokensPerWindow;
        const exceedsReqs = usedReqs > 0 && usedReqs + 1 > this.maxRequestsPerWindow;
        if ((exceedsTokens || exceedsReqs) && this.ledger.length > 0) {
          const oldest = this.ledger[0];
          const waitMs = Math.max(1, oldest.timestamp + this.windowMs - now + 10);
          await sleepWithSignal(waitMs, signal);
          continue;
        }

        this.ledger.push({ timestamp: this.nowFn(), tokens });
        break;
      }

      return fn();
    };

    // Enforce maxConcurrent = 1 across all callers in this process
    const next = this._tail.then(run, run);
    this._tail = next.catch(() => {});
    return next;
  }

  reset() {
    this.ledger = [];
    this.cooldownUntil = 0;
    this._tail = Promise.resolve();
  }
}

const providerLimiters = new Map();

function getSharedEmbeddingLimiter(provider = 'gemini') {
  const key = String(provider || 'gemini').toLowerCase();
  if (!providerLimiters.has(key)) {
    if (key === 'jina') {
      // Jina free tier: 100 RPM, 100,000 TPM, 2 concurrent -> stay safely below at 80 RPM, 70,000 TPM, 1 concurrent
      providerLimiters.set(
        key,
        new GeminiTokenLimiter({
          maxTokensPerWindow: 70000,
          maxRequestsPerWindow: 80,
          windowMs: DEFAULT_WINDOW_MS,
        })
      );
    } else {
      providerLimiters.set(key, new GeminiTokenLimiter());
    }
  }
  return providerLimiters.get(key);
}

function getSharedGeminiTokenLimiter() {
  return getSharedEmbeddingLimiter('gemini');
}

function _resetSharedLimiterForTesting() {
  for (const limiter of providerLimiters.values()) {
    limiter.reset();
  }
  providerLimiters.clear();
}

module.exports = {
  GeminiTokenLimiter,
  TokenRateLimiter: GeminiTokenLimiter,
  getSharedGeminiTokenLimiter,
  getSharedEmbeddingLimiter,
  _resetSharedLimiterForTesting,
  estimateTokens,
  splitTextToMaxTokens,
  sleepWithSignal,
  DEFAULT_MAX_TOKENS_PER_WINDOW,
  DEFAULT_WINDOW_MS,
  DEFAULT_MAX_INPUT_TOKENS,
};
