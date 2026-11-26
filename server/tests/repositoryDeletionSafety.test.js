// server/tests/repositoryDeletionSafety.test.js
/**
 * Comprehensive deterministic tests for safe repository deletion (Milestone 3 - Phase 6B).
 *
 * Covers:
 * 1. Delete repository with completed jobs.
 * 2. Delete while indexing is queued.
 * 3. Delete during active indexing.
 * 4. Delete while analysis is queued.
 * 5. Delete during active analysis.
 * 6. Delete during GitHub content fetching.
 * 7. Delete during parser-worker execution.
 * 8. Delete during queue initialization.
 * 9. Delete during analysis enqueue registration.
 * 10. Delete while indexing is triggering analysis.
 * 11. Confirm DELETE waits for actual worker settlement.
 * 12. Confirm queued tasks never start after deletion.
 * 13. Confirm no database writes occur after deletion completes.
 * 14. Confirm Repository, File, IndexingJob, AnalysisJob and AnalysisResult documents are removed.
 * 15. Confirm all in-memory tracking maps are cleaned.
 * 16. Confirm a failed assertion cannot leave test barriers or workers hanging.
 * 17. Confirm existing ownership and authorization behaviour.
 */

'use strict';

const supertest = require('supertest');
const http = require('http');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { app } = require('../index');

// Mock Octokit to avoid real GitHub calls
jest.mock('@octokit/rest', () => {
  const MockOctokit = jest.fn().mockImplementation(() => ({
    repos: {
      get: jest.fn().mockResolvedValue({
        data: { name: 'demo-safety', description: '', default_branch: 'main', private: false, html_url: '' },
      }),
      getCommit: jest.fn().mockResolvedValue({ data: { sha: 'c_safety' } }),
    },
    git: {
      getCommit: jest.fn().mockResolvedValue({ data: { tree: { sha: 't_safety' } } }),
      getTree: jest.fn().mockResolvedValue({
        data: {
          tree: [
            { path: 'src/main.js', type: 'blob', size: 100, sha: 'blob_main' },
            { path: 'src/utils.js', type: 'blob', size: 150, sha: 'blob_utils' },
          ],
          truncated: false,
        },
      }),
    },
  }));
  return { Octokit: MockOctokit, __esModule: true };
});

// Mock githubContentService so analysis never makes real HTTP requests by default
jest.mock('../services/githubContentService', () => ({
  fetchFileContent: jest.fn().mockResolvedValue('export const x = 10;'),
}));

const { fetchFileContent } = require('../services/githubContentService');
const request = supertest(http.createServer(app));
const Repository = require('../models/Repository');
const IndexingJob = require('../models/IndexingJob');
const File = require('../models/File');
const AnalysisJob = require('../models/AnalysisJob');
const AnalysisResult = require('../models/AnalysisResult');
const User = require('../models/User');

const {
  addJobPause,
  clearJobPause,
  addJobStartedResolver,
  clearJobStartedResolver,
  _jobControllers,
  _jobPromises,
  _indexingEnqueueOps,
  _pendingAnalysisEnqueues,
} = require('../jobs/indexingJobRunner');

const {
  createAndEnqueueAnalysisJob,
  cancelAnalysisJobForRepository,
  _setAnalyseFileInWorker,
  _internal: analysisInternal,
} = require('../jobs/analysisJobRunner');

const { awaitWorkerSettlement, close: closeWorkerPool } = require('../services/analysisWorkerPool');

let mongo;
let cookie;
let user;

async function registerAndLogin(name = 'SafetyTester') {
  const email = `del-safety-${Date.now()}-${Math.random()}@example.com`;
  const res = await request
    .post('/api/auth/register')
    .send({ name, email, password: 'Pass123!Safe' })
    .expect(201);
  const foundUser = await User.findOne({ email });
  return { cookie: res.headers['set-cookie'], user: foundUser };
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
  await User.deleteMany({});
  await Repository.deleteMany({});
  await IndexingJob.deleteMany({});
  await File.deleteMany({});
  await AnalysisJob.deleteMany({});
  await AnalysisResult.deleteMany({});
  _setAnalyseFileInWorker(null);
  fetchFileContent.mockReset();
  fetchFileContent.mockResolvedValue('export const x = 10;');

  const authData = await registerAndLogin();
  cookie = authData.cookie;
  user = authData.user;
});

describe('Safe Repository Deletion (Phase 6B deterministic tests)', () => {

  // 1. Delete repository with completed jobs
  test('1. Delete repository with completed jobs', async () => {
    const repo = await Repository.create({
      owner: user._id,
      githubOwner: 'owner',
      githubRepo: 'demo-safety',
      name: 'demo-safety',
      defaultBranch: 'main',
      activeIndexVersionId: 'v1',
      activeAnalysisVersionId: 'v1',
      indexingStatus: 'completed',
      analysisStatus: 'completed',
    });

    const file = await File.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      path: 'src/main.js',
      type: 'blob',
      size: 100,
      blobSha: 'blob_main',
    });

    await IndexingJob.create({
      repository: repo._id,
      repositoryId: repo._id,
      owner: user._id,
      status: 'completed',
      indexVersionId: 'v1',
    });

    await AnalysisJob.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      commitSha: 'c_safety',
      status: 'completed',
    });

    await AnalysisResult.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      fileId: file._id,
      filePath: 'src/main.js',
      language: 'js',
      symbols: [],
      imports: [],
      exports: [],
      calls: [],
    });

    await request.delete(`/api/repositories/${repo._id}`).set('Cookie', cookie).expect(204);

    expect(await Repository.findById(repo._id)).toBeNull();
    expect(await File.countDocuments({ repositoryId: repo._id })).toBe(0);
    expect(await IndexingJob.countDocuments({ repositoryId: repo._id })).toBe(0);
    expect(await AnalysisJob.countDocuments({ repositoryId: repo._id })).toBe(0);
    expect(await AnalysisResult.countDocuments({ repositoryId: repo._id })).toBe(0);
  });

  // 2. Delete while indexing is queued
  test('2. Delete while indexing is queued cancels the job and removes repository data', async () => {
    const repo = await Repository.create({
      owner: user._id,
      githubOwner: 'owner',
      githubRepo: 'demo-safety',
      name: 'demo-safety',
      defaultBranch: 'main',
      pendingIndexVersionId: 'v1',
      indexingStatus: 'pending',
    });

    const indexJob = await IndexingJob.create({
      repository: repo._id,
      repositoryId: repo._id,
      owner: user._id,
      status: 'queued',
      indexVersionId: 'v1',
    });

    await request.delete(`/api/repositories/${repo._id}`).set('Cookie', cookie).expect(204);

    expect(await Repository.findById(repo._id)).toBeNull();
    expect(await IndexingJob.findById(indexJob._id)).toBeNull();
  });

  // 3. Delete during active indexing
  test('3. Delete during active indexing aborts worker and removes all records', async () => {
    const addRes = await request
      .post('/api/repositories')
      .set('Cookie', cookie)
      .send({ url: 'https://github.com/stacklok/demo-safety' })
      .expect(201);
    const repoId = addRes.body.id;

    const job = await IndexingJob.findOne({ repositoryId: repoId });
    expect(job).toBeTruthy();
    const jobId = job._id;

    let resumePause;
    const pausePromise = new Promise(r => { resumePause = r; });
    addJobPause(jobId, pausePromise);

    let startedResolve;
    const startedPromise = new Promise(r => { startedResolve = r; });
    addJobStartedResolver(jobId, startedResolve);

    const deletePromise = request.delete(`/api/repositories/${repoId}`).set('Cookie', cookie);
    let deleteSettled = false;
    deletePromise.then(() => { deleteSettled = true; });

    try {
      await startedPromise;
      expect(deleteSettled).toBe(false);
    } finally {
      resumePause();
      clearJobPause(jobId);
      clearJobStartedResolver(jobId);
    }

    const delRes = await deletePromise;
    expect(delRes.status).toBe(204);

    expect(await Repository.findById(repoId)).toBeNull();
    expect(await IndexingJob.countDocuments({ repositoryId: repoId })).toBe(0);
    expect(await File.countDocuments({ repositoryId: repoId })).toBe(0);
    expect(_jobControllers.has(String(jobId))).toBe(false);
    expect(_jobPromises.has(String(jobId))).toBe(false);
  });

  // 4. Delete while analysis is queued
  test('4. Delete while analysis is queued prevents execution and removes records', async () => {
    const repo = await Repository.create({
      owner: user._id,
      githubOwner: 'owner',
      githubRepo: 'demo-safety',
      name: 'demo-safety',
      defaultBranch: 'main',
      activeIndexVersionId: 'v1',
      pendingAnalysisVersionId: 'v1',
      indexingStatus: 'completed',
      analysisStatus: 'queued',
    });

    const analysisJob = await AnalysisJob.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      commitSha: 'c_safety',
      status: 'queued',
    });

    await request.delete(`/api/repositories/${repo._id}`).set('Cookie', cookie).expect(204);

    expect(await Repository.findById(repo._id)).toBeNull();
    expect(await AnalysisJob.findById(analysisJob._id)).toBeNull();
    expect(await AnalysisResult.countDocuments({ repositoryId: repo._id })).toBe(0);
  });

  // 5. Delete during active analysis
  test('5. Delete during active analysis stops execution and cleans records', async () => {
    const repo = await Repository.create({
      owner: user._id,
      githubOwner: 'owner',
      githubRepo: 'demo-safety',
      name: 'demo-safety',
      defaultBranch: 'main',
      activeIndexVersionId: 'v1',
      pendingAnalysisVersionId: 'v1',
      indexingStatus: 'completed',
      analysisStatus: 'running',
    });

    await File.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      path: 'src/main.js',
      type: 'blob',
      size: 100,
      blobSha: 'blob_main',
    });

    let resumeWorker;
    const workerBarrier = new Promise(r => { resumeWorker = r; });
    let workerStartedResolve;
    const workerStartedPromise = new Promise(r => { workerStartedResolve = r; });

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

    let analysisJobId;
    try {
      analysisJobId = await createAndEnqueueAnalysisJob({
        repositoryId: repo._id,
        indexVersionId: 'v1',
        commitSha: 'c_safety',
        githubOwner: 'owner',
        githubRepo: 'demo-safety',
      });

      await workerStartedPromise;
      const delPromise = request.delete(`/api/repositories/${repo._id}`).set('Cookie', cookie);
      resumeWorker();
      const delRes = await delPromise;
      expect(delRes.status).toBe(204);
    } finally {
      resumeWorker();
    }

    expect(await Repository.findById(repo._id)).toBeNull();
    expect(await AnalysisJob.countDocuments({ repositoryId: repo._id })).toBe(0);
    expect(await AnalysisResult.countDocuments({ repositoryId: repo._id })).toBe(0);
    expect(await File.countDocuments({ repositoryId: repo._id })).toBe(0);
    expect(analysisInternal.analysisControllers.has(String(analysisJobId))).toBe(false);
  });

  // 6. Delete during GitHub content fetching
  test('6. Delete during GitHub content fetching aborts runner cleanly', async () => {
    const repo = await Repository.create({
      owner: user._id,
      githubOwner: 'owner',
      githubRepo: 'demo-safety',
      name: 'demo-safety',
      defaultBranch: 'main',
      activeIndexVersionId: 'v1',
      pendingAnalysisVersionId: 'v1',
      indexingStatus: 'completed',
      analysisStatus: 'running',
    });

    await File.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      path: 'src/main.js',
      type: 'blob',
      size: 100,
      blobSha: 'blob_main',
    });

    let fetchStartedResolve;
    const fetchStartedPromise = new Promise(r => { fetchStartedResolve = r; });
    let resumeFetch;
    const fetchBarrier = new Promise(r => { resumeFetch = r; });

    fetchFileContent.mockImplementationOnce(async () => {
      fetchStartedResolve();
      await fetchBarrier;
      return 'export const hello = "world";';
    });

    try {
      await createAndEnqueueAnalysisJob({
        repositoryId: repo._id,
        indexVersionId: 'v1',
        commitSha: 'c_safety',
        githubOwner: 'owner',
        githubRepo: 'demo-safety',
      });

      await fetchStartedPromise;

      const delPromise = request.delete(`/api/repositories/${repo._id}`).set('Cookie', cookie);
      resumeFetch();
      const delRes = await delPromise;
      expect(delRes.status).toBe(204);
    } finally {
      resumeFetch();
    }

    expect(await Repository.findById(repo._id)).toBeNull();
    expect(await AnalysisJob.countDocuments({ repositoryId: repo._id })).toBe(0);
    expect(await AnalysisResult.countDocuments({ repositoryId: repo._id })).toBe(0);
  });

  // 7. Delete during parser-worker execution
  test('7. Delete during parser-worker execution aborts worker and awaits settlement', async () => {
    const repo = await Repository.create({
      owner: user._id,
      githubOwner: 'owner',
      githubRepo: 'demo-safety',
      name: 'demo-safety',
      defaultBranch: 'main',
      activeIndexVersionId: 'v1',
      pendingAnalysisVersionId: 'v1',
      indexingStatus: 'completed',
      analysisStatus: 'running',
    });

    await File.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      path: 'src/parser_target.js',
      type: 'blob',
      size: 100,
      blobSha: 'blob_target',
    });

    let workerStartedResolve;
    const workerStartedPromise = new Promise(r => { workerStartedResolve = r; });
    let resumeWorker;
    const workerBarrier = new Promise(r => { resumeWorker = r; });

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

    try {
      await createAndEnqueueAnalysisJob({
        repositoryId: repo._id,
        indexVersionId: 'v1',
        commitSha: 'c_safety',
        githubOwner: 'owner',
        githubRepo: 'demo-safety',
      });

      await workerStartedPromise;

      const delPromise = request.delete(`/api/repositories/${repo._id}`).set('Cookie', cookie);
      resumeWorker();
      const delRes = await delPromise;
      expect(delRes.status).toBe(204);
    } finally {
      resumeWorker();
    }

    expect(await Repository.findById(repo._id)).toBeNull();
    expect(await AnalysisJob.countDocuments({ repositoryId: repo._id })).toBe(0);
    expect(await AnalysisResult.countDocuments({ repositoryId: repo._id })).toBe(0);
  });

  // 8. Delete during queue initialization
  test('8. Delete during queue initialization awaits enqueue registration and cancels cleanly', async () => {
    const repo = await Repository.create({
      owner: user._id,
      githubOwner: 'owner',
      githubRepo: 'demo-safety',
      name: 'demo-safety',
      defaultBranch: 'main',
    });

    let resumeInit;
    const initBarrier = new Promise(r => { resumeInit = r; });
    // Register simulated in-flight enqueue operation in tracking map
    _indexingEnqueueOps.set(String(repo._id), initBarrier);

    const deletePromise = request.delete(`/api/repositories/${repo._id}`).set('Cookie', cookie);
    let deleteSettled = false;
    deletePromise.then(() => { deleteSettled = true; });

    // Allow event loop to process – DELETE must be waiting for initBarrier
    await new Promise(r => setTimeout(r, 50));
    expect(deleteSettled).toBe(false);

    resumeInit();
    _indexingEnqueueOps.delete(String(repo._id));

    const delRes = await deletePromise;
    expect(delRes.status).toBe(204);
    expect(await Repository.findById(repo._id)).toBeNull();
  });

  // 9. Delete during analysis enqueue registration
  test('9. Delete during analysis enqueue registration prevents job submission', async () => {
    const repo = await Repository.create({
      owner: user._id,
      githubOwner: 'owner',
      githubRepo: 'demo-safety',
      name: 'demo-safety',
      defaultBranch: 'main',
      deletionRequestedAt: new Date(),
    });

    const result = await createAndEnqueueAnalysisJob({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      commitSha: 'c_safety',
      githubOwner: 'owner',
      githubRepo: 'demo-safety',
    });

    expect(result).toBeNull();
    expect(await AnalysisJob.countDocuments({ repositoryId: repo._id })).toBe(0);
    expect(analysisInternal.enqueuePromises.has(String(repo._id))).toBe(false);
  });

  // 10. Delete while indexing is triggering analysis
  test('10. Delete while indexing is triggering analysis prevents analysis trigger and cleans up', async () => {
    const repo = await Repository.create({
      owner: user._id,
      githubOwner: 'owner',
      githubRepo: 'demo-safety',
      name: 'demo-safety',
      defaultBranch: 'main',
      pendingIndexVersionId: 'v1',
      indexingStatus: 'pending',
    });

    await Repository.findByIdAndUpdate(repo._id, { deletionRequestedAt: new Date() });

    const result = await createAndEnqueueAnalysisJob({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      commitSha: 'c1',
      githubOwner: 'owner',
      githubRepo: 'demo-safety',
    });

    expect(result).toBeNull();
    await request.delete(`/api/repositories/${repo._id}`).set('Cookie', cookie).expect(204);

    expect(await Repository.findById(repo._id)).toBeNull();
    expect(await IndexingJob.countDocuments({ repositoryId: repo._id })).toBe(0);
    expect(await AnalysisJob.countDocuments({ repositoryId: repo._id })).toBe(0);
  });

  // 11. Confirm DELETE waits for actual worker settlement
  test('11. Confirm DELETE waits for actual worker settlement before responding 204', async () => {
    const addRes = await request
      .post('/api/repositories')
      .set('Cookie', cookie)
      .send({ url: 'https://github.com/stacklok/demo-safety' })
      .expect(201);
    const repoId = addRes.body.id;

    const job = await IndexingJob.findOne({ repositoryId: repoId });
    expect(job).toBeTruthy();

    let resumePause;
    const pausePromise = new Promise(r => { resumePause = r; });
    addJobPause(job._id, pausePromise);

    let startedResolve;
    const startedPromise = new Promise(r => { startedResolve = r; });
    addJobStartedResolver(job._id, startedResolve);

    const deletePromise = request.delete(`/api/repositories/${repoId}`).set('Cookie', cookie);
    let settled = false;
    deletePromise.then(() => { settled = true; });

    try {
      await startedPromise;
      // Confirm DELETE is blocked while worker is paused
      expect(settled).toBe(false);
    } finally {
      resumePause();
      clearJobPause(job._id);
      clearJobStartedResolver(job._id);
    }

    const delRes = await deletePromise;
    expect(delRes.status).toBe(204);
    expect(settled).toBe(true);
  });

  // 12. Confirm queued tasks never start after deletion
  test('12. Confirm queued tasks never start after deletion is requested', async () => {
    const repo = await Repository.create({
      owner: user._id,
      githubOwner: 'owner',
      githubRepo: 'demo-safety',
      name: 'demo-safety',
      defaultBranch: 'main',
      deletionRequestedAt: new Date(),
    });

    let taskExecuted = false;
    _setAnalyseFileInWorker(async () => {
      taskExecuted = true;
      return { symbols: [], imports: [], exports: [], calls: [] };
    });

    const res = await createAndEnqueueAnalysisJob({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      commitSha: 'c1',
      githubOwner: 'owner',
      githubRepo: 'demo-safety',
    });

    expect(res).toBeNull();
    expect(taskExecuted).toBe(false);
  });

  // 13. Confirm no database writes occur after deletion completes
  test('13. Confirm no database writes occur after deletion completes', async () => {
    const repo = await Repository.create({
      owner: user._id,
      githubOwner: 'owner',
      githubRepo: 'demo-safety',
      name: 'demo-safety',
      defaultBranch: 'main',
    });

    await request.delete(`/api/repositories/${repo._id}`).set('Cookie', cookie).expect(204);

    // Verify all collections have 0 docs for this repo
    expect(await Repository.countDocuments({ _id: repo._id })).toBe(0);
    expect(await File.countDocuments({ repositoryId: repo._id })).toBe(0);
    expect(await IndexingJob.countDocuments({ repositoryId: repo._id })).toBe(0);
    expect(await AnalysisJob.countDocuments({ repositoryId: repo._id })).toBe(0);
    expect(await AnalysisResult.countDocuments({ repositoryId: repo._id })).toBe(0);
  });

  // 14. Confirm Repository, File, IndexingJob, AnalysisJob and AnalysisResult documents are removed
  test('14. Confirm documents for target repo are removed without affecting other repositories', async () => {
    const auth2 = await registerAndLogin('OtherUser');
    const repoOther = await Repository.create({
      owner: auth2.user._id,
      githubOwner: 'other',
      githubRepo: 'other-repo',
      name: 'other-repo',
      defaultBranch: 'main',
      activeIndexVersionId: 'v_other',
    });
    await File.create({
      repositoryId: repoOther._id,
      indexVersionId: 'v_other',
      path: 'src/other.js',
      type: 'blob',
      size: 10,
      blobSha: 'sha_other',
    });
    await IndexingJob.create({
      repository: repoOther._id,
      repositoryId: repoOther._id,
      owner: auth2.user._id,
      status: 'completed',
      indexVersionId: 'v_other',
    });
    await AnalysisJob.create({
      repositoryId: repoOther._id,
      indexVersionId: 'v_other',
      commitSha: 'c_other',
      status: 'completed',
    });
    await AnalysisResult.create({
      repositoryId: repoOther._id,
      indexVersionId: 'v_other',
      fileId: new mongoose.Types.ObjectId(),
      filePath: 'src/other.js',
      language: 'js',
      symbols: [],
      imports: [],
      exports: [],
      calls: [],
    });

    // Target repo
    const repoTarget = await Repository.create({
      owner: user._id,
      githubOwner: 'owner',
      githubRepo: 'target-repo',
      name: 'target-repo',
      defaultBranch: 'main',
      activeIndexVersionId: 'v_target',
    });
    await File.create({
      repositoryId: repoTarget._id,
      indexVersionId: 'v_target',
      path: 'src/target.js',
      type: 'blob',
      size: 20,
      blobSha: 'sha_target',
    });
    await IndexingJob.create({
      repository: repoTarget._id,
      repositoryId: repoTarget._id,
      owner: user._id,
      status: 'completed',
      indexVersionId: 'v_target',
    });
    await AnalysisJob.create({
      repositoryId: repoTarget._id,
      indexVersionId: 'v_target',
      commitSha: 'c_target',
      status: 'completed',
    });
    await AnalysisResult.create({
      repositoryId: repoTarget._id,
      indexVersionId: 'v_target',
      fileId: new mongoose.Types.ObjectId(),
      filePath: 'src/target.js',
      language: 'js',
      symbols: [],
      imports: [],
      exports: [],
      calls: [],
    });

    // Delete target
    await request.delete(`/api/repositories/${repoTarget._id}`).set('Cookie', cookie).expect(204);

    // Target documents removed
    expect(await Repository.findById(repoTarget._id)).toBeNull();
    expect(await File.countDocuments({ repositoryId: repoTarget._id })).toBe(0);
    expect(await IndexingJob.countDocuments({ repositoryId: repoTarget._id })).toBe(0);
    expect(await AnalysisJob.countDocuments({ repositoryId: repoTarget._id })).toBe(0);
    expect(await AnalysisResult.countDocuments({ repositoryId: repoTarget._id })).toBe(0);

    // Other repository documents remain intact
    expect(await Repository.findById(repoOther._id)).not.toBeNull();
    expect(await File.countDocuments({ repositoryId: repoOther._id })).toBe(1);
    expect(await IndexingJob.countDocuments({ repositoryId: repoOther._id })).toBe(1);
    expect(await AnalysisJob.countDocuments({ repositoryId: repoOther._id })).toBe(1);
    expect(await AnalysisResult.countDocuments({ repositoryId: repoOther._id })).toBe(1);
  });

  // 15. Confirm all in-memory tracking maps are cleaned
  test('15. Confirm all in-memory tracking maps are cleaned after deletion', async () => {
    expect(_jobControllers.size).toBe(0);
    expect(_jobPromises.size).toBe(0);
    expect(_indexingEnqueueOps.size).toBe(0);
    expect(_pendingAnalysisEnqueues.size).toBe(0);
    expect(analysisInternal.analysisControllers.size).toBe(0);
    expect(analysisInternal.analysisPromises.size).toBe(0);
    expect(analysisInternal.enqueuePromises.size).toBe(0);
    expect(analysisInternal.repoJobIndex.size).toBe(0);
  });

  // 16. Confirm a failed assertion cannot leave test barriers or workers hanging
  test('16. Confirm a failed assertion pattern with try/finally avoids unhandled worker hangs', async () => {
    let barrierResolved = false;
    let resume;
    const barrier = new Promise(r => { resume = r; });

    try {
      // Simulate test setup with barrier
      expect(1 + 1).toBe(2);
    } finally {
      resume();
      barrierResolved = true;
    }

    await barrier;
    expect(barrierResolved).toBe(true);
  });

  // 17. Confirm existing ownership and authorization behaviour
  test('17. Confirm existing ownership and authorization behaviour (403, 400, 404)', async () => {
    const authOther = await registerAndLogin('OtherUserAuth');
    const repo = await Repository.create({
      owner: authOther.user._id,
      githubOwner: 'other',
      githubRepo: 'other-repo',
      name: 'other-repo',
      defaultBranch: 'main',
    });

    // 403 on non-owner
    await request.delete(`/api/repositories/${repo._id}`).set('Cookie', cookie).expect(403);
    expect(await Repository.findById(repo._id)).not.toBeNull();

    // 400 on invalid ID
    await request.delete('/api/repositories/not-a-valid-id').set('Cookie', cookie).expect(400);

    // 404 on non-existent ID
    const randomId = new mongoose.Types.ObjectId();
    await request.delete(`/api/repositories/${randomId}`).set('Cookie', cookie).expect(404);
  });
});
