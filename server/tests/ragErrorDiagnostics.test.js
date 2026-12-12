// server/tests/ragErrorDiagnostics.test.js
'use strict';

const { embedText } = require('../services/geminiEmbeddingService');
const { ensureCollection, upsertChunks, countVersionPoints } = require('../services/qdrantService');
const { githubRequest, _resetForTesting } = require('../services/githubService');
const { extractSafeErrorDiagnostics, extractSafeHost } = require('../utils/ragErrorDiagnostics');
const { _resetForTesting: resetQueues } = require('../utils/pQueueAdapter');

beforeEach(() => {
  resetQueues();
});

afterAll(() => {
  resetQueues();
});

describe('RAG Structured Error Diagnostics & Network Failure Handling', () => {
  test('extractSafeHost strips paths, query params, and credentials', () => {
    expect(extractSafeHost('https://user:secret@example.qdrant.io:6333/collections?apiKey=123')).toBe(
      'example.qdrant.io'
    );
    expect(extractSafeHost('not-a-url')).toBeNull();
  });

  test('GitHub network fetch failed preserves cause, failureStage=github_fetch, and GithubNetworkError', async () => {
    const socketCause = Object.assign(new Error('getaddrinfo ENOTFOUND api.github.com'), {
      code: 'ENOTFOUND',
    });
    const fetchErr = new TypeError('fetch failed', { cause: socketCause });

    const failingFn = jest.fn(async () => {
      throw fetchErr;
    });

    // githubRequest retries 5 times on !status; override setTimeout to 0ms for fast unit test
    const origSetTimeout = global.setTimeout;
    global.setTimeout = (fn) => origSetTimeout(fn, 0);
    try {
      await expect(githubRequest(failingFn, [])).rejects.toMatchObject({
        name: 'TypeError',
        message: 'fetch failed',
        code: 'GithubNetworkError',
        failureStage: 'github_fetch',
        serviceHost: 'api.github.com',
        retryAttempt: 5,
      });
    } finally {
      global.setTimeout = origSetTimeout;
    }

    const diag = extractSafeErrorDiagnostics(fetchErr);
    expect(diag.causeName).toBe('Error');
    expect(diag.causeCode).toBe('ENOTFOUND');
    expect(diag.causeMessage).toContain('ENOTFOUND');
  });

  test('Gemini network fetch failed preserves cause, failureStage=gemini_embedding, and GeminiNetworkError', async () => {
    const socketCause = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
    const mockFetch = jest.fn(async () => {
      throw new TypeError('fetch failed', { cause: socketCause });
    });

    let caught;
    try {
      await embedText('const x = 1;', {
        apiKey: 'secret-key',
        dimensions: 768,
        maxRetries: 2,
        baseDelayMs: 0,
        fetch: mockFetch,
      });
    } catch (err) {
      caught = err;
    }

    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(caught).toBeDefined();
    expect(caught.code).toBe('GeminiNetworkError');
    expect(caught.failureStage).toBe('gemini_embedding');
    expect(caught.serviceHost).toBe('generativelanguage.googleapis.com');
    expect(caught.retryAttempt).toBe(2);

    const diag = extractSafeErrorDiagnostics(caught);
    expect(diag.causeCode).toBe('ECONNRESET');
    expect(diag.causeMessage).toBe('read ECONNRESET');
  });

  test('Qdrant network fetch failed preserves cause and distinguishes qdrant_upsert vs qdrant_verification', async () => {
    const socketCause = Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' });
    const mockFetch = jest.fn(async () => {
      throw new TypeError('fetch failed', { cause: socketCause });
    });

    let upsertErr;
    try {
      await ensureCollection({
        vectorSize: 768,
        url: 'https://cluster.qdrant.io:6333',
        apiKey: 'qdrant-secret',
        maxRetries: 1,
        baseDelayMs: 0,
        fetch: mockFetch,
      });
    } catch (err) {
      upsertErr = err;
    }

    expect(upsertErr.code).toBe('QdrantNetworkError');
    expect(upsertErr.failureStage).toBe('qdrant_upsert');
    expect(upsertErr.serviceHost).toBe('cluster.qdrant.io');
    expect(upsertErr.retryAttempt).toBe(1);
    expect(extractSafeErrorDiagnostics(upsertErr).causeCode).toBe('ETIMEDOUT');

    let verifyErr;
    try {
      await countVersionPoints(
        { repositoryId: 'repo-1', ragVersionId: 'v1' },
        {
          url: 'https://cluster.qdrant.io:6333',
          apiKey: 'qdrant-secret',
          maxRetries: 1,
          baseDelayMs: 0,
          fetch: mockFetch,
        }
      );
    } catch (err) {
      verifyErr = err;
    }

    expect(verifyErr.code).toBe('QdrantNetworkError');
    expect(verifyErr.failureStage).toBe('qdrant_verification');
    expect(verifyErr.serviceHost).toBe('cluster.qdrant.io');
  });

  test('Qdrant timeout retries with bounded attempts and reports QdrantRequestTimeout', async () => {
    const mockFetch = jest.fn(async () => {
      const err = new Error('The operation was aborted');
      err.name = 'AbortError';
      throw err;
    });

    let caught;
    try {
      await upsertChunks(
        [
          {
            chunk: {
              chunkId: '11111111-1111-5111-8111-111111111111',
              userId: 'u1',
              repositoryId: 'r1',
              indexVersionId: 'v1',
              fileId: 'f1',
              filePath: 'index.js',
              language: 'js',
              chunkType: 'line',
              startLine: 1,
              endLine: 1,
              content: 'const a = 1;',
              contentHash: 'h1',
            },
            vector: Array.from({ length: 768 }, () => 0.01),
          },
        ],
        {
          url: 'https://cluster.qdrant.io:6333',
          apiKey: 'qdrant-secret',
          timeoutMs: 20,
          maxRetries: 1,
          baseDelayMs: 0,
          fetch: mockFetch,
        }
      );
    } catch (err) {
      caught = err;
    }

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(caught.code).toBe('QdrantRequestTimeout');
    expect(caught.failureStage).toBe('qdrant_upsert');
    expect(caught.retryAttempt).toBe(1);
  });
});

describe('Gemini Non-2xx Error Extraction & Retry Behavior', () => {
  test('1. HTTP 429 with quota details extracts all Google quota and retryDelay fields', async () => {
    const mockFetch = jest.fn(async () => ({
      ok: false,
      status: 429,
      headers: { get: (k) => (k.toLowerCase() === 'retry-after' ? '30' : null) },
      text: async () =>
        JSON.stringify({
          error: {
            code: 429,
            message: 'Quota exceeded for quota metric',
            status: 'RESOURCE_EXHAUSTED',
            details: [
              {
                '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
                reason: 'RATE_LIMIT_EXCEEDED',
              },
              {
                '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
                violations: [
                  {
                    quotaMetric: 'generativelanguage.googleapis.com/embed_content_free_tier_requests',
                    quotaId: 'EmbedContentRequestsPerMinutePerProjectPerModel-FreeTier',
                    quotaLimit: '100',
                    quotaDimensions: { location: 'global', model: 'gemini-embedding-001' },
                  },
                ],
              },
              {
                '@type': 'type.googleapis.com/google.rpc.RetryInfo',
                retryDelay: '30s',
              },
            ],
          },
        }),
    }));

    let caught;
    try {
      await embedText('const a = 1;', {
        apiKey: 'secret-key',
        dimensions: 768,
        maxRetries: 1,
        baseDelayMs: 0,
        fetch: mockFetch,
      });
    } catch (err) {
      caught = err;
    }

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(caught.status).toBe(429);
    expect(caught.code).toBe('GeminiApiError');
    expect(caught.responseBody).toBeUndefined();
    expect(caught.googleError).toEqual({
      httpStatus: 429,
      message: 'Quota exceeded for quota metric',
      status: 'RESOURCE_EXHAUSTED',
      reasons: ['RATE_LIMIT_EXCEEDED'],
      quotaMetric: 'generativelanguage.googleapis.com/embed_content_free_tier_requests',
      quotaId: 'EmbedContentRequestsPerMinutePerProjectPerModel-FreeTier',
      quotaLimit: '100',
      quotaDimensions: { location: 'global', model: 'gemini-embedding-001' },
      retryDelay: '30s',
      retryAfter: '30',
    });

    const diag = extractSafeErrorDiagnostics(caught);
    expect(diag.httpStatus).toBe(429);
    expect(diag.googleError.quotaId).toBe('EmbedContentRequestsPerMinutePerProjectPerModel-FreeTier');
  });

  test('2. HTTP 429 with generic RESOURCE_EXHAUSTED response handles missing details gracefully', async () => {
    const mockFetch = jest.fn(async () => ({
      ok: false,
      status: 429,
      headers: { get: () => null },
      text: async () =>
        JSON.stringify({
          error: {
            code: 429,
            message: 'Resource has been exhausted (e.g. check quota).',
            status: 'RESOURCE_EXHAUSTED',
          },
        }),
    }));

    let caught;
    try {
      await embedText('const b = 2;', {
        apiKey: 'secret-key',
        dimensions: 768,
        maxRetries: 1,
        baseDelayMs: 0,
        fetch: mockFetch,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught.status).toBe(429);
    expect(caught.googleError.status).toBe('RESOURCE_EXHAUSTED');
    expect(caught.googleError.message).toBe('Resource has been exhausted (e.g. check quota).');
    expect(caught.googleError.reasons).toEqual([]);
    expect(caught.googleError.quotaId).toBeNull();
  });

  test('3. HTTP 503 response retries and preserves Google status on exhaustion', async () => {
    const mockFetch = jest.fn(async () => ({
      ok: false,
      status: 503,
      headers: { get: () => null },
      text: async () =>
        JSON.stringify({
          error: {
            code: 503,
            message: 'The service is currently unavailable.',
            status: 'UNAVAILABLE',
          },
        }),
    }));

    let caught;
    try {
      await embedText('const c = 3;', {
        apiKey: 'secret-key',
        dimensions: 768,
        maxRetries: 2,
        baseDelayMs: 0,
        fetch: mockFetch,
      });
    } catch (err) {
      caught = err;
    }

    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(caught.status).toBe(503);
    expect(caught.googleError.status).toBe('UNAVAILABLE');
  });

  test('4. HTTP 400 non-retryable error fails immediately without retries', async () => {
    const mockFetch = jest.fn(async () => ({
      ok: false,
      status: 400,
      headers: { get: () => null },
      text: async () =>
        JSON.stringify({
          error: {
            code: 400,
            message: 'API key not valid.',
            status: 'INVALID_ARGUMENT',
            details: [{ reason: 'API_KEY_INVALID' }],
          },
        }),
    }));

    let caught;
    try {
      await embedText('const d = 4;', {
        apiKey: 'bad-key',
        dimensions: 768,
        maxRetries: 3,
        baseDelayMs: 0,
        fetch: mockFetch,
      });
    } catch (err) {
      caught = err;
    }

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(caught.status).toBe(400);
    expect(caught.googleError.status).toBe('INVALID_ARGUMENT');
    expect(caught.googleError.reasons).toEqual(['API_KEY_INVALID']);
  });

  test('5. Retry-After header is respected on 429 before succeeding', async () => {
    let calls = 0;
    const mockFetch = jest.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return {
          ok: false,
          status: 429,
          headers: { get: (k) => (k.toLowerCase() === 'retry-after' ? '0' : null) },
          text: async () =>
            JSON.stringify({
              error: { code: 429, message: 'Slow down', status: 'RESOURCE_EXHAUSTED' },
            }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          embeddings: [{ values: Array.from({ length: 768 }, () => 0.02) }],
        }),
      };
    });

    const vec = await embedText('const e = 5;', {
      apiKey: 'secret-key',
      dimensions: 768,
      maxRetries: 2,
      baseDelayMs: 10,
      maxRetryDelayMs: 100,
      fetch: mockFetch,
    });

    expect(calls).toBe(2);
    expect(vec).toHaveLength(768);
  });
});
