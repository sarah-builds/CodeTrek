// server/tests/geminiTokenLimiter.test.js
'use strict';

const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const {
  GeminiTokenLimiter,
  _resetSharedLimiterForTesting,
  estimateTokens,
  splitTextToMaxTokens,
} = require('../utils/geminiTokenLimiter');
const {
  embedTexts,
  splitIntoTokenBoundedBatches,
} = require('../services/geminiEmbeddingService');
const Repository = require('../models/Repository');
const RagJob = require('../models/RagJob');
const ragJobRunner = require('../jobs/ragJobRunner');
const { _resetForTesting: resetQueues } = require('../utils/pQueueAdapter');

let mongo;
jest.setTimeout(30000);

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.disconnect();
  await mongoose.connect(mongo.getUri(), { useNewUrlParser: true, useUnifiedTopology: true });
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  _resetSharedLimiterForTesting();
  resetQueues();
  await Repository.deleteMany({});
  await RagJob.deleteMany({});
  ragJobRunner._internal.ragPromises.clear();
  ragJobRunner._internal.ragControllers.clear();
  ragJobRunner._internal.enqueuePromises.clear();
  ragJobRunner._internal.repoJobIndex.clear();
});

function makeVec(dim = 768) {
  return Array.from({ length: dim }, () => 0.01);
}

describe('Token-Aware Gemini Rate Limiting & Quota Safety', () => {
  test('1. Token budget enforcement & 2. Rolling 60-second window', async () => {
    let fakeNow = 1000000;
    const limiter = new GeminiTokenLimiter({
      maxTokensPerWindow: 20000,
      windowMs: 60000,
      nowFn: () => fakeNow,
    });

    await limiter.schedule(12000, async () => 'batch-1');
    expect(limiter.getUsedTokens(fakeNow)).toBe(12000);

    // Advance 30s: still within 60s window
    fakeNow += 30000;
    await limiter.schedule(7000, async () => 'batch-2');
    expect(limiter.getUsedTokens(fakeNow)).toBe(19000);

    // Advance 31s more (total 61s): batch-1 (12,000) expired, only batch-2 (7,000) remains
    fakeNow += 31000;
    expect(limiter.getUsedTokens(fakeNow)).toBe(7000);

    await limiter.schedule(10000, async () => 'batch-3');
    expect(limiter.getUsedTokens(fakeNow)).toBe(17000);
  });

  test('3. Large batch splitting splits oversized inputs without truncation and preserves order', async () => {
    // 9,000 chars -> 3,000 estimated tokens -> split into 2 segments, 0 chars lost
    const hugeText = 'a'.repeat(9000);
    const segments = splitTextToMaxTokens(hugeText, 2048);
    expect(segments.length).toBe(2);
    expect(segments.join('')).toBe(hugeText);
    expect(estimateTokens(segments[0])).toBeLessThanOrEqual(2048);
    expect(estimateTokens(segments[1])).toBeLessThanOrEqual(2048);

    const texts = [
      'x'.repeat(6000), // 2000 tokens
      hugeText,         // 3000 tokens -> 2 segments
      'z'.repeat(3000), // 1000 tokens
    ];
    const batches = splitIntoTokenBoundedBatches(texts, {
      batchSize: 20,
      maxBatchTokens: 4000,
      maxInputTokens: 2048,
    });

    expect(batches.length).toBeGreaterThanOrEqual(2);
    const allSegments = batches.flatMap((b) => b.texts);
    expect(allSegments.join('')).toBe(texts.join(''));

    // Verify embedTexts returns 1 vector per original text in exact order
    const mockFetch = jest.fn(async (_url, init) => {
      const count = JSON.parse(init.body).requests.length;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          embeddings: Array.from({ length: count }, () => ({ values: makeVec(768) })),
        }),
      };
    });

    const vectors = await embedTexts(texts, {
      apiKey: 'test-key',
      tokenLimiter: null,
      fetch: mockFetch,
    });
    expect(vectors).toHaveLength(3);
    expect(vectors[1]).toHaveLength(768);
  });

  test('4. Enforces maximum one concurrent embedding batch in flight', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const limiter = new GeminiTokenLimiter({ maxTokensPerWindow: 20000, windowMs: 60000 });

    const mockFetch = jest.fn(async (_url, init) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 25));
      inFlight -= 1;
      const count = JSON.parse(init.body).requests.length;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          embeddings: Array.from({ length: count }, () => ({ values: makeVec(768) })),
        }),
      };
    });

    await Promise.all([
      embedTexts(['chunk 1', 'chunk 2'], {
        apiKey: 'test-key',
        tokenLimiter: limiter,
        fetch: mockFetch,
      }),
      embedTexts(['chunk 3', 'chunk 4'], {
        apiKey: 'test-key',
        tokenLimiter: limiter,
        fetch: mockFetch,
      }),
    ]);

    expect(maxInFlight).toBe(1);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  test('5. HTTP 429 with Retry-After / retryDelay triggers limiter cooldown and recovers', async () => {
    const limiter = new GeminiTokenLimiter({ maxTokensPerWindow: 20000, windowMs: 60000 });
    const cooldownSpy = jest.spyOn(limiter, 'recordCooldown');

    let calls = 0;
    const mockFetch = jest.fn(async (_url, init) => {
      calls += 1;
      if (calls === 1) {
        return {
          ok: false,
          status: 429,
          headers: { get: (k) => (k.toLowerCase() === 'retry-after' ? '0' : null) },
          text: async () =>
            JSON.stringify({
              error: {
                code: 429,
                status: 'RESOURCE_EXHAUSTED',
                message: 'Free tier TPM quota exceeded',
                details: [
                  {
                    violations: [
                      {
                        quotaMetric: 'generativelanguage.googleapis.com/embed_content_free_tier_tokens',
                        quotaLimit: '30000',
                      },
                    ],
                  },
                  { retryDelay: '0s' },
                ],
              },
            }),
        };
      }
      const count = JSON.parse(init.body).requests.length;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          embeddings: Array.from({ length: count }, () => ({ values: makeVec(768) })),
        }),
      };
    });

    const vectors = await embedTexts(['const a = 1;'], {
      apiKey: 'test-key',
      tokenLimiter: limiter,
      baseDelayMs: 20,
      maxRetries: 3,
      fetch: mockFetch,
    });

    expect(calls).toBe(2);
    expect(vectors).toHaveLength(1);
    expect(cooldownSpy).toHaveBeenCalled();
  });

  test('6. Job remains running in MongoDB during quota wait without premature publication & 8. No duplicate jobs', async () => {
    const ownerId = new mongoose.Types.ObjectId();
    const repo = await Repository.create({
      owner: ownerId,
      githubOwner: 'octo',
      githubRepo: 'quota-wait',
      name: 'octo/quota-wait',
      activeRagVersionId: 'v1',
      ragStatus: 'completed',
    });

    let releaseEmbed;
    const embedGate = new Promise((resolve) => {
      releaseEmbed = resolve;
    });

    let observedRunningDuringWait = false;
    const jobPromise = ragJobRunner.createAndEnqueueRagJob(
      {
        repositoryId: repo._id,
        analysisVersionId: 'v2',
        indexVersionId: 'v2',
        commitSha: 'sha-v2',
      },
      {
        force: true,
        ensureCollection: async () => ({ created: false }),
        chunkRepositoryActiveVersion: async () => ({
          totalFilesProcessed: 1,
          chunks: [
            {
              chunkId: '11111111-1111-5111-8111-111111111111',
              userId: String(ownerId),
              repositoryId: String(repo._id),
              indexVersionId: 'v2',
              fileId: 'f1',
              filePath: 'index.js',
              language: 'js',
              chunkType: 'line',
              startLine: 1,
              endLine: 1,
              content: 'const x = 1;',
              contentHash: 'h1',
            },
          ],
        }),
        embedTexts: async () => {
          const midJob = await RagJob.findOne({ repositoryId: repo._id, ragVersionId: 'v2' });
          const midRepo = await Repository.findById(repo._id);
          observedRunningDuringWait =
            midJob?.status === 'running' &&
            midRepo?.ragStatus === 'running' &&
            midRepo?.activeRagVersionId === 'v1';
          await embedGate;
          return [makeVec(768)];
        },
        upsertChunks: async () => ({ upsertedCount: 1, batches: 1 }),
        countVersionPoints: async () => 1,
        deleteVersionPoints: async () => ({ deleted: true }),
      }
    );

    // Wait a tick for embedTexts to be reached
    await new Promise((r) => setTimeout(r, 80));

    // Attempt duplicate enqueue for same version while running -> returns same jobId
    const dupJobId = await ragJobRunner.createAndEnqueueRagJob(
      {
        repositoryId: repo._id,
        analysisVersionId: 'v2',
        indexVersionId: 'v2',
      },
      { force: true }
    );

    releaseEmbed();
    const jobId = await jobPromise;

    expect(observedRunningDuringWait).toBe(true);
    expect(String(dupJobId)).toBe(String(jobId));

    const allJobs = await RagJob.find({ repositoryId: repo._id });
    expect(allJobs).toHaveLength(1);

    const finalRepo = await Repository.findById(repo._id);
    expect(finalRepo.activeRagVersionId).toBe('v2');
    expect(finalRepo.ragStatus).toBe('completed');
  });

  test('7. Recovery after simulated server restart marks orphaned job failed without losing activeRagVersionId', async () => {
    const ownerId = new mongoose.Types.ObjectId();
    const repo = await Repository.create({
      owner: ownerId,
      githubOwner: 'octo',
      githubRepo: 'restart-safe',
      name: 'octo/restart-safe',
      activeRagVersionId: 'v1',
      pendingRagVersionId: 'v2',
      ragStatus: 'running',
    });

    await RagJob.create({
      repositoryId: repo._id,
      userId: ownerId,
      ragVersionId: 'v2',
      analysisVersionId: 'v2',
      indexVersionId: 'v2',
      status: 'running',
    });

    const recovered = await ragJobRunner.recoverInterruptedRagJobs();
    expect(recovered).toBe(1);

    const updatedRepo = await Repository.findById(repo._id);
    expect(updatedRepo.activeRagVersionId).toBe('v1');
    expect(updatedRepo.pendingRagVersionId).toBeUndefined();
    expect(updatedRepo.ragStatus).toBe('completed');
    expect(updatedRepo.ragErrorCode).toBe('ProcessInterrupted');
  });
});
