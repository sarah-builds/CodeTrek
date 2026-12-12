// server/services/embeddingCacheService.js
'use strict';

const crypto = require('crypto');
const EmbeddingCache = require('../models/EmbeddingCache');

function buildCacheKey({ content, contentHash, provider, model, dimensions, task }) {
  const hash = contentHash || crypto.createHash('sha256').update(String(content ?? ''), 'utf8').digest('hex');
  return {
    contentHash: hash,
    cacheKey: `${hash}:${provider}:${model}:${dimensions}:${task}`,
  };
}

/**
 * Fetch cached embedding vectors for a batch of chunks.
 * Returns a Map<cacheKey, number[]>.
 */
async function getCachedVectors({ items, provider, model, dimensions, task }) {
  if (!Array.isArray(items) || items.length === 0) return new Map();

  const keys = items.map(
    (item) => buildCacheKey({ content: item.content, contentHash: item.contentHash, provider, model, dimensions, task }).cacheKey
  );

  const docs = await EmbeddingCache.find({ cacheKey: { $in: keys } })
    .select('cacheKey vector')
    .lean();

  const map = new Map();
  for (const doc of docs) {
    if (Array.isArray(doc.vector) && doc.vector.length === dimensions) {
      map.set(doc.cacheKey, doc.vector);
    }
  }
  return map;
}

/**
 * Persist newly computed embedding vectors safely (idempotent under concurrency).
 */
async function setCachedVectors({ entries, provider, model, dimensions, task }) {
  if (!Array.isArray(entries) || entries.length === 0) return;

  const ops = entries.map(({ content, contentHash, vector }) => {
    const { cacheKey, contentHash: resolvedHash } = buildCacheKey({
      content,
      contentHash,
      provider,
      model,
      dimensions,
      task,
    });
    return {
      updateOne: {
        filter: { cacheKey },
        update: {
          $setOnInsert: {
            cacheKey,
            contentHash: resolvedHash,
            provider,
            model,
            dimensions,
            task,
            vector,
          },
        },
        upsert: true,
      },
    };
  });

  try {
    await EmbeddingCache.bulkWrite(ops, { ordered: false });
  } catch (err) {
    // Ignore duplicate-key race errors (code 11000) under concurrent writes
    if (err?.code !== 11000 && !String(err?.message || '').includes('E11000')) {
      throw err;
    }
  }
}

module.exports = {
  buildCacheKey,
  getCachedVectors,
  setCachedVectors,
};
