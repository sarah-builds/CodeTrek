// server/workers/analysisParserWorker.js
/**
 * Worker thread that loads the pure analysis service and processes a single file.
 * It receives a message with the shape:
 *   { source: string, filePath: string, knownPaths: string[] }
 * and replies with either:
 *   { result: <analysis result object> }
 * or
 *   { error: { message: string, stack?: string } }
 * The worker never touches the filesystem, MongoDB or any external service.
 */
const { parentPort } = require('worker_threads');
const { analyseFile } = require('../services/analysisService');

if (!parentPort) {
  throw new Error('Worker must be started with a parentPort');
}

parentPort.on('message', async (msg) => {
  try {
    const { source, filePath, knownPaths } = msg;
    const result = analyseFile(source, filePath, new Set(knownPaths));
    parentPort.postMessage({ result });
  } catch (err) {
    parentPort.postMessage({ error: { message: err.message, stack: err.stack } });
  }
});
