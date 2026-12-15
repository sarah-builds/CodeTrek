// server/tests/analysisJobRunner.test.js
/**
 * Unit and lifecycle tests for AnalysisJobRunner (Phase 5).
 * Tests concurrency, sequential file processing, 50MB source preflight,
 * blob SHA fetching, parser invocation, result upserts, progress tracking,
 * cancellation, version preservation and cleanup safety.
 */

'use strict';

jest.mock('../services/githubContentService', () => ({
  fetchFileContent: jest.fn(),
}));

const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { fetchFileContent } = require('../services/githubContentService');
const Repository = require('../models/Repository');
const File = require('../models/File');
const AnalysisJob = require('../models/AnalysisJob');
const AnalysisResult = require('../models/AnalysisResult');
const User = require('../models/User');



const {
  createAndEnqueueAnalysisJob,
  enqueueAnalysisJob,
  cancelAnalysisJobForRepository,
  _setAnalyseFileInWorker,
  _setEnqueueRagJob,
  _internal,
} = require('../jobs/analysisJobRunner');

const { getAnalysisQueue, setPQueueClass, FallbackPQueue, _resetForTesting } = require('../utils/pQueueAdapter');
const { close: closeWorkerPool } = require('../services/analysisWorkerPool');

let mongo;
let owner;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.disconnect();
  await mongoose.connect(mongo.getUri(), { useNewUrlParser: true, useUnifiedTopology: true });
  setPQueueClass(FallbackPQueue);
  _resetForTesting();
});

afterAll(async () => {
  await closeWorkerPool();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  await Repository.deleteMany({});
  await File.deleteMany({});
  await AnalysisJob.deleteMany({});
  await AnalysisResult.deleteMany({});
  await User.deleteMany({});
  _resetForTesting();
  _setAnalyseFileInWorker(null);
  _setEnqueueRagJob(null);
  fetchFileContent.mockReset();

  owner = await User.create({
    name: 'RunnerTester',
    email: `runner-${Date.now()}-${Math.random()}@test.com`,
    passwordHash: '$2b$12$hash',
  });
});

describe('Analysis Job Runner (Phase 5 & 6B Lifecycle)', () => {
  test('1. Analysis queue concurrency is 2', async () => {
    const queue = await getAnalysisQueue();
    expect(queue.concurrency).toBe(2);
  });

  test('2. Preflight 50MB source limit: fails fast before any blob requests', async () => {
    const repo = await Repository.create({
      owner: owner._id,
      githubOwner: 'testowner',
      githubRepo: 'testrepo',
      name: 'testrepo',
      defaultBranch: 'main',
      pendingIndexVersionId: 'v1',
    });

    // Create a file document whose reported size exceeds 50 MB
    await File.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      path: 'src/giant.js',
      type: 'blob',
      size: 51 * 1024 * 1024,
      blobSha: 'sha_giant',
    });

    const jobId = await createAndEnqueueAnalysisJob({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      commitSha: 'c1',
      githubOwner: 'testowner',
      githubRepo: 'testrepo',
    });

    // Allow task to settle
    const p = _internal.analysisPromises.get(String(jobId));
    if (p) await p.catch(() => {});

    const job = await AnalysisJob.findById(jobId);
    expect(job.status).toBe('failed');
    expect(job.errorCode).toBe('SOURCE_TOO_LARGE');

    const updatedRepo = await Repository.findById(repo._id);
    expect(updatedRepo.analysisStatus).toBe('failed');
    expect(updatedRepo.analysisErrorCode).toBe('SOURCE_TOO_LARGE');

    // fetchFileContent must NEVER have been called
    expect(fetchFileContent).not.toHaveBeenCalled();
  });

  test('3. Fetches files using exact blob SHA and persists AnalysisResult with upsert', async () => {
    const repo = await Repository.create({
      owner: owner._id,
      githubOwner: 'testowner',
      githubRepo: 'testrepo',
      name: 'testrepo',
      defaultBranch: 'main',
      pendingIndexVersionId: 'v1',
      pendingAnalysisVersionId: 'v1',
    });

    const file = await File.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      path: 'src/app.js',
      type: 'blob',
      size: 50,
      blobSha: 'exact_sha_123',
    });

    fetchFileContent.mockResolvedValue('function add(a, b) { return a + b; }');

    const jobId = await createAndEnqueueAnalysisJob({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      commitSha: 'c1',
      githubOwner: 'testowner',
      githubRepo: 'testrepo',
    });

    const p = _internal.analysisPromises.get(String(jobId));
    if (p) await p;

    // Verify blob fetch called with exact sha
    expect(fetchFileContent).toHaveBeenCalledWith('testowner', 'testrepo', 'exact_sha_123');

    // Verify AnalysisResult persisted
    const result = await AnalysisResult.findOne({ repositoryId: repo._id, filePath: 'src/app.js' });
    expect(result).not.toBeNull();
    expect(result.fileId.toString()).toBe(file._id.toString());
    expect(result.symbols.length).toBeGreaterThanOrEqual(1);
    expect(result.symbols[0].name).toBe('add');

    // Verify progress tracking
    const job = await AnalysisJob.findById(jobId);
    expect(job.status).toBe('completed');
    expect(job.filesAnalysed).toBe(1);
    expect(job.filesSkipped).toBe(0);

    // Verify repo published
    const updatedRepo = await Repository.findById(repo._id);
    expect(updatedRepo.analysisStatus).toBe('completed');
    expect(updatedRepo.activeAnalysisVersionId).toBe('v1');
  });

  test('4. Sequential file processing within repository job', async () => {
    const repo = await Repository.create({
      owner: owner._id,
      githubOwner: 'testowner',
      githubRepo: 'testrepo',
      name: 'testrepo',
      defaultBranch: 'main',
      pendingIndexVersionId: 'v1',
    });

    await File.create([
      { repositoryId: repo._id, indexVersionId: 'v1', path: 'src/1.js', type: 'blob', size: 10, blobSha: 's1' },
      { repositoryId: repo._id, indexVersionId: 'v1', path: 'src/2.js', type: 'blob', size: 10, blobSha: 's2' },
    ]);

    const order = [];
    fetchFileContent.mockImplementation(async (o, r, sha) => {
      order.push(sha);
      return 'export const v = 1;';
    });

     _setEnqueueRagJob(jest.fn().mockResolvedValue(null));

    const jobId = await createAndEnqueueAnalysisJob({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      commitSha: 'c1',
      githubOwner: 'testowner',
      githubRepo: 'testrepo',
    });

    const p = _internal.analysisPromises.get(String(jobId));
    if (p) await p;

    expect(order).toEqual(['s1', 's2']);
  });

  test('5. Retrying same version reuses existing AnalysisJob document without duplicates', async () => {
    const repo = await Repository.create({
      owner: owner._id,
      githubOwner: 'testowner',
      githubRepo: 'testrepo',
      name: 'testrepo',
      defaultBranch: 'main',
    });

    fetchFileContent.mockResolvedValue('const a = 1;');

    const ctx = {
      repositoryId: repo._id,
      indexVersionId: 'v1',
      commitSha: 'c1',
      githubOwner: 'testowner',
      githubRepo: 'testrepo',
    };

    const id1 = await createAndEnqueueAnalysisJob(ctx);
    const id2 = await createAndEnqueueAnalysisJob(ctx);

    expect(id1.toString()).toBe(id2.toString());
    const count = await AnalysisJob.countDocuments({ repositoryId: repo._id, indexVersionId: 'v1' });
    expect(count).toBe(1);
  });

  test('6. Cancellation aborts execution and awaits settlement', async () => {
    const repo = await Repository.create({
      owner: owner._id,
      githubOwner: 'testowner',
      githubRepo: 'testrepo',
      name: 'testrepo',
      defaultBranch: 'main',
      pendingIndexVersionId: 'v1',
    });

    await File.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      path: 'src/slow.js',
      type: 'blob',
      size: 50,
      blobSha: 'sha_slow',
    });

    let resumeWorker;
    const workerBarrier = new Promise(r => { resumeWorker = r; });
    let workerStartedResolve;
    const workerStarted = new Promise(r => { workerStartedResolve = r; });

    _setAnalyseFileInWorker(async (src, fpath, known, { signal }) => {
      workerStartedResolve();
      return new Promise((resolve, reject) => {
        const onAbort = () => reject(new Error('Operation aborted'));
        if (signal.aborted) return onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
        workerBarrier.then(() => {
          signal.removeEventListener('abort', onAbort);
          resolve({ symbols: [], imports: [], exports: [], calls: [] });
        });
      });
    });

    const jobId = await createAndEnqueueAnalysisJob({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      commitSha: 'c1',
      githubOwner: 'testowner',
      githubRepo: 'testrepo',
    });

    // Wait until worker starts
    await workerStarted;

    // Cancel
    const cancelPromise = cancelAnalysisJobForRepository(repo._id);
    resumeWorker();
    await cancelPromise;

    const job = await AnalysisJob.findById(jobId);
    expect(job.status).toBe('cancelled');

    // In-memory maps clean
    expect(_internal.analysisControllers.has(String(jobId))).toBe(false);
    expect(_internal.analysisPromises.has(String(jobId))).toBe(false);
  });

  test('7. Older v1 job cannot publish over newer v2 pending version', async () => {
    const repo = await Repository.create({
      owner: owner._id,
      githubOwner: 'testowner',
      githubRepo: 'testrepo',
      name: 'testrepo',
      defaultBranch: 'main',
      activeIndexVersionId: 'v1',
      pendingIndexVersionId: 'v1',
      pendingAnalysisVersionId: 'v1',
    });

    await File.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      path: 'src/v1.js',
      type: 'blob',
      size: 50,
      blobSha: 'sha_v1',
    });

    fetchFileContent.mockResolvedValue('export const v = 1;');

    let resumeV1;
    const v1Barrier = new Promise((r) => { resumeV1 = r; });
    let v1StartedResolve;
    const v1Started = new Promise((r) => { v1StartedResolve = r; });

    _setAnalyseFileInWorker(async () => {
      v1StartedResolve();
      await v1Barrier;
      return { symbols: [], imports: [], exports: [], calls: [] };
    });

    const v1JobId = await createAndEnqueueAnalysisJob({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      commitSha: 'c1',
      githubOwner: 'testowner',
      githubRepo: 'testrepo',
    });

    await v1Started;

    // Supersede v1 with v2 as the pending version before v1 finishes
    await Repository.findByIdAndUpdate(repo._id, {
      $set: {
        pendingIndexVersionId: 'v2',
        pendingAnalysisVersionId: 'v2',
        analysisStatus: 'running',
      },
    });

    resumeV1();
    const p = _internal.analysisPromises.get(String(v1JobId));
    if (p) await p;

    const v1Job = await AnalysisJob.findById(v1JobId);
    expect(v1Job.status).toBe('cancelled');

    const updatedRepo = await Repository.findById(repo._id);
    expect(updatedRepo.pendingAnalysisVersionId).toBe('v2');
    expect(updatedRepo.activeAnalysisVersionId).toBeUndefined();
    expect(updatedRepo.analysisStatus).toBe('running');
  });
});
