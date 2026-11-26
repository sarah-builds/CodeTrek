// server/tests/githubContentService.test.js
/**
 * Unit tests for githubContentService.fetchFileContent and pQueueAdapter singletons.
 *
 * All GitHub network calls are fully mocked; no live requests are made.
 * Rate-limit wait times are overridden to near-zero (via Retry-After: 0) so
 * tests run fast without fake-timer interactions with PQueue internals.
 */

'use strict';

const { fetchFileContent, setOctokit, _isBinary } = require('../services/githubContentService');
const { getRateLimiter, getIndexingQueue, getAnalysisQueue, _resetForTesting } = require('../utils/pQueueAdapter');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Build a valid base64 blob response payload. */
function makeBlob({ sha, content, size, encoding = 'base64' } = {}) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content || '', 'utf8');
  const b64 = buf.toString('base64');
  return {
    sha: sha || 'abc123',
    content: b64,
    size: size !== undefined ? size : buf.length,
    encoding,
  };
}

/** Create a mock Octokit whose git.getBlob resolves with the given blob data. */
function mockOctokitWith(blobData) {
  return {
    git: {
      getBlob: jest.fn().mockResolvedValue({ data: blobData }),
    },
  };
}

/** Build a GitHub-style error. */
function makeGHError(status, headers = {}) {
  const err = new Error(`HTTP ${status}`);
  err.status = status;
  err.response = { status, headers };
  return err;
}

// ---------------------------------------------------------------------------
// Reset state between tests
// ---------------------------------------------------------------------------

beforeEach(() => {
  _resetForTesting();
});

afterEach(() => {
  _resetForTesting();
});

// ===========================================================================
// 1. Valid Git Blob retrieval & Base64 decoding
// ===========================================================================

describe('fetchFileContent – valid blob', () => {
  test('returns decoded UTF-8 source for a valid blob', async () => {
    const src = 'function hello() { return "world"; }';
    const sha = 'deadbeef01234567890123456789012345678901';
    setOctokit(mockOctokitWith(makeBlob({ sha, content: src })));

    const result = await fetchFileContent('owner', 'repo', sha);
    expect(result).toBe(src);
  });

  test('correctly decodes multiline base64 (strips embedded newlines)', async () => {
    const src = 'const x = 1;\nconst y = 2;\n';
    const sha = 'aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111';
    // Simulate GitHub embedding newlines every 60 chars inside base64
    const rawB64 = Buffer.from(src, 'utf8').toString('base64');
    const chunked = rawB64.match(/.{1,60}/g).join('\n');
    const blobData = { sha, content: chunked, size: Buffer.byteLength(src), encoding: 'base64' };
    setOctokit({ git: { getBlob: jest.fn().mockResolvedValue({ data: blobData }) } });

    const result = await fetchFileContent('owner', 'repo', sha);
    expect(result).toBe(src);
  });

  test('passes Accept header to the GitHub API', async () => {
    const sha = 'cafe0000cafe0000cafe0000cafe0000cafe0000';
    const mockGetBlob = jest.fn().mockResolvedValue({ data: makeBlob({ sha, content: 'ok' }) });
    setOctokit({ git: { getBlob: mockGetBlob } });

    await fetchFileContent('owner', 'repo', sha);
    expect(mockGetBlob).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: expect.objectContaining({ accept: 'application/vnd.github+json' }),
      })
    );
  });

  test('fetches using the exact blob SHA (not a branch name or path)', async () => {
    const sha = '1234567890123456789012345678901234567890';
    const mockGetBlob = jest.fn().mockResolvedValue({ data: makeBlob({ sha, content: 'x' }) });
    setOctokit({ git: { getBlob: mockGetBlob } });

    await fetchFileContent('myowner', 'myrepo', sha);
    const call = mockGetBlob.mock.calls[0][0];
    expect(call.file_sha).toBe(sha);
    expect(call).not.toHaveProperty('ref');
    expect(call).not.toHaveProperty('path');
  });
});

// ===========================================================================
// 2. SHA validation
// ===========================================================================

describe('fetchFileContent – SHA mismatch', () => {
  test('throws BlobShaMismatch when returned SHA does not match requested SHA', async () => {
    const requested = 'aaaa0000aaaa0000aaaa0000aaaa0000aaaa0000';
    const returned = 'bbbb1111bbbb1111bbbb1111bbbb1111bbbb1111';
    setOctokit(mockOctokitWith(makeBlob({ sha: returned, content: 'hello' })));

    await expect(fetchFileContent('o', 'r', requested))
      .rejects.toMatchObject({ code: 'BlobShaMismatch' });
  });

  test('SHA comparison is case-insensitive', async () => {
    const sha = 'ABCD1234abcd1234abcd1234abcd1234abcd1234';
    setOctokit(mockOctokitWith(makeBlob({ sha: sha.toLowerCase(), content: 'hi' })));

    // Should NOT throw – upper vs lower case match
    await expect(fetchFileContent('o', 'r', sha)).resolves.toBe('hi');
  });
});

// ===========================================================================
// 3. Missing blob (404)
// ===========================================================================

describe('fetchFileContent – missing blob', () => {
  test('throws BlobNotFound on 404', async () => {
    setOctokit({ git: { getBlob: jest.fn().mockRejectedValue(makeGHError(404)) } });
    await expect(fetchFileContent('o', 'r', 'sha1234567890123456789012345678901234567'))
      .rejects.toMatchObject({ code: 'BlobNotFound' });
  });
});

// ===========================================================================
// 4. Binary content detection
// ===========================================================================

describe('fetchFileContent – binary content', () => {
  test('throws BinaryContent when buffer contains NUL byte', async () => {
    const sha = 'bbb0000bbb0000bbb0000bbb0000bbb0000bbb00';
    const buf = Buffer.from([0x68, 0x65, 0x00, 0x6c, 0x6f]); // "he\0lo"
    setOctokit(mockOctokitWith(makeBlob({ sha, content: buf, size: buf.length })));

    await expect(fetchFileContent('o', 'r', sha))
      .rejects.toMatchObject({ code: 'BinaryContent' });
  });

  test('throws BinaryContent for PNG-like binary data', async () => {
    const sha = 'ccc0000ccc0000ccc0000ccc0000ccc0000ccc00';
    const buf = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ]);
    setOctokit(mockOctokitWith(makeBlob({ sha, content: buf, size: buf.length })));

    await expect(fetchFileContent('o', 'r', sha))
      .rejects.toMatchObject({ code: 'BinaryContent' });
  });
});

// ===========================================================================
// 5. Invalid UTF-8 content
// ===========================================================================

describe('fetchFileContent – invalid UTF-8', () => {
  test('throws InvalidUtf8 for a buffer with invalid UTF-8 sequences', async () => {
    const sha = 'ddd0000ddd0000ddd0000ddd0000ddd0000ddd00';
    // 0xc3 0x28 is an invalid 2-byte UTF-8 sequence
    const buf = Buffer.from([0x68, 0x65, 0x6c, 0x6c, 0x6f, 0xc3, 0x28]);
    setOctokit(mockOctokitWith(makeBlob({ sha, content: buf, size: buf.length })));

    await expect(fetchFileContent('o', 'r', sha))
      .rejects.toMatchObject({ code: 'InvalidUtf8' });
  });
});

// ===========================================================================
// 6. Oversized files
// ===========================================================================

describe('fetchFileContent – oversized files', () => {
  test('throws BlobTooLarge when reported size exceeds 500 KB', async () => {
    const sha = 'eee0000eee0000eee0000eee0000eee0000eee00';
    const content = 'x'.repeat(10);
    const oversizeBytes = 501 * 1024; // size field says 501 KB
    setOctokit(mockOctokitWith(makeBlob({ sha, content, size: oversizeBytes })));

    await expect(fetchFileContent('o', 'r', sha))
      .rejects.toMatchObject({ code: 'BlobTooLarge' });
  });

  test('accepts a file at exactly the 500 KB boundary', async () => {
    const sha = 'fff0000fff0000fff0000fff0000fff0000fff00f';
    const content = 'a'.repeat(10);
    const exactBytes = 500 * 1024; // exactly 500 KB
    setOctokit(mockOctokitWith(makeBlob({ sha, content, size: exactBytes })));

    await expect(fetchFileContent('o', 'r', sha)).resolves.toBeDefined();
  });
});

// ===========================================================================
// 7. Rate-limit header handling (real async, 0-ms delays via Retry-After: 0)
// ===========================================================================

describe('fetchFileContent – rate-limit headers', () => {
  test('retries after 429 and uses Retry-After header', async () => {
    const sha = 'aaa1111aaa1111aaa1111aaa1111aaa1111aaa11';
    const src = 'ok';

    let callCount = 0;
    const mockGetBlob = jest.fn().mockImplementation(() => {
      callCount++;
      if (callCount === 1) {
        // Use Retry-After: 0 so the test does not actually wait
        return Promise.reject(Object.assign(new Error('429'), {
          status: 429,
          response: { status: 429, headers: { 'retry-after': '0' } },
        }));
      }
      return Promise.resolve({ data: makeBlob({ sha, content: src }) });
    });
    setOctokit({ git: { getBlob: mockGetBlob } });

    const result = await fetchFileContent('o', 'r', sha);
    expect(result).toBe(src);
    expect(callCount).toBe(2);
  }, 10000);

  test('retries after 403 rate-limit using X-RateLimit-Reset', async () => {
    const sha = 'bbb2222bbb2222bbb2222bbb2222bbb2222bbb22';
    const src = 'done';
    // Set reset 0 seconds in the future so wait is ~0 ms
    const resetEpoch = Math.floor(Date.now() / 1000);

    let callCount = 0;
    const mockGetBlob = jest.fn().mockImplementation(() => {
      callCount++;
      if (callCount === 1) {
        return Promise.reject(Object.assign(new Error('403'), {
          status: 403,
          response: {
            status: 403,
            headers: {
              'x-ratelimit-remaining': '0',
              'x-ratelimit-reset': String(resetEpoch),
            },
          },
        }));
      }
      return Promise.resolve({ data: makeBlob({ sha, content: src }) });
    });
    setOctokit({ git: { getBlob: mockGetBlob } });

    const result = await fetchFileContent('o', 'r', sha);
    expect(result).toBe(src);
    expect(callCount).toBe(2);
  }, 10000);
});

// ===========================================================================
// 8. Retry behaviour
// ===========================================================================

describe('fetchFileContent – retry behaviour', () => {
  test('retries on 500 errors and succeeds on third attempt', async () => {
    const sha = 'ccc3333ccc3333ccc3333ccc3333ccc3333ccc33';
    const src = 'recovered';

    let callCount = 0;
    const mockGetBlob = jest.fn().mockImplementation(() => {
      callCount++;
      if (callCount < 3) {
        return Promise.reject(Object.assign(new Error('500'), {
          status: 500,
          response: { status: 500, headers: { 'retry-after': '0' } },
        }));
      }
      return Promise.resolve({ data: makeBlob({ sha, content: src }) });
    });
    setOctokit({ git: { getBlob: mockGetBlob } });

    const result = await fetchFileContent('o', 'r', sha);
    expect(result).toBe(src);
    expect(callCount).toBe(3);
  }, 10000);

  test('throws RateLimitExceeded after exhausting all retries on 429', async () => {
    const sha = 'ddd4444ddd4444ddd4444ddd4444ddd4444ddd44';

    const mockGetBlob = jest.fn().mockImplementation(() =>
      Promise.reject(Object.assign(new Error('429'), {
        status: 429,
        response: { status: 429, headers: { 'retry-after': '0' } },
      }))
    );
    setOctokit({ git: { getBlob: mockGetBlob } });

    await expect(fetchFileContent('o', 'r', sha))
      .rejects.toMatchObject({ code: 'RateLimitExceeded' });
    // Should have attempted MAX_RETRIES (5) times
    expect(mockGetBlob.mock.calls.length).toBe(5);
  }, 15000);

  test('does not retry 401 (auth failure – fail fast)', async () => {
    const sha = 'eee5555eee5555eee5555eee5555eee5555eee55';
    const mockGetBlob = jest.fn().mockRejectedValue(
      Object.assign(new Error('401'), { status: 401, response: { status: 401, headers: {} } })
    );
    setOctokit({ git: { getBlob: mockGetBlob } });

    await expect(fetchFileContent('o', 'r', sha))
      .rejects.toMatchObject({ code: 'GitHubAuthError' });
    expect(mockGetBlob).toHaveBeenCalledTimes(1);
  });

  test('does not retry non-rate-limit 403 (forbidden – fail fast)', async () => {
    const sha = 'fff6666fff6666fff6666fff6666fff6666fff66';
    const mockGetBlob = jest.fn().mockRejectedValue(
      Object.assign(new Error('403'), { status: 403, response: { status: 403, headers: {} } })
    );
    setOctokit({ git: { getBlob: mockGetBlob } });

    await expect(fetchFileContent('o', 'r', sha))
      .rejects.toMatchObject({ code: 'GitHubForbidden' });
    expect(mockGetBlob).toHaveBeenCalledTimes(1);
  });
});

// ===========================================================================
// 9. Shared singleton limiter – identity
// ===========================================================================

describe('pQueueAdapter – shared singleton limiter', () => {
  test('getRateLimiter returns the same instance on repeated calls', async () => {
    const a = await getRateLimiter();
    const b = await getRateLimiter();
    expect(a).toBe(b);
  });

  test('getIndexingQueue returns the same instance on repeated calls', async () => {
    const a = await getIndexingQueue();
    const b = await getIndexingQueue();
    expect(a).toBe(b);
  });

  test('getAnalysisQueue returns the same instance on repeated calls', async () => {
    const a = await getAnalysisQueue();
    const b = await getAnalysisQueue();
    expect(a).toBe(b);
  });

  test('indexing and analysis queues are distinct objects', async () => {
    const idx = await getIndexingQueue();
    const ana = await getAnalysisQueue();
    expect(idx).not.toBe(ana);
  });

  test('rateLimiter is distinct from both work queues', async () => {
    const limiter = await getRateLimiter();
    const idx = await getIndexingQueue();
    const ana = await getAnalysisQueue();
    expect(limiter).not.toBe(idx);
    expect(limiter).not.toBe(ana);
  });

  test('indexingQueue has concurrency 1', async () => {
    const q = await getIndexingQueue();
    expect(q.concurrency).toBe(1);
  });

  test('analysisQueue has concurrency 2', async () => {
    const q = await getAnalysisQueue();
    expect(q.concurrency).toBe(2);
  });

  test('rateLimiter has concurrency 1', async () => {
    const q = await getRateLimiter();
    expect(q.concurrency).toBe(1);
  });

  test('_resetForTesting creates fresh instances after reset', async () => {
    const before = await getRateLimiter();
    _resetForTesting();
    const after = await getRateLimiter();
    expect(before).not.toBe(after);
  });
});

// ===========================================================================
// 10. Indexing and analysis share the same limiter
// ===========================================================================

describe('pQueueAdapter – shared limiter identity across callers', () => {
  test('two sequential getRateLimiter calls share one instance', async () => {
    const limiterFromIndexing = await getRateLimiter();
    const limiterFromAnalysis = await getRateLimiter();
    expect(limiterFromIndexing).toBe(limiterFromAnalysis);
  });

  test('fetchFileContent drains the shared limiter after a call', async () => {
    const sha = 'aabbccddaabbccddaabbccddaabbccddaabbccdd';
    setOctokit(mockOctokitWith(makeBlob({ sha, content: 'code' })));

    const limiter = await getRateLimiter();
    await fetchFileContent('o', 'r', sha);

    // Queue must be drained
    expect(limiter.pending + limiter.size).toBe(0);
    // Singleton unchanged
    expect(await getRateLimiter()).toBe(limiter);
  });
});

// ===========================================================================
// 11. Retries go through the limiter (no bypass)
// ===========================================================================

describe('fetchFileContent – retries go through the shared rate limiter', () => {
  test('limiter.add is called once per attempt including retries', async () => {
    const sha = 'fffaaafffaaafffaaafffaaafffaaafffaaafffaa';

    // Grab limiter singleton before setOctokit resets it
    const limiter = await getRateLimiter();
    const originalAdd = limiter.add.bind(limiter);
    let addCallCount = 0;
    limiter.add = (...args) => {
      addCallCount++;
      return originalAdd(...args);
    };

    let callCount = 0;
    const mockGetBlob = jest.fn().mockImplementation(() => {
      callCount++;
      if (callCount < 3) {
        return Promise.reject(Object.assign(new Error('500'), {
          status: 500,
          response: { status: 500, headers: { 'retry-after': '0' } },
        }));
      }
      return Promise.resolve({ data: makeBlob({ sha, content: 'final' }) });
    });
    setOctokit({ git: { getBlob: mockGetBlob } });

    await fetchFileContent('o', 'r', sha);

    // 3 GitHub calls → limiter.add must have been called 3 times
    expect(addCallCount).toBe(3);
    expect(callCount).toBe(3);
  }, 10000);
});

// ===========================================================================
// 12. _isBinary helper (unit tests)
// ===========================================================================

describe('_isBinary helper', () => {
  test('returns false for empty buffer', () => {
    expect(_isBinary(Buffer.alloc(0))).toBe(false);
  });

  test('returns true for buffer containing NUL byte', () => {
    expect(_isBinary(Buffer.from([0x41, 0x00, 0x42]))).toBe(true);
  });

  test('returns false for clean ASCII text', () => {
    expect(_isBinary(Buffer.from('function hello() { return 1; }'))).toBe(false);
  });

  test('returns true when >30% non-printable bytes (control chars < 0x09)', () => {
    // 4 printable + 2 non-printable control chars (< 0x09) → 2/6 ≈ 33 % suspicious
    const buf = Buffer.from([0x41, 0x42, 0x43, 0x44, 0x01, 0x02]);
    expect(_isBinary(buf)).toBe(true);
  });

  test('returns false for text with common whitespace chars (\\t, \\r, \\n)', () => {
    // Tab, CR, LF are >= 0x09 so they are not counted as suspicious
    const buf = Buffer.from('line1\r\nline2\t');
    expect(_isBinary(buf)).toBe(false);
  });
});
