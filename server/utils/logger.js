// server/utils/logger.js
const pino = require('pino');

// Simple logger without transport configuration (pino-pretty may not be available in test env)
const logger = pino({
  level: process.env.LOG_LEVEL || 'info'
});

// Export the logger instance directly for callers that do:
//   const logger = require('../utils/logger');
// and also via the named export { logger } for callers that destructure.
module.exports = logger;
module.exports.logger = logger;
