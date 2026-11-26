// server/tests/workerFixtures/errorWorker.js
/**
 * Worker that immediately throws an error, used to test error propagation.
 */
const { parentPort } = require('worker_threads');

parentPort.on('message', () => {
  throw new Error('Intentional worker error');
});
