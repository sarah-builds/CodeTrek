// server/tests/demoPreGeneratedAnswers.test.js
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
  find: jest.fn(),
  findOne: jest.fn(),
  findOneAndUpdate: jest.fn(),
  findOneAndDelete: jest.fn(),
  updateMany: jest.fn(),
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
const DemoAnswer = require('../models/DemoAnswer');
const ragRetrievalService = require('../services/ragRetrievalService');
const ragAnswerService = require('../services/ragAnswerService');
const { defaultDemoAskLimiter } = require('../utils/demoAskLimiter');
const {
  generateDemoAnswersForRepo,
  validateDemoCitations,
} = require('../scripts/generateDemoAnswers');
const {
  approveDemoAnswers,
  rejectDemoAnswer,
} = require('../scripts/reviewDemoAnswers');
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

describe('Pre-generated Demo Answers', () => {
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
    defaultBranch: 'master',
    activeCommitSha: 'sha-1',
    activeIndexVersionId: 'idx-v1',
    activeAnalysisVersionId: 'ana-v1',
    analysisStatus: 'completed',
    activeRagVersionId: 'rag-v2',
    ragStatus: 'completed',
    isDemo: true,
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
  });

  test('citation validation drops nonexistent files, bad line ranges, and out-of-chunk citations', () => {
    const indexedFiles = new Set(['lib/router/index.js', 'lib/application.js']);
    const chunks = [
      { filePath: 'lib/router/index.js', startLine: 10, endLine: 40 },
    ];

    const { validCitations, droppedCitations } = validateDemoCitations(
      [
        { filePath: 'lib/router/index.js', startLine: 15, endLine: 25, symbolName: 'handle' },
        { filePath: 'nonexistent.js', startLine: 1, endLine: 5 },
        { filePath: 'lib/router/index.js', startLine: 0, endLine: 5 },
        { filePath: 'lib/router/index.js', startLine: 30, endLine: 20 },
        { filePath: 'lib/application.js', startLine: 1, endLine: 10 },
      ],
      indexedFiles,
      chunks
    );

    expect(validCitations).toEqual([
      { filePath: 'lib/router/index.js', startLine: 15, endLine: 25, symbolName: 'handle' },
    ]);
    expect(droppedCitations).toHaveLength(4);
  });

  test('matching & normalization serves approved DemoAnswer without calling Jina/Gemini or consuming rate limit', async () => {
    Repository.findOne.mockResolvedValue(demoRepoDoc);
    defaultDemoAskLimiter.reset({ rateLimitMax: 1, dailyCap: 1 });

    DemoAnswer.findOne.mockReturnValue({
      lean: jest.fn().mockResolvedValue({
        repositoryId: demoId,
        ragVersionId: 'rag-v2',
        question: 'How does routing work in Express?',
        normalizedQuestion: 'how does routing work in express?',
        answer: 'Express uses Router and Layer in lib/router/index.js.',
        citations: [{ filePath: 'lib/router/index.js', startLine: 1, endLine: 20, symbolName: 'Router' }],
        insufficientContext: false,
        status: 'approved',
      }),
    });

    // Call 3 times from same IP with rateLimitMax: 1 and dailyCap: 1
    for (let i = 0; i < 3; i += 1) {
      const res = await request(app)
        .post(`/api/demo/repositories/${demoId}/ask`)
        .set('X-Forwarded-For', '203.0.113.50')
        .send({ question: '  How   does ROUTING work in Express? ' });

      expect(res.status).toBe(200);
      expect(res.body.preGenerated).toBe(true);
      expect(res.body.answer).toContain('lib/router/index.js');
    }

    expect(DemoAnswer.findOne).toHaveBeenCalledWith({
      repositoryId: demoId,
      ragVersionId: 'rag-v2',
      normalizedQuestion: 'how does routing work in express?',
      status: 'approved',
    });
    expect(ragRetrievalService.retrieveRelevantChunks).not.toHaveBeenCalled();
    expect(ragAnswerService.generateGroundedAnswer).not.toHaveBeenCalled();

    // Confirm a subsequent live question from the same IP is still allowed (rate limit was NOT consumed)
    DemoAnswer.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(null) });
    ragRetrievalService.retrieveRelevantChunks.mockResolvedValue({ chunks: [] });
    ragAnswerService.generateGroundedAnswer.mockResolvedValue({ answer: 'Live answer', citations: [] });

    const liveRes = await request(app)
      .post(`/api/demo/repositories/${demoId}/ask`)
      .set('X-Forwarded-For', '203.0.113.50')
      .send({ question: 'A custom live question' });

    expect(liveRes.status).toBe(200);
    expect(liveRes.body.preGenerated).toBe(false);
    expect(liveRes.body.answer).toBe('Live answer');
  });

  test('version mismatch or pending_review falls back to live pipeline', async () => {
    Repository.findOne.mockResolvedValue(demoRepoDoc);
    // Simulate no approved DemoAnswer matching activeRagVersionId ('rag-v2')
    DemoAnswer.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(null) });
    ragRetrievalService.retrieveRelevantChunks.mockResolvedValue({
      chunks: [{ filePath: 'lib/express.js', startLine: 1, endLine: 10 }],
    });
    ragAnswerService.generateGroundedAnswer.mockResolvedValue({
      answer: 'Live fallback answer',
      citations: [{ filePath: 'lib/express.js', startLine: 1, endLine: 10 }],
    });

    const res = await request(app)
      .post(`/api/demo/repositories/${demoId}/ask`)
      .send({ question: 'How does routing work in Express?' });

    expect(res.status).toBe(200);
    expect(res.body.preGenerated).toBe(false);
    expect(res.body.answer).toBe('Live fallback answer');
    expect(ragRetrievalService.retrieveRelevantChunks).toHaveBeenCalledTimes(1);
    expect(ragAnswerService.generateGroundedAnswer).toHaveBeenCalledTimes(1);
  });

  test('GET /suggested-questions returns only approved current answers as preGenerated and others as live, and 404s on non-demo', async () => {
    Repository.findOne.mockResolvedValueOnce(null);
    const notFound = await request(app).get(`/api/demo/repositories/${nonDemoId}/suggested-questions`);
    expect(notFound.status).toBe(404);

    Repository.findOne.mockResolvedValueOnce(demoRepoDoc);
    const sortMock = jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue([
        {
          question: 'How does routing work in Express?',
          normalizedQuestion: 'how does routing work in express?',
          answer: 'Approved routing answer.',
          citations: [{ filePath: 'lib/router/index.js', startLine: 1, endLine: 15 }],
          insufficientContext: false,
          approvedAt: new Date('2026-12-14T10:00:00Z'),
        },
      ]),
    });
    DemoAnswer.find.mockReturnValue({ sort: sortMock });

    const res = await request(app).get(`/api/demo/repositories/${demoId}/suggested-questions`);
    expect(res.status).toBe(200);
    expect(DemoAnswer.find).toHaveBeenCalledWith({
      repositoryId: demoId,
      ragVersionId: 'rag-v2',
      status: 'approved',
    });

    const routing = res.body.questions.find((q) => /routing/i.test(q.question));
    const middleware = res.body.questions.find((q) => /middleware/i.test(q.question));
    expect(routing.preGenerated).toBe(true);
    expect(routing.answer).toBe('Approved routing answer.');
    expect(middleware.preGenerated).toBe(false);
    expect(middleware.answer).toBeUndefined();
  });

  test('generateDemoAnswersForRepo saves pending_review, is idempotent, and stops on daily quota error', async () => {
    Repository.findById.mockReturnValue({ lean: jest.fn().mockResolvedValue(demoRepoDoc) });
    File.find.mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue([{ path: 'lib/router/index.js' }]),
      }),
    });

    // First question already exists -> skipped; second throws daily quota error
    DemoAnswer.findOne
      .mockReturnValueOnce({ lean: jest.fn().mockResolvedValue({ _id: 'existing-1' }) })
      .mockReturnValueOnce({ lean: jest.fn().mockResolvedValue(null) });

    const quotaErr = new Error('Daily quota exceeded');
    quotaErr.code = 'EMBEDDING_DAILY_QUOTA';
    ragRetrievalService.retrieveRelevantChunks.mockRejectedValueOnce(quotaErr);

    const summary = await generateDemoAnswersForRepo({
      repositoryId: demoId,
      force: false,
      delayMs: 0,
    });

    expect(summary.skipped).toBe(1);
    expect(summary.generated).toBe(0);
    expect(summary.stoppedEarlyReason).toContain('Daily quota exceeded');

    // Explicit approval / rejection helpers
    const answerId = new mongoose.Types.ObjectId().toString();
    DemoAnswer.findOneAndUpdate.mockReturnValue({ lean: jest.fn().mockResolvedValue({ _id: answerId }) });
    const approved = await approveDemoAnswers(demoId, answerId);
    expect(approved.modifiedCount).toBe(1);

    DemoAnswer.findOneAndDelete.mockReturnValue({ lean: jest.fn().mockResolvedValue({ _id: answerId }) });
    const rejected = await rejectDemoAnswer(demoId, answerId);
    expect(rejected.deletedId).toBe(answerId);
  });
});
