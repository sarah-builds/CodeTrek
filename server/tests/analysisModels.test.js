// server/tests/analysisModels.test.js
/**
 * Tests for the new AnalysisJob and AnalysisResult models, and the Repository
 * schema extensions. Uses the existing in‑memory MongoDB test setup.
 */

const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const Repository = require('../models/Repository');
const File = require('../models/File');
const AnalysisJob = require('../models/AnalysisJob');
const AnalysisResult = require('../models/AnalysisResult');

let mongo;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  const uri = mongo.getUri();
  await mongoose.connect(uri);
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.connection.close();
  await mongo.stop();
});

afterEach(async () => {
  // clear all collections between tests
  const collections = mongoose.connection.collections;
  for (const key in collections) {
    await collections[key].deleteMany({});
  }
});

/** Helper to create a repository */
async function createRepo(overrides = {}) {
  const repo = new Repository({
    owner: new mongoose.Types.ObjectId(),
    githubOwner: 'owner',
    githubRepo: 'repo',
    ...overrides,
  });
  await repo.save();
  return repo;
}

/** Helper to create a file */
async function createFile(repo, overrides = {}) {
  const file = new File({
    repositoryId: repo._id,
    indexVersionId: 'v1',
    path: 'src/index.js',
    type: 'blob',
    ...overrides,
  });
  await file.save();
  return file;
}

describe('AnalysisJob model', () => {
  test('requires required fields', async () => {
    const repo = await createRepo();
    await expect(
      AnalysisJob.create({ repositoryId: repo._id, indexVersionId: 'v1' })
    ).rejects.toThrow(); // missing commitSha
  });

  test('accepts valid status values', async () => {
    const repo = await createRepo();
    const job = await AnalysisJob.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      commitSha: 'abc123',
      status: 'running',
    });
    expect(job.status).toBe('running');
  });

  test('rejects invalid status', async () => {
    const repo = await createRepo();
    await expect(
      AnalysisJob.create({
        repositoryId: repo._id,
        indexVersionId: 'v1',
        commitSha: 'abc123',
        status: 'unknown',
      })
    ).rejects.toThrow();
  });

  test('unique repositoryId+indexVersionId constraint', async () => {
    const repo = await createRepo();
    await AnalysisJob.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      commitSha: 'abc',
    });
    await expect(
      AnalysisJob.create({
        repositoryId: repo._id,
        indexVersionId: 'v1',
        commitSha: 'def',
      })
    ).rejects.toThrow();
  });

  test('partial unique active‑job constraint', async () => {
    const repo = await createRepo();
    // first queued job – ok
    await AnalysisJob.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      commitSha: 'a',
      status: 'queued',
    });
    // second queued job should fail
    await expect(
      AnalysisJob.create({
        repositoryId: repo._id,
        indexVersionId: 'v2',
        commitSha: 'b',
        status: 'queued',
      })
    ).rejects.toThrow();
    // running job also conflicts
    await expect(
      AnalysisJob.create({
        repositoryId: repo._id,
        indexVersionId: 'v3',
        commitSha: 'c',
        status: 'running',
      })
    ).rejects.toThrow();
  });
});

describe('AnalysisResult model', () => {
  test('creates a full result document and validates subdocuments', async () => {
    const repo = await createRepo();
    const file = await createFile(repo);
    const result = await AnalysisResult.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      fileId: file._id,
      filePath: file.path,
      language: 'js',
      symbols: [
        {
          kind: 'function',
          name: 'foo',
          startLine: 1,
          endLine: 1,
          startColumn: 0,
          endColumn: 12,
          startOffset: 0,
          endOffset: 12,
          isExported: false,
        },
      ],
      imports: [],
      exports: [],
      calls: [],
    });
    expect(result.symbols).toHaveLength(1);
    expect(result.symbols[0].kind).toBe('function');
  });

  test('unique repositoryId+indexVersionId+filePath constraint', async () => {
    const repo = await createRepo();
    const file = await createFile(repo);
    await AnalysisResult.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      fileId: file._id,
      filePath: file.path,
      language: 'js',
      symbols: [],
      imports: [],
      exports: [],
      calls: [],
    });
    await expect(
      AnalysisResult.create({
        repositoryId: repo._id,
        indexVersionId: 'v1',
        fileId: file._id,
        filePath: file.path,
        language: 'js',
        symbols: [],
        imports: [],
        exports: [],
        calls: [],
      })
    ).rejects.toThrow();
  });
});

describe('Repository schema extensions', () => {
  test('new analysis fields exist with defaults', async () => {
    const repo = await createRepo();
    expect(repo.activeAnalysisVersionId).toBeUndefined();
    expect(repo.analysisStatus).toBe('none');
    expect(repo.deletionRequestedAt).toBeUndefined();
  });
});
