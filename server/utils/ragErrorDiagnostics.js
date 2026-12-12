// server/utils/ragErrorDiagnostics.js
'use strict';

/**
 * Extract safe, non-sensitive hostname from a URL string.
 * Never returns query parameters, paths, or embedded credentials.
 */
function extractSafeHost(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    return new URL(rawUrl).hostname || null;
  } catch (_) {
    return null;
  }
}

/**
 * Annotate an external-service error with safe structured diagnostics
 * while preserving the original Error and its `cause`.
 */
function annotateExternalError(err, { failureStage, serviceHost, retryAttempt, defaultCode } = {}) {
  if (!err || typeof err !== 'object') return err;
  if (failureStage && !err.failureStage) {
    err.failureStage = failureStage;
  }
  if (serviceHost && !err.serviceHost) {
    err.serviceHost = serviceHost;
  }
  if (typeof retryAttempt === 'number') {
    err.retryAttempt = retryAttempt;
  }
  if (defaultCode && !err.code) {
    err.code = defaultCode;
  }
  return err;
}

/**
 * Build a safe, secret-free diagnostic object for logging and error reporting.
 */
function extractSafeErrorDiagnostics(err, fallbackStage = null) {
  const cause = err?.cause && typeof err.cause === 'object' ? err.cause : null;
  return {
    failureStage: err?.failureStage || fallbackStage || null,
    httpStatus: typeof err?.status === 'number' ? err.status : null,
    errorName: err?.name || 'Error',
    errorMessage: err?.message || 'Unknown error',
    errorCode: err?.code || null,
    causeName: cause?.name || null,
    causeMessage: cause?.message || null,
    causeCode: cause?.code || null,
    retryAttempt: typeof err?.retryAttempt === 'number' ? err.retryAttempt : null,
    serviceHost: err?.serviceHost || null,
    ...(err?.googleError ? { googleError: err.googleError } : {}),
  };
}

module.exports = {
  extractSafeHost,
  annotateExternalError,
  extractSafeErrorDiagnostics,
};
