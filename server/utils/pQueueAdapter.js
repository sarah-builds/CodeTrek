// server/utils/pQueueAdapter.js
// Singleton queues and shared GitHub rate-limiter.
// Settings (approved):
//   indexingQueue  – concurrency 1  (one indexing job at a time)
//   analysisQueue  – concurrency 2  (up to two analysis tasks at a time)
//   rateLimiter    – concurrency 1, intervalCap 1, interval 1000 ms
//                    (one GitHub request per second, shared by all callers)

let indexingQueue = null;
let analysisQueue = null;
let ragQueue = null;
let rateLimiter = null;
let PQueueClass = null;

class FallbackPQueue {
  constructor(options = {}) {
    this.concurrency = options.concurrency ?? Infinity;
    this.intervalCap = options.intervalCap ?? Infinity;
    this.interval = options.interval ?? 0;
    this.queue = [];
    this.active = 0;
    this.history = [];
  }

  get size() {
    return this.queue.length;
  }

  get pending() {
    return this.active;
  }

  add(fn) {
    return new Promise((resolve, reject) => {
      this.queue.push({ fn, resolve, reject });
      this._dequeue();
    });
  }

  _dequeue() {
    if (this.queue.length === 0) return;
    if (this.active >= this.concurrency) return;

    const now = Date.now();
    if (this.interval > 0 && this.intervalCap < Infinity) {
      this.history = this.history.filter(t => now - t < this.interval);
      if (this.history.length >= this.intervalCap) {
        const oldest = this.history[0];
        const wait = Math.max(0, this.interval - (now - oldest));
        setTimeout(() => this._dequeue(), wait);
        return;
      }
    }

    const item = this.queue.shift();
    if (!item) return;

    this.active++;
    if (this.interval > 0) {
      this.history.push(Date.now());
    }

    Promise.resolve()
      .then(() => item.fn())
      .then(
        res => {
          this.active--;
          item.resolve(res);
          this._dequeue();
        },
        err => {
          this.active--;
          item.reject(err);
          this._dequeue();
        }
      );
  }

  clear() {
    this.queue = [];
  }
}

async function getPQueueClass() {
  if (PQueueClass) return PQueueClass;
  try {
    const mod = await import('p-queue');
    PQueueClass = mod.default || mod;
    return PQueueClass;
  } catch (err) {
    // If running in Jest without --experimental-vm-modules, use fallback
    PQueueClass = FallbackPQueue;
    return PQueueClass;
  }
}

function setPQueueClass(cls) {
  PQueueClass = cls;
}

/**
 * Lazy‑load PQueue and return the singleton indexing queue.
 * Concurrency: 1 – only one indexing job may run at a time.
 */
async function getIndexingQueue() {
  if (!indexingQueue) {
    const PQueue = await getPQueueClass();
    indexingQueue = new PQueue({ concurrency: 1 });
  }
  return indexingQueue;
}

/**
 * Lazy‑load PQueue and return the singleton analysis queue.
 * Concurrency: 2 – up to two analysis tasks may run concurrently.
 */
async function getAnalysisQueue() {
  if (!analysisQueue) {
    const PQueue = await getPQueueClass();
    analysisQueue = new PQueue({ concurrency: 2 });
  }
  return analysisQueue;
}

/**
 * Lazy-load PQueue and return the singleton RAG indexing queue.
 * Concurrency: 1 – bounded background RAG indexing.
 */
async function getRagQueue() {
  if (!ragQueue) {
    const PQueue = await getPQueueClass();
    ragQueue = new PQueue({ concurrency: 1 });
  }
  return ragQueue;
}

/**
 * Shared GitHub rate‑limiter.
 * concurrency: 1 – at most one in-flight GitHub request at a time.
 * intervalCap: 1, interval: 1000 ms – throttle to 1 request per second.
 *
 * Both indexing and analysis callers must route every GitHub request
 * (including each retry attempt) through this limiter.
 */
async function getRateLimiter() {
  if (!rateLimiter) {
    const PQueue = await getPQueueClass();
    rateLimiter = new PQueue({ concurrency: 1, intervalCap: 1, interval: 1000 });
  }
  return rateLimiter;
}

/**
 * Reset all singletons – intended for test isolation only.
 */
function _resetForTesting() {
  indexingQueue = null;
  analysisQueue = null;
  ragQueue = null;
  rateLimiter = null;
}

module.exports = {
  getIndexingQueue,
  getAnalysisQueue,
  getRagQueue,
  getRateLimiter,
  getPQueueClass,
  setPQueueClass,
  FallbackPQueue,
  _resetForTesting,
};
