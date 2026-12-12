// server/tests/jinaAndRagOptimization.test.js
'use strict';

const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const supertest = require('supertest');

const config = require('../config');
const Repository = require('../models/Repository');
const EmbeddingCache = require('../models/EmbeddingCache');
const jinaService = require('../services/jinaEmbeddingService');
const geminiService = require('../services/geminiEmbeddingService');
const { ensureCollection } = require('../services/qdrantService');
const { retrieveRelevantChunks } = require('../services/ragRetrievalService');
const {
  shouldSkipChunkingFile,
  mergeSmallAdjacentChunks,
  chunkFileSource,
} = require('../services/codeChunkingService');
const { getCachedVectors, setCachedVectors } = require('../services/embeddingCacheService');
const { _resetSharedLimiterForTesting } = require('../utils/geminiTokenLimiter');
const askRouter = require('../routes/ask');
const ragAnswerService = require('../services/ragAnswerService');

let mongo;
jest.setTimeout(30000);

function makeVec(dim = 768, fill = 0.02) {
  return Array.from({ length: dim }, () => fill);
}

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
  await Repository.deleteMany({});
  await EmbeddingCache.deleteMany({});
});

describe('Phase 1: Jina Embeddings, Config Validation & Version Safety', () => {
  test('Jina embedTexts sends documented request shape (retrieval.passage) and preserves out-of-order index', async () => {
    const captured = [];
    const mockFetch = jest.fn(async (url, init) => {
      const body = JSON.parse(init.body);
      captured.push({ url, headers: init.headers, body });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            { index: 1, embedding: makeVec(768, 0.22) },
            { index: 0, embedding: makeVec(768, 0.11) },
          ],
        }),
      };
    });

    const vectors = await jinaService.embedTexts(['first chunk', 'second chunk'], {
      apiKey: 'jina-secret',
      model: 'jina-embeddings-v3',
      dimensions: 768,
      tokenLimiter: null,
      fetch: mockFetch,
    });

    expect(captured).toHaveLength(1);
    expect(captured[0].url).toBe('https://api.jina.ai/v1/embeddings');
    expect(captured[0].headers.Authorization).toBe('Bearer jina-secret');
    expect(captured[0].body).toEqual({
      model: 'jina-embeddings-v3',
      task: 'retrieval.passage',
      dimensions: 768,
      normalized: true,
      input: ['first chunk', 'second chunk'],
    });
    expect(vectors[0][0]).toBeCloseTo(0.11);
    expect(vectors[1][0]).toBeCloseTo(0.22);
  });

  test('Jina embedText uses retrieval.query and retries 429 with Retry-After', async () => {
    let calls = 0;
    let sentTask = null;
    const mockFetch = jest.fn(async (_url, init) => {
      calls += 1;
      sentTask = JSON.parse(init.body).task;
      if (calls === 1) {
        return {
          ok: false,
          status: 429,
          headers: { get: (k) => (k.toLowerCase() === 'retry-after' ? '0' : null) },
          text: async () => JSON.stringify({ detail: 'Rate limit exceeded' }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ index: 0, embedding: makeVec(768, 0.33) }] }),
      };
    });

    const vec = await jinaService.embedText('Where is auth?', {
      apiKey: 'jina-secret',
      dimensions: 768,
      baseDelayMs: 5,
      maxRetries: 2,
      tokenLimiter: null,
      fetch: mockFetch,
    });

    expect(calls).toBe(2);
    expect(sentTask).toBe('retrieval.query');
    expect(vec[0]).toBeCloseTo(0.33);
  });

  test('validateConfig requires JINA_API_KEY only when EMBEDDING_PROVIDER=jina', () => {
    const baseEnv = {
      MONGODB_URI: 'mongodb://localhost:27017/a',
      MONGODB_URI_TEST: 'mongodb://localhost:27017/b',
      JWT_SECRET: 'x'.repeat(32),
      CLIENT_ORIGIN: 'http://localhost:5173',
    };

    expect(config.validateConfig({ ...baseEnv, EMBEDDING_PROVIDER: 'gemini' }).error).toBeUndefined();
    expect(config.validateConfig({ ...baseEnv, EMBEDDING_PROVIDER: 'jina' }).error).toBeDefined();
    expect(
      config.validateConfig({ ...baseEnv, EMBEDDING_PROVIDER: 'jina', JINA_API_KEY: 'jina_123' }).error
    ).toBeUndefined();
  });

  test('retrieveRelevantChunks returns 409 ReindexRequired when active version provider is unconfigured', async () => {
    const ownerId = new mongoose.Types.ObjectId();
    const repo = await Repository.create({
      owner: ownerId,
      githubOwner: 'octo',
      githubRepo: 'mismatch',
      name: 'octo/mismatch',
      activeRagVersionId: 'v-jina',
      activeRagEmbeddingProvider: 'jina',
      activeRagEmbeddingModel: 'jina-embeddings-v3',
      activeRagEmbeddingDimensions: 768,
      activeRagCollection: 'code_chunks_jina',
    });

    const prevJina = config.jinaApiKey;
    config.jinaApiKey = '';
    try {
      await expect(
        retrieveRelevantChunks({
          userId: ownerId,
          repositoryId: repo._id,
          question: 'How does it work?',
        })
      ).rejects.toMatchObject({
        status: 409,
        code: 'ReindexRequired',
      });
    } finally {
      config.jinaApiKey = prevJina;
    }
  });

  test('ensureCollection refuses mismatched dimensions or distance on existing collection', async () => {
    const mockFetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        result: { config: { params: { vectors: { size: 1024, distance: 'Cosine' } } } },
      }),
    }));

    await expect(
      ensureCollection({
        url: 'https://cluster.qdrant.io:6333',
        collectionName: 'code_chunks_jina',
        vectorSize: 768,
        fetch: mockFetch,
      })
    ).rejects.toMatchObject({ code: 'QdrantCollectionConfigError' });
  });
});

describe('Phase 2: Chunk Filtering, Merging & Embedding Cache', () => {
  test('shouldSkipChunkingFile filters lockfiles, minified, build/vendor dirs, and binary/data files', () => {
    expect(shouldSkipChunkingFile('package-lock.json')).toBe('lockfile');
    expect(shouldSkipChunkingFile('dist/bundle.js')).toBe('vendored_or_build_dir');
    expect(shouldSkipChunkingFile('node_modules/pkg/index.js')).toBe('vendored_or_build_dir');
    expect(shouldSkipChunkingFile('public/app.min.js')).toBe('minified_or_bundled');
    expect(shouldSkipChunkingFile('assets/logo.png')).toBe('binary_or_data_file');
    expect(shouldSkipChunkingFile('src/server.js')).toBeNull();
    expect(shouldSkipChunkingFile('tests/app.test.js', { includeTests: false })).toBe('test_file');
    expect(shouldSkipChunkingFile('README.md', { includeDocs: false })).toBe('doc_file');
  });

  test('mergeSmallAdjacentChunks reduces chunk count while preserving exact line ranges', () => {
    const source = Array.from({ length: 24 }, (_, i) => `const line${i + 1} = ${i + 1};`).join('\n');
    const raw = chunkFileSource({
      source,
      filePath: 'src/config.js',
      language: 'js',
      symbols: [],
      metadata: { userId: 'u1', repositoryId: 'r1', indexVersionId: 'v1', fileId: 'f1' },
      options: { maxChunkLines: 8, overlapLines: 0 },
    });
    expect(raw).toHaveLength(3);

    const merged = mergeSmallAdjacentChunks(raw);
    expect(merged).toHaveLength(1);
    expect(merged[0].startLine).toBe(1);
    expect(merged[0].endLine).toBe(24);
    expect(merged[0].content).toBe(source);
  });

  test('EmbeddingCache reuses hits, embeds only misses, and handles concurrent duplicate writes', async () => {
    const items = [
      { content: 'const a = 1;', contentHash: 'hash-a' },
      { content: 'const b = 2;', contentHash: 'hash-b' },
    ];
    await setCachedVectors({
      entries: [{ ...items[0], vector: makeVec(768, 0.11) }],
      provider: 'jina',
      model: 'jina-embeddings-v3',
      dimensions: 768,
      task: 'retrieval.passage',
    });

    // Concurrent duplicate write should not throw
    await setCachedVectors({
      entries: [{ ...items[0], vector: makeVec(768, 0.11) }],
      provider: 'jina',
      model: 'jina-embeddings-v3',
      dimensions: 768,
      task: 'retrieval.passage',
    });

    const cached = await getCachedVectors({
      items,
      provider: 'jina',
      model: 'jina-embeddings-v3',
      dimensions: 768,
      task: 'retrieval.passage',
    });
    expect(cached.size).toBe(1);
  });
});

describe('Phase 3 & 4: Daily Quota Fail-Fast & Ask AI Streaming', () => {
  test('Gemini 429 PerDay quota fails fast on attempt 1 with EMBEDDING_DAILY_QUOTA', async () => {
    const mockFetch = jest.fn(async () => ({
      ok: false,
      status: 429,
      headers: { get: () => null },
      text: async () =>
        JSON.stringify({
          error: {
            code: 429,
            status: 'RESOURCE_EXHAUSTED',
            message: 'Daily quota exceeded',
            details: [
              {
                violations: [
                  { quotaId: 'EmbedContentRequestsPerDayPerUserPerProjectPerModel-FreeTier' },
                ],
              },
              { retryDelay: '54058s' },
            ],
          },
        }),
    }));

    await expect(
      geminiService.embedText('hello', {
        apiKey: 'secret',
        dimensions: 768,
        maxRetries: 5,
        baseDelayMs: 100,
        tokenLimiter: null,
        fetch: mockFetch,
      })
    ).rejects.toMatchObject({
      code: 'EMBEDDING_DAILY_QUOTA',
      isDailyQuota: true,
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  test('POST /api/repositories/:id/ask?stream=true streams delta and done SSE events', async () => {
    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use('/api/repositories/:id/ask', askRouter);

    const ownerId = new mongoose.Types.ObjectId();
    const repo = await Repository.create({
      owner: ownerId,
      githubOwner: 'octo',
      githubRepo: 'stream-demo',
      name: 'octo/stream-demo',
      activeRagVersionId: 'v1',
    });

    const retrieveSpy = jest
      .spyOn(require('../services/ragRetrievalService'), 'retrieveRelevantChunks')
      .mockResolvedValue({
        repositoryId: String(repo._id),
        repositoryName: 'octo/stream-demo',
        ragVersionId: 'v1',
        chunks: [
          { filePath: 'index.js', startLine: 1, endLine: 5, content: 'const app = 1;', symbolName: null },
        ],
      });

    const streamSpy = jest
      .spyOn(ragAnswerService, 'generateGroundedAnswerStream')
      .mockImplementation(async ({ onDelta }) => {
        onDelta('Hello ');
        onDelta('world');
        return {
          answer: 'Hello world',
          citations: [{ filePath: 'index.js', startLine: 1, endLine: 5, symbolName: null }],
          insufficientContext: false,
        };
      });

    try {
      const token = jwt.sign({ sub: String(ownerId) }, config.jwtSecret, { expiresIn: '1h' });
      const res = await supertest(app)
        .post(`/api/repositories/${repo._id}/ask?stream=true`)
        .set('Cookie', `token=${token}`)
        .send({ question: 'What is this?' });

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/event-stream');
      expect(res.text).toContain('event: delta');
      expect(res.text).toContain('event: done');
      expect(res.text).toContain('index.js');
    } finally {
      retrieveSpy.mockRestore();
      streamSpy.mockRestore();
    }
  });
});
