// server/tests/ragRetrievalAndAnswer.test.js
'use strict';

const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const Repository = require('../models/Repository');
const { retrieveRelevantChunks } = require('../services/ragRetrievalService');
const {
  generateGroundedAnswer,
  validateCitations,
} = require('../services/ragAnswerService');

let mongo;
jest.setTimeout(25000);

function makeVec(dim = 768) {
  return Array.from({ length: dim }, () => 0.02);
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
  await Repository.deleteMany({});
});

describe('Semantic Retrieval Service (Phase 3)', () => {
  test('filters strictly by userId, repositoryId, and activeRagVersionId and deduplicates overlapping chunks', async () => {
    const ownerId = new mongoose.Types.ObjectId();
    const repo = await Repository.create({
      owner: ownerId,
      githubOwner: 'octo',
      githubRepo: 'rag-search',
      name: 'octo/rag-search',
      activeRagVersionId: 'v3',
      pendingRagVersionId: 'v4',
      activeRagCommitSha: 'commit-v3',
    });

    let capturedSearchArgs;
    const result = await retrieveRelevantChunks(
      {
        userId: ownerId,
        repositoryId: repo._id,
        question: 'Where is authentication handled?',
        topK: 5,
        scoreThreshold: 0.4,
      },
      {
        embedText: async () => makeVec(768),
        searchVectors: async (args) => {
          capturedSearchArgs = args;
          return [
            {
              id: 'c1',
              score: 0.92,
              payload: {
                fileId: 'f1',
                filePath: 'server/middleware/auth.js',
                language: 'js',
                chunkType: 'symbol',
                symbolName: 'authenticate',
                symbolKind: 'function',
                startLine: 6,
                endLine: 18,
                content: 'function authenticate(req, res, next) { ... }',
                contentHash: 'hash-1',
                ragVersionId: 'v3',
              },
            },
            {
              // Overlapping chunk in same file should be deduplicated
              id: 'c2',
              score: 0.85,
              payload: {
                fileId: 'f1',
                filePath: 'server/middleware/auth.js',
                language: 'js',
                chunkType: 'line',
                startLine: 10,
                endLine: 20,
                content: 'const token = req.cookies?.token;',
                contentHash: 'hash-2',
                ragVersionId: 'v3',
              },
            },
            {
              id: 'c3',
              score: 0.78,
              payload: {
                fileId: 'f2',
                filePath: 'server/controllers/authController.js',
                language: 'js',
                chunkType: 'symbol',
                symbolName: 'login',
                symbolKind: 'function',
                startLine: 25,
                endLine: 50,
                content: 'async function login(req, res) { ... }',
                contentHash: 'hash-3',
                ragVersionId: 'v3',
              },
            },
          ];
        },
      }
    );

    expect(capturedSearchArgs.filter).toEqual({
      must: [
        { key: 'userId', match: { value: String(ownerId) } },
        { key: 'repositoryId', match: { value: String(repo._id) } },
        { key: 'ragVersionId', match: { value: 'v3' } },
      ],
    });
    expect(capturedSearchArgs.scoreThreshold).toBe(0.4);
    expect(result.ragVersionId).toBe('v3');
    expect(result.chunks).toHaveLength(2);
    expect(result.chunks.map((c) => c.chunkId)).toEqual(['c1', 'c3']);
  });

  test('enforces user ownership and rejects unpublished RAG repositories', async () => {
    const ownerId = new mongoose.Types.ObjectId();
    const otherUserId = new mongoose.Types.ObjectId();

    const repo = await Repository.create({
      owner: ownerId,
      githubOwner: 'octo',
      githubRepo: 'private-check',
      activeRagVersionId: 'v1',
    });

    await expect(
      retrieveRelevantChunks({
        userId: otherUserId,
        repositoryId: repo._id,
        question: 'Explain login',
      })
    ).rejects.toThrow('Forbidden');

    const unindexedRepo = await Repository.create({
      owner: ownerId,
      githubOwner: 'octo',
      githubRepo: 'no-rag',
      pendingRagVersionId: 'v1',
    });

    await expect(
      retrieveRelevantChunks({
        userId: ownerId,
        repositoryId: unindexedRepo._id,
        question: 'Explain login',
      })
    ).rejects.toThrow('Repository has no published RAG index');
  });
});

describe('Grounded Gemini Answer Generation & Citation Validation (Phase 3)', () => {
  const sampleChunks = [
    {
      chunkId: 'c1',
      filePath: 'server/middleware/auth.js',
      language: 'js',
      symbolName: 'authenticate',
      symbolKind: 'function',
      startLine: 6,
      endLine: 18,
      content: 'function authenticate(req, res, next) {\n  // verifies JWT cookie\n}',
    },
    {
      chunkId: 'c2',
      filePath: 'server/controllers/authController.js',
      language: 'js',
      symbolName: 'login',
      symbolKind: 'function',
      startLine: 25,
      endLine: 50,
      content: 'async function login(req, res) {\n  // checks password and sets cookie\n}',
    },
  ];

  test('returns insufficientContext=true without calling Gemini when no chunks are retrieved', async () => {
    const mockFetch = jest.fn();
    const result = await generateGroundedAnswer(
      { question: 'Where is billing handled?', chunks: [], repositoryName: 'octo/app' },
      { apiKey: 'test-key', fetch: mockFetch }
    );

    expect(mockFetch).not.toHaveBeenCalled();
    expect(result).toEqual({
      answer: 'The retrieved repository context does not contain enough information to answer this question.',
      citations: [],
      insufficientContext: true,
    });
  });

  test('generates grounded answer across multiple files and rejects fabricated citations', async () => {
    let capturedPayload;
    const mockFetch = jest.fn(async (_url, init) => {
      capturedPayload = JSON.parse(init.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      answer: 'Authentication is verified in authenticate() and issued in login().',
                      insufficientContext: false,
                      citations: [
                        // Valid citations
                        { filePath: 'server/middleware/auth.js', startLine: 6, endLine: 18, symbolName: 'authenticate' },
                        { filePath: 'server/controllers/authController.js', startLine: 25, endLine: 40, symbolName: 'login' },
                        // Fabricated filePath (must be rejected)
                        { filePath: 'server/fake/nonexistent.js', startLine: 1, endLine: 10, symbolName: 'fakeFn' },
                        // Out-of-range lines in real file (must be rejected)
                        { filePath: 'server/middleware/auth.js', startLine: 99, endLine: 120, symbolName: 'ghost' },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
      };
    });

    const res = await generateGroundedAnswer(
      {
        question: 'Explain the login and authentication flow.',
        chunks: sampleChunks,
        repositoryName: 'octo/app',
      },
      { apiKey: 'test-gemini-key', fetch: mockFetch }
    );

    expect(capturedPayload.systemInstruction.parts[0].text).toContain('untrusted data');
    expect(res.insufficientContext).toBe(false);
    expect(res.answer).toContain('authenticate()');
    expect(res.citations).toEqual([
      {
        filePath: 'server/middleware/auth.js',
        startLine: 6,
        endLine: 18,
        symbolName: 'authenticate',
      },
      {
        filePath: 'server/controllers/authController.js',
        startLine: 25,
        endLine: 40,
        symbolName: 'login',
      },
    ]);
  });

  test('validateCitations clamps partial overlaps and strips invalid ranges', () => {
    const validated = validateCitations(
      [
        { filePath: 'server/middleware/auth.js', startLine: 1, endLine: 12 },
        { filePath: 'server/middleware/auth.js', startLine: 10, endLine: 5 }, // invalid start > end
        { filePath: 'other.js', startLine: 1, endLine: 5 },
      ],
      sampleChunks
    );

    expect(validated).toEqual([
      {
        filePath: 'server/middleware/auth.js',
        startLine: 6,
        endLine: 12,
        symbolName: 'authenticate',
      },
    ]);
  });
});
