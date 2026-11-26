// server/services/githubContentService.js
// Service to fetch raw file content from GitHub using the Git Blob API.
// Validates SHA, size, UTF-8 integrity, and binary detection.

const { getOctokit, setOctokit, resetOctokit, githubRequest } = require('./githubService');
const logger = require('../utils/logger');

// Constants
const MAX_FILE_SIZE_BYTES = 500 * 1024; // 500 KB

/**
 * Detect binary content.
 * Checks for null byte (0x00) or >30% non-printable control characters (< 0x09).
 * Tab (0x09), LF (0x0a), CR (0x0d) are considered whitespace, not control chars.
 * @param {Buffer} buffer
 * @returns {boolean}
 */
function _isBinary(buffer) {
  if (!buffer || buffer.length === 0) return false;
  if (buffer.includes(0x00)) return true;

  let suspicious = 0;
  for (let i = 0; i < buffer.length; i++) {
    const b = buffer[i];
    // Control chars < 0x09, or (0x0e - 0x1f excluding 0x1b ESC)
    if (b < 0x09 || (b > 0x0d && b < 0x20 && b !== 0x1b)) {
      suspicious++;
    }
  }
  return (suspicious / buffer.length) > 0.30;
}

/**
 * Validate that a Buffer is valid UTF-8 using fatal TextDecoder.
 * @param {Buffer} buffer
 * @returns {boolean}
 */
function isValidUTF8(buffer) {
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    decoder.decode(buffer);
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Fetch file content for a blob identified by its SHA.
 * @param {string} owner GitHub owner/organization.
 * @param {string} repo Repository name.
 * @param {string} blobSha Exact SHA of the blob to retrieve.
 * @param {object} [options] Optional parameters.
 * @returns {Promise<string>} Resolved with the source string.
 * @throws Will throw with custom error codes for validation failures.
 */
async function fetchFileContent(owner, repo, blobSha, options = {}) {
  const octokit = await getOctokit();

  // Call through shared rate limiter and retry handling in githubRequest
  const response = await githubRequest(
    octokit.git.getBlob,
    [{
      owner,
      repo,
      file_sha: blobSha,
      headers: {
        accept: 'application/vnd.github+json',
      },
    }]
  );

  const { sha, size, content, encoding } = response.data;

  // Validate reported size first.
  if (size > MAX_FILE_SIZE_BYTES) {
    const err = new Error('Blob size exceeds maximum allowed (500KB)');
    err.code = 'BlobTooLarge';
    err.status = 413;
    throw err;
  }

  // Validate SHA matches requested (case-insensitive).
  if (sha.toLowerCase() !== blobSha.toLowerCase()) {
    const err = new Error('Returned blob SHA does not match requested SHA');
    err.code = 'BlobShaMismatch';
    err.status = 400;
    throw err;
  }

  // Ensure encoding is base64.
  if (encoding !== 'base64') {
    const err = new Error('Unsupported blob encoding');
    err.code = 'UNSUPPORTED_ENCODING';
    err.status = 500;
    throw err;
  }

  // Strip newlines / whitespace from base64 string
  const cleanContent = (content || '').replace(/[\r\n\s]/g, '');
  const buffer = Buffer.from(cleanContent, 'base64');

  // Binary detection.
  if (_isBinary(buffer)) {
    const err = new Error('Blob appears to be binary');
    err.code = 'BinaryContent';
    err.status = 415;
    throw err;
  }

  // UTF-8 validation.
  if (!isValidUTF8(buffer)) {
    const err = new Error('Blob content is not valid UTF-8');
    err.code = 'InvalidUtf8';
    err.status = 400;
    throw err;
  }

  // Return decoded source string.
  return buffer.toString('utf8');
}

module.exports = {
  fetchFileContent,
  setOctokit,
  resetOctokit,
  _isBinary,
  isValidUTF8,
};
