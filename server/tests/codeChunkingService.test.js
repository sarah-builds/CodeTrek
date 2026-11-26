// server/tests/codeChunkingService.test.js
'use strict';

const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const Repository = require('../models/Repository');
const File = require('../models/File');
const AnalysisResult = require('../models/AnalysisResult');
const {
  chunkFileSource,
  chunkRepositoryActiveVersion,
  buildChunkId,
} = require('../services/codeChunkingService');

let mongo;
jest.setTimeout(25000);

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.disconnect();
  await mongoose.connect(mongo.getUri(), { useNewUrlParser: true, useUnifiedTopology: true });
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  await Repository.deleteMany({});
  await File.deleteMany({});
  await AnalysisResult.deleteMany({});
});

describe('Code Chunking Service (Pure chunkFileSource)', () => {
  test('creates symbol-aware chunks and line-based fallback chunks with deterministic UUID IDs', () => {
    const source = [
      "import { helper } from './helper';", // 1
      'const CONFIG = { retries: 3 };', // 2
      '', // 3
      'function greet(name) {', // 4
      '  return `Hello, ${name}`;', // 5
      '}', // 6
      '', // 7
      'class Greeter {', // 8
      '  sayHi() {', // 9
      '    return greet("world");', // 10
      '  }', // 11
      '}', // 12
      '', // 13
      'export { greet, Greeter };', // 14
    ].join('\n');

    const symbols = [
      { kind: 'function', name: 'greet', startLine: 4, endLine: 6, startColumn: 0, endColumn: 1, startOffset: 0, endOffset: 10 },
      { kind: 'class', name: 'Greeter', startLine: 8, endLine: 12, startColumn: 0, endColumn: 1, startOffset: 0, endOffset: 10 },
      { kind: 'method', name: 'sayHi', className: 'Greeter', startLine: 9, endLine: 11, startColumn: 2, endColumn: 3, startOffset: 0, endOffset: 10 },
    ];

    const metadata = {
      userId: 'user-1',
      repositoryId: 'repo-1',
      commitSha: 'commit-abc',
      indexVersionId: 'v1',
      fileId: 'file-1',
    };

    const chunks = chunkFileSource({
      source,
      filePath: 'src/greeter.js',
      language: 'js',
      symbols,
      metadata,
    });

    // Expect: lines 1-3 (line fallback), lines 4-6 (greet symbol), lines 8-12 (Greeter class absorbing sayHi), line 14 (line fallback)
    expect(chunks.length).toBe(4);

    expect(chunks[0]).toMatchObject({
      chunkType: 'line',
      startLine: 1,
      endLine: 3,
      filePath: 'src/greeter.js',
      language: 'js',
      userId: 'user-1',
      repositoryId: 'repo-1',
      commitSha: 'commit-abc',
      indexVersionId: 'v1',
      fileId: 'file-1',
    });

    expect(chunks[1]).toMatchObject({
      chunkType: 'symbol',
      symbolName: 'greet',
      symbolKind: 'function',
      startLine: 4,
      endLine: 6,
    });
    expect(chunks[1].content).toContain('function greet(name)');

    expect(chunks[2]).toMatchObject({
      chunkType: 'symbol',
      symbolName: 'Greeter',
      symbolKind: 'class',
      symbolNames: ['Greeter', 'sayHi'],
      startLine: 8,
      endLine: 12,
    });

    expect(chunks[3]).toMatchObject({
      chunkType: 'line',
      startLine: 13,
      endLine: 14,
    });

    // UUID format check & idempotency
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    for (const chunk of chunks) {
      expect(chunk.chunkId).toMatch(uuidRegex);
    }

    const secondRun = chunkFileSource({
      source,
      filePath: 'src/greeter.js',
      language: 'js',
      symbols,
      metadata,
    });
    expect(secondRun.map((c) => c.chunkId)).toEqual(chunks.map((c) => c.chunkId));
  });

  test('uses bounded overlapping line-based fallback when a file has no symbols', () => {
    const lines = Array.from({ length: 25 }, (_, i) => `const line${i + 1} = ${i + 1};`);
    const chunks = chunkFileSource({
      source: lines.join('\n'),
      filePath: 'src/constants.js',
      language: 'js',
      symbols: [],
      metadata: {
        userId: 'u1',
        repositoryId: 'r1',
        indexVersionId: 'v1',
        fileId: 'f1',
      },
      options: { maxChunkLines: 10, overlapLines: 3 },
    });

    // Step = 10 - 3 = 7 -> [1..10], [8..17], [15..24], [22..25]
    expect(chunks.map((c) => [c.startLine, c.endLine])).toEqual([
      [1, 10],
      [8, 17],
      [15, 24],
      [22, 25],
    ]);
    expect(chunks.every((c) => c.chunkType === 'line')).toBe(true);
  });

  test('buildChunkId is deterministic and sensitive to version and line range', () => {
    const id1 = buildChunkId({
      repositoryId: 'r1',
      indexVersionId: 'v1',
      filePath: 'a.js',
      startLine: 1,
      endLine: 10,
      chunkType: 'symbol',
      symbolName: 'fn',
    });
    const id2 = buildChunkId({
      repositoryId: 'r1',
      indexVersionId: 'v1',
      filePath: 'a.js',
      startLine: 1,
      endLine: 10,
      chunkType: 'symbol',
      symbolName: 'fn',
    });
    const idV2 = buildChunkId({
      repositoryId: 'r1',
      indexVersionId: 'v2',
      filePath: 'a.js',
      startLine: 1,
      endLine: 10,
      chunkType: 'symbol',
      symbolName: 'fn',
    });

    expect(id1).toBe(id2);
    expect(id1).not.toBe(idV2);
  });
});

describe('Code Chunking Service (Repository Active Version + Blob SHA)', () => {
  test('chunks only activeAnalysisVersionId, fetches via exact blobSha, and skips restricted files', async () => {
    const ownerId = new mongoose.Types.ObjectId();
    const repo = await Repository.create({
      owner: ownerId,
      githubOwner: 'octo',
      githubRepo: 'demo',
      name: 'octo/demo',
      activeCommitSha: 'commit-v1',
      activeIndexVersionId: 'v1',
      activeAnalysisVersionId: 'v1',
      pendingIndexVersionId: 'v2',
      pendingAnalysisVersionId: 'v2',
      analysisStatus: 'completed',
    });

    const activeFile = await File.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      path: 'src/auth.js',
      type: 'blob',
      size: 120,
      blobSha: 'sha-auth-v1',
    });

    await File.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      path: 'assets/huge.js',
      type: 'blob',
      size: 600 * 1024, // > 500 KB
      blobSha: 'sha-huge-v1',
    });

    await File.create({
      repositoryId: repo._id,
      indexVersionId: 'v1',
      path: 'assets/image.png',
      type: 'blob',
      size: 1024,
      blobSha: 'sha-img-v1',
      skippedReason: 'binary_extension',
    });

    // Unpublished v2 file must be ignored
    const pendingFile = await File.create({
      repositoryId: repo._id,
      indexVersionId: 'v2',
      path: 'src/future.js',
      type: 'blob',
      size: 80,
      blobSha: 'sha-future-v2',
    });

    await AnalysisResult.create([
      {
        repositoryId: repo._id,
        indexVersionId: 'v1',
        fileId: activeFile._id,
        filePath: 'src/auth.js',
        language: 'js',
        symbols: [
          {
            kind: 'function',
            name: 'login',
            startLine: 1,
            endLine: 3,
            startColumn: 0,
            endColumn: 1,
            startOffset: 0,
            endOffset: 30,
          },
        ],
      },
      {
        repositoryId: repo._id,
        indexVersionId: 'v2',
        fileId: pendingFile._id,
        filePath: 'src/future.js',
        language: 'js',
        symbols: [],
      },
    ]);

    const fetchedBlobs = [];
    const mockFetchFileContent = jest.fn(async (owner, repoName, blobSha) => {
      fetchedBlobs.push({ owner, repoName, blobSha });
      return 'function login(user) {\n  return Boolean(user);\n}';
    });

    const result1 = await chunkRepositoryActiveVersion(repo._id, {
      fetchFileContent: mockFetchFileContent,
    });
    const result2 = await chunkRepositoryActiveVersion(repo._id, {
      fetchFileContent: mockFetchFileContent,
    });

    expect(fetchedBlobs).toEqual([
      { owner: 'octo', repoName: 'demo', blobSha: 'sha-auth-v1' },
      { owner: 'octo', repoName: 'demo', blobSha: 'sha-auth-v1' },
    ]);
    expect(result1.indexVersionId).toBe('v1');
    expect(result1.commitSha).toBe('commit-v1');
    expect(result1.chunks).toHaveLength(1);
    expect(result1.chunks[0]).toMatchObject({
      userId: String(ownerId),
      repositoryId: String(repo._id),
      indexVersionId: 'v1',
      commitSha: 'commit-v1',
      fileId: String(activeFile._id),
      filePath: 'src/auth.js',
      symbolName: 'login',
      startLine: 1,
      endLine: 3,
    });
    expect(result1.skippedFiles).toEqual([
      { filePath: 'assets/huge.js', reason: 'exceeds_max_size' },
    ]);

    // Idempotent across repeated runs
    expect(result2.chunks.map((c) => c.chunkId)).toEqual(
      result1.chunks.map((c) => c.chunkId)
    );
  });

  test('rejects chunking when repository has no published activeAnalysisVersionId', async () => {
    const repo = await Repository.create({
      owner: new mongoose.Types.ObjectId(),
      githubOwner: 'octo',
      githubRepo: 'unpub',
      pendingAnalysisVersionId: 'v1',
    });

    await expect(chunkRepositoryActiveVersion(repo._id)).rejects.toThrow(
      'No published analysis version available for chunking'
    );
  });
});
