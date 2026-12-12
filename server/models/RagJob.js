// server/models/RagJob.js
/**
 * Mongoose model representing a background RAG indexing run for a repository version.
 * One document per (repositoryId, ragVersionId) pair. Active jobs are limited
 * to a single queued/running document per repository via a partial unique index.
 */

'use strict';

const mongoose = require('mongoose');

const RagJobSchema = new mongoose.Schema(
  {
    repositoryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Repository',
      required: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    ragVersionId: { type: String, required: true },
    analysisVersionId: { type: String, required: true },
    indexVersionId: { type: String, required: true },
    commitSha: { type: String },
    embeddingProvider: { type: String },
    embeddingModel: { type: String },
    embeddingDimensions: { type: Number },
    qdrantCollection: { type: String },

    status: {
      type: String,
      enum: ['queued', 'running', 'completed', 'failed', 'cancelled'],
      default: 'queued',
    },

    filesProcessed: { type: Number, default: 0 },
    chunksTotal: { type: Number, default: 0 },
    chunksEmbedded: { type: Number, default: 0 },
    vectorsUpserted: { type: Number, default: 0 },

    startedAt: { type: Date },
    completedAt: { type: Date },

    errorCode: { type: String },
    errorMessage: { type: String },
  },
  { timestamps: true }
);

RagJobSchema.index({ repositoryId: 1, ragVersionId: 1 }, { unique: true });
RagJobSchema.index({ repositoryId: 1, status: 1 });
RagJobSchema.index(
  { repositoryId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ['queued', 'running'] } },
    name: 'unique_active_rag_repo',
  }
);

module.exports = mongoose.model('RagJob', RagJobSchema);
