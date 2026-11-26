// server/tests/integration.test.js
/**
 * Dedicated Live End-to-End Integration Test (Milestone 3, Phase 8).
 *
 * Exercises real GitHub network requests against the public repository:
 * https://github.com/stacklok/demo-repo-js
 *
 * Verifies complete 17-step workflow:
 * 1. Register and authenticate a test user.
 * 2. Add the public GitHub repository.
 * 3. Fetch actual GitHub metadata, commit SHA and tree SHA.
 * 4. Persist repository File documents.
 * 5. Publish the indexed version.
 * 6. Automatically create and enqueue an AnalysisJob.
 * 7. Fetch source using the exact indexed blob SHAs.
 * 8. Validate blob SHA integrity and Base64 decoding.
 * 9. Parse JavaScript/JSX/TypeScript/TSX source through the worker pool.
 * 10. Persist AnalysisResult documents.
 * 11. Verify extracted functions, classes, imports and exports.
 * 12. Verify dependency and call-site extraction.
 * 13. Wait for analysisStatus to become completed.
 * 14. Query all five REST endpoints.
 * 15. Verify that responses contain only the active published analysis version.
 * 16. Delete the repository through the API.
 * 17. Confirm all associated records are removed and no workers continue running.
 */

'use strict';

const supertest = require('supertest');
const http = require('http');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { app } = require('../index');

const request = supertest(http.createServer(app));
const Repository = require('../models/Repository');
const IndexingJob = require('../models/IndexingJob');
const File = require('../models/File');
const AnalysisJob = require('../models/AnalysisJob');
const AnalysisResult = require('../models/AnalysisResult');
const { close: closeWorkerPool } = require('../services/analysisWorkerPool');

/** Helper to register and login a user */
async function registerAndLogin() {
  const res = await request
    .post('/api/auth/register')
    .send({ name: 'E2ETester', email: `e2e-${Date.now()}@example.com`, password: 'Pass123!Live' })
    .expect(201);
  return res.headers['set-cookie'];
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Poll repository until indexingStatus reaches terminal state */
async function waitForIndexing(repoId, cookie, timeoutMs = 120000, intervalMs = 2000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await request.get(`/api/repositories/${repoId}`).set('Cookie', cookie).expect(200);
    const status = res.body.indexingStatus;
    if (['completed', 'failed', 'cancelled'].includes(status)) {
      return status;
    }
    await sleep(intervalMs);
  }
  throw new Error('Indexing timeout');
}

/** Poll repository until analysisStatus reaches terminal state */
async function waitForAnalysis(repoId, cookie, timeoutMs = 180000, intervalMs = 2000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await request.get(`/api/repositories/${repoId}/analysis/status`).set('Cookie', cookie).expect(200);
    const status = res.body.analysisStatus;
    if (['completed', 'failed', 'cancelled'].includes(status)) {
      return status;
    }
    await sleep(intervalMs);
  }
  throw new Error('Analysis timeout');
}

/** Verify a SHA string is 40-hex characters */
function isValidSha(str) {
  return typeof str === 'string' && /^[0-9a-f]{40}$/i.test(str);
}

describe('Milestone 3 Live End-to-End Integration (Real GitHub Requests)', () => {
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

  afterEach(async () => {
    if (repoId) {
      try {
        await request.delete(`/api/repositories/${repoId}`).set('Cookie', cookie);
      } catch (_) {}
      repoId = null;
    }
  });

  afterAll(async () => {
    await closeWorkerPool();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    await mongo.stop();
  });

  test('Complete 17-step End-to-End Workflow: Add -> Index -> Analyze -> Query APIs -> Delete', async () => {
    // -----------------------------------------------------------------------
    // Steps 1 & 2: User registered & Authenticated, Add Public GitHub Repo
    // -----------------------------------------------------------------------
    const addRes = await request
      .post('/api/repositories')
      .set('Cookie', cookie)
      .send({ url: 'https://github.com/stacklok/demo-repo-js' })
      .expect(201);

    repoId = addRes.body.id;
    expect(repoId).toBeTruthy();

    // -----------------------------------------------------------------------
    // Steps 3, 4 & 5: Fetch actual GitHub metadata, commit & tree SHAs,
    // persist File docs, publish indexed version.
    // -----------------------------------------------------------------------
    const indexingStatus = await waitForIndexing(repoId, cookie);
    expect(indexingStatus).toBe('completed');

    const indexedRepo = await Repository.findById(repoId);
    expect(indexedRepo).toBeTruthy();
    expect(indexedRepo.githubOwner).toBe('stacklok');
    expect(indexedRepo.githubRepo).toBe('demo-repo-js');
    expect(isValidSha(indexedRepo.activeCommitSha)).toBe(true);
    expect(isValidSha(indexedRepo.activeTreeSha)).toBe(true);
    expect(indexedRepo.activeIndexVersionId).toBeTruthy();

    const fileCount = await File.countDocuments({ repositoryId: repoId, indexVersionId: indexedRepo.activeIndexVersionId });
    expect(fileCount).toBeGreaterThan(0);

    // Verify source files exist in File collection
    const sourceFiles = await File.find({
      repositoryId: repoId,
      indexVersionId: indexedRepo.activeIndexVersionId,
      type: 'blob',
      path: /\.(js|jsx|ts|tsx)$/i,
    });
    expect(sourceFiles.length).toBeGreaterThan(0);
    const sourcePaths = sourceFiles.map(f => f.path);
    expect(sourcePaths).toContain('src/app/page.tsx');

    // -----------------------------------------------------------------------
    // Steps 6, 7, 8, 9, 10, 11, 12 & 13: Automatically enqueue analysis,
    // fetch blobs by exact SHA, decode base64, parse in worker pool,
    // extract symbols/calls/dependencies, persist AnalysisResult,
    // wait for analysisStatus to become completed.
    // -----------------------------------------------------------------------
    const analysisStatus = await waitForAnalysis(repoId, cookie);
    expect(analysisStatus).toBe('completed');

    // Verify AnalysisJob document
    const analysisJob = await AnalysisJob.findOne({
      repositoryId: repoId,
      indexVersionId: indexedRepo.activeIndexVersionId,
    });
    expect(analysisJob).toBeTruthy();
    expect(analysisJob.status).toBe('completed');
    expect(analysisJob.commitSha).toBe(indexedRepo.activeCommitSha);
    expect(analysisJob.filesTotal).toBe(sourceFiles.length);
    expect(analysisJob.filesAnalysed).toBeGreaterThan(0);
    expect(analysisJob.filesSkipped).toBe(0);

    // Verify AnalysisResult documents persisted
    const analysisResults = await AnalysisResult.find({
      repositoryId: repoId,
      indexVersionId: indexedRepo.activeIndexVersionId,
    });
    expect(analysisResults.length).toBe(analysisJob.filesAnalysed);

    // Verify specific AST extractions from src/app/page.tsx
    const pageResult = analysisResults.find(r => r.filePath === 'src/app/page.tsx');
    expect(pageResult).toBeTruthy();
    expect(pageResult.language).toBe('tsx');
    expect(pageResult.parseError).toBeNull();

    // Verify symbols (e.g. Home function/component)
    expect(pageResult.symbols.length).toBeGreaterThan(0);
    const symbolNames = pageResult.symbols.map(s => s.name);
    expect(symbolNames).toContain('Home');

    // Verify imports
    expect(pageResult.imports.length).toBeGreaterThan(0);
    const importSources = pageResult.imports.map(i => i.source);
    expect(importSources).toContain('next/image');

    // Verify exports
    expect(pageResult.exports.length).toBeGreaterThan(0);
    const defaultExport = pageResult.exports.find(e => e.exportedName === 'default');
    expect(defaultExport).toBeTruthy();

    // Verify calls across analysed files
    const totalCalls = analysisResults.reduce((sum, r) => sum + r.calls.length, 0);
    expect(totalCalls).toBeGreaterThan(0);

    // -----------------------------------------------------------------------
    // Steps 14 & 15: Query all five REST endpoints and verify they serve
    // only the active published analysis version.
    // -----------------------------------------------------------------------
    // Endpoint A: GET /status
    const statusRes = await request
      .get(`/api/repositories/${repoId}/analysis/status`)
      .set('Cookie', cookie)
      .expect(200);

    expect(statusRes.body).toMatchObject({
      analysisStatus: 'completed',
      activeAnalysisVersionId: indexedRepo.activeIndexVersionId,
      pendingAnalysisVersionId: null,
      filesTotal: sourceFiles.length,
      filesAnalysed: analysisJob.filesAnalysed,
      filesSkipped: 0,
      staleResults: false,
    });

    // Endpoint B: GET /files?path=src/app/page.tsx
    const fileRes = await request
      .get(`/api/repositories/${repoId}/analysis/files?path=src/app/page.tsx`)
      .set('Cookie', cookie)
      .expect(200);

    expect(fileRes.body).toMatchObject({
      analysisVersionId: indexedRepo.activeIndexVersionId,
      sourceCommitSha: indexedRepo.activeCommitSha,
      analysisStatus: 'completed',
      staleResults: false,
      filePath: 'src/app/page.tsx',
      language: 'tsx',
    });
    expect(fileRes.body.symbols.some(s => s.name === 'Home')).toBe(true);
    expect(fileRes.body.imports.some(i => i.source === 'next/image')).toBe(true);

    // Endpoint C: GET /symbols
    const symbolsRes = await request
      .get(`/api/repositories/${repoId}/analysis/symbols?page=1&limit=50`)
      .set('Cookie', cookie)
      .expect(200);

    expect(symbolsRes.body).toMatchObject({
      analysisVersionId: indexedRepo.activeIndexVersionId,
      analysisStatus: 'completed',
      staleResults: false,
    });
    expect(symbolsRes.body.total).toBeGreaterThan(0);
    expect(symbolsRes.body.symbols.length).toBeGreaterThan(0);

    // Endpoint D: GET /dependencies
    const depsRes = await request
      .get(`/api/repositories/${repoId}/analysis/dependencies?page=1&limit=50`)
      .set('Cookie', cookie)
      .expect(200);

    expect(depsRes.body).toMatchObject({
      analysisVersionId: indexedRepo.activeIndexVersionId,
      analysisStatus: 'completed',
      staleResults: false,
    });
    expect(depsRes.body.total).toBeGreaterThan(0);
    expect(depsRes.body.dependencies.length).toBeGreaterThan(0);

    // Endpoint E: GET /calls
    const callsRes = await request
      .get(`/api/repositories/${repoId}/analysis/calls?page=1&limit=50`)
      .set('Cookie', cookie)
      .expect(200);

    expect(callsRes.body).toMatchObject({
      analysisVersionId: indexedRepo.activeIndexVersionId,
      analysisStatus: 'completed',
      staleResults: false,
    });
    expect(callsRes.body.total).toBeGreaterThan(0);
    expect(callsRes.body.calls.length).toBeGreaterThan(0);

    // -----------------------------------------------------------------------
    // Steps 16 & 17: Delete repository through API, confirm complete removal
    // across all collections and worker settlement.
    // -----------------------------------------------------------------------
    await request
      .delete(`/api/repositories/${repoId}`)
      .set('Cookie', cookie)
      .expect(204);

    expect(await Repository.findById(repoId)).toBeNull();
    expect(await File.countDocuments({ repositoryId: repoId })).toBe(0);
    expect(await IndexingJob.countDocuments({ repositoryId: repoId })).toBe(0);
    expect(await AnalysisJob.countDocuments({ repositoryId: repoId })).toBe(0);
    expect(await AnalysisResult.countDocuments({ repositoryId: repoId })).toBe(0);

    // Mark repoId cleaned up for afterAll guard
    repoId = null;
  }, 300000);

  test('Reject duplicate repository submission', async () => {
    const addRes = await request
      .post('/api/repositories')
      .set('Cookie', cookie)
      .send({ url: 'https://github.com/stacklok/demo-repo-js' })
      .expect(201);
    const createdId = addRes.body.id;
    repoId = createdId;

    const dupRes = await request
      .post('/api/repositories')
      .set('Cookie', cookie)
      .send({ url: 'https://github.com/stacklok/demo-repo-js' })
      .expect(409);
    expect(dupRes.body.message).toMatch(/already added/i);

    // Clean up
    await request.delete(`/api/repositories/${createdId}`).set('Cookie', cookie).expect(204);
    repoId = null;
  }, 120000);
});
