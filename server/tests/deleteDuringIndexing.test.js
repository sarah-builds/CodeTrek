// tests/deleteDuringIndexing.test.js
const supertest = require('supertest');
const http = require('http');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { app } = require('../index'); // Express app

// Mock Octokit to avoid real GitHub calls
jest.mock('@octokit/rest', () => {
  const MockOctokit = jest.fn().mockImplementation(() => ({
    repos: {
      get: jest.fn().mockResolvedValue({ data: { name: 'demo', description: '', default_branch: 'main', private: false, html_url: '' } }),
      getCommit: jest.fn().mockResolvedValue({ data: { sha: 'c1' } }),
    },
    git: {
      getCommit: jest.fn().mockResolvedValue({ data: { tree: { sha: 't1' } } }),
      getTree: jest.fn().mockResolvedValue({ data: { tree: [], truncated: false } }),
    },
  }));
  return { Octokit: MockOctokit, __esModule: true };
});
const { Octokit } = require('@octokit/rest');

const request = supertest(http.createServer(app));
const Repository = require('../models/Repository');
const IndexingJob = require('../models/IndexingJob');
const File = require('../models/File');

async function registerAndLogin() {
  const res = await request
    .post('/api/auth/register')
    .send({ name: 'DelTest', email: `del-${Date.now()}@example.com`, password: 'Pass123!' })
    .expect(201);
  return res.headers['set-cookie'];
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

describe('Delete repository while indexing is active (mocked GitHub)', () => {
  let mongo;
  let cookie;
  let repoId;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    const uri = mongo.getUri();
    await mongoose.disconnect();
    await mongoose.connect(uri, { useNewUrlParser: true, useUnifiedTopology: true });
    cookie = await registerAndLogin();
  });

  afterAll(async () => {
    // Guard cleanup – ensure repository is removed even if test fails
    if (repoId) {
      try { await request.delete(`/api/repositories/${repoId}`).set('Cookie', cookie).expect(204); } catch (_) {}
    }
    await require('../services/analysisWorkerPool').close();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    await mongo.stop();
  });

  test('Cancel during indexing with deterministic barrier', async () => {
    // 1️⃣ Create repository – enqueues job
    const addRes = await request
      .post('/api/repositories')
      .set('Cookie', cookie)
      .send({ url: 'https://github.com/stacklok/demo-repo-js' })
      .expect(201);
    repoId = addRes.body.id;
    expect(repoId).toBeTruthy();

    // 2️⃣ Grab the job document
    const jobBefore = await IndexingJob.findOne({ repository: repoId });
    expect(jobBefore).toBeTruthy();
    const jobId = jobBefore._id;

    // 3️⃣ Prepare a pause promise and a started signal
    const { addJobPause, clearJobPause, addJobStartedResolver, clearJobStartedResolver } = require('../jobs/indexingJobRunner');
    let resumePause;
    const pausePromise = new Promise(r => { resumePause = r; });
    addJobPause(jobId, pausePromise);

    let workerStartedResolve;
    const workerStarted = new Promise(r => { workerStartedResolve = r; });
    addJobStartedResolver(jobId, workerStartedResolve);

    // 4️⃣ Kick off DELETE **without awaiting**
    const deletePromise = request.delete(`/api/repositories/${repoId}`).set('Cookie', cookie);
    let deleteResolved = false;
    const deleteResult = deletePromise.then(res => { deleteResolved = true; return res; });

    // 5️⃣ Wait for worker to reach pause point
    await workerStarted;
    // At this moment the worker is blocked, DELETE should still be pending
    expect(deleteResolved).toBe(false);

    // 6️⃣ Release pause (worker will notice abort signal from DELETE)
    resumePause();
    clearJobPause(jobId);
    clearJobStartedResolver(jobId);

    // 7️⃣ Await DELETE and assert 204
    const delRes = await deleteResult;
    expect(delRes.status).toBe(204);

    // 8️⃣ Verify DB is clean
    const repo = await Repository.findById(repoId);
    const job = await IndexingJob.findById(jobId);
    const anyFile = await File.findOne({ repositoryId: repoId });
    expect(repo).toBeNull();
    expect(job).toBeNull();
    expect(anyFile).toBeNull();
  }, 120000);
});


describe('Delete repository while indexing is active', () => {
  let mongo;
  let cookie;
  let repoId;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    const uri = mongo.getUri();
    await mongoose.disconnect();
    await mongoose.connect(uri, { useNewUrlParser: true, useUnifiedTopology: true });
    cookie = await registerAndLogin();
  });

  afterAll(async () => {
    // Cleanup guard – ensure repository is removed even if test fails
    if (repoId) {
      try { await request.delete(`/api/repositories/${repoId}`).set('Cookie', cookie).expect(204); } catch (_) {}
    }
    await require('../services/analysisWorkerPool').close();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    await mongo.stop();
  });

  test('Delete during indexing should cancel job and remove data', async () => {
    // 1️⃣ Create repository – this enqueues an indexing job
    const addRes = await request
      .post('/api/repositories')
      .set('Cookie', cookie)
      .send({ url: 'https://github.com/stacklok/demo-repo-js' })
      .expect(201);
    repoId = addRes.body.id;
    expect(repoId).toBeTruthy();

    // 2️⃣ Retrieve the newly created job document
    const jobBefore = await IndexingJob.findOne({ repository: repoId });
    expect(jobBefore).toBeTruthy();
    const jobId = jobBefore._id;

    // 3️⃣ Register a pause that will block the worker right after the tree is fetched
    const { addJobPause, clearJobPause } = require('../jobs/indexingJobRunner');
    let resume;
    const pausePromise = new Promise((r) => { resume = r; });
    addJobPause(jobId, pausePromise);

    // 4️⃣ Issue DELETE while the job is paused (still considered running/queued)
    await request.delete(`/api/repositories/${repoId}`).set('Cookie', cookie).expect(204);

    // 5️⃣ Release the pause so the worker can notice the abort signal and finish
    resume();
    clearJobPause(jobId);

    // 6️⃣ Verify that no documents remain
    const repo = await Repository.findById(repoId);
    const job = await IndexingJob.findById(jobId);
    const anyFile = await File.findOne({ repositoryId: repoId });
    expect(repo).toBeNull();
    expect(job).toBeNull();
    expect(anyFile).toBeNull();
  }, 120000);
});
