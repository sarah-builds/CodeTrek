// server/tests/workerFixtures/delayedWorker.js
/**
 * Worker that parses the source using the real analysisService but delays
 * the response by a configurable amount (hard‑coded 200 ms for tests).
 */
const { parentPort } = require('worker_threads');
const { analyseFile } = require('../../services/analysisService');

parentPort.on('message', (msg) => {
  const { source, filePath, knownPaths } = msg;
  const result = analyseFile(source, filePath, new Set(knownPaths));
  setTimeout(() => {
    parentPort.postMessage({ result });
  }, 200);
});
