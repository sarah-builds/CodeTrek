const supertest = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { app } = require('../index'); // Express app
const request = supertest;
const User = require('../models/User');
const Repository = require('../models/Repository');
const IndexingJob = require('../models/IndexingJob');

// Mock Octokit
jest.mock('@octokit/rest', () => {
  const mockGet = jest.fn();
  const mockGetCommit = jest.fn();
  const mockGitGetTree = jest.fn();
  const MockOctokit = jest.fn().mockImplementation(() => ({
    repos: { get: mockGet, getCommit: mockGetCommit },
    git: { getCommit: jest.fn(), getTree: mockGitGetTree },
  }));
  return { Octokit: MockOctokit, __esModule: true };
});

const { Octokit } = require('@octokit/rest');
const githubService = require('../services/githubService');

let mongo;
let token;

jest.setTimeout(25000);

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  const uri = mongo.getUri();
  await mongoose.disconnect();
  await mongoose.connect(uri, { useNewUrlParser: true, useUnifiedTopology: true });
});

afterAll(async () => {
  await require('../services/analysisWorkerPool').close();
  await new Promise(r => setTimeout(r, 500));
  await mongoose.connection.dropDatabase();
  await mongoose.connection.close();
  await mongo.stop();
});

beforeEach(async () => {
  await User.deleteMany({});
  await Repository.deleteMany({});
  await IndexingJob.deleteMany({});
});

/** Helper to register and login a user */
async function registerAndLogin() {
  const res = await request(app).post('/api/auth/register').send({ name: 'Test', email: 'test@example.com', password: 'Password123' }).expect(201);
  const cookie = res.headers['set-cookie'];
  return cookie;
}

describe('Repository API', () => {
  test('Add valid public repository', async () => {
    const cookie = await registerAndLogin();

    // Mock Octokit responses
    const mockRepoData = { data: { name: 'demo-repo-js', description: 'demo', default_branch: 'main', private: false, html_url: 'https://github.com/stacklok/demo-repo-js' } };
    const mockCommitData = { data: { sha: 'commitsha123' } };
    const mockCommitTree = { data: { tree: { sha: 'treesha123' } } };
    const mockTreeData = { data: { tree: [{ path: 'README.md', type: 'blob', size: 100, sha: 'blobsha1' }], truncated: false } };

    Octokit.mockImplementation(() => ({
      repos: {
        get: jest.fn().mockResolvedValue(mockRepoData),
        getCommit: jest.fn().mockResolvedValue(mockCommitData),
      },
      git: {
        getCommit: jest.fn().mockResolvedValue(mockCommitTree),
        getTree: jest.fn().mockResolvedValue(mockTreeData),
      },
    }));

    const res = await request(app)
      .post('/api/repositories')
      .set('Cookie', cookie)
      .send({ url: 'https://github.com/stacklok/demo-repo-js' })
      .expect(201);
    expect(res.body).toHaveProperty('id');
    expect(res.body).toHaveProperty('name', 'demo-repo-js');
    // Ensure repository document created
    const repo = await Repository.findOne({ githubOwner: 'stacklok', githubRepo: 'demo-repo-js' });
    expect(repo).not.toBeNull();
    expect(repo.activeCommitSha).toBe('commitsha123');
    expect(repo.activeTreeSha).toBe('treesha123');
  });

  test('Reject invalid GitHub URL', async () => {
    const cookie = await registerAndLogin();
    await request(app)
      .post('/api/repositories')
      .set('Cookie', cookie)
      .send({ url: 'https://notgithub.com/user/repo' })
      .expect(400);
  });

  test('Reject non-existent repository', async () => {
    const cookie = await registerAndLogin();
    // Mock 404 response
    Octokit.mockImplementation(() => ({
      repos: {
        get: jest.fn().mockRejectedValue({ status: 404 }),
        getCommit: jest.fn(),
      },
      git: {
        getCommit: jest.fn(),
        getTree: jest.fn(),
      },
    }));
    await request(app)
      .post('/api/repositories')
      .set('Cookie', cookie)
      .send({ url: 'https://github.com/unknown/unknown' })
      .expect(404);
  });

  test('Reject duplicate repository for same user', async () => {
    const cookie = await registerAndLogin();
    // Mock happy path for first addition
    Octokit.mockImplementation(() => ({
      repos: {
        get: jest.fn().mockResolvedValue({ data: { name: 'demo', description: '', default_branch: 'main', private: false, html_url: '' } }),
        getCommit: jest.fn().mockResolvedValue({ data: { sha: 'c1' } }),
      },
      git: {
        getCommit: jest.fn().mockResolvedValue({ data: { tree: { sha: 't1' } } }),
        getTree: jest.fn().mockResolvedValue({ data: { tree: [], truncated: false } }),
      },
    }));
    await request(app)
      .post('/api/repositories')
      .set('Cookie', cookie)
      .send({ url: 'https://github.com/stacklok/demo-repo-js' })
      .expect(201);
    // Second attempt should 409
    await request(app)
      .post('/api/repositories')
      .set('Cookie', cookie)
      .send({ url: 'https://github.com/stacklok/demo-repo-js' })
      .expect(409);
  });

  test('Missing default branch returns error', async () => {
    const cookie = await registerAndLogin();
    Octokit.mockImplementation(() => ({
      repos: {
        get: jest.fn().mockResolvedValue({ data: { name: 'demo', description: '', default_branch: null, private: false, html_url: '' } }),
        getCommit: jest.fn(),
      },
      git: {
        getCommit: jest.fn(),
        getTree: jest.fn(),
      },
    }));
    await request(app)
      .post('/api/repositories')
      .set('Cookie', cookie)
      .send({ url: 'https://github.com/stacklok/demo-repo-js' })
      .expect(400);
  });
});
