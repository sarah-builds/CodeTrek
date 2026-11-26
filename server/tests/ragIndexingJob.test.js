// server/tests/ragIndexingJob.test.js
'use strict';

const http = require('http');
const supertest = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { app } = require('../index');

const User = require('../models/User');
const Repository = require('../models/Repository');
const File = require('../models/File');
const AnalysisJob = require('../models/AnalysisJob');
const AnalysisResult = require('../models/AnalysisResult');
const RagJob = require('../models/RagJob');
const config = require('../config');
const analysisJobRunner = require('../jobs/analysisJobRunner');
const {
  createAndEnqueueRagJob,
  cancelRagJobForRepository,
} = require('../jobs/ragJobRunner');
const { close: closeWorkerPool } = require('../services/analysisWorkerPool');
const { _resetForTesting: resetQueues } = require('../utils/pQueueAdapter');

const server = http.createServer(app);
const request = supertest(server);

let mongo;
jest.setTimeout(30000);

function makeVec(dim = 768) {
  return Array.from({ length: dim }, () => 0.01);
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
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(async () => {
  resetQueues();
  analysisJobRunner._setEnqueueRagJob(null);
  await User.deleteMany({});
  await Repository.deleteMany({});
  await File.deleteMany({});
  await AnalysisJob.deleteMany({});
  await AnalysisResult.deleteMany({});
  await RagJob.deleteMany({});
});

describe('Background RAG Indexing Job (Phases 2)', () => {
  test('triggers automatically after analysis publication', async () => {
    const ownerId = new mongoose.Types.ObjectId();
    const repo = await Repository.create({
      owner: ownerId,
      githubOwner: 'octo',
      githubRepo: 'auto-rag',
      name: 'octo/auto-rag',
      activeCommitSha: 'commit-1',
      activeIndexVersionId: 'v1',
      pendingAnalysisVersionId: 'v1',
      analysisStatus: 'queued',
    });

    const job = await AnalysisJob.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      commitSha: 'commit-1',
      status: 'queued',
    });

    const triggered = [];
    analysisJobRunner._setEnqueueRagJob(async (ctx) => {
      triggered.push(ctx);
      return null;
    });

    await analysisJobRunner.enqueueAnalysisJob(job._id, {
      repositoryId: repo._id,
      indexVersionId: 'v1',
      commitSha: 'commit-1',
      githubOwner: 'octo',
      githubRepo: 'auto-rag',
    });

    expect(triggered).toHaveLength(1);
    expect(triggered[0]).toMatchObject({
      repositoryId: repo._id,
      analysisVersionId: 'v1',
      indexVersionId: 'v1',
      commitSha: 'commit-1',
    });
  });

  test('chunks, embeds, upserts, verifies, publishes new RAG version, and cleans up superseded vectors only after publish', async () => {
    const ownerId = new mongoose.Types.ObjectId();
    const repo = await Repository.create({
      owner: ownerId,
      githubOwner: 'octo',
      githubRepo: 'rag-pub',
      name: 'octo/rag-pub',
      activeCommitSha: 'sha-v2',
      activeIndexVersionId: 'idx-v2',
      activeAnalysisVersionId: 'ana-v2',
      activeRagVersionId: 'ana-v1:idx-v1',
      activeRagAnalysisVersionId: 'ana-v1',
      activeRagIndexVersionId: 'idx-v1',
      activeRagCommitSha: 'sha-v1',
      analysisStatus: 'completed',
    });

    // Previous completed RagJob (superseded once v2 publishes)
    await RagJob.create({
      repositoryId: repo._id,
      userId: ownerId,
      ragVersionId: 'ana-v1:idx-v1',
      analysisVersionId: 'ana-v1',
      indexVersionId: 'idx-v1',
      commitSha: 'sha-v1',
      status: 'completed',
    });

    const file = await File.create({
      repositoryId: repo._id,
      indexVersionId: 'idx-v2',
      path: 'src/index.js',
      type: 'blob',
      size: 64,
      blobSha: 'blob-v2',
    });

    await AnalysisResult.create({
      repositoryId: repo._id,
      indexVersionId: 'ana-v2',
      fileId: file._id,
      filePath: 'src/index.js',
      language: 'js',
      symbols: [
        {
          kind: 'function',
          name: 'start',
          startLine: 1,
          endLine: 3,
          startColumn: 0,
          endColumn: 1,
          startOffset: 0,
          endOffset: 30,
        },
      ],
    });

    const events = [];
    const deletedVersions = [];

    const jobId = await createAndEnqueueRagJob(
      {
        repositoryId: repo._id,
        analysisVersionId: 'ana-v2',
        indexVersionId: 'idx-v2',
        commitSha: 'sha-v2',
      },
      {
        force: true,
        ensureCollection: async () => { events.push('ensureCollection'); return { created: false }; },
        chunkOptions: {
          fetchFileContent: async () => 'function start() {\n  return true;\n}',
        },
        embedTexts: async (texts) => {
          events.push(`embed:${texts.length}`);
          return texts.map(() => makeVec(768));
        },
        upsertChunks: async (pairs) => {
          events.push(`upsert:${pairs.length}`);
          expect(pairs[0].chunk.ragVersionId).toBe('ana-v2:idx-v2');
          expect(pairs[0].chunk.analysisVersionId).toBe('ana-v2');
          expect(pairs[0].chunk.indexVersionId).toBe('idx-v2');
          return { upsertedCount: pairs.length, batches: 1 };
        },
        countVersionPoints: async () => {
          events.push('verify');
          return 1;
        },
        deleteVersionPoints: async ({ ragVersionId }) => {
          events.push(`delete:${ragVersionId}`);
          deletedVersions.push(ragVersionId);
        },
      }
    );

    expect(jobId).toBeTruthy();

    const updatedRepo = await Repository.findById(repo._id);
    expect(updatedRepo.ragStatus).toBe('completed');
    expect(updatedRepo.activeRagVersionId).toBe('ana-v2:idx-v2');
    expect(updatedRepo.activeRagAnalysisVersionId).toBe('ana-v2');
    expect(updatedRepo.activeRagIndexVersionId).toBe('idx-v2');
    expect(updatedRepo.activeRagCommitSha).toBe('sha-v2');
    expect(updatedRepo.pendingRagVersionId).toBeUndefined();

    // Verify superseded version was deleted AFTER verify/publish
    expect(deletedVersions).toEqual(['ana-v1:idx-v1']);
    expect(events).toEqual([
      'ensureCollection',
      'embed:1',
      'upsert:1',
      'verify',
      'delete:ana-v1:idx-v1',
    ]);
  });

  test('preserves previous activeRagVersionId and cleans up partial vectors when RAG indexing fails', async () => {
    const ownerId = new mongoose.Types.ObjectId();
    const repo = await Repository.create({
      owner: ownerId,
      githubOwner: 'octo',
      githubRepo: 'rag-fail',
      name: 'octo/rag-fail',
      activeCommitSha: 'sha-v2',
      activeIndexVersionId: 'v2',
      activeAnalysisVersionId: 'v2',
      activeRagVersionId: 'v1',
      activeRagAnalysisVersionId: 'v1',
      activeRagIndexVersionId: 'v1',
      activeRagCommitSha: 'sha-v1',
      ragStatus: 'completed',
    });

    const file = await File.create({
      repositoryId: repo._id,
      indexVersionId: 'v2',
      path: 'src/app.js',
      type: 'blob',
      size: 40,
      blobSha: 'blob-fail',
    });
    await AnalysisResult.create({
      repositoryId: repo._id,
      indexVersionId: 'v2',
      fileId: file._id,
      filePath: 'src/app.js',
      language: 'js',
      symbols: [],
    });

    const cleaned = [];
    await createAndEnqueueRagJob(
      {
        repositoryId: repo._id,
        analysisVersionId: 'v2',
        indexVersionId: 'v2',
        commitSha: 'sha-v2',
      },
      {
        force: true,
        ensureCollection: async () => ({ created: false }),
        chunkOptions: { fetchFileContent: async () => 'const x = 1;' },
        embedTexts: async () => {
          const err = new Error('Gemini quota exceeded');
          err.code = 'GeminiApiError';
          throw err;
        },
        deleteVersionPoints: async ({ ragVersionId }) => {
          cleaned.push(ragVersionId);
        },
      }
    );

    const updatedRepo = await Repository.findById(repo._id);
    expect(updatedRepo.ragStatus).toBe('failed');
    expect(updatedRepo.activeRagVersionId).toBe('v1'); // Previous version preserved!
    expect(updatedRepo.pendingRagVersionId).toBeUndefined();
    expect(cleaned).toEqual(['v2']); // Partial failed version cleaned up
  });

  test('prevents an older RAG job from publishing over a newer pendingRagVersionId', async () => {
    const ownerId = new mongoose.Types.ObjectId();
    const repo = await Repository.create({
      owner: ownerId,
      githubOwner: 'octo',
      githubRepo: 'rag-race',
      name: 'octo/rag-race',
      activeCommitSha: 'sha-1',
      activeIndexVersionId: 'v1',
      activeAnalysisVersionId: 'v1',
      activeRagVersionId: 'v0',
    });

    const file = await File.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      path: 'src/a.js',
      type: 'blob',
      size: 20,
      blobSha: 'blob-1',
    });
    await AnalysisResult.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      fileId: file._id,
      filePath: 'src/a.js',
      language: 'js',
      symbols: [],
    });

    const deletedUnpublished = [];
    await createAndEnqueueRagJob(
      {
        repositoryId: repo._id,
        analysisVersionId: 'v1',
        indexVersionId: 'v1',
        commitSha: 'sha-1',
      },
      {
        force: true,
        ensureCollection: async () => ({ created: false }),
        chunkOptions: { fetchFileContent: async () => 'const a = 1;' },
        embedTexts: async (texts) => texts.map(() => makeVec(768)),
        upsertChunks: async (pairs) => ({ upsertedCount: pairs.length }),
        countVersionPoints: async () => {
          // Simulate a newer version v2 becoming pending before v1 publishes
          await Repository.findByIdAndUpdate(repo._id, { pendingRagVersionId: 'v2' });
          return 1;
        },
        deleteVersionPoints: async ({ ragVersionId }) => {
          deletedUnpublished.push(ragVersionId);
        },
      }
    );

    const updatedRepo = await Repository.findById(repo._id);
    expect(updatedRepo.activeRagVersionId).toBe('v0'); // v1 did NOT publish over v2
    expect(updatedRepo.pendingRagVersionId).toBe('v2');
    expect(deletedUnpublished).toEqual(['v1']);
  });

  test('repository deletion cancels active RAG work, deletes RagJob docs, and removes Qdrant points', async () => {
    const reg = await request
      .post('/api/auth/register')
      .send({ name: 'DelTester', email: 'ragdel@test.com', password: 'Password123' })
      .expect(201);
    const cookie = reg.headers['set-cookie'];
    const user = await User.findOne({ email: 'ragdel@test.com' });

    const repo = await Repository.create({
      owner: user._id,
      githubOwner: 'octo',
      githubRepo: 'del-rag',
      name: 'octo/del-rag',
      activeRagVersionId: 'v1',
      ragStatus: 'completed',
    });

    await RagJob.create({
      repositoryId: repo._id,
      userId: user._id,
      ragVersionId: 'v1',
      analysisVersionId: 'v1',
      indexVersionId: 'v1',
      status: 'completed',
    });

    const prevQdrantUrl = config.qdrantUrl;
    const prevFetch = globalThis.fetch;
    const qdrantDeletes = [];

    config.qdrantUrl = 'http://localhost:6333';
    globalThis.fetch = jest.fn(async (url, init) => {
      qdrantDeletes.push({ url, body: JSON.parse(init.body) });
      return { ok: true, status: 200, json: async () => ({ status: 'ok' }) };
    });

    try {
      await request
        .delete(`/api/repositories/${repo._id}`)
        .set('Cookie', cookie)
        .expect(204);
    } finally {
      config.qdrantUrl = prevQdrantUrl;
      globalThis.fetch = prevFetch;
    }

    expect(await Repository.findById(repo._id)).toBeNull();
    expect(await RagJob.find({ repositoryId: repo._id })).toHaveLength(0);
    expect(qdrantDeletes).toHaveLength(1);
    expect(qdrantDeletes[0].body.filter.must).toEqual([
      { key: 'repositoryId', match: { value: String(repo._id) } },
    ]);

    // Ensure cancelRagJobForRepository is idempotent on already-deleted repo
    await cancelRagJobForRepository(repo._id);
  });
});
