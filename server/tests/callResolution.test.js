// server/tests/callResolution.test.js
'use strict';

const http = require('http');
const supertest = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { app } = require('../index');

const User = require('../models/User');
const Repository = require('../models/Repository');
const AnalysisResult = require('../models/AnalysisResult');
const { close: closeWorkerPool } = require('../services/analysisWorkerPool');

const server = http.createServer(app);
const request = supertest(server);

let mongo;
jest.setTimeout(25000);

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
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(async () => {
  await User.deleteMany({});
  await Repository.deleteMany({});
  await AnalysisResult.deleteMany({});
});

async function registerUser(email = 'resolver@test.com') {
  const res = await request
    .post('/api/auth/register')
    .send({ name: 'ResolverTester', email, password: 'Password123' })
    .expect(201);
  const user = await User.findOne({ email });
  return { cookie: res.headers['set-cookie'], user };
}

function loc(startLine, endLine = startLine, startColumn = 0) {
  return {
    startLine,
    endLine,
    startColumn,
    endColumn: startColumn + 10,
    startOffset: startLine * 10,
    endOffset: endLine * 10 + 10,
  };
}

describe('Cross-File Call Resolution (/calls API)', () => {
  test('resolves named, default, aliased, CommonJS, and local calls while leaving ambiguous/external/member calls unresolved', async () => {
    const { cookie, user } = await registerUser();

    const repo = await Repository.create({
      owner: user._id,
      githubOwner: 'octo',
      githubRepo: 'call-res',
      name: 'octo/call-res',
      activeAnalysisVersionId: 'v1',
      analysisStatus: 'completed',
    });

    const fId = () => new mongoose.Types.ObjectId();

    await AnalysisResult.create([
      {
        repositoryId: repo._id,
        indexVersionId: 'v1',
        fileId: fId(),
        filePath: 'src/utils.js',
        language: 'js',
        symbols: [
          { name: 'formatDate', kind: 'function', ...loc(3, 8) },
          { name: 'parseItem', kind: 'function', ...loc(10, 15) },
        ],
        exports: [
          { kind: 'named', moduleType: 'esm', exportedName: 'formatDate', localName: 'formatDate', line: 3 },
          { kind: 'named', moduleType: 'esm', exportedName: 'parseItem', localName: 'parseItem', line: 10 },
        ],
        imports: [],
        calls: [],
      },
      {
        repositoryId: repo._id,
        indexVersionId: 'v1',
        fileId: fId(),
        filePath: 'src/Widget.jsx',
        language: 'jsx',
        symbols: [
          { name: 'Widget', kind: 'reactComponent', ...loc(5, 20) },
          { name: 'helperInWidget', kind: 'function', ...loc(22, 25) },
        ],
        exports: [
          // Mimics parser output where localName is null and startLine matches the FunctionDeclaration
          { kind: 'default', moduleType: 'esm', exportedName: 'default', localName: null, line: 5 },
        ],
        imports: [],
        calls: [],
      },
      {
        repositoryId: repo._id,
        indexVersionId: 'v1',
        fileId: fId(),
        filePath: 'src/cjsHelper.js',
        language: 'js',
        symbols: [
          { name: 'computeHash', kind: 'function', ...loc(1, 4) },
        ],
        exports: [
          { kind: 'exportsProperty', moduleType: 'cjs', exportedName: 'computeHash', localName: null, line: 6 },
        ],
        imports: [],
        calls: [],
      },
      {
        repositoryId: repo._id,
        indexVersionId: 'v1',
        fileId: fId(),
        filePath: 'src/ambiguous.js',
        language: 'js',
        symbols: [
          { name: 'dupFn', kind: 'function', ...loc(1, 3) },
          { name: 'dupFn', kind: 'function', ...loc(5, 7) },
        ],
        exports: [
          { kind: 'named', moduleType: 'esm', exportedName: 'dupFn', localName: 'dupFn', line: 1 },
        ],
        imports: [],
        calls: [],
      },
      {
        repositoryId: repo._id,
        indexVersionId: 'v1',
        fileId: fId(),
        filePath: 'src/App.jsx',
        language: 'jsx',
        symbols: [
          { name: 'localInit', kind: 'function', ...loc(12, 16) },
        ],
        exports: [],
        imports: [
          { kind: 'named', moduleType: 'esm', source: './utils', importedName: 'formatDate', localName: 'fmt', isRelative: true, resolvedPath: 'src/utils.js' },
          { kind: 'named', moduleType: 'esm', source: './utils', importedName: 'parseItem', localName: 'parseItem', isRelative: true, resolvedPath: 'src/utils.js' },
          { kind: 'namespace', moduleType: 'esm', source: './utils', importedName: '*', localName: 'nsUtils', isRelative: true, resolvedPath: 'src/utils.js' },
          { kind: 'default', moduleType: 'esm', source: './Widget', importedName: 'default', localName: 'MyWidget', isRelative: true, resolvedPath: 'src/Widget.jsx' },
          { kind: 'require', moduleType: 'cjs', source: './cjsHelper', importedName: null, localName: null, isRelative: true, resolvedPath: 'src/cjsHelper.js' },
          { kind: 'named', moduleType: 'esm', source: './ambiguous', importedName: 'dupFn', localName: 'dupFn', isRelative: true, resolvedPath: 'src/ambiguous.js' },
          { kind: 'named', moduleType: 'esm', source: 'react', importedName: 'useState', localName: 'useState', isRelative: false, resolvedPath: null },
        ],
        calls: [
          { callee: 'fmt', callType: 'direct', ...loc(20) },
          { callee: 'parseItem', callType: 'direct', ...loc(21) },
          { callee: 'nsUtils.formatDate', callType: 'method', ...loc(21) },
          { callee: 'MyWidget', callType: 'direct', ...loc(22) },
          { callee: 'computeHash', callType: 'direct', ...loc(23) },
          { callee: 'localInit', callType: 'direct', ...loc(24) },
          { callee: 'dupFn', callType: 'direct', ...loc(25) },
          { callee: 'useState', callType: 'direct', ...loc(26) },
          { callee: 'console.log', callType: 'method', ...loc(27) },
        ],
      },
    ]);

    const res = await request
      .get(`/api/repositories/${repo._id}/analysis/calls?limit=50`)
      .set('Cookie', cookie)
      .expect(200);

    expect(res.body.total).toBe(9);
    const byCallee = Object.fromEntries(res.body.calls.map((c) => [c.callee, c]));

    // 1. Aliased named import
    expect(byCallee.fmt).toMatchObject({
      resolved: true,
      resolutionStatus: 'resolved',
      resolutionType: 'aliased_import',
      targetFilePath: 'src/utils.js',
      targetSymbolName: 'formatDate',
      targetStartLine: 3,
    });

    // 2. Direct named import
    expect(byCallee.parseItem).toMatchObject({
      resolved: true,
      resolutionType: 'named_import',
      targetFilePath: 'src/utils.js',
      targetSymbolName: 'parseItem',
      targetStartLine: 10,
    });

    // 2b. Namespace import
    expect(byCallee['nsUtils.formatDate']).toMatchObject({
      resolved: true,
      resolutionType: 'namespace_import',
      targetFilePath: 'src/utils.js',
      targetSymbolName: 'formatDate',
      targetStartLine: 3,
    });

    // 3. Default import (using single-symbol/line matching)
    expect(byCallee.MyWidget).toMatchObject({
      resolved: true,
      resolutionType: 'default_import',
      targetFilePath: 'src/Widget.jsx',
      targetSymbolName: 'Widget',
      targetStartLine: 5,
    });

    // 4. CommonJS require + exportsProperty
    expect(byCallee.computeHash).toMatchObject({
      resolved: true,
      resolutionType: 'commonjs_export',
      targetFilePath: 'src/cjsHelper.js',
      targetSymbolName: 'computeHash',
      targetStartLine: 1,
    });

    // 5. Local unambiguous symbol
    expect(byCallee.localInit).toMatchObject({
      resolved: true,
      resolutionType: 'local_symbol',
      targetFilePath: 'src/App.jsx',
      targetSymbolName: 'localInit',
      targetStartLine: 12,
    });

    // 6. Ambiguous target symbol left unresolved
    expect(byCallee.dupFn).toMatchObject({
      resolved: false,
      resolutionStatus: 'unresolved',
      resolutionReason: 'ambiguous_target_symbol',
      targetFilePath: null,
    });

    // 7. External dependency left unresolved
    expect(byCallee.useState).toMatchObject({
      resolved: false,
      resolutionStatus: 'unresolved',
      resolutionReason: 'external_dependency',
    });

    // 8. Member call left unresolved
    expect(byCallee['console.log']).toMatchObject({
      resolved: false,
      resolutionStatus: 'unresolved',
      resolutionReason: 'unsupported_member_call',
    });

    // Test resolved=true & resolved=false filters with pagination
    const resolvedOnly = await request
      .get(`/api/repositories/${repo._id}/analysis/calls?resolved=true&page=2&limit=2`)
      .set('Cookie', cookie)
      .expect(200);
    expect(resolvedOnly.body.total).toBe(6);
    expect(resolvedOnly.body.totalPages).toBe(3);
    expect(resolvedOnly.body.page).toBe(2);
    expect(resolvedOnly.body.calls).toHaveLength(2);
    expect(resolvedOnly.body.calls.every((c) => c.resolved === true)).toBe(true);

    const unresolvedOnly = await request
      .get(`/api/repositories/${repo._id}/analysis/calls?resolved=false&page=2&limit=2`)
      .set('Cookie', cookie)
      .expect(200);
    expect(unresolvedOnly.body.total).toBe(3);
    expect(unresolvedOnly.body.totalPages).toBe(2);
    expect(unresolvedOnly.body.page).toBe(2);
    expect(unresolvedOnly.body.calls).toHaveLength(1);
    expect(unresolvedOnly.body.calls.every((c) => c.resolved === false)).toBe(true);

    // Invalid resolved query parameter returns 400
    await request
      .get(`/api/repositories/${repo._id}/analysis/calls?resolved=maybe`)
      .set('Cookie', cookie)
      .expect(400);
  });

  test('enforces activeAnalysisVersionId and repository isolation', async () => {
    const { cookie, user } = await registerUser('iso@test.com');

    const repo1 = await Repository.create({
      owner: user._id,
      githubOwner: 'octo',
      githubRepo: 'repo1',
      name: 'octo/repo1',
      activeAnalysisVersionId: 'v1',
      pendingAnalysisVersionId: 'v2',
    });

    const repo2 = await Repository.create({
      owner: user._id,
      githubOwner: 'octo',
      githubRepo: 'repo2',
      name: 'octo/repo2',
      activeAnalysisVersionId: 'v1',
    });

    const fId = () => new mongoose.Types.ObjectId();

    await AnalysisResult.create([
      // Target only exists in unpublished v2 of repo1
      {
        repositoryId: repo1._id,
        indexVersionId: 'v2',
        fileId: fId(),
        filePath: 'src/target.js',
        language: 'js',
        symbols: [{ name: 'secretFn', kind: 'function', ...loc(1, 5) }],
        exports: [{ kind: 'named', moduleType: 'esm', exportedName: 'secretFn', localName: 'secretFn', line: 1 }],
        imports: [],
        calls: [],
      },
      // Target in repo2 (different repo)
      {
        repositoryId: repo2._id,
        indexVersionId: 'v1',
        fileId: fId(),
        filePath: 'src/target.js',
        language: 'js',
        symbols: [{ name: 'secretFn', kind: 'function', ...loc(1, 5) }],
        exports: [{ kind: 'named', moduleType: 'esm', exportedName: 'secretFn', localName: 'secretFn', line: 1 }],
        imports: [],
        calls: [],
      },
      // Caller in published v1 of repo1
      {
        repositoryId: repo1._id,
        indexVersionId: 'v1',
        fileId: fId(),
        filePath: 'src/caller.js',
        language: 'js',
        symbols: [],
        exports: [],
        imports: [
          { kind: 'named', moduleType: 'esm', source: './target', importedName: 'secretFn', localName: 'secretFn', isRelative: true, resolvedPath: 'src/target.js' },
        ],
        calls: [{ callee: 'secretFn', callType: 'direct', ...loc(4) }],
      },
    ]);

    const res = await request
      .get(`/api/repositories/${repo1._id}/analysis/calls`)
      .set('Cookie', cookie)
      .expect(200);

    expect(res.body.calls).toHaveLength(1);
    expect(res.body.calls[0].resolved).toBe(false);
    expect(res.body.calls[0].resolutionReason).toBe('target_file_not_analysed');
  });

  test('resolves CommonJS module.exports and member calls, and paginates filtered calls without duplicates or gaps', async () => {
    const { cookie, user } = await registerUser('cjs-pag@test.com');

    const repo = await Repository.create({
      owner: user._id,
      githubOwner: 'octo',
      githubRepo: 'cjs-pag',
      name: 'octo/cjs-pag',
      activeAnalysisVersionId: 'v1',
      analysisStatus: 'completed',
    });

    const fId = () => new mongoose.Types.ObjectId();

    await AnalysisResult.create([
      {
        repositoryId: repo._id,
        indexVersionId: 'v1',
        fileId: fId(),
        filePath: 'src/cjsMod.js',
        language: 'js',
        symbols: [{ name: 'runJob', kind: 'function', ...loc(1, 5) }],
        exports: [{ kind: 'moduleExports', moduleType: 'cjs', exportedName: null, localName: 'runJob', line: 7 }],
        imports: [],
        calls: [],
      },
      {
        repositoryId: repo._id,
        indexVersionId: 'v1',
        fileId: fId(),
        filePath: 'src/cjsBag.js',
        language: 'js',
        symbols: [{ name: 'bagFn', kind: 'function', ...loc(2, 4) }],
        exports: [{ kind: 'exportsProperty', moduleType: 'cjs', exportedName: 'bagFn', localName: 'bagFn', line: 6 }],
        imports: [],
        calls: [],
      },
      {
        repositoryId: repo._id,
        indexVersionId: 'v1',
        fileId: fId(),
        filePath: 'src/entry.js',
        language: 'js',
        symbols: [],
        exports: [],
        imports: [
          { kind: 'require', moduleType: 'cjs', source: './cjsMod', importedName: null, localName: 'runJob', isRelative: true, resolvedPath: 'src/cjsMod.js' },
          { kind: 'require', moduleType: 'cjs', source: './cjsBag', importedName: null, localName: 'cjsBag', isRelative: true, resolvedPath: 'src/cjsBag.js' },
        ],
        calls: [
          { callee: 'runJob', callType: 'direct', ...loc(10) },
          { callee: 'cjsBag.bagFn', callType: 'method', ...loc(11) },
          { callee: 'missingA', callType: 'direct', ...loc(12) },
          { callee: 'runJob', callType: 'direct', ...loc(13) },
          { callee: 'missingB', callType: 'direct', ...loc(14) },
          { callee: 'cjsBag.bagFn', callType: 'method', ...loc(15) },
          { callee: 'missingC', callType: 'direct', ...loc(16) },
        ],
      },
    ]);

    // Verify CommonJS moduleExports and cjs.member() resolution
    const allRes = await request
      .get(`/api/repositories/${repo._id}/analysis/calls?limit=50`)
      .set('Cookie', cookie)
      .expect(200);

    expect(allRes.body.total).toBe(7);
    const runJobCall = allRes.body.calls.find((c) => c.callee === 'runJob');
    expect(runJobCall).toMatchObject({
      resolved: true,
      resolutionType: 'commonjs_require',
      targetFilePath: 'src/cjsMod.js',
      targetSymbolName: 'runJob',
      targetStartLine: 1,
    });

    const bagCall = allRes.body.calls.find((c) => c.callee === 'cjsBag.bagFn');
    expect(bagCall).toMatchObject({
      resolved: true,
      resolutionType: 'commonjs_export',
      targetFilePath: 'src/cjsBag.js',
      targetSymbolName: 'bagFn',
      targetStartLine: 2,
    });

    // Collect all pages for resolved=true (4 items, limit=2 -> 2 pages)
    const rP1 = await request
      .get(`/api/repositories/${repo._id}/analysis/calls?resolved=true&page=1&limit=2`)
      .set('Cookie', cookie)
      .expect(200);
    const rP2 = await request
      .get(`/api/repositories/${repo._id}/analysis/calls?resolved=true&page=2&limit=2`)
      .set('Cookie', cookie)
      .expect(200);

    expect(rP1.body.total).toBe(4);
    expect(rP1.body.totalPages).toBe(2);
    expect(rP2.body.total).toBe(4);
    expect(rP2.body.totalPages).toBe(2);

    const collectedResolved = [...rP1.body.calls, ...rP2.body.calls];
    expect(collectedResolved).toHaveLength(4);
    expect(collectedResolved.every((c) => c.resolved === true)).toBe(true);
    const resolvedLines = collectedResolved.map((c) => c.startLine);
    expect(new Set(resolvedLines).size).toBe(4);
    expect(resolvedLines.sort((a, b) => a - b)).toEqual([10, 11, 13, 15]);

    // Collect all pages for resolved=false (3 items, limit=2 -> 2 pages)
    const uP1 = await request
      .get(`/api/repositories/${repo._id}/analysis/calls?resolved=false&page=1&limit=2`)
      .set('Cookie', cookie)
      .expect(200);
    const uP2 = await request
      .get(`/api/repositories/${repo._id}/analysis/calls?resolved=false&page=2&limit=2`)
      .set('Cookie', cookie)
      .expect(200);

    expect(uP1.body.total).toBe(3);
    expect(uP1.body.totalPages).toBe(2);
    const collectedUnresolved = [...uP1.body.calls, ...uP2.body.calls];
    expect(collectedUnresolved).toHaveLength(3);
    expect(collectedUnresolved.every((c) => c.resolved === false)).toBe(true);
    const unresolvedLines = collectedUnresolved.map((c) => c.startLine);
    expect(new Set(unresolvedLines).size).toBe(3);
    expect(unresolvedLines.sort((a, b) => a - b)).toEqual([12, 14, 16]);
  });
});
