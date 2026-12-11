// server/services/githubService.js
// Lazy-load Octokit (ESM) to avoid import errors in Jest
let octokitInstance = null;
let injectedOctokit = null;

async function getOctokit() {
  if (injectedOctokit) {
    return injectedOctokit;
  }
  let OctokitClass;
  try {
    OctokitClass = require('@octokit/rest').Octokit;
  } catch (err) {
    const mod = await import('@octokit/rest');
    OctokitClass = mod.default || mod.Octokit;
  }

  if (process.env.NODE_ENV === 'test') {
    return new OctokitClass({
      auth: process.env.GITHUB_TOKEN || undefined,
      request: { timeout: 10000 },
    });
  }

  if (!octokitInstance) {
    octokitInstance = new OctokitClass({
      auth: process.env.GITHUB_TOKEN || undefined,
      request: { timeout: 10000 },
    });
  }
  return octokitInstance;
}

function setOctokit(instance) {
  injectedOctokit = instance;
  octokitInstance = instance;
}

function resetOctokit() {
  injectedOctokit = null;
  octokitInstance = null;
}

const config = require('../config');
const logger = require('../utils/logger');
const { getRateLimiter } = require('../utils/pQueueAdapter');
const { annotateExternalError } = require('../utils/ragErrorDiagnostics');

// Repository limits (as approved)
const MAX_TREE_ENTRIES = 5000;
const MAX_REPO_FILES = 1000; // supported source files (JS/JSX/TS/TSX)
const MAX_FILE_SIZE_KB = 500; // per file
const MAX_REPO_SOURCE_MB = 50 * 1024; // total eligible source content in KB

// Helper regex for GitHub URL validation
const GITHUB_URL_REGEX = /^(?:https?:\/\/github\.com\/|git@github\.com:)([^/]+)\/([^/.]+)(?:\.git)?$/i;

function parseGitHubUrl(url) {
  const match = url.match(GITHUB_URL_REGEX);
  if (!match) {
    const err = new Error('Invalid GitHub URL');
    err.code = 'InvalidGitHubUrl';
    err.status = 400;
    throw err;
  }
  const [, owner, repo] = match;
  return { owner, repo };
}

/**
 * Generic request wrapper that handles GitHub rate limiting and retries.
 * Every request and every retry passes through the shared rate limiter.
 * Retries wait OUTSIDE the rate limiter slot to prevent deadlocks and slot exhaustion.
 */
async function githubRequest(fn, args = [], attempt = 1) {
  const MAX_RETRIES = 5;
  const limiter = await getRateLimiter();

  let result;
  let error;
  let succeeded = false;

  try {
    // 1. Schedule one HTTP request through the shared limiter.
    // 2. Receive its result or error.
    // 3. Release the limiter slot (upon promise completion, limiter slot is released).
    result = await limiter.add(() => fn(...args));
    succeeded = true;
  } catch (err) {
    error = err;
  }

  if (succeeded) {
    return result;
  }

  // 4. Evaluate whether the error is retryable OUTSIDE the limiter.
  const status = error.status ?? error.response?.status;
  const headers = error.response?.headers ?? {};
  const remaining = headers['x-ratelimit-remaining'];
  const reset = headers['x-ratelimit-reset'];
  const retryAfter = headers['retry-after'];

  // Auth failure: 401
  if (status === 401) {
    const authErr = new Error('GitHub authentication failed');
    authErr.code = 'GitHubAuthError';
    authErr.status = 401;
    throw authErr;
  }

  // Rate limit detection:
  // Primary rate limit: 403 with x-ratelimit-remaining === '0'
  // Secondary rate limit: 403 or 429 with retry-after or message
  const isPrimaryRateLimit = status === 403 && remaining === '0';
  const isSecondaryRateLimit = status === 429 || (status === 403 && (Boolean(retryAfter) || (error.message && error.message.toLowerCase().includes('rate limit'))));
  const isRateLimit = isPrimaryRateLimit || isSecondaryRateLimit;

  // 403 Forbidden without rate limit indication
  if (status === 403 && !isRateLimit) {
    const permErr = new Error('Repository access denied');
    permErr.code = 'GitHubForbidden';
    permErr.status = 403;
    throw permErr;
  }

  // Rate limit handling
  if (isRateLimit) {
    if (attempt >= MAX_RETRIES) {
      const rateErr = new Error('GitHub rate limit exceeded');
      rateErr.code = 'RateLimitExceeded';
      rateErr.status = status;
      rateErr.retryAfter = retryAfter || (reset ? (parseInt(reset, 10) * 1000 - Date.now()) : undefined);
      throw rateErr;
    }

    let waitMs;
    if (retryAfter) {
      waitMs = parseInt(retryAfter, 10) * 1000;
    } else if (reset) {
      waitMs = Math.max(0, parseInt(reset, 10) * 1000 - Date.now());
    } else if (isSecondaryRateLimit) {
      waitMs = process.env.NODE_ENV === 'test' ? 10 : 60000;
    } else {
      waitMs = Math.min(30000, 1000 * Math.pow(2, attempt - 1));
    }

    logger.warn(`GitHub rate limited, retrying in ${waitMs}ms (attempt ${attempt})`);
    const MAX_RATE_LIMIT_WAIT_MS = 15000;
    if (process.env.NODE_ENV !== 'test' && waitMs > MAX_RATE_LIMIT_WAIT_MS) {
      const rateErr = new Error('GitHub rate limit exceeded; retry window too long');
      rateErr.code = 'RateLimitExceeded';
      rateErr.status = 429;
      rateErr.retryAfter = Math.ceil(waitMs / 1000);
      throw rateErr;
    }
    // 5. Wait outside the limiter if necessary.
    if (waitMs > 0) {
      await new Promise(res => setTimeout(res, waitMs));
    }
    // 6. Schedule next attempt through the same limiter.
    return githubRequest(fn, args, attempt + 1);
  }

  // 404 Not Found
  if (status === 404) {
    const notFound = new Error('Not found');
    notFound.code = 'BlobNotFound';
    notFound.status = 404;
    throw notFound;
  }

  // 5xx Server Error or network error (retryable)
  const isRetryable = !status || status >= 500;
  if (isRetryable && attempt < MAX_RETRIES) {
    const waitMs = retryAfter
      ? parseInt(retryAfter, 10) * 1000
      : Math.min(30000, 1000 * Math.pow(2, attempt - 1));
    logger.warn(`GitHub request failed, retrying in ${waitMs}ms (attempt ${attempt}): ${error.message}`);
    if (waitMs > 0) {
      await new Promise(res => setTimeout(res, waitMs));
    }
    return githubRequest(fn, args, attempt + 1);
  }

  // Non-retryable or retries exhausted
  throw annotateExternalError(error, {
    failureStage: 'github_fetch',
    serviceHost: 'api.github.com',
    retryAttempt: attempt,
    defaultCode: !status ? 'GithubNetworkError' : undefined,
  });
}

async function verifyRepoExists(owner, repo) {
  try {
    const octokit = await getOctokit();
    await githubRequest(octokit.repos.get, [{ owner, repo }]);
  } catch (err) {
    if (err.status === 404 || err.code === 'BlobNotFound') {
      const notFound = new Error('Repository not found');
      notFound.code = 'RepoNotFound';
      notFound.status = 404;
      throw notFound;
    }
    if (err.status === 403 || err.code === 'RepoAccessDenied' || err.code === 'GitHubForbidden') {
      const deny = new Error('Repository access denied');
      deny.code = 'RepoAccessDenied';
      deny.status = 403;
      throw deny;
    }
    throw err;
  }
}

async function fetchRepoMetadata(owner, repo) {
  const octokit = await getOctokit();
  const { data } = await githubRequest(octokit.repos.get, [{ owner, repo }]);
  return {
    name: data.name,
    description: data.description,
    defaultBranch: data.default_branch,
    visibility: data.private ? 'private' : 'public',
    htmlUrl: data.html_url,
  };
}

async function fetchLatestCommitSha(owner, repo, branch) {
  const octokit = await getOctokit();
  const { data } = await githubRequest(octokit.repos.getCommit, [{ owner, repo, ref: branch }]);
  return data.sha;
}

async function fetchTreeShaFromCommit(owner, repo, commitSha) {
  const octokit = await getOctokit();
  const { data } = await githubRequest(octokit.git.getCommit, [{ owner, repo, commit_sha: commitSha }]);
  return data.tree.sha;
}

/**
 * Retrieve the repository tree, handling truncation.
 * First attempts a recursive fetch. If GitHub reports truncation,
 * attempts a non‑recursive fallback (not fully implemented in Milestone 2).
 * If a complete tree cannot be obtained safely, throws an error with code 'TreeTooLarge'.
 */
async function fetchRepoTreeWithFallback(owner, repo, treeSha) {
  const octokit = await getOctokit();
  // Attempt recursive fetch first
  const { data } = await githubRequest(octokit.git.getTree, [{ owner, repo, tree_sha: treeSha, recursive: '1' }]);
  if (!data.truncated) {
    return data.tree;
  }
  // Truncated – fetch top‑level entries (non‑recursive)
  const topRes = await githubRequest(octokit.git.getTree, [{ owner, repo, tree_sha: treeSha }]);
  const combined = [...topRes.data.tree];
  // For each sub‑tree entry, fetch its contents (non‑recursive)
  for (const entry of topRes.data.tree) {
    if (entry.type === 'tree') {
      const subRes = await githubRequest(octokit.git.getTree, [{ owner, repo, tree_sha: entry.sha }]);
      combined.push(...subRes.data.tree);
    }
  }
  // Enforce overall entry limit
  if (combined.length > MAX_TREE_ENTRIES) {
    const err = new Error('Repository tree too large after fallback');
    err.code = 'TreeTooLarge';
    throw err;
  }
  return combined;
}

/**
 * Determine whether a tree entry should be indexed based on limits.
 * Returns an object { eligible: boolean, reason?: string }.
 */
function evaluateEntryLimits(entry, state) {
  if (entry.type !== 'blob') {
    return { eligible: true };
  }
  const sizeKb = entry.size ? Math.ceil(entry.size / 1024) : MAX_FILE_SIZE_KB + 1;
  if (state.totalEntries >= MAX_TREE_ENTRIES) {
    return { eligible: false, reason: 'MAX_TREE_ENTRIES_EXCEEDED' };
  }
  const isSource = /\.(js|jsx|ts|tsx)$/i.test(entry.path);
  if (isSource) {
    if (state.sourceFileCount >= MAX_REPO_FILES) {
      return { eligible: false, reason: 'MAX_REPO_FILES_EXCEEDED' };
    }
    if (sizeKb > MAX_FILE_SIZE_KB) {
      return { eligible: false, reason: 'FILE_TOO_LARGE' };
    }
    if (state.totalSourceSizeKb + sizeKb > MAX_REPO_SOURCE_MB) {
      return { eligible: false, reason: 'MAX_REPO_SOURCE_MB_EXCEEDED' };
    }
    return { eligible: true };
  }
  return { eligible: true };
}

module.exports = {
  parseGitHubUrl,
  verifyRepoExists,
  fetchRepoMetadata,
  fetchLatestCommitSha,
  fetchTreeShaFromCommit,
  fetchRepoTreeWithFallback,
  evaluateEntryLimits,
  githubRequest,
  getOctokit,
  setOctokit,
  resetOctokit,
  // expose constants for tests
  MAX_TREE_ENTRIES,
  MAX_REPO_FILES,
  MAX_FILE_SIZE_KB,
  MAX_REPO_SOURCE_MB,
};
