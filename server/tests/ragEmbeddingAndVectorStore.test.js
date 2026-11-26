// server/tests/ragEmbeddingAndVectorStore.test.js
'use strict';

const {
  embedTexts,
  embedText,
  validateEmbeddingVector,
} = require('../services/geminiEmbeddingService');
const {
  createQdrantClientConfig,
  ensureCollection,
  upsertChunks,
  deleteVersionPoints,
} = require('../services/qdrantService');

function makeVector(dim = 768, fill = 0.01) {
  return Array.from({ length: dim }, (_, i) => fill + i * 0.0001);
}

describe('Gemini Embedding Service', () => {
  test('embeds texts in bounded batches with outputDimensionality=768 and validates dimensions', async () => {
    const calls = [];
    const mockFetch = jest.fn(async (url, init) => {
      calls.push({ url, init, body: JSON.parse(init.body) });
      const reqCount = JSON.parse(init.body).requests.length;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          embeddings: Array.from({ length: reqCount }, () => ({ values: makeVector(768) })),
        }),
      };
    });

    const vectors = await embedTexts(['chunk 1', 'chunk 2', 'chunk 3'], {
      apiKey: 'test-gemini-key',
      model: 'gemini-embedding-001',
      dimensions: 768,
      batchSize: 2,
      fetch: mockFetch,
    });

    expect(vectors).toHaveLength(3);
    expect(vectors[0]).toHaveLength(768);
    expect(calls).toHaveLength(2);
    expect(calls[0].body.requests).toHaveLength(2);
    expect(calls[1].body.requests).toHaveLength(1);
    expect(calls[0].body.requests[0].outputDimensionality).toBe(768);
    expect(calls[0].init.headers['x-goog-api-key']).toBe('test-gemini-key');
  });

  test('retries transient 429/503 responses and succeeds', async () => {
    let attempt = 0;
    const mockFetch = jest.fn(async () => {
      attempt++;
      if (attempt === 1) {
        return { ok: false, status: 429, text: async () => 'Rate limited' };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ embeddings: [{ values: makeVector(768) }] }),
      };
    });

    const vec = await embedText('where is auth handled?', {
      apiKey: 'test-gemini-key',
      dimensions: 768,
      maxRetries: 2,
      baseDelayMs: 0,
      fetch: mockFetch,
    });

    expect(attempt).toBe(2);
    expect(vec).toHaveLength(768);
  });

  test('throws EmbeddingDimensionMismatch when model returns wrong vector size', async () => {
    const mockFetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ embeddings: [{ values: makeVector(512) }] }),
    }));

    await expect(
      embedTexts(['bad dim'], {
        apiKey: 'test-gemini-key',
        dimensions: 768,
        fetch: mockFetch,
      })
    ).rejects.toThrow('Embedding dimension mismatch: expected 768, received 512');
  });

  test('validateEmbeddingVector rejects non-finite numbers', () => {
    const bad = makeVector(768);
    bad[10] = Number.NaN;
    expect(() => validateEmbeddingVector(bad, 768)).toThrow(
      'Embedding vector contains non-finite value at index 10'
    );
  });
});

describe('Qdrant Vector Store Service', () => {
  test('ensureCollection creates code_chunks with 768 Cosine vectors and payload indexes when missing', async () => {
    const requests = [];
    const mockFetch = jest.fn(async (url, init) => {
      requests.push({ method: init.method, url, body: init.body ? JSON.parse(init.body) : null });
      if (init.method === 'GET') {
        return { ok: false, status: 404, text: async () => 'Not found' };
      }
      return { ok: true, status: 200, json: async () => ({ result: true }) };
    });

    const res = await ensureCollection({
      url: 'http://localhost:6333',
      apiKey: 'qdrant-secret',
      collectionName: 'code_chunks',
      vectorSize: 768,
      fetch: mockFetch,
    });

    expect(res).toEqual({
      created: true,
      collectionName: 'code_chunks',
      vectorSize: 768,
      distance: 'Cosine',
    });

    // 1 GET + 1 PUT collection + 6 PUT payload indexes
    expect(requests).toHaveLength(8);
    expect(requests[1]).toMatchObject({
      method: 'PUT',
      url: 'http://localhost:6333/collections/code_chunks',
      body: { vectors: { size: 768, distance: 'Cosine' } },
    });
    const indexedFields = requests.slice(2).map((r) => r.body.field_name);
    expect(indexedFields).toEqual([
      'userId',
      'repositoryId',
      'ragVersionId',
      'indexVersionId',
      'filePath',
      'language',
    ]);
  });

  test('ensureCollection throws QdrantCollectionConfigError on existing vector dimension mismatch', async () => {
    const mockFetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        result: { config: { params: { vectors: { size: 1536, distance: 'Cosine' } } } },
      }),
    }));

    await expect(
      ensureCollection({
        url: 'http://localhost:6333',
        collectionName: 'code_chunks',
        vectorSize: 768,
        fetch: mockFetch,
      })
    ).rejects.toThrow("Qdrant collection 'code_chunks' vector size mismatch: expected 768, found 1536");
  });

  test('upsertChunks sends deterministic point IDs and full isolation metadata in bounded batches', async () => {
    const upsertBodies = [];
    const mockFetch = jest.fn(async (_url, init) => {
      upsertBodies.push(JSON.parse(init.body));
      return { ok: true, status: 200, json: async () => ({ status: 'ok' }) };
    });

    const chunk1 = {
      chunkId: '11111111-1111-5111-8111-111111111111',
      userId: 'user-1',
      repositoryId: 'repo-1',
      commitSha: 'sha-1',
      indexVersionId: 'v1',
      fileId: 'file-1',
      filePath: 'src/a.js',
      language: 'js',
      chunkType: 'symbol',
      symbolName: 'fnA',
      symbolKind: 'function',
      className: null,
      symbolNames: ['fnA'],
      startLine: 1,
      endLine: 5,
      content: 'function fnA() {}',
      contentHash: 'hash-1',
    };
    const chunk2 = {
      ...chunk1,
      chunkId: '22222222-2222-5222-8222-222222222222',
      filePath: 'src/b.js',
      symbolName: 'fnB',
      symbolNames: ['fnB'],
      contentHash: 'hash-2',
    };

    const res = await upsertChunks(
      [
        { chunk: chunk1, vector: makeVector(768) },
        { chunk: chunk2, vector: makeVector(768) },
      ],
      {
        url: 'http://localhost:6333',
        collectionName: 'code_chunks',
        batchSize: 1,
        fetch: mockFetch,
      }
    );

    expect(res).toEqual({ upsertedCount: 2, batches: 2 });
    expect(upsertBodies[0].points[0].id).toBe(chunk1.chunkId);
    expect(upsertBodies[0].points[0].payload).toMatchObject({
      userId: 'user-1',
      repositoryId: 'repo-1',
      commitSha: 'sha-1',
      indexVersionId: 'v1',
      fileId: 'file-1',
      filePath: 'src/a.js',
      language: 'js',
      symbolName: 'fnA',
      startLine: 1,
      endLine: 5,
    });
  });

  test('deleteVersionPoints filters strictly by repositoryId and indexVersionId', async () => {
    let capturedBody;
    const mockFetch = jest.fn(async (_url, init) => {
      capturedBody = JSON.parse(init.body);
      return { ok: true, status: 200, json: async () => ({ status: 'ok' }) };
    });

    await deleteVersionPoints(
      { repositoryId: 'repo-1', indexVersionId: 'v1' },
      { url: 'http://localhost:6333', collectionName: 'code_chunks', fetch: mockFetch }
    );

    expect(capturedBody).toEqual({
      filter: {
        must: [
          { key: 'repositoryId', match: { value: 'repo-1' } },
          { key: 'indexVersionId', match: { value: 'v1' } },
        ],
      },
    });
  });

  test('createQdrantClientConfig requires QDRANT_URL', () => {
    expect(() => createQdrantClientConfig({ url: '' })).toThrow('QDRANT_URL is not configured');
  });
});
