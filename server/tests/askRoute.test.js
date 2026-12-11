// server/tests/askRoute.test.js
'use strict';

const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const request = require('supertest');

jest.mock('../models/Repository', () => ({
  findById: jest.fn(),
}));
jest.mock('../services/ragRetrievalService', () => ({
  retrieveRelevantChunks: jest.fn(),
}));
jest.mock('../services/ragAnswerService', () => ({
  generateGroundedAnswer: jest.fn(),
}));

const config = require('../config');
const Repository = require('../models/Repository');
const ragRetrievalService = require('../services/ragRetrievalService');
const ragAnswerService = require('../services/ragAnswerService');
const askRouter = require('../routes/ask');

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/repositories/:id/ask', askRouter);
  return app;
}

describe('POST /api/repositories/:id/ask', () => {
  const app = makeApp();
  const userId = 'user-123';
  const token = jwt.sign({ sub: userId }, config.jwtSecret, { expiresIn: '1h' });
  const cookie = `token=${token}`;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('returns 401 when unauthenticated', async () => {
    const res = await request(app)
      .post('/api/repositories/repo-1/ask')
      .send({ question: 'How does auth work?' });
    expect(res.status).toBe(401);
  });

  test('returns 400 for empty question or > 500 characters', async () => {
    const emptyRes = await request(app)
      .post('/api/repositories/repo-1/ask')
      .set('Cookie', cookie)
      .send({ question: '   ' });
    expect(emptyRes.status).toBe(400);

    const longRes = await request(app)
      .post('/api/repositories/repo-1/ask')
      .set('Cookie', cookie)
      .send({ question: 'a'.repeat(501) });
    expect(longRes.status).toBe(400);
  });

  test('returns 403 when repository belongs to another user', async () => {
    Repository.findById.mockResolvedValue({
      _id: 'repo-1',
      owner: 'other-user',
      activeRagVersionId: 'rag-v1',
    });

    const res = await request(app)
      .post('/api/repositories/repo-1/ask')
      .set('Cookie', cookie)
      .send({ question: 'What is the entry point?' });
    expect(res.status).toBe(403);
  });

  test('returns 409 when RAG indexing is not yet published', async () => {
    Repository.findById.mockResolvedValue({
      _id: 'repo-1',
      owner: userId,
      activeRagVersionId: null,
    });

    const res = await request(app)
      .post('/api/repositories/repo-1/ask')
      .set('Cookie', cookie)
      .send({ question: 'What is the entry point?' });
    expect(res.status).toBe(409);
  });

  test('returns 200 with grounded answer and citations', async () => {
    Repository.findById.mockResolvedValue({
      _id: 'repo-1',
      owner: userId,
      activeRagVersionId: 'rag-v2',
    });

    ragRetrievalService.retrieveRelevantChunks.mockResolvedValue({
      repositoryId: 'repo-1',
      repositoryName: 'octo/demo',
      ragVersionId: 'rag-v2',
      chunks: [
        {
          chunkId: 'c1',
          filePath: 'server/index.js',
          startLine: 1,
          endLine: 25,
          content: 'const express = require("express");',
        },
      ],
    });

    ragAnswerService.generateGroundedAnswer.mockResolvedValue({
      answer: 'The Express server starts in server/index.js.',
      citations: [
        {
          filePath: 'server/index.js',
          startLine: 1,
          endLine: 25,
          symbolName: null,
        },
      ],
      insufficientContext: false,
    });

    const res = await request(app)
      .post('/api/repositories/repo-1/ask')
      .set('Cookie', cookie)
      .send({ question: 'Where does the server start?' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      answer: 'The Express server starts in server/index.js.',
      citations: [
        {
          filePath: 'server/index.js',
          startLine: 1,
          endLine: 25,
          symbolName: null,
        },
      ],
      insufficientContext: false,
      ragVersionId: 'rag-v2',
    });
    expect(ragRetrievalService.retrieveRelevantChunks).toHaveBeenCalledWith({
      repositoryId: 'repo-1',
      userId,
      question: 'Where does the server start?',
    });
  });
});
