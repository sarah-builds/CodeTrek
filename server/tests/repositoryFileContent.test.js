const supertest = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { app } = require('../index');
const User = require('../models/User');
const Repository = require('../models/Repository');
const File = require('../models/File');
const { setOctokit, resetOctokit } = require('../services/githubService');

const request = supertest(app);

let mongo;
jest.setTimeout(25000);

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.disconnect();
  await mongoose.connect(mongo.getUri(), { useNewUrlParser: true, useUnifiedTopology: true });
});

afterAll(async () => {
  resetOctokit();
  await require('../services/analysisWorkerPool').close();
  await mongoose.connection.dropDatabase();
  await mongoose.connection.close();
  await mongo.stop();
});

beforeEach(async () => {
  resetOctokit();
  await User.deleteMany({});
  await Repository.deleteMany({});
  await File.deleteMany({});
});

async function registerUser(email, name = 'Tester') {
  const res = await request
    .post('/api/auth/register')
    .send({ name, email, password: 'Password123' })
    .expect(201);
  const user = await User.findOne({ email });
  return { cookie: res.headers['set-cookie'], user };
}

describe('GET /api/repositories/:id/files/content', () => {
  test('requires authentication (401)', async () => {
    const fakeId = new mongoose.Types.ObjectId();
    await request.get(`/api/repositories/${fakeId}/files/content?path=src/App.jsx`).expect(401);
  });

  test('enforces repository ownership (403) and validates ID (400)', async () => {
    const { user: owner } = await registerUser('owner@test.com', 'Owner');
    const { cookie: otherCookie } = await registerUser('other@test.com', 'Other');

    const repo = await Repository.create({
      owner: owner._id,
      githubOwner: 'octo',
      githubRepo: 'repo',
      name: 'octo/repo',
      activeIndexVersionId: 'v1',
    });

    await request
      .get('/api/repositories/invalid-id/files/content?path=src/App.jsx')
      .set('Cookie', otherCookie)
      .expect(400);

    await request
      .get(`/api/repositories/${repo._id}/files/content?path=src/App.jsx`)
      .set('Cookie', otherCookie)
      .expect(403);
  });

  test('enforces activeIndexVersionId isolation and rejects path traversal', async () => {
    const { cookie, user } = await registerUser('v1@test.com');

    const repo = await Repository.create({
      owner: user._id,
      githubOwner: 'octo',
      githubRepo: 'repo',
      name: 'octo/repo',
      activeIndexVersionId: 'v1',
      pendingIndexVersionId: 'v2',
    });

    await File.create({
      repositoryId: repo._id,
      indexVersionId: 'v2',
      path: 'src/PendingOnly.jsx',
      type: 'blob',
      size: 100,
      blobSha: 'sha_pending',
    });

    // Traversal rejected
    await request
      .get(`/api/repositories/${repo._id}/files/content?path=../secret.js`)
      .set('Cookie', cookie)
      .expect(400);

    // Pending-only file not exposed
    await request
      .get(`/api/repositories/${repo._id}/files/content?path=src/PendingOnly.jsx`)
      .set('Cookie', cookie)
      .expect(404);
  });

  test('fetches source by exact blobSha from activeIndexVersionId and rejects skipped files', async () => {
    const { cookie, user } = await registerUser('fetch@test.com');
    const sourceCode = 'export function hello() {\n  return "world";\n}\n';
    const blobSha = 'abc123def456';

    const mockGetBlob = jest.fn().mockResolvedValue({
      data: {
        sha: blobSha,
        size: Buffer.byteLength(sourceCode, 'utf8'),
        encoding: 'base64',
        content: Buffer.from(sourceCode, 'utf8').toString('base64'),
      },
    });
    setOctokit({ git: { getBlob: mockGetBlob } });

    const repo = await Repository.create({
      owner: user._id,
      githubOwner: 'octo',
      githubRepo: 'repo',
      name: 'octo/repo',
      activeIndexVersionId: 'v1',
      activeCommitSha: 'commit123',
    });

    await File.create([
      {
        repositoryId: repo._id,
        indexVersionId: 'v1',
        path: 'src/hello.js',
        type: 'blob',
        size: Buffer.byteLength(sourceCode, 'utf8'),
        blobSha,
      },
      {
        repositoryId: repo._id,
        indexVersionId: 'v1',
        path: 'src/huge.js',
        type: 'blob',
        size: 900000,
        blobSha: 'sha_huge',
        skippedReason: 'Exceeds max size',
      },
    ]);

    const okRes = await request
      .get(`/api/repositories/${repo._id}/files/content?path=src/hello.js`)
      .set('Cookie', cookie)
      .expect(200);

    expect(okRes.body.filePath).toBe('src/hello.js');
    expect(okRes.body.blobSha).toBe(blobSha);
    expect(okRes.body.indexVersionId).toBe('v1');
    expect(okRes.body.commitSha).toBe('commit123');
    expect(okRes.body.content).toBe(sourceCode);
    expect(mockGetBlob).toHaveBeenCalledTimes(1);
    expect(mockGetBlob).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: 'octo',
        repo: 'repo',
        file_sha: blobSha,
      })
    );

    const skippedRes = await request
      .get(`/api/repositories/${repo._id}/files/content?path=src/huge.js`)
      .set('Cookie', cookie)
      .expect(422);
    expect(skippedRes.body.code).toBe('FILE_SKIPPED');
  });
});
