// server/middleware/errorHandler.js
// Centralized error handling middleware
// It captures any error thrown in async route handlers (via express-async-handler)
// and returns a JSON response with appropriate status code.

function errorHandler(err, req, res, next) {
  // If response headers already sent, delegate to default Express handler
  if (res.headersSent) {
    return next(err);
  }

  const status = err.status || err.statusCode || 500;
  const message = err.message || 'Internal Server Error';

  // In production we hide stack traces; in development we include them for debugging.
  const response = { message };
  if (process.env.NODE_ENV !== 'production') {
    response.stack = err.stack;
  }

  res.status(status).json(response);
}

module.exports = { errorHandler };
