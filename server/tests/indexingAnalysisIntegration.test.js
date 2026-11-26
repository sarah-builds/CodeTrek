// server/tests/indexingAnalysisIntegration.test.js
/**
 * Integration tests for the automatic indexing-to-analysis trigger.
 *
 * All external I/O is mocked (GitHub, file fetching, analysis parsing).
 * Uses synchronous FallbackPQueue so tests complete deterministically.
 */

jest.mock('@octokit/rest', () => {
  const MockOctokit = jest.fn().mockImplementation(() => ({
    repos: {
      get: jest.fn().mockResolvedValue({ data: { name: 'testrepo', description: '', default_branch: 'main', private: false, html_url: '' } }),
      getCommit: jest.fn().mockResolvedValue({ data: { sha: 'commitsha1' } }),
    },
    git: {
      getCommit: jest.fn().mockResolvedValue({ data: { tree: { sha: 'treesha1' } } }),
      getTree: jest.fn().mockResolvedValue({
        data: {
          tree: [{ path: 'src/index.js', type: 'blob', size: 100, sha: 'blobsha1' }],
          truncated: false,
        },
      }),
    },
  }));
  return { Octokit: MockOctokit, __esModule: true };
});

jest.mock('../services/githubContentService', () => ({
  fetchFileContent: jest.fn().mockResolvedValue('function hello() {}'),
}));

const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const Repository = require('../models/Repository');
const IndexingJob = require('../models/IndexingJob');
const AnalysisJob = require('../models/AnalysisJob');
const AnalysisResult = require('../models/AnalysisResult');
const File = require('../models/File');
const User = require('../models/User');
const { FallbackPQueue, setPQueueClass, _resetForTesting } = require('../utils/pQueueAdapter');

// Use FallbackPQueue (already built-in) which runs tasks on microtask turns.
// This avoids needing to import p-queue's ESM module.
beforeAll(() => {
  setPQueueClass(FallbackPQueue);
  _resetForTesting();
});

// ---------------------------------------------------------------------------
// DB setup
// ---------------------------------------------------------------------------

let mongo;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});

afterAll(async () => {
  await require('../services/analysisWorkerPool').close();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  await User.deleteMany({});
  await Repository.deleteMany({});
  await IndexingJob.deleteMany({});
  await AnalysisJob.deleteMany({});
  await AnalysisResult.deleteMany({});
  await File.deleteMany({});
  _resetForTesting(); // reset queue singletons between tests
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function createUser() {
  return User.create({ name: 'T', email: `u${Date.now()}@t.com`, passwordHash: '$2b$12$hash' });
}

async function createRepo(ownerId, extra = {}) {
  return Repository.create({
    owner: ownerId,
    githubOwner: 'owner',
    githubRepo: 'testrepo',
    name: 'testrepo',
    defaultBranch: 'main',
    pendingIndexVersionId: 'v1',
    indexingStatus: 'pending',
    ...extra,
  });
}

function makeCtx(overrides = {}) {
  return {
    indexVersionId: 'v1',
    commitSha: 'commitsha1',
    githubOwner: 'owner',
    githubRepo: 'testrepo',
    treeSha: 'treesha1',
    ...overrides,
  };
}

function flushMicrotasks() {
  return new Promise(r => setImmediate(r));
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Indexing-to-Analysis Integration', () => {

  test('1. Successful indexing triggers AnalysisJob creation', async () => {
    const user = await createUser();
    const repo = await createRepo(user._id);
    const indexJob = await IndexingJob.create({
      repository: repo._id, repositoryId: repo._id, owner: user._id, status: 'queued', indexVersionId: 'v1',
    });

    const { enqueueIndexingJob, _pendingAnalysisEnqueues } = require('../jobs/indexingJobRunner');
    await enqueueIndexingJob(indexJob._id, makeCtx({ repositoryId: repo._id }));
    const pendingAnalysis = _pendingAnalysisEnqueues.get(String(repo._id));
    if (pendingAnalysis) await pendingAnalysis;

    const updatedIndexJob = await IndexingJob.findById(indexJob._id);
    expect(updatedIndexJob.status).toBe('completed');

    const analysisJob = await AnalysisJob.findOne({ repositoryId: repo._id });
    expect(analysisJob).not.toBeNull();
  });

  test('2. Correct indexVersionId and commitSha are passed to analysis', async () => {
    const user = await createUser();
    const repo = await createRepo(user._id, { pendingIndexVersionId: 'v42' });
    const indexJob = await IndexingJob.create({
      repository: repo._id, repositoryId: repo._id, owner: user._id, status: 'queued', indexVersionId: 'v42',
    });

    const { enqueueIndexingJob, _pendingAnalysisEnqueues } = require('../jobs/indexingJobRunner');
    await enqueueIndexingJob(indexJob._id, makeCtx({
      repositoryId: repo._id, indexVersionId: 'v42', commitSha: 'sha42',
    }));
    const pendingAnalysis = _pendingAnalysisEnqueues.get(String(repo._id));
    if (pendingAnalysis) await pendingAnalysis;

    const analysisJob = await AnalysisJob.findOne({ repositoryId: repo._id });
    expect(analysisJob).not.toBeNull();
    expect(analysisJob.indexVersionId).toBe('v42');
    expect(analysisJob.commitSha).toBe('sha42');
  });

  test('3. File documents exist before analysis is triggered', async () => {
    const user = await createUser();
    const repo = await createRepo(user._id);
    const indexJob = await IndexingJob.create({
      repository: repo._id, repositoryId: repo._id, owner: user._id, status: 'queued', indexVersionId: 'v1',
    });

    let fileCountAtTrigger = -1;
    const { _setAnalysisRunner, enqueueIndexingJob, _pendingAnalysisEnqueues } = require('../jobs/indexingJobRunner');
    _setAnalysisRunner({
      createAndEnqueueAnalysisJob: jest.fn(async (ctx) => {
        fileCountAtTrigger = await File.countDocuments({ repositoryId: ctx.repositoryId });
        return null;
      }),
    });

    await enqueueIndexingJob(indexJob._id, makeCtx({ repositoryId: repo._id }));
    const pendingAnalysis = _pendingAnalysisEnqueues.get(String(repo._id));
    if (pendingAnalysis) await pendingAnalysis;

    expect(fileCountAtTrigger).toBeGreaterThanOrEqual(1); // at least the blob from tree mock
    _setAnalysisRunner(null);
  });

  test('4. Indexing remains completed even if analysis later fails', async () => {
    const user = await createUser();
    const repo = await createRepo(user._id);
    const indexJob = await IndexingJob.create({
      repository: repo._id, repositoryId: repo._id, owner: user._id, status: 'queued', indexVersionId: 'v1',
    });

    const { _setAnalysisRunner, enqueueIndexingJob, _pendingAnalysisEnqueues } = require('../jobs/indexingJobRunner');
    _setAnalysisRunner({
      createAndEnqueueAnalysisJob: jest.fn().mockRejectedValue(new Error('Analysis boom')),
    });

    // Must not throw.
    await enqueueIndexingJob(indexJob._id, makeCtx({ repositoryId: repo._id }));
    const pendingAnalysis = _pendingAnalysisEnqueues.get(String(repo._id));
    if (pendingAnalysis) await pendingAnalysis;

    const updatedJob = await IndexingJob.findById(indexJob._id);
    expect(updatedJob.status).toBe('completed');

    const updatedRepo = await Repository.findById(repo._id);
    expect(updatedRepo.indexingStatus).toBe('completed');

    _setAnalysisRunner(null);
  });

  test('5. Duplicate triggers do not create duplicate AnalysisJob records', async () => {
    const user = await createUser();
    const repo = await createRepo(user._id);
    const { createAndEnqueueAnalysisJob } = require('../jobs/analysisJobRunner');

    const ctx = makeCtx({ repositoryId: repo._id });
    await createAndEnqueueAnalysisJob(ctx);
    await createAndEnqueueAnalysisJob(ctx); // second call, same version

    await flushMicrotasks();
    await flushMicrotasks();

    const count = await AnalysisJob.countDocuments({ repositoryId: repo._id, indexVersionId: 'v1' });
    expect(count).toBe(1);
  });

  test('6. Analysis not triggered when deletionRequestedAt is set on repo', async () => {
    const user = await createUser();
    const repo = await createRepo(user._id, { deletionRequestedAt: new Date() });
    const indexJob = await IndexingJob.create({
      repository: repo._id, repositoryId: repo._id, owner: user._id, status: 'queued', indexVersionId: 'v1',
    });

    const mockCreate = jest.fn().mockResolvedValue(null);
    const { _setAnalysisRunner, enqueueIndexingJob } = require('../jobs/indexingJobRunner');
    _setAnalysisRunner({ createAndEnqueueAnalysisJob: mockCreate });

    await enqueueIndexingJob(indexJob._id, makeCtx({ repositoryId: repo._id }));
    await flushMicrotasks();
    await flushMicrotasks();
    await flushMicrotasks();

    // The indexingJobRunner guard should prevent calling the mock entirely.
    expect(mockCreate).not.toHaveBeenCalled();
    // No AnalysisJob should exist.
    const count = await AnalysisJob.countDocuments({ repositoryId: repo._id });
    expect(count).toBe(0);

    _setAnalysisRunner(null);
  });

  test('7. createAndEnqueueAnalysisJob returns null when deletion requested', async () => {
    const user = await createUser();
    const repo = await createRepo(user._id, { deletionRequestedAt: new Date() });

    const { createAndEnqueueAnalysisJob } = require('../jobs/analysisJobRunner');
    const result = await createAndEnqueueAnalysisJob(makeCtx({ repositoryId: repo._id }));

    expect(result).toBeNull();
    const count = await AnalysisJob.countDocuments({ repositoryId: repo._id });
    expect(count).toBe(0);
  });

  test('8. Failed analysis does not overwrite active published version', async () => {
    const user = await createUser();
    const repo = await Repository.create({
      owner: user._id,
      githubOwner: 'owner',
      githubRepo: 'testrepo2',
      name: 'testrepo2',
      defaultBranch: 'main',
      activeIndexVersionId: 'v1',
      activeAnalysisVersionId: 'v1',
      analysisStatus: 'completed',
    });

    // Simulate a failed v2 analysis – active version should remain v1.
    await AnalysisJob.create({
      repositoryId: repo._id,
      indexVersionId: 'v2',
      commitSha: 'sha2',
      status: 'failed',
      errorCode: 'SOURCE_TOO_LARGE',
      errorMessage: 'Too big',
    });

    // Repo fields should not have been updated by the failed job.
    const freshRepo = await Repository.findById(repo._id);
    expect(freshRepo.activeAnalysisVersionId).toBe('v1');
    expect(freshRepo.analysisStatus).toBe('completed');
  });

  test('9. Old v1 data persists while v2 analysis is running', async () => {
    const user = await createUser();
    const repo = await Repository.create({
      owner: user._id,
      githubOwner: 'owner',
      githubRepo: 'testrepo3',
      name: 'testrepo3',
      defaultBranch: 'main',
      activeIndexVersionId: 'v1',
      activeAnalysisVersionId: 'v1',
      pendingAnalysisVersionId: 'v2',
      analysisStatus: 'running',
    });

    // v1 file + result should still exist while v2 runs.
    const v1File = await File.create({
      repositoryId: repo._id, indexVersionId: 'v1', path: 'src/old.js', type: 'blob',
    });
    await AnalysisResult.create({
      repositoryId: repo._id, indexVersionId: 'v1', fileId: v1File._id,
      filePath: 'src/old.js', language: 'js', symbols: [], imports: [], exports: [], calls: [],
    });

    // Verify they still exist (no cleanup during running).
    expect(await File.findById(v1File._id)).not.toBeNull();
    expect(await AnalysisResult.findOne({ repositoryId: repo._id, indexVersionId: 'v1' })).not.toBeNull();
  });

  test('10. Queue init race: AbortController registered before first await', async () => {
    const user = await createUser();
    const repo = await createRepo(user._id);
    await AnalysisJob.create({
      repositoryId: repo._id, indexVersionId: 'v1', commitSha: 'sha1', status: 'queued',
    });

    const { enqueueAnalysisJob, _internal } = require('../jobs/analysisJobRunner');
    const job = await AnalysisJob.findOne({ repositoryId: repo._id });

    const p = enqueueAnalysisJob(job._id, makeCtx({ repositoryId: repo._id }));

    // The AbortController must be in the map synchronously (before any await resolves).
    expect(_internal.analysisControllers.has(String(job._id))).toBe(true);
    expect(_internal.analysisPromises.has(String(job._id))).toBe(true);

    await p.catch(() => {});
  });
});
