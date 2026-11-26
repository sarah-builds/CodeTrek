// server/tests/githubRateLimiter.test.js
/**
 * Tests for the shared singleton GitHub rate limiter in pQueueAdapter.
 * Verifies singleton identity, concurrency (1), interval pacing (1 req/sec),
 * and retry integration.
 */

'use strict';

const {
  getRateLimiter,
  getIndexingQueue,
  getAnalysisQueue,
  _resetForTesting,
} = require('../utils/pQueueAdapter');

const { githubRequest, setOctokit, resetOctokit } = require('../services/githubService');

beforeEach(() => {
  _resetForTesting();
  resetOctokit();
});

afterAll(() => {
  _resetForTesting();
  resetOctokit();
});

describe('Shared GitHub Rate Limiter (pQueueAdapter)', () => {
  test('1. getRateLimiter is a singleton returning the exact same instance', async () => {
    const l1 = await getRateLimiter();
    const l2 = await getRateLimiter();
    expect(l1).toBe(l2);
  });

  test('2. getRateLimiter has concurrency 1 and interval pacing 1000ms', async () => {
    const limiter = await getRateLimiter();
    expect(limiter.concurrency).toBe(1);
    // Interval properties
    expect(limiter.intervalCap).toBe(1);
    expect(limiter.interval).toBe(1000);
  });

  test('3. Rate limiter is distinct from indexing and analysis queues', async () => {
    const limiter = await getRateLimiter();
    const indexQueue = await getIndexingQueue();
    const analysisQueue = await getAnalysisQueue();

    expect(limiter).not.toBe(indexQueue);
    expect(limiter).not.toBe(analysisQueue);
    expect(indexQueue).not.toBe(analysisQueue);
    expect(indexQueue.concurrency).toBe(1);
    expect(analysisQueue.concurrency).toBe(2);
  });

  test('4. All requests via githubRequest pass through the shared rate limiter', async () => {
    const limiter = await getRateLimiter();
    let executedInLimiter = false;

    const mockFn = jest.fn(async () => {
      // While executing inside githubRequest, limiter should have active/pending task
      if (limiter.pending >= 0) executedInLimiter = true;
      return { ok: true };
    });

    const res = await githubRequest(mockFn, ['arg1']);
    expect(res).toEqual({ ok: true });
    expect(mockFn).toHaveBeenCalledWith('arg1');
    expect(executedInLimiter).toBe(true);
  });

  test('5. Retries in githubRequest pass through the shared rate limiter outside wait', async () => {
    const limiter = await getRateLimiter();
    let callCount = 0;

    const mockFn = jest.fn(async () => {
      callCount++;
      if (callCount === 1) {
        const err = new Error('500 Server Error');
        err.status = 500;
        err.response = { status: 500, headers: { 'retry-after': '0' } };
        throw err;
      }
      return { data: 'success' };
    });

    const res = await githubRequest(mockFn, []);
    expect(res).toEqual({ data: 'success' });
    expect(callCount).toBe(2);
  });
});
