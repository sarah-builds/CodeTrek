// server/tests/ragObservabilityAndRetry.test.js
'use strict';

const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const supertest = require('supertest');

const config = require('../config');
const Repository = require('../models/Repository');
const RagJob = require('../models/RagJob');
const repositoryRouter = require('../routes/repository');
const { errorHandler } = require('../middleware/errorHandler');
const ragJobRunner = require('../jobs/ragJobRunner');
const { embedText } = require('../services/geminiEmbeddingService');
const { close: closeWorkerPool } = require('../services/analysisWorkerPool');

let mongo;
jest.setTimeout(30000);

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/repositories', repositoryRouter);
  app.use(errorHandler);
  return app;
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.disconnect();
  await mongoose.connect(mongo.getUri(), { useNewUrlParser: true, useUnifiedTopology: true });
});

afterAll(async () => {
  await closeWorkerPool();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  await Repository.deleteMany({});
  await RagJob.deleteMany({});
  ragJobRunner._internal.ragPromises.clear();
  ragJobRunner._internal.ragControllers.clear();
  ragJobRunner._internal.enqueuePromises.clear();
  ragJobRunner._internal.repoJobIndex.clear();
});

describe('RAG Status Visibility & Safe Reindex', () => {
  const app = makeApp();
  const ownerId = new mongoose.Types.ObjectId();
  const otherId = new mongoose.Types.ObjectId();
  const ownerCookie = `token=${jwt.sign({ sub: String(ownerId) }, config.jwtSecret, { expiresIn: '1h' })}`;
  const otherCookie = `token=${jwt.sign({ sub: String(otherId) }, config.jwtSecret, { expiresIn: '1h' })}`;

  test('GET /api/repositories/:id exposes RAG status without raw internal ragError', async () => {
    const repo = await Repository.create({
      owner: ownerId,
      githubOwner: 'octo',
      githubRepo: 'rag-status',
      name: 'octo/rag-status',
      defaultBranch: 'main',
      indexingStatus: 'completed',
      analysisStatus: 'failed',
      ragStatus: 'failed',
      ragError: 'Internal stack or secret details must stay hidden',
      ragErrorCode: 'GeminiApiError',
      activeRagVersionId: null,
      pendingRagVersionId: null,
    });

    const res = await supertest(app)
      .get(`/api/repositories/${repo._id}`)
      .set('Cookie', ownerCookie);

    expect(res.status).toBe(200);
    expect(res.body.ragStatus).toBe('failed');
    expect(res.body.ragErrorCode).toBe('GeminiApiError');
    expect(res.body.activeRagVersionId).toBeNull();
    expect(res.body.ragError).toBeUndefined();

    const forbidden = await supertest(app)
      .get(`/api/repositories/${repo._id}`)
      .set('Cookie', otherCookie);
    expect(forbidden.status).toBe(403);
  });

  test('POST /api/repositories/:id/rag/reindex enforces auth, ownership, analysis completion, and duplicate prevention', async () => {
    const repo = await Repository.create({
      owner: ownerId,
      githubOwner: 'octo',
      githubRepo: 'rag-reindex',
      name: 'octo/rag-reindex',
      defaultBranch: 'main',
      indexingStatus: 'completed',
      analysisStatus: 'running',
      activeIndexVersionId: 'idx-1',
    });

    // 401 unauthenticated
    const unauth = await supertest(app).post(`/api/repositories/${repo._id}/rag/reindex`);
    expect(unauth.status).toBe(401);

    // 403 non-owner
    const forbid = await supertest(app)
      .post(`/api/repositories/${repo._id}/rag/reindex`)
      .set('Cookie', otherCookie);
    expect(forbid.status).toBe(403);

    // 409 analysis not yet completed
    const notReady = await supertest(app)
      .post(`/api/repositories/${repo._id}/rag/reindex`)
      .set('Cookie', ownerCookie);
    expect(notReady.status).toBe(409);

    // Mark analysis completed and simulate an active in-process RAG job
    const prevKey = config.geminiApiKey;
    const prevUrl = config.qdrantUrl;
    config.geminiApiKey = 'test-gemini-key';
    config.qdrantUrl = 'https://qdrant.example.com';
    try {
      await Repository.findByIdAndUpdate(repo._id, {
        analysisStatus: 'completed',
        activeAnalysisVersionId: 'ana-1',
        ragStatus: 'running',
        pendingRagVersionId: 'ana-1:idx-1',
      });
      const activeJob = await RagJob.create({
        repositoryId: repo._id,
        userId: ownerId,
        ragVersionId: 'ana-1:idx-1',
        analysisVersionId: 'ana-1',
        indexVersionId: 'idx-1',
        status: 'running',
      });
      ragJobRunner._internal.ragPromises.set(String(activeJob._id), Promise.resolve());

      const dup = await supertest(app)
        .post(`/api/repositories/${repo._id}/rag/reindex`)
        .set('Cookie', ownerCookie);
      expect(dup.status).toBe(200);
      expect(dup.body.alreadyActive).toBe(true);
      expect(String(dup.body.jobId)).toBe(String(activeJob._id));
    } finally {
      config.geminiApiKey = prevKey;
      config.qdrantUrl = prevUrl;
    }
  });

  test('POST /api/repositories/:id/rag/reindex marks skipped when RAG is not configured', async () => {
    const prevKey = config.geminiApiKey;
    config.geminiApiKey = '';
    try {
      const repo = await Repository.create({
        owner: ownerId,
        githubOwner: 'octo',
        githubRepo: 'rag-skipped',
        name: 'octo/rag-skipped',
        defaultBranch: 'main',
        indexingStatus: 'completed',
        analysisStatus: 'completed',
        activeAnalysisVersionId: 'ana-1',
        activeIndexVersionId: 'idx-1',
      });

      const res = await supertest(app)
        .post(`/api/repositories/${repo._id}/rag/reindex`)
        .set('Cookie', ownerCookie);

      expect(res.status).toBe(503);
      expect(res.body.ragStatus).toBe('skipped');

      const updated = await Repository.findById(repo._id);
      expect(updated.ragStatus).toBe('skipped');
      expect(updated.ragErrorCode).toBe('RagNotConfigured');
    } finally {
      config.geminiApiKey = prevKey;
    }
  });

  test('recoverInterruptedRagJobs marks orphaned running jobs failed while preserving activeRagVersionId', async () => {
    const repo = await Repository.create({
      owner: ownerId,
      githubOwner: 'octo',
      githubRepo: 'rag-recover',
      name: 'octo/rag-recover',
      defaultBranch: 'main',
      activeRagVersionId: 'v1',
      pendingRagVersionId: 'v2',
      ragStatus: 'running',
    });

    const staleJob = await RagJob.create({
      repositoryId: repo._id,
      userId: ownerId,
      ragVersionId: 'v2',
      analysisVersionId: 'v2',
      indexVersionId: 'v2',
      status: 'running',
    });

    const recovered = await ragJobRunner.recoverInterruptedRagJobs();
    expect(recovered).toBe(1);

    const updatedJob = await RagJob.findById(staleJob._id);
    expect(updatedJob.status).toBe('failed');
    expect(updatedJob.errorCode).toBe('ProcessInterrupted');

    const updatedRepo = await Repository.findById(repo._id);
    expect(updatedRepo.activeRagVersionId).toBe('v1');
    expect(updatedRepo.pendingRagVersionId).toBeUndefined();
    expect(updatedRepo.ragStatus).toBe('completed');
    expect(updatedRepo.ragErrorCode).toBe('ProcessInterrupted');
  });
});

describe('Gemini Retry Reliability', () => {
  test('uses a fresh AbortController per attempt and retries 429 with Retry-After', async () => {
    const signals = [];
    let attempt = 0;

    const mockFetch = jest.fn(async (_url, init) => {
      attempt += 1;
      signals.push(init.signal);

      if (attempt === 1) {
        // Simulate attempt 1 timing out via AbortError
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        throw err;
      }
      if (attempt === 2) {
        return {
          ok: false,
          status: 429,
          headers: { get: (k) => (k.toLowerCase() === 'retry-after' ? '0' : null) },
          text: async () => 'Rate limit exceeded',
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          embeddings: [{ values: Array.from({ length: 768 }, () => 0.05) }],
        }),
      };
    });

    const vec = await embedText('hello world', {
      apiKey: 'test-key',
      dimensions: 768,
      timeoutMs: 50,
      maxRetries: 3,
      baseDelayMs: 0,
      fetch: mockFetch,
    });

    expect(vec).toHaveLength(768);
    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(signals[0]).not.toBe(signals[1]);
    expect(signals[1]).not.toBe(signals[2]);
  });
});
