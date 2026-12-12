// server/models/EmbeddingCache.js
'use strict';

const mongoose = require('mongoose');

const EmbeddingCacheSchema = new mongoose.Schema(
  {
    cacheKey: { type: String, required: true, unique: true },
    contentHash: { type: String, required: true },
    provider: { type: String, required: true },
    model: { type: String, required: true },
    dimensions: { type: Number, required: true },
    task: { type: String, required: true },
    vector: { type: [Number], required: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('EmbeddingCache', EmbeddingCacheSchema);
