// server/tests/ragQueueExecution.test.js
'use strict';

const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const Repository = require('../models/Repository');
const RagJob = require('../models/RagJob');
const EmbeddingCache = require('../models/EmbeddingCache');
const ragJobRunner = require('../jobs/ragJobRunner');
const { getRagQueue, _resetForTesting: resetQueues } = require('../utils/pQueueAdapter');

let mongo;
jest.setTimeout(30000);

function makeVec(dim = 768) {
  return Array.from({ length: dim }, () => 0.01);
}

function makeChunk(repoId, ownerId, versionId) {
  return {
    chunkId: '11111111-1111-5111-8111-111111111111',
    userId: String(ownerId),
    repositoryId: String(repoId),
    indexVersionId: versionId,
    fileId: 'f1',
    filePath: 'index.js',
    language: 'js',
    chunkType: 'line',
    startLine: 1,
    endLine: 1,
    content: 'const x = 1;',
    contentHash: 'h1',
  };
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
  resetQueues();
  await Repository.deleteMany({});
  await RagJob.deleteMany({});
  await EmbeddingCache.deleteMany({});
  ragJobRunner._internal.ragPromises.clear();
  ragJobRunner._internal.ragControllers.clear();
  ragJobRunner._internal.enqueuePromises.clear();
  ragJobRunner._internal.repoJobIndex.clear();
});

describe('RAG Queue Execution & Restart Recovery', () => {
  test('1, 4, 6. Persisted queued job starts, transitions queued -> running -> completed, and releases queue slots', async () => {
    const ownerId = new mongoose.Types.ObjectId();
    const repo = await Repository.create({
      owner: ownerId,
      githubOwner: 'octo',
      githubRepo: 'queue-ok',
      name: 'octo/queue-ok',
    });

    let sawRunning = false;
    const jobId = await ragJobRunner.createAndEnqueueRagJob(
      { repositoryId: repo._id, analysisVersionId: 'v1', indexVersionId: 'v1' },
      {
        force: true,
        ensureCollection: async () => ({ created: false }),
        chunkRepositoryActiveVersion: async () => {
          const j = await RagJob.findOne({ repositoryId: repo._id, ragVersionId: 'v1' });
          const r = await Repository.findById(repo._id);
          sawRunning = j?.status === 'running' && r?.ragStatus === 'running';
          return { totalFilesProcessed: 1, chunks: [makeChunk(repo._id, ownerId, 'v1')] };
        },
        embedTexts: async () => [makeVec(768)],
        upsertChunks: async () => ({ upsertedCount: 1, batches: 1 }),
        countVersionPoints: async () => 1,
      }
    );

    expect(sawRunning).toBe(true);
    const finalJob = await RagJob.findById(jobId);
    expect(finalJob.status).toBe('completed');

    const queue = await getRagQueue();
    expect(queue.size).toBe(0);
    expect(queue.pending).toBe(0);
    expect(ragJobRunner._internal.ragPromises.size).toBe(0);
    expect(ragJobRunner._internal.enqueuePromises.size).toBe(0);
  });

  test('2. Queued job persisted before a simulated restart is recovered and executed', async () => {
    const ownerId = new mongoose.Types.ObjectId();
    const repo = await Repository.create({
      owner: ownerId,
      githubOwner: 'octo',
      githubRepo: 'queued-recover',
      name: 'octo/queued-recover',
      ragStatus: 'queued',
      pendingRagVersionId: 'v1',
    });

    const job = await RagJob.create({
      repositoryId: repo._id,
      userId: ownerId,
      ragVersionId: 'v1',
      analysisVersionId: 'v1',
      indexVersionId: 'v1',
      status: 'queued',
    });

    const recovered = await ragJobRunner.recoverInterruptedRagJobs({
      force: true,
      ensureCollection: async () => ({ created: false }),
      chunkRepositoryActiveVersion: async () => ({
        totalFilesProcessed: 1,
        chunks: [makeChunk(repo._id, ownerId, 'v1')],
      }),
      embedTexts: async () => [makeVec(768)],
      upsertChunks: async () => ({ upsertedCount: 1, batches: 1 }),
      countVersionPoints: async () => 1,
    });

    expect(recovered).toBe(1);

    // Wait for re-enqueued background job to finish
    for (let i = 0; i < 30; i++) {
      const check = await RagJob.findById(job._id);
      if (check.status === 'completed') break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const doneJob = await RagJob.findById(job._id);
    const doneRepo = await Repository.findById(repo._id);
    expect(doneJob.status).toBe('completed');
    expect(doneRepo.activeRagVersionId).toBe('v1');
    expect(doneRepo.ragStatus).toBe('completed');
  });

  test('3. Superseding an older queued job in createAndEnqueueRagJob does not deadlock on enqueuePromises', async () => {
    const ownerId = new mongoose.Types.ObjectId();
    const repo = await Repository.create({
      owner: ownerId,
      githubOwner: 'octo',
      githubRepo: 'no-deadlock',
      name: 'octo/no-deadlock',
      ragStatus: 'queued',
      pendingRagVersionId: 'v1',
    });

    await RagJob.create({
      repositoryId: repo._id,
      userId: ownerId,
      ragVersionId: 'v1',
      analysisVersionId: 'v1',
      indexVersionId: 'v1',
      status: 'queued',
    });

    const newJobId = await ragJobRunner.createAndEnqueueRagJob(
      { repositoryId: repo._id, analysisVersionId: 'v2', indexVersionId: 'v2' },
      {
        force: true,
        ensureCollection: async () => ({ created: false }),
        chunkRepositoryActiveVersion: async () => ({
          totalFilesProcessed: 1,
          chunks: [makeChunk(repo._id, ownerId, 'v2')],
        }),
        embedTexts: async () => [makeVec(768)],
        upsertChunks: async () => ({ upsertedCount: 1, batches: 1 }),
        countVersionPoints: async () => 1,
      }
    );

    const oldJob = await RagJob.findOne({ repositoryId: repo._id, ragVersionId: 'v1' });
    const newJob = await RagJob.findById(newJobId);
    expect(oldJob.status).toBe('cancelled');
    expect(newJob.status).toBe('completed');
  });

  test('5, 6, 7. Failed job records error, releases queue slot, and preserves existing activeRagVersionId', async () => {
    const ownerId = new mongoose.Types.ObjectId();
    const repo = await Repository.create({
      owner: ownerId,
      githubOwner: 'octo',
      githubRepo: 'fail-safe',
      name: 'octo/fail-safe',
      activeRagVersionId: 'v1',
      ragStatus: 'completed',
    });

    const jobId = await ragJobRunner.createAndEnqueueRagJob(
      { repositoryId: repo._id, analysisVersionId: 'v2', indexVersionId: 'v2' },
      {
        force: true,
        ensureCollection: async () => ({ created: false }),
        chunkRepositoryActiveVersion: async () => ({
          totalFilesProcessed: 1,
          chunks: [makeChunk(repo._id, ownerId, 'v2')],
        }),
        embedTexts: async () => {
          const err = new Error('Simulated embedding failure');
          err.code = 'GeminiApiError';
          throw err;
        },
        deleteVersionPoints: async () => ({ deleted: true }),
      }
    );

    const failedJob = await RagJob.findById(jobId);
    const updatedRepo = await Repository.findById(repo._id);
    const queue = await getRagQueue();

    expect(failedJob.status).toBe('failed');
    expect(failedJob.errorCode).toBe('GeminiApiError');
    expect(failedJob.errorMessage).toBe('Simulated embedding failure');
    expect(updatedRepo.activeRagVersionId).toBe('v1');
    expect(updatedRepo.pendingRagVersionId).toBeUndefined();
    expect(queue.size).toBe(0);
    expect(queue.pending).toBe(0);
    expect(ragJobRunner._internal.ragPromises.size).toBe(0);
  });
});
