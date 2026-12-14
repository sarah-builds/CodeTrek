// server/utils/demoAskLimiter.js
const config = require('../config');

const MAX_CACHE_ENTRIES = 500;

/**
 * In-memory rate limiter, daily cap, and normalized question cache for /api/demo/:id/ask.
 * Uses req.ip (respecting Express `trust proxy` on Render) and UTC day boundaries.
 */
class DemoAskLimiter {
  constructor(options = {}) {
    this.rateLimitMax = options.rateLimitMax ?? config.demoAskRateLimitMax;
    this.rateLimitWindowMs = options.rateLimitWindowMs ?? config.demoAskRateLimitWindowMs;
    this.dailyCap = options.dailyCap ?? config.demoAskDailyCap;
    this.cacheTtlMs = options.cacheTtlMs ?? config.demoAskCacheTtlMs;

    this.ipBuckets = new Map();
    this.dailyCount = 0;
    this.dailyDateKey = this._getUtcDateKey(Date.now());
    this.cache = new Map();
  }

  _getUtcDateKey(nowMs) {
    return new Date(nowMs).toISOString().slice(0, 10);
  }

  _getNextUtcMidnightIso(nowMs) {
    const d = new Date(nowMs);
    const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0, 0);
    return new Date(next).toISOString();
  }

  _rollDailyWindowIfNeeded(nowMs) {
    const currentKey = this._getUtcDateKey(nowMs);
    if (currentKey !== this.dailyDateKey) {
      this.dailyDateKey = currentKey;
      this.dailyCount = 0;
    }
  }

  normalizeQuestion(question) {
    return String(question || '')
      .trim()
      .replace(/\s+/g, ' ')
      .toLowerCase();
  }

  _buildCacheKey(repositoryId, ragVersionId, question) {
    return `${String(repositoryId)}:${String(ragVersionId)}:${this.normalizeQuestion(question)}`;
  }

  /**
   * Check and record per-IP rate limit.
   * Returns { allowed: true } or { allowed: false, retryAfterSeconds, message }.
   */
  checkRateLimit(clientIp, nowMs = Date.now()) {
    const ip = String(clientIp || 'unknown');
    const cutoff = nowMs - this.rateLimitWindowMs;
    const timestamps = (this.ipBuckets.get(ip) || []).filter((ts) => ts > cutoff);

    if (timestamps.length >= this.rateLimitMax) {
      this.ipBuckets.set(ip, timestamps);
      const oldestTs = timestamps[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldestTs + this.rateLimitWindowMs - nowMs) / 1000));
      const minutes = Math.ceil(retryAfterSeconds / 60);
      return {
        allowed: false,
        retryAfterSeconds,
        message: `Demo question rate limit reached (max ${this.rateLimitMax} questions per ${Math.round(
          this.rateLimitWindowMs / 60000
        )} minutes). Please try again in about ${minutes} minute${minutes === 1 ? '' : 's'}.`,
      };
    }

    timestamps.push(nowMs);
    this.ipBuckets.set(ip, timestamps);

    // Opportunistically prune stale IP entries if map grows large
    if (this.ipBuckets.size > 2000) {
      for (const [key, list] of this.ipBuckets.entries()) {
        if (list.every((ts) => ts <= cutoff)) {
          this.ipBuckets.delete(key);
        }
      }
    }

    return { allowed: true };
  }

  /**
   * Look up a cached response for a normalized question on a specific repo + ragVersionId.
   */
  getCachedAnswer(repositoryId, ragVersionId, question, nowMs = Date.now()) {
    const key = this._buildCacheKey(repositoryId, ragVersionId, question);
    const entry = this.cache.get(key);
    if (!entry) {
      return null;
    }
    if (nowMs - entry.createdAt > this.cacheTtlMs) {
      this.cache.delete(key);
      return null;
    }
    return entry.value;
  }

  /**
   * Store a response in the normalized question cache.
   */
  setCachedAnswer(repositoryId, ragVersionId, question, value, nowMs = Date.now()) {
    const key = this._buildCacheKey(repositoryId, ragVersionId, question);
    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(key, {
      createdAt: nowMs,
      value,
    });
  }

  /**
   * Check and consume one slot from the global daily cap.
   * Returns { allowed: true, remaining } or { allowed: false, resetsAt, retryAfterSeconds, message }.
   */
  consumeDailyCap(nowMs = Date.now()) {
    this._rollDailyWindowIfNeeded(nowMs);
    if (this.dailyCount >= this.dailyCap) {
      const resetsAt = this._getNextUtcMidnightIso(nowMs);
      const retryAfterSeconds = Math.max(1, Math.ceil((Date.parse(resetsAt) - nowMs) / 1000));
      return {
        allowed: false,
        resetsAt,
        retryAfterSeconds,
        message: `Daily demo AI question limit (${this.dailyCap}/day) has been reached. Quota resets at ${resetsAt}. Sign up for a free account to analyse your own repositories.`,
      };
    }

    this.dailyCount += 1;
    return {
      allowed: true,
      remaining: this.dailyCap - this.dailyCount,
    };
  }

  reset(options = {}) {
    if (options.rateLimitMax !== undefined) this.rateLimitMax = options.rateLimitMax;
    if (options.rateLimitWindowMs !== undefined) this.rateLimitWindowMs = options.rateLimitWindowMs;
    if (options.dailyCap !== undefined) this.dailyCap = options.dailyCap;
    if (options.cacheTtlMs !== undefined) this.cacheTtlMs = options.cacheTtlMs;
    this.ipBuckets.clear();
    this.dailyCount = 0;
    this.dailyDateKey = this._getUtcDateKey(Date.now());
    this.cache.clear();
  }
}

const defaultDemoAskLimiter = new DemoAskLimiter();

module.exports = {
  DemoAskLimiter,
  defaultDemoAskLimiter,
};
