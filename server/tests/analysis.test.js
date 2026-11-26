// server/tests/analysis.test.js
/**
 * Test suite for Analysis REST APIs (Milestone 3, Phase 7).
 *
 * Covers:
 * 1. Status before analysis.
 * 2. Running analysis status.
 * 3. Failed analysis with old published results (staleResults=true).
 * 4. Successful analysis status.
 * 5. File result retrieval.
 * 6. Missing and invalid paths.
 * 7. Path traversal rejection.
 * 8. Symbol filtering and pagination.
 * 9. Invalid symbol kind.
 * 10. Dependency filtering for resolved/unresolved imports.
 * 11. CommonJS and ESM dependencies.
 * 12. Call filtering by callee and callType.
 * 13. Invalid query parameters.
 * 14. Pagination limits.
 * 15. Unauthenticated requests.
 * 16. Wrong-owner requests.
 * 17. Missing repositories and invalid repository IDs.
 * 18. No published analysis (404 on data endpoints).
 * 19. Ensuring all endpoints return only the active published version (never unpublished versions).
 */

'use strict';

const supertest = require('supertest');
const http = require('http');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { app } = require('../index');

const request = supertest(http.createServer(app));
const Repository = require('../models/Repository');
const AnalysisJob = require('../models/AnalysisJob');
const AnalysisResult = require('../models/AnalysisResult');
const File = require('../models/File');
const User = require('../models/User');

const { awaitWorkerSettlement, close: closeWorkerPool } = require('../services/analysisWorkerPool');

let mongo;
let userA;
let cookieA;
let userB;
let cookieB;

async function registerAndLogin(name, emailPrefix) {
  const email = `${emailPrefix}-${Date.now()}-${Math.random()}@test.com`;
  const res = await request
    .post('/api/auth/register')
    .send({ name, email, password: 'Pass123!Auth' })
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
  await AnalysisJob.deleteMany({});
  await AnalysisResult.deleteMany({});
  await File.deleteMany({});

  const authA = await registerAndLogin('UserA', 'userA');
  userA = authA.user;
  cookieA = authA.cookie;

  const authB = await registerAndLogin('UserB', 'userB');
  userB = authB.user;
  cookieB = authB.cookie;
});

describe('Analysis REST APIs (Phase 7)', () => {

  // -------------------------------------------------------------------------
  // 1. Status before analysis
  // -------------------------------------------------------------------------
  test('1. Status before analysis returns 200 with none status and zero counts', async () => {
    const repo = await Repository.create({
      owner: userA._id,
      githubOwner: 'octocat',
      githubRepo: 'hello-world',
      name: 'hello-world',
      defaultBranch: 'main',
      analysisStatus: 'none',
    });

    const res = await request
      .get(`/api/repositories/${repo._id}/analysis/status`)
      .set('Cookie', cookieA)
      .expect(200);

    expect(res.body).toMatchObject({
      analysisStatus: 'none',
      activeAnalysisVersionId: null,
      pendingAnalysisVersionId: null,
      filesTotal: 0,
      filesAnalysed: 0,
      filesSkipped: 0,
      startedAt: null,
      completedAt: null,
      errorCode: null,
      errorMessage: null,
      staleResults: false,
    });
  });

  // -------------------------------------------------------------------------
  // 2. Running analysis status
  // -------------------------------------------------------------------------
  test('2. Running analysis returns 200 with job progress from pendingAnalysisVersionId', async () => {
    const repo = await Repository.create({
      owner: userA._id,
      githubOwner: 'octocat',
      githubRepo: 'hello-world',
      name: 'hello-world',
      defaultBranch: 'main',
      analysisStatus: 'running',
      pendingAnalysisVersionId: 'v1',
    });

    const startedAt = new Date(Date.now() - 5000);
    await AnalysisJob.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      commitSha: 'c1',
      status: 'running',
      filesTotal: 15,
      filesAnalysed: 7,
      filesSkipped: 1,
      startedAt,
    });

    const res = await request
      .get(`/api/repositories/${repo._id}/analysis/status`)
      .set('Cookie', cookieA)
      .expect(200);

    expect(res.body).toMatchObject({
      analysisStatus: 'running',
      activeAnalysisVersionId: null,
      pendingAnalysisVersionId: 'v1',
      filesTotal: 15,
      filesAnalysed: 7,
      filesSkipped: 1,
      staleResults: false,
    });
    expect(new Date(res.body.startedAt).toISOString()).toBe(startedAt.toISOString());
  });

  // -------------------------------------------------------------------------
  // 3. Failed analysis with old published results
  // -------------------------------------------------------------------------
  test('3. Failed analysis with previous published version returns staleResults=true and serves v1 data', async () => {
    const repo = await Repository.create({
      owner: userA._id,
      githubOwner: 'octocat',
      githubRepo: 'hello-world',
      name: 'hello-world',
      defaultBranch: 'main',
      activeAnalysisVersionId: 'v1',
      pendingAnalysisVersionId: 'v2',
      analysisStatus: 'failed',
      analysisErrorCode: 'SOURCE_TOO_LARGE',
      analysisError: 'Repository source size exceeds 50 MB limit',
    });

    await AnalysisJob.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      commitSha: 'c1',
      status: 'completed',
    });

    await AnalysisJob.create({
      repositoryId: repo._id,
      indexVersionId: 'v2',
      commitSha: 'c2',
      status: 'failed',
      errorCode: 'SOURCE_TOO_LARGE',
      errorMessage: 'Repository source size exceeds 50 MB limit',
    });

    // Create v1 analysis result
    const fileId = new mongoose.Types.ObjectId();
    await AnalysisResult.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      fileId,
      filePath: 'src/main.js',
      language: 'js',
      symbols: [{ name: 'app', kind: 'function', startLine: 1, endLine: 5, startColumn: 0, endColumn: 1, startOffset: 0, endOffset: 20 }],
      imports: [],
      exports: [],
      calls: [],
    });

    // Check status
    const statusRes = await request
      .get(`/api/repositories/${repo._id}/analysis/status`)
      .set('Cookie', cookieA)
      .expect(200);

    expect(statusRes.body).toMatchObject({
      analysisStatus: 'failed',
      activeAnalysisVersionId: 'v1',
      pendingAnalysisVersionId: 'v2',
      errorCode: 'SOURCE_TOO_LARGE',
      errorMessage: 'Repository source size exceeds 50 MB limit',
      staleResults: true,
    });

    // Data endpoint continues serving v1 with staleResults=true
    const fileRes = await request
      .get(`/api/repositories/${repo._id}/analysis/files?path=src/main.js`)
      .set('Cookie', cookieA)
      .expect(200);

    expect(fileRes.body).toMatchObject({
      analysisVersionId: 'v1',
      sourceCommitSha: 'c1',
      analysisStatus: 'failed',
      staleResults: true,
      filePath: 'src/main.js',
    });
  });

  // -------------------------------------------------------------------------
  // 4. Successful analysis status
  // -------------------------------------------------------------------------
  test('4. Successful analysis returns 200 with completed status and staleResults=false', async () => {
    const repo = await Repository.create({
      owner: userA._id,
      githubOwner: 'octocat',
      githubRepo: 'hello-world',
      name: 'hello-world',
      defaultBranch: 'main',
      activeAnalysisVersionId: 'v1',
      analysisStatus: 'completed',
    });

    const startedAt = new Date(Date.now() - 10000);
    const completedAt = new Date(Date.now() - 1000);
    await AnalysisJob.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      commitSha: 'c1',
      status: 'completed',
      filesTotal: 20,
      filesAnalysed: 20,
      filesSkipped: 0,
      startedAt,
      completedAt,
    });

    const res = await request
      .get(`/api/repositories/${repo._id}/analysis/status`)
      .set('Cookie', cookieA)
      .expect(200);

    expect(res.body).toMatchObject({
      analysisStatus: 'completed',
      activeAnalysisVersionId: 'v1',
      pendingAnalysisVersionId: null,
      filesTotal: 20,
      filesAnalysed: 20,
      filesSkipped: 0,
      staleResults: false,
    });
    expect(new Date(res.body.completedAt).toISOString()).toBe(completedAt.toISOString());
  });

  // -------------------------------------------------------------------------
  // 5. File result retrieval
  // -------------------------------------------------------------------------
  test('5. File analysis returns complete AnalysisResult for published version', async () => {
    const repo = await Repository.create({
      owner: userA._id,
      githubOwner: 'octocat',
      githubRepo: 'hello-world',
      name: 'hello-world',
      defaultBranch: 'main',
      activeAnalysisVersionId: 'v1',
      analysisStatus: 'completed',
    });

    await AnalysisJob.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      commitSha: 'c1',
      status: 'completed',
    });

    const fileId = new mongoose.Types.ObjectId();
    await AnalysisResult.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      fileId,
      filePath: 'src/App.jsx',
      language: 'jsx',
      parseError: null,
      symbolsTruncated: false,
      callsTruncated: false,
      importsTruncated: false,
      exportsTruncated: false,
      symbols: [
        { name: 'App', kind: 'reactComponent', startLine: 1, endLine: 20, startColumn: 0, endColumn: 1, startOffset: 0, endOffset: 300, isExported: true },
      ],
      imports: [
        { source: 'react', importedName: 'useState', localName: 'useState', kind: 'named', moduleType: 'esm', isRelative: false, resolvedPath: null, line: 1 },
      ],
      exports: [
        { exportedName: 'default', localName: 'App', kind: 'default', moduleType: 'esm', line: 20 },
      ],
      calls: [
        { callee: 'useState', callType: 'direct', startLine: 2, endLine: 2, startColumn: 25, endColumn: 36, startOffset: 50, endOffset: 61 },
      ],
    });

    const res = await request
      .get(`/api/repositories/${repo._id}/analysis/files?path=src/App.jsx`)
      .set('Cookie', cookieA)
      .expect(200);

    expect(res.body).toMatchObject({
      analysisVersionId: 'v1',
      sourceCommitSha: 'c1',
      analysisStatus: 'completed',
      staleResults: false,
      filePath: 'src/App.jsx',
      language: 'jsx',
    });
    expect(res.body.symbols).toHaveLength(1);
    expect(res.body.symbols[0].name).toBe('App');
    expect(res.body.imports).toHaveLength(1);
    expect(res.body.exports).toHaveLength(1);
    expect(res.body.calls).toHaveLength(1);

    // Non-existent file path returns 404
    await request
      .get(`/api/repositories/${repo._id}/analysis/files?path=src/NonExistent.js`)
      .set('Cookie', cookieA)
      .expect(404);
  });

  // -------------------------------------------------------------------------
  // 6. Missing and invalid paths
  // -------------------------------------------------------------------------
  test('6. Missing, empty, absolute or oversized paths are rejected with 400', async () => {
    const repo = await Repository.create({
      owner: userA._id,
      githubOwner: 'octocat',
      githubRepo: 'hello-world',
      name: 'hello-world',
      defaultBranch: 'main',
      activeAnalysisVersionId: 'v1',
    });

    // Missing path query parameter
    await request
      .get(`/api/repositories/${repo._id}/analysis/files`)
      .set('Cookie', cookieA)
      .expect(400);

    // Empty path query parameter
    await request
      .get(`/api/repositories/${repo._id}/analysis/files?path=`)
      .set('Cookie', cookieA)
      .expect(400);

    // Whitespace only
    await request
      .get(`/api/repositories/${repo._id}/analysis/files?path=%20%20`)
      .set('Cookie', cookieA)
      .expect(400);

    // Absolute POSIX path
    await request
      .get(`/api/repositories/${repo._id}/analysis/files?path=/src/App.jsx`)
      .set('Cookie', cookieA)
      .expect(400);

    // Windows drive path
    await request
      .get(`/api/repositories/${repo._id}/analysis/files?path=C:/src/App.jsx`)
      .set('Cookie', cookieA)
      .expect(400);

    // Backslashes
    await request
      .get(`/api/repositories/${repo._id}/analysis/files?path=src\\App.jsx`)
      .set('Cookie', cookieA)
      .expect(400);

    // Oversized path (> 1024 chars)
    const longPath = 'a/'.repeat(513) + 'file.js';
    await request
      .get(`/api/repositories/${repo._id}/analysis/files?path=${encodeURIComponent(longPath)}`)
      .set('Cookie', cookieA)
      .expect(400);
  });

  // -------------------------------------------------------------------------
  // 7. Path traversal rejection
  // -------------------------------------------------------------------------
  test('7. Path traversal components (..) are rejected with 400', async () => {
    const repo = await Repository.create({
      owner: userA._id,
      githubOwner: 'octocat',
      githubRepo: 'hello-world',
      name: 'hello-world',
      defaultBranch: 'main',
      activeAnalysisVersionId: 'v1',
    });

    // Traversal at start
    await request
      .get(`/api/repositories/${repo._id}/analysis/files?path=../etc/passwd`)
      .set('Cookie', cookieA)
      .expect(400);

    // Traversal in middle
    await request
      .get(`/api/repositories/${repo._id}/analysis/files?path=src/../../secret.js`)
      .set('Cookie', cookieA)
      .expect(400);

    // Dot component
    await request
      .get(`/api/repositories/${repo._id}/analysis/files?path=src/./App.js`)
      .set('Cookie', cookieA)
      .expect(400);

    // Double slash
    await request
      .get(`/api/repositories/${repo._id}/analysis/files?path=src//App.js`)
      .set('Cookie', cookieA)
      .expect(400);
  });

  // -------------------------------------------------------------------------
  // 8. Symbol filtering and pagination
  // -------------------------------------------------------------------------
  test('8. Symbol endpoint filters by kind and paginates using MongoDB aggregation', async () => {
    const repo = await Repository.create({
      owner: userA._id,
      githubOwner: 'octocat',
      githubRepo: 'hello-world',
      name: 'hello-world',
      defaultBranch: 'main',
      activeAnalysisVersionId: 'v1',
      analysisStatus: 'completed',
    });

    await AnalysisJob.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      commitSha: 'c1',
      status: 'completed',
    });

    const fileId = new mongoose.Types.ObjectId();
    await AnalysisResult.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      fileId,
      filePath: 'src/components.jsx',
      language: 'jsx',
      symbols: [
        { name: 'Button', kind: 'reactComponent', startLine: 1, endLine: 10, startColumn: 0, endColumn: 1, startOffset: 0, endOffset: 50 },
        { name: 'Card', kind: 'reactComponent', startLine: 11, endLine: 20, startColumn: 0, endColumn: 1, startOffset: 60, endOffset: 120 },
        { name: 'helper', kind: 'function', startLine: 21, endLine: 25, startColumn: 0, endColumn: 1, startOffset: 130, endOffset: 160 },
        { name: 'calculate', kind: 'arrowFunction', startLine: 26, endLine: 30, startColumn: 0, endColumn: 1, startOffset: 170, endOffset: 200 },
        { name: 'Service', kind: 'class', startLine: 31, endLine: 40, startColumn: 0, endColumn: 1, startOffset: 210, endOffset: 300 },
        { name: 'run', kind: 'method', className: 'Service', startLine: 32, endLine: 35, startColumn: 2, endColumn: 3, startOffset: 230, endOffset: 260 },
      ],
      imports: [],
      exports: [],
      calls: [],
    });

    // Filter by kind=reactComponent with pagination
    const res = await request
      .get(`/api/repositories/${repo._id}/analysis/symbols?kind=reactComponent&page=1&limit=1`)
      .set('Cookie', cookieA)
      .expect(200);

    expect(res.body).toMatchObject({
      analysisVersionId: 'v1',
      analysisStatus: 'completed',
      staleResults: false,
      page: 1,
      limit: 1,
      total: 2,
      totalPages: 2,
    });
    expect(res.body.symbols).toHaveLength(1);
    expect(res.body.symbols[0].name).toBe('Button');
    expect(res.body.symbols[0].filePath).toBe('src/components.jsx');

    // Page 2
    const resP2 = await request
      .get(`/api/repositories/${repo._id}/analysis/symbols?kind=reactComponent&page=2&limit=1`)
      .set('Cookie', cookieA)
      .expect(200);

    expect(resP2.body.symbols).toHaveLength(1);
    expect(resP2.body.symbols[0].name).toBe('Card');

    // All symbols without kind filter
    const allRes = await request
      .get(`/api/repositories/${repo._id}/analysis/symbols?limit=50`)
      .set('Cookie', cookieA)
      .expect(200);

    expect(allRes.body.total).toBe(6);
    expect(allRes.body.symbols).toHaveLength(6);
  });

  // -------------------------------------------------------------------------
  // 9. Invalid symbol kind
  // -------------------------------------------------------------------------
  test('9. Invalid symbol kind is rejected with 400', async () => {
    const repo = await Repository.create({
      owner: userA._id,
      githubOwner: 'octocat',
      githubRepo: 'hello-world',
      name: 'hello-world',
      defaultBranch: 'main',
      activeAnalysisVersionId: 'v1',
    });

    await request
      .get(`/api/repositories/${repo._id}/analysis/symbols?kind=invalidKind`)
      .set('Cookie', cookieA)
      .expect(400);
  });

  // -------------------------------------------------------------------------
  // 10. Dependency filtering for resolved/unresolved imports
  // -------------------------------------------------------------------------
  test('10. Dependency endpoint filters resolved vs unresolved dependencies', async () => {
    const repo = await Repository.create({
      owner: userA._id,
      githubOwner: 'octocat',
      githubRepo: 'hello-world',
      name: 'hello-world',
      defaultBranch: 'main',
      activeAnalysisVersionId: 'v1',
      analysisStatus: 'completed',
    });

    const fileId = new mongoose.Types.ObjectId();
    await AnalysisResult.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      fileId,
      filePath: 'src/index.js',
      language: 'js',
      symbols: [],
      imports: [
        { source: 'react', importedName: 'default', localName: 'React', kind: 'default', moduleType: 'esm', isRelative: false, resolvedPath: null, line: 1 },
        { source: './utils', importedName: 'format', localName: 'format', kind: 'named', moduleType: 'esm', isRelative: true, resolvedPath: 'src/utils.js', line: 2 },
        { source: 'lodash', importedName: 'map', localName: 'map', kind: 'named', moduleType: 'esm', isRelative: false, resolvedPath: null, line: 3 },
      ],
      exports: [],
      calls: [],
    });

    // resolved=true -> intra-repo resolved only
    const resolvedRes = await request
      .get(`/api/repositories/${repo._id}/analysis/dependencies?resolved=true`)
      .set('Cookie', cookieA)
      .expect(200);

    expect(resolvedRes.body.total).toBe(1);
    expect(resolvedRes.body.dependencies[0].source).toBe('./utils');
    expect(resolvedRes.body.dependencies[0].resolvedPath).toBe('src/utils.js');

    // resolved=false -> external / unresolved only
    const unresolvedRes = await request
      .get(`/api/repositories/${repo._id}/analysis/dependencies?resolved=false`)
      .set('Cookie', cookieA)
      .expect(200);

    expect(unresolvedRes.body.total).toBe(2);
    const sources = unresolvedRes.body.dependencies.map(d => d.source);
    expect(sources).toContain('react');
    expect(sources).toContain('lodash');

    // omitted -> all dependencies (resolved and unresolved)
    const allRes = await request
      .get(`/api/repositories/${repo._id}/analysis/dependencies`)
      .set('Cookie', cookieA)
      .expect(200);

    expect(allRes.body.total).toBe(3);
  });

  // -------------------------------------------------------------------------
  // 11. CommonJS and ESM dependencies
  // -------------------------------------------------------------------------
  test('11. Dependency endpoint includes both ESM and CommonJS imports', async () => {
    const repo = await Repository.create({
      owner: userA._id,
      githubOwner: 'octocat',
      githubRepo: 'hello-world',
      name: 'hello-world',
      defaultBranch: 'main',
      activeAnalysisVersionId: 'v1',
    });

    const fileId = new mongoose.Types.ObjectId();
    await AnalysisResult.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      fileId,
      filePath: 'src/mixed.js',
      language: 'js',
      symbols: [],
      imports: [
        { source: 'express', importedName: null, localName: 'express', kind: 'require', moduleType: 'cjs', isRelative: false, resolvedPath: null, line: 1 },
        { source: 'dotenv', importedName: 'config', localName: 'config', kind: 'named', moduleType: 'esm', isRelative: false, resolvedPath: null, line: 2 },
      ],
      exports: [],
      calls: [],
    });

    const res = await request
      .get(`/api/repositories/${repo._id}/analysis/dependencies`)
      .set('Cookie', cookieA)
      .expect(200);

    expect(res.body.total).toBe(2);
    const moduleTypes = res.body.dependencies.map(d => d.moduleType);
    expect(moduleTypes).toContain('cjs');
    expect(moduleTypes).toContain('esm');
  });

  // -------------------------------------------------------------------------
  // 12. Call filtering by callee and callType
  // -------------------------------------------------------------------------
  test('12. Calls endpoint filters by callee name and callType', async () => {
    const repo = await Repository.create({
      owner: userA._id,
      githubOwner: 'octocat',
      githubRepo: 'hello-world',
      name: 'hello-world',
      defaultBranch: 'main',
      activeAnalysisVersionId: 'v1',
    });

    const fileId = new mongoose.Types.ObjectId();
    await AnalysisResult.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      fileId,
      filePath: 'src/app.js',
      language: 'js',
      symbols: [],
      imports: [],
      exports: [],
      calls: [
        { callee: 'useState', callType: 'direct', startLine: 5, endLine: 5, startColumn: 10, endColumn: 20, startOffset: 50, endOffset: 60 },
        { callee: 'useEffect', callType: 'direct', startLine: 10, endLine: 12, startColumn: 2, endColumn: 5, startOffset: 100, endOffset: 150 },
        { callee: 'map', callType: 'method', startLine: 15, endLine: 15, startColumn: 8, endColumn: 15, startOffset: 200, endOffset: 210 },
        { callee: 'Worker', callType: 'new', startLine: 20, endLine: 20, startColumn: 12, endColumn: 22, startOffset: 300, endOffset: 310 },
      ],
    });

    // Filter by callee=useState
    const calleeRes = await request
      .get(`/api/repositories/${repo._id}/analysis/calls?callee=useState`)
      .set('Cookie', cookieA)
      .expect(200);

    expect(calleeRes.body.total).toBe(1);
    expect(calleeRes.body.calls[0].callee).toBe('useState');
    expect(calleeRes.body.calls[0].callType).toBe('direct');

    // Filter by callType=method
    const methodRes = await request
      .get(`/api/repositories/${repo._id}/analysis/calls?callType=method`)
      .set('Cookie', cookieA)
      .expect(200);

    expect(methodRes.body.total).toBe(1);
    expect(methodRes.body.calls[0].callee).toBe('map');

    // Filter by callType=new
    const newRes = await request
      .get(`/api/repositories/${repo._id}/analysis/calls?callType=new`)
      .set('Cookie', cookieA)
      .expect(200);

    expect(newRes.body.total).toBe(1);
    expect(newRes.body.calls[0].callee).toBe('Worker');
  });

  // -------------------------------------------------------------------------
  // 13. Invalid query parameters
  // -------------------------------------------------------------------------
  test('13. Invalid query parameters return 400', async () => {
    const repo = await Repository.create({
      owner: userA._id,
      githubOwner: 'octocat',
      githubRepo: 'hello-world',
      name: 'hello-world',
      defaultBranch: 'main',
      activeAnalysisVersionId: 'v1',
    });

    // Invalid callType
    await request
      .get(`/api/repositories/${repo._id}/analysis/calls?callType=unknownCall`)
      .set('Cookie', cookieA)
      .expect(400);

    // Invalid resolved parameter
    await request
      .get(`/api/repositories/${repo._id}/analysis/dependencies?resolved=notBoolean`)
      .set('Cookie', cookieA)
      .expect(400);

    // Negative page
    await request
      .get(`/api/repositories/${repo._id}/analysis/symbols?page=-1`)
      .set('Cookie', cookieA)
      .expect(400);

    // Non-integer page
    await request
      .get(`/api/repositories/${repo._id}/analysis/symbols?page=abc`)
      .set('Cookie', cookieA)
      .expect(400);

    // Zero limit
    await request
      .get(`/api/repositories/${repo._id}/analysis/symbols?limit=0`)
      .set('Cookie', cookieA)
      .expect(400);
  });

  // -------------------------------------------------------------------------
  // 14. Pagination limits
  // -------------------------------------------------------------------------
  test('14. Pagination limits enforce maximum bounds with 400', async () => {
    const repo = await Repository.create({
      owner: userA._id,
      githubOwner: 'octocat',
      githubRepo: 'hello-world',
      name: 'hello-world',
      defaultBranch: 'main',
      activeAnalysisVersionId: 'v1',
    });

    // Symbols max limit: 200 -> 201 returns 400
    await request
      .get(`/api/repositories/${repo._id}/analysis/symbols?limit=201`)
      .set('Cookie', cookieA)
      .expect(400);

    // Calls max limit: 200 -> 201 returns 400
    await request
      .get(`/api/repositories/${repo._id}/analysis/calls?limit=201`)
      .set('Cookie', cookieA)
      .expect(400);

    // Dependencies max limit: 500 -> 501 returns 400
    await request
      .get(`/api/repositories/${repo._id}/analysis/dependencies?limit=501`)
      .set('Cookie', cookieA)
      .expect(400);
  });

  // -------------------------------------------------------------------------
  // 15. Unauthenticated requests
  // -------------------------------------------------------------------------
  test('15. Unauthenticated requests return 401 across all endpoints', async () => {
    const repo = await Repository.create({
      owner: userA._id,
      githubOwner: 'octocat',
      githubRepo: 'hello-world',
      name: 'hello-world',
      defaultBranch: 'main',
      activeAnalysisVersionId: 'v1',
    });

    await request.get(`/api/repositories/${repo._id}/analysis/status`).expect(401);
    await request.get(`/api/repositories/${repo._id}/analysis/files?path=src/App.jsx`).expect(401);
    await request.get(`/api/repositories/${repo._id}/analysis/symbols`).expect(401);
    await request.get(`/api/repositories/${repo._id}/analysis/dependencies`).expect(401);
    await request.get(`/api/repositories/${repo._id}/analysis/calls`).expect(401);
  });

  // -------------------------------------------------------------------------
  // 16. Wrong-owner requests
  // -------------------------------------------------------------------------
  test('16. Non-owner requests return 403 Forbidden', async () => {
    const repo = await Repository.create({
      owner: userA._id,
      githubOwner: 'octocat',
      githubRepo: 'hello-world',
      name: 'hello-world',
      defaultBranch: 'main',
      activeAnalysisVersionId: 'v1',
    });

    // UserB tries to access UserA's repository
    await request
      .get(`/api/repositories/${repo._id}/analysis/status`)
      .set('Cookie', cookieB)
      .expect(403);

    await request
      .get(`/api/repositories/${repo._id}/analysis/files?path=src/App.jsx`)
      .set('Cookie', cookieB)
      .expect(403);

    await request
      .get(`/api/repositories/${repo._id}/analysis/symbols`)
      .set('Cookie', cookieB)
      .expect(403);

    await request
      .get(`/api/repositories/${repo._id}/analysis/dependencies`)
      .set('Cookie', cookieB)
      .expect(403);

    await request
      .get(`/api/repositories/${repo._id}/analysis/calls`)
      .set('Cookie', cookieB)
      .expect(403);
  });

  // -------------------------------------------------------------------------
  // 17. Missing repositories and invalid repository IDs
  // -------------------------------------------------------------------------
  test('17. Missing repositories return 404, invalid repository IDs return 400', async () => {
    const randomId = new mongoose.Types.ObjectId();

    await request
      .get(`/api/repositories/${randomId}/analysis/status`)
      .set('Cookie', cookieA)
      .expect(404);

    await request
      .get('/api/repositories/not-a-valid-id/analysis/status')
      .set('Cookie', cookieA)
      .expect(400);

    await request
      .get('/api/repositories/not-a-valid-id/analysis/files?path=src/App.jsx')
      .set('Cookie', cookieA)
      .expect(400);
  });

  // -------------------------------------------------------------------------
  // 18. No published analysis (404 on data endpoints)
  // -------------------------------------------------------------------------
  test('18. Data endpoints return 404 when no published analysis exists, while status returns 200', async () => {
    const repo = await Repository.create({
      owner: userA._id,
      githubOwner: 'octocat',
      githubRepo: 'hello-world',
      name: 'hello-world',
      defaultBranch: 'main',
      analysisStatus: 'running', // in progress, but no activeAnalysisVersionId published yet
      pendingAnalysisVersionId: 'v1',
    });

    // Status returns 200
    await request
      .get(`/api/repositories/${repo._id}/analysis/status`)
      .set('Cookie', cookieA)
      .expect(200);

    // All data endpoints return 404
    await request
      .get(`/api/repositories/${repo._id}/analysis/files?path=src/App.jsx`)
      .set('Cookie', cookieA)
      .expect(404);

    await request
      .get(`/api/repositories/${repo._id}/analysis/symbols`)
      .set('Cookie', cookieA)
      .expect(404);

    await request
      .get(`/api/repositories/${repo._id}/analysis/dependencies`)
      .set('Cookie', cookieA)
      .expect(404);

    await request
      .get(`/api/repositories/${repo._id}/analysis/calls`)
      .set('Cookie', cookieA)
      .expect(404);
  });

  // -------------------------------------------------------------------------
  // 19. Ensuring all endpoints return only the active published version
  // -------------------------------------------------------------------------
  test('19. All data endpoints query only activeAnalysisVersionId and never expose unpublished data', async () => {
    const repo = await Repository.create({
      owner: userA._id,
      githubOwner: 'octocat',
      githubRepo: 'hello-world',
      name: 'hello-world',
      defaultBranch: 'main',
      activeAnalysisVersionId: 'v1',
      pendingAnalysisVersionId: 'v2', // v2 in progress
      analysisStatus: 'running',
    });

    await AnalysisJob.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      commitSha: 'c1',
      status: 'completed',
    });

    await AnalysisJob.create({
      repositoryId: repo._id,
      indexVersionId: 'v2',
      commitSha: 'c2',
      status: 'running',
    });

    // Version 1 (published) document
    await AnalysisResult.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      fileId: new mongoose.Types.ObjectId(),
      filePath: 'src/feature.js',
      language: 'js',
      symbols: [{ name: 'v1Symbol', kind: 'function', startLine: 1, endLine: 2, startColumn: 0, endColumn: 1, startOffset: 0, endOffset: 10 }],
      imports: [{ source: './v1Dep', importedName: 'v1', localName: 'v1', kind: 'named', moduleType: 'esm', isRelative: true, resolvedPath: 'src/v1Dep.js', line: 1 }],
      exports: [],
      calls: [{ callee: 'v1Callee', callType: 'direct', startLine: 2, endLine: 2, startColumn: 0, endColumn: 5, startOffset: 5, endOffset: 10 }],
    });

    // Version 2 (unpublished/in-progress) document
    await AnalysisResult.create({
      repositoryId: repo._id,
      indexVersionId: 'v2',
      fileId: new mongoose.Types.ObjectId(),
      filePath: 'src/feature.js',
      language: 'js',
      symbols: [{ name: 'v2UnpublishedSymbol', kind: 'function', startLine: 1, endLine: 2, startColumn: 0, endColumn: 1, startOffset: 0, endOffset: 10 }],
      imports: [{ source: './v2Dep', importedName: 'v2', localName: 'v2', kind: 'named', moduleType: 'esm', isRelative: true, resolvedPath: 'src/v2Dep.js', line: 1 }],
      exports: [],
      calls: [{ callee: 'v2UnpublishedCallee', callType: 'direct', startLine: 2, endLine: 2, startColumn: 0, endColumn: 5, startOffset: 5, endOffset: 10 }],
    });

    // 1. Files endpoint: returns only v1
    const fileRes = await request
      .get(`/api/repositories/${repo._id}/analysis/files?path=src/feature.js`)
      .set('Cookie', cookieA)
      .expect(200);

    expect(fileRes.body.analysisVersionId).toBe('v1');
    expect(fileRes.body.staleResults).toBe(true);
    expect(fileRes.body.symbols[0].name).toBe('v1Symbol');

    // 2. Symbols endpoint: returns only v1
    const symbolsRes = await request
      .get(`/api/repositories/${repo._id}/analysis/symbols`)
      .set('Cookie', cookieA)
      .expect(200);

    expect(symbolsRes.body.analysisVersionId).toBe('v1');
    expect(symbolsRes.body.symbols).toHaveLength(1);
    expect(symbolsRes.body.symbols[0].name).toBe('v1Symbol');

    // 3. Dependencies endpoint: returns only v1
    const depsRes = await request
      .get(`/api/repositories/${repo._id}/analysis/dependencies`)
      .set('Cookie', cookieA)
      .expect(200);

    expect(depsRes.body.analysisVersionId).toBe('v1');
    expect(depsRes.body.dependencies).toHaveLength(1);
    expect(depsRes.body.dependencies[0].source).toBe('./v1Dep');

    // 4. Calls endpoint: returns only v1
    const callsRes = await request
      .get(`/api/repositories/${repo._id}/analysis/calls`)
      .set('Cookie', cookieA)
      .expect(200);

    expect(callsRes.body.analysisVersionId).toBe('v1');
    expect(callsRes.body.calls).toHaveLength(1);
    expect(callsRes.body.calls[0].callee).toBe('v1Callee');
  });
});
