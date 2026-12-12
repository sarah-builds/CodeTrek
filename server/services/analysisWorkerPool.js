// server/services/analysisWorkerPool.js
/**
 * Worker pool for the pure analysis parser.
 * Manages a limited number of background workers that each load the pure
 * analysisService and execute `analyseFile` on a single file.
 *
 * Exported interface:
 *   analyseFileInWorker(source, filePath, knownPaths, options?)
 *   close() – gracefully shut down all workers.
 */

const { Worker } = require('worker_threads');
const path = require('path');

/** Default path to the worker script */
const DEFAULT_WORKER_SCRIPT = path.join(__dirname, '..', 'workers', 'analysisParserWorker.js');

class AnalysisWorkerPool {
  /**
   * @param {Object} cfg configuration
   * @param {number} cfg.maxWorkers maximum concurrent workers (default 2)
   * @param {number} cfg.timeoutMs hard parsing timeout in ms (default 5000)
   * @param {string} cfg.workerScript path to worker script (default {@link DEFAULT_WORKER_SCRIPT})
   */
  constructor({ maxWorkers = 2, timeoutMs = 5000, workerScript = DEFAULT_WORKER_SCRIPT } = {}) {
    this.maxWorkers = maxWorkers;
    this.timeoutMs = timeoutMs;
    this.workerScript = workerScript;
    this.idleWorkers = [];
    this.busyWorkers = new Map(); // Worker -> task
    this.taskQueue = [];
    this.closing = false;
    this.activeTerminations = new Set();
    // Always create initial workers (guard removed as requested)
    this._createInitialWorkers();
  }

  _createWorker() {
    const worker = new Worker(this.workerScript, { execArgv: [] });
    worker.on('error', (err) => this._handleWorkerError(worker, err));
    worker.on('exit', (code) => this._handleWorkerExit(worker, code));
    this.idleWorkers.push(worker);
    return worker;
  }

  _createInitialWorkers() {
    for (let i = 0; i < this.maxWorkers; i++) {
      this._createWorker();
    }
  }

  _handleWorkerError(worker, err) {
    const task = this.busyWorkers.get(worker);
    if (task) {
      clearTimeout(task.timeoutId);
      task.reject(err);
      this.busyWorkers.delete(worker);
    }
    if (!this.closing) this._createWorker();
  }

  _handleWorkerExit(worker, code) {
    const task = this.busyWorkers.get(worker);
    if (task) {
      clearTimeout(task.timeoutId);
      const err = new Error(`Worker exited with code ${code}`);
      task.reject(err);
      this.busyWorkers.delete(worker);
    }
    const idleIdx = this.idleWorkers.indexOf(worker);
    if (idleIdx !== -1) this.idleWorkers.splice(idleIdx, 1);
    if (!this.closing) this._createWorker();
  }

  /**
   * Public API – parse a file inside a worker.
   * @param {string} source source code
   * @param {string} filePath POSIX repository path
   * @param {Set<string>|string[]} knownPaths set/array of repository paths for import resolution
   * @param {Object} options optional
   * @param {AbortSignal} [options.signal] cancellation signal
   * @returns {Promise<object>} analysis result
   */
  analyseFileInWorker(source, filePath, knownPaths, { signal } = {}) {
    if (this.closing) return Promise.reject(new Error('Worker pool is closing'));
    const knownArray = Array.isArray(knownPaths) ? knownPaths : Array.from(knownPaths);
    return new Promise((resolve, reject) => {
      const task = { source, filePath, knownPaths: knownArray, resolve, reject, signal };
      if (signal && signal.aborted) {
        return reject(new Error('Operation aborted'));
      }
      const onAbort = () => {
        if (task.worker) {
          this._terminateWorker(task.worker, new Error('Operation aborted'));
        } else {
          const idx = this.taskQueue.indexOf(task);
          if (idx !== -1) this.taskQueue.splice(idx, 1);
          reject(new Error('Operation aborted'));
        }
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      task.cleanup = () => {
        if (signal) signal.removeEventListener('abort', onAbort);
      };
      if (this.idleWorkers.length > 0) {
        this._runTaskOnWorker(task, this.idleWorkers.shift());
      } else {
        this.taskQueue.push(task);
      }
    });
  }

  _runTaskOnWorker(task, worker) {
    task.worker = worker;
    const timeoutId = setTimeout(() => {
      this._terminateWorker(worker, new Error('Parsing timeout'));
    }, this.timeoutMs);
    task.timeoutId = timeoutId;
    this.busyWorkers.set(worker, task);
    const onMessage = (msg) => {
      clearTimeout(timeoutId);
      worker.removeListener('message', onMessage);
      worker.removeListener('error', onError);
      task.cleanup();
      if (msg.error) {
        task.reject(new Error(msg.error.message));
      } else {
        task.resolve(msg.result);
      }
      this.busyWorkers.delete(worker);
      this._recycleWorker(worker);
    };
    const onError = (err) => {
      clearTimeout(timeoutId);
      worker.removeListener('error', onError);
      worker.removeListener('message', onMessage);
      task.cleanup();
      task.reject(err);
      this.busyWorkers.delete(worker);
      this._recycleWorker(worker);
    };
    worker.once('message', onMessage);
    worker.once('error', onError);
    worker.postMessage({ source: task.source, filePath: task.filePath, knownPaths: task.knownPaths });
  }

  _terminateWorker(worker, rejectReason) {
    const task = this.busyWorkers.get(worker);
    if (task) {
      clearTimeout(task.timeoutId);
      task.cleanup();
      task.reject(rejectReason);
      this.busyWorkers.delete(worker);
    }
    const termPromise = worker.terminate();
    if (termPromise && typeof termPromise.then === 'function') {
      this.activeTerminations.add(termPromise);
      termPromise.finally(() => this.activeTerminations.delete(termPromise));
    }
    if (!this.closing) this._createWorker();
    return termPromise;
  }

  /** Await termination of any workers currently being terminated. */
  async awaitWorkerSettlement() {
    while (this.activeTerminations.size > 0) {
      await Promise.all(Array.from(this.activeTerminations));
    }
  }

  _recycleWorker(worker) {
    if (this.closing) {
      worker.terminate();
      return;
    }
    if (this.taskQueue.length > 0) {
      const nextTask = this.taskQueue.shift();
      this._runTaskOnWorker(nextTask, worker);
    } else {
      this.idleWorkers.push(worker);
    }
  }

  /** Gracefully shut down all workers and reject pending tasks. */
  async close() {
    this.closing = true;
    for (const task of this.taskQueue) {
      task.cleanup();
      task.reject(new Error('Worker pool is shutting down'));
    }
    this.taskQueue = [];
    const idleTerminate = this.idleWorkers.map((w) => w.terminate());
    this.idleWorkers = [];
    const busyTerminate = [];
    for (const [worker, task] of this.busyWorkers.entries()) {
      clearTimeout(task.timeoutId);
      task.cleanup();
      task.reject(new Error('Worker pool is shutting down'));
      busyTerminate.push(worker.terminate());
    }
    this.busyWorkers.clear();
    await Promise.all([...idleTerminate, ...busyTerminate]);
  }
}

// Export a default singleton for application use
const defaultPool = new AnalysisWorkerPool();
module.exports = {
  AnalysisWorkerPool,
  defaultPool,
  /** Convenience wrapper around the default pool. */
  analyseFileInWorker: defaultPool.analyseFileInWorker.bind(defaultPool),
  /** Close the default pool (useful for test teardown). */
  close: defaultPool.close.bind(defaultPool),
  /** Await termination of any workers currently being terminated on default pool. */
  awaitWorkerSettlement: defaultPool.awaitWorkerSettlement.bind(defaultPool),
};