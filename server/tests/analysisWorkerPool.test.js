// server/tests/analysisWorkerPool.test.js
/**
 * Tests for the AnalysisWorkerPool implementation.
 * These use the real analysisService logic but run it inside worker threads.
 */

const path = require('path');
const { AnalyseFile } = require('fs'); // not used, placeholder
const { analyseFile } = require('../services/analysisService');
const { AnalysisWorkerPool, analyseFileInWorker, close: defaultClose } = require('../services/analysisWorkerPool');

/** Helper to create a Set of known paths in POSIX form */
function makeKnownSet(...paths) {
  const set = new Set();
  paths.forEach(p => set.add(p.replace(/\\\\/g, '/')));
  return set;
}

/** Helper to get absolute path to a worker fixture */
function fixturePath(name) {
  return path.resolve(__dirname, 'workerFixtures', name);
}

afterAll(async () => {
  // Ensure the default singleton pool is shut down after the suite
  await defaultClose();
});

describe('AnalysisWorkerPool – basic parsing', () => {
  test('parses simple JavaScript in a worker and matches service contract', async () => {
    const src = `function foo(){return 1;} const bar = (x)=>x*2;`;
    const known = makeKnownSet('src/file.js');
    const result = await analyseFileInWorker(src, 'src/file.js', known);
    const direct = analyseFile(src, 'src/file.js', known);
    expect(result).toEqual(direct);
  });

  test('parses JSX/TSX correctly', async () => {
    const src = `import React from 'react';\nfunction Comp(){ return <div/>; }`;
    const known = makeKnownSet('src/Comp.jsx');
    const result = await analyseFileInWorker(src, 'src/Comp.jsx', known);
    const direct = analyseFile(src, 'src/Comp.jsx', known);
    expect(result).toEqual(direct);
    // Should contain a reactComponent symbol
    const reactSyms = result.symbols.filter(s => s.kind === 'reactComponent');
    expect(reactSyms).toHaveLength(1);
    expect(reactSyms[0].name).toBe('Comp');
  });
});

describe('AnalysisWorkerPool – concurrency limits', () => {
  test('does not exceed maxWorkers (2) and queues extra tasks', async () => {
    const pool = new AnalysisWorkerPool({ maxWorkers: 2, workerScript: fixturePath('delayedWorker.js') });
    const src = 'function a(){}';
    const known = makeKnownSet('a.js');
    const start = Date.now();
    const p1 = pool.analyseFileInWorker(src, 'a.js', known);
    const p2 = pool.analyseFileInWorker(src, 'b.js', known);
    const p3 = pool.analyseFileInWorker(src, 'c.js', known); // should wait
    const results = await Promise.all([p1, p2, p3]);
    const elapsed = Date.now() - start;
    // Each delayed worker takes ~200 ms, so third task should finish after ~400 ms
    expect(elapsed).toBeGreaterThanOrEqual(350);
    await pool.close();
  });
});

describe('AnalysisWorkerPool – timeout handling', () => {
  test('hard timeout aborts a hanging worker', async () => {
    const pool = new AnalysisWorkerPool({ maxWorkers: 1, timeoutMs: 100, workerScript: fixturePath('delayedWorker.js') });
    const src = 'function a(){}';
    const known = makeKnownSet('a.js');
    await expect(pool.analyseFileInWorker(src, 'a.js', known)).rejects.toThrow('Parsing timeout');
    await pool.close();
  });
});

describe('AnalysisWorkerPool – cancellation', () => {
  test('active task cancellation aborts worker', async () => {
    const pool = new AnalysisWorkerPool({ maxWorkers: 1, timeoutMs: 5000, workerScript: fixturePath('delayedWorker.js') });
    const src = 'function a(){}';
    const known = makeKnownSet('a.js');
    const controller = new AbortController();
    const promise = pool.analyseFileInWorker(src, 'a.js', known, { signal: controller.signal });
    // abort after 50 ms
    setTimeout(() => controller.abort(), 50);
    await expect(promise).rejects.toThrow('Operation aborted');
    await pool.close();
  });

  test('queued task cancellation does not start the worker', async () => {
    const pool = new AnalysisWorkerPool({ maxWorkers: 1, timeoutMs: 5000, workerScript: fixturePath('delayedWorker.js') });
    const src = 'function a(){}';
    const known = makeKnownSet('a.js');
    // occupy the sole worker with a long task
    const busy = pool.analyseFileInWorker(src, 'a.js', known);
    // queue another task
    const controller = new AbortController();
    const queued = pool.analyseFileInWorker(src, 'b.js', known, { signal: controller.signal });
    // abort before it starts
    controller.abort();
    await expect(queued).rejects.toThrow('Operation aborted');
    // clean up busy task
    await busy.catch(() => {});
    await pool.close();
  });
});

describe('AnalysisWorkerPool – error and exit handling', () => {
  test('worker that throws an error propagates rejection', async () => {
    const errorWorkerPath = fixturePath('errorWorker.js');
    const pool = new AnalysisWorkerPool({ maxWorkers: 1, workerScript: errorWorkerPath });
    const src = 'function a(){}';
    const known = makeKnownSet('a.js');
    await expect(pool.analyseFileInWorker(src, 'a.js', known)).rejects.toThrow();
    await pool.close();
  });

  test('unexpected worker exit is handled as rejection', async () => {
    const exitWorkerPath = fixturePath('exitWorker.js');
    const pool = new AnalysisWorkerPool({ maxWorkers: 1, workerScript: exitWorkerPath });
    const src = 'function a(){}';
    const known = makeKnownSet('a.js');
    await expect(pool.analyseFileInWorker(src, 'a.js', known)).rejects.toThrow('Worker exited');
    await pool.close();
  });

  test('does not leak error listeners across >10 reused worker tasks', async () => {
    const singlePool = new AnalysisWorkerPool({ maxWorkers: 1, timeoutMs: 3000 });
    try {
      for (let i = 0; i < 15; i++) {
        const res = await singlePool.analyseFileInWorker(
          `function f${i}() { return ${i}; }`,
          `f${i}.js`,
          makeKnownSet(`f${i}.js`)
        );
        expect(res.symbols[0].name).toBe(`f${i}`);
      }
      expect(singlePool.idleWorkers).toHaveLength(1);
      expect(singlePool.idleWorkers[0].listenerCount('error')).toBe(1);
    } finally {
      await singlePool.close();
    }
  });
});
