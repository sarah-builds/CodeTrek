// server/models/AnalysisJob.js
/**
 * Mongoose model representing a single analysis run for a repository version.
 * One document per (repository, indexVersion) pair. Active jobs are limited
 * to a single queued/running document per repository via a partial unique index.
 */
const mongoose = require('mongoose');

const AnalysisJobSchema = new mongoose.Schema(
  {
    repositoryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Repository',
      required: true,
    },
    indexVersionId: { type: String, required: true },
    commitSha: { type: String, required: true },

    status: {
      type: String,
      enum: ['queued', 'running', 'completed', 'failed', 'cancelled'],
      default: 'queued',
    },

    filesTotal: { type: Number, default: 0 },
    filesAnalysed: { type: Number, default: 0 },
    filesSkipped: { type: Number, default: 0 },
    sourceBytesTotal: { type: Number, default: 0 },

    startedAt: { type: Date },
    completedAt: { type: Date },

    errorCode: { type: String },
    errorMessage: { type: String },
  },
  { timestamps: true }
);

// Unique per repository + index version – prevents duplicate jobs for the same version
AnalysisJobSchema.index({ repositoryId: 1, indexVersionId: 1 }, { unique: true });
// Permit fast look‑ups by status (e.g. find running jobs)
AnalysisJobSchema.index({ repositoryId: 1, status: 1 });
// Partial unique index – only one queued or running job per repository at a time
AnalysisJobSchema.index(
  { repositoryId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ['queued', 'running'] } },
    name: 'unique_active_repo',
  }
);

module.exports = mongoose.model('AnalysisJob', AnalysisJobSchema);
