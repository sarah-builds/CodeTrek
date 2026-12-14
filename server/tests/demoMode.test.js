// server/tests/demoMode.test.js
'use strict';

const express = require('express');
const cookieParser = require('cookie-parser');
const mongoose = require('mongoose');
const request = require('supertest');

jest.mock('../models/Repository', () => ({
  find: jest.fn(),
  findOne: jest.fn(),
  findById: jest.fn(),
  findByIdAndUpdate: jest.fn(),
}));
jest.mock('../models/File', () => ({
  countDocuments: jest.fn(),
  find: jest.fn(),
  findOne: jest.fn(),
}));
jest.mock('../models/AnalysisResult', () => ({
  countDocuments: jest.fn(),
  aggregate: jest.fn(),
  findOne: jest.fn(),
}));
jest.mock('../models/AnalysisJob', () => ({
  findOne: jest.fn(),
}));
jest.mock('../models/DemoAnswer', () => ({
  findOne: jest.fn(),
  find: jest.fn(),
}));
jest.mock('../services/ragRetrievalService', () => ({
  retrieveRelevantChunks: jest.fn(),
}));
jest.mock('../services/ragAnswerService', () => ({
  generateGroundedAnswer: jest.fn(),
  generateGroundedAnswerStream: jest.fn(),
}));
jest.mock('../services/githubService', () => ({
  fetchFileContent: jest.fn(),
  fetchRepositoryMetadata: jest.fn(),
  fetchRepositoryTree: jest.fn(),
}));
jest.mock('../services/analysisWorkerPool', () => ({
  analysisWorkerPool: {
    runTask: jest.fn(),
    cancelTasksForRepo: jest.fn(),
    shutdown: jest.fn(),
  },
}));

const Repository = require('../models/Repository');
const File = require('../models/File');
const AnalysisResult = require('../models/AnalysisResult');
const DemoAnswer = require('../models/DemoAnswer');
const ragRetrievalService = require('../services/ragRetrievalService');
const ragAnswerService = require('../services/ragAnswerService');
const { defaultDemoAskLimiter } = require('../utils/demoAskLimiter');
const { setDemoRepository } = require('../scripts/setDemoRepository');
const demoRouter = require('../routes/demo');
const { errorHandler } = require('../middleware/errorHandler');

function makeApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/demo', demoRouter);
  app.use(errorHandler);
  return app;
}

describe('Public Read-Only Demo Mode', () => {
  const app = makeApp();
  const demoId = new mongoose.Types.ObjectId().toString();
  const nonDemoId = new mongoose.Types.ObjectId().toString();
  const secretOwnerId = new mongoose.Types.ObjectId().toString();

  const demoRepoDoc = {
    _id: demoId,
    owner: secretOwnerId,
    githubOwner: 'expressjs',
    githubRepo: 'express',
    name: 'express',
    description: 'Fast, unopinionated, minimalist web framework for node.',
    defaultBranch: 'master',
    activeCommitSha: 'abc1234',
    activeIndexVersionId: 'idx-v1',
    activeAnalysisVersionId: 'ana-v1',
    analysisStatus: 'completed',
    activeRagVersionId: 'rag-v1',
    ragStatus: 'completed',
    isDemo: true,
    demoTitle: 'Express.js',
    demoDescription: 'Explore Express routing, middleware, and request/response pipeline.',
    demoSortOrder: 1,
    deletionRequestedAt: null,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    defaultDemoAskLimiter.reset({
      rateLimitMax: 5,
      rateLimitWindowMs: 10 * 60 * 1000,
      dailyCap: 150,
      cacheTtlMs: 24 * 60 * 60 * 1000,
    });

    File.countDocuments.mockResolvedValue(142);
    AnalysisResult.countDocuments.mockResolvedValue(120);
    AnalysisResult.aggregate.mockResolvedValue([{ totalEdges: 188 }]);
    DemoAnswer.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(null) });
    DemoAnswer.find.mockReturnValue({
      sort: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
    });
  });

  describe('setDemoRepository script helper', () => {
    test('refuses to enable demo mode if analysis is not completed', async () => {
      Repository.findById.mockResolvedValue({
        ...demoRepoDoc,
        isDemo: false,
        analysisStatus: 'running',
      });

      await expect(
        setDemoRepository({ repositoryId: demoId, isDemo: true })
      ).rejects.toThrow(/analysisStatus/);
      expect(Repository.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    test('refuses to enable demo mode if activeRagVersionId is missing', async () => {
      Repository.findById.mockResolvedValue({
        ...demoRepoDoc,
        isDemo: false,
        activeRagVersionId: null,
      });

      await expect(
        setDemoRepository({ repositoryId: demoId, isDemo: true })
      ).rejects.toThrow(/activeRagVersionId/);
      expect(Repository.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    test('sets isDemo without modifying activeRagVersionId or indexing fields', async () => {
      Repository.findById.mockResolvedValue({ ...demoRepoDoc, isDemo: false });
      Repository.findByIdAndUpdate.mockResolvedValue({ ...demoRepoDoc, isDemo: true });

      const updated = await setDemoRepository({
        repositoryId: demoId,
        isDemo: true,
        demoTitle: 'Express.js',
      });

      expect(Repository.findByIdAndUpdate).toHaveBeenCalledWith(
        demoId,
        { $set: { isDemo: true, demoTitle: 'Express.js' } },
        { new: true }
      );
      expect(updated.isDemo).toBe(true);
    });
  });

  describe('GET /api/demo/repositories', () => {
    test('lists only demo repositories with safe fields and never leaks owner userId', async () => {
      const sortMock = jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue([demoRepoDoc]),
      });
      Repository.find.mockReturnValue({ sort: sortMock });

      const res = await request(app).get('/api/demo/repositories');

      expect(res.status).toBe(200);
      expect(Repository.find).toHaveBeenCalledWith(
        expect.objectContaining({
          isDemo: true,
          analysisStatus: 'completed',
          deletionRequestedAt: null,
        })
      );
      expect(res.body.repositories).toHaveLength(1);
      const item = res.body.repositories[0];
      expect(item.id).toBe(demoId);
      expect(item.owner).toBe('expressjs');
      expect(item.name).toBe('express');
      expect(item.fileCount).toBe(142);
      expect(item.nodeCount).toBe(120);
      expect(item.edgeCount).toBe(188);
      expect(JSON.stringify(res.body)).not.toContain(secretOwnerId);
    });
  });

  describe('Non-demo 404 enforcement & no mutating endpoints', () => {
    test('returns 404 for non-demo repositories across all demo endpoints', async () => {
      Repository.findOne.mockResolvedValue(null);

      const endpoints = [
        ['get', `/api/demo/repositories/${nonDemoId}`],
        ['get', `/api/demo/repositories/${nonDemoId}/tree`],
        ['get', `/api/demo/repositories/${nonDemoId}/files`],
        ['get', `/api/demo/repositories/${nonDemoId}/files/content?path=index.js`],
        ['get', `/api/demo/repositories/${nonDemoId}/graph`],
        ['get', `/api/demo/repositories/${nonDemoId}/analysis/status`],
        ['get', `/api/demo/repositories/${nonDemoId}/analysis/symbols`],
        ['get', `/api/demo/repositories/${nonDemoId}/analysis/dependencies`],
        ['get', `/api/demo/repositories/${nonDemoId}/analysis/calls`],
        ['post', `/api/demo/repositories/${nonDemoId}/ask`],
      ];

      for (const [method, url] of endpoints) {
        const res = await request(app)[method](url).send({ question: 'hello' });
        expect(res.status).toBe(404);
      }
    });

    test('mutating endpoints do not exist on /api/demo', async () => {
      const delRes = await request(app).delete(`/api/demo/repositories/${demoId}`);
      const reindexRes = await request(app).post(`/api/demo/repositories/${demoId}/rag/reindex`);
      expect(delRes.status).toBe(404);
      expect(reindexRes.status).toBe(404);
    });
  });

  describe('POST /api/demo/repositories/:id/ask rate limit, daily cap, and cache', () => {
    beforeEach(() => {
      Repository.findOne.mockResolvedValue(demoRepoDoc);
      ragRetrievalService.retrieveRelevantChunks.mockResolvedValue({
        chunks: [
          {
            filePath: 'lib/express.js',
            startLine: 1,
            endLine: 25,
            symbolName: 'createApplication',
            score: 0.91,
          },
        ],
      });
      ragAnswerService.generateGroundedAnswer.mockResolvedValue({
        answer: 'The main entry point is `lib/express.js`.',
        citations: [
          {
            filePath: 'lib/express.js',
            startLine: 1,
            endLine: 25,
            symbolName: 'createApplication',
            score: 0.91,
          },
        ],
        model: 'gemini-3.5-flash-lite',
        usage: { totalTokens: 120 },
      });
    });

    test('rejects empty or overly long questions with 400', async () => {
      const emptyRes = await request(app)
        .post(`/api/demo/repositories/${demoId}/ask`)
        .send({ question: '   ' });
      expect(emptyRes.status).toBe(400);

      const longRes = await request(app)
        .post(`/api/demo/repositories/${demoId}/ask`)
        .send({ question: 'a'.repeat(501) });
      expect(longRes.status).toBe(400);
      expect(longRes.body.code).toBe('QUESTION_TOO_LONG');
    });

    test('caches normalized identical questions without calling Gemini/Qdrant again', async () => {
      const first = await request(app)
        .post(`/api/demo/repositories/${demoId}/ask`)
        .set('X-Forwarded-For', '203.0.113.10')
        .send({ question: 'How does routing work?' });

      expect(first.status).toBe(200);
      expect(first.body.cached).toBe(false);
      expect(first.body.answer).toContain('lib/express.js');
      expect(JSON.stringify(first.body)).not.toContain(secretOwnerId);

      const second = await request(app)
        .post(`/api/demo/repositories/${demoId}/ask`)
        .set('X-Forwarded-For', '203.0.113.11')
        .send({ question: '  how   does routing WORK? ' });

      expect(second.status).toBe(200);
      expect(second.body.cached).toBe(true);
      expect(second.body.answer).toBe(first.body.answer);
      expect(ragRetrievalService.retrieveRelevantChunks).toHaveBeenCalledTimes(1);
      expect(ragAnswerService.generateGroundedAnswer).toHaveBeenCalledTimes(1);
    });

    test('enforces per-IP rate limit and returns 429 with Retry-After', async () => {
      defaultDemoAskLimiter.reset({ rateLimitMax: 2, dailyCap: 150 });

      for (let i = 0; i < 2; i += 1) {
        const ok = await request(app)
          .post(`/api/demo/repositories/${demoId}/ask`)
          .set('X-Forwarded-For', '198.51.100.7')
          .send({ question: `Question ${i}` });
        expect(ok.status).toBe(200);
      }

      const blocked = await request(app)
        .post(`/api/demo/repositories/${demoId}/ask`)
        .set('X-Forwarded-For', '198.51.100.7')
        .send({ question: 'Question 3' });

      expect(blocked.status).toBe(429);
      expect(blocked.body.code).toBe('DEMO_RATE_LIMIT');
      expect(blocked.headers['retry-after']).toBeDefined();
    });

    test('enforces global daily cap and returns friendly 429 with resetsAt', async () => {
      defaultDemoAskLimiter.reset({ rateLimitMax: 10, dailyCap: 1 });

      const first = await request(app)
        .post(`/api/demo/repositories/${demoId}/ask`)
        .set('X-Forwarded-For', '198.51.100.1')
        .send({ question: 'Unique question 1' });
      expect(first.status).toBe(200);

      const second = await request(app)
        .post(`/api/demo/repositories/${demoId}/ask`)
        .set('X-Forwarded-For', '198.51.100.2')
        .send({ question: 'Unique question 2' });
      expect(second.status).toBe(429);
      expect(second.body.code).toBe('DEMO_DAILY_CAP');
      expect(second.body.resetsAt).toBeDefined();
      expect(second.body.message).toContain('Sign up');
    });
  });
});
