// server/models/IndexingJob.js
const mongoose = require('mongoose');

// New schema includes repositoryId (used for unique active‑job index) and retains repository for backward compatibility.
const IndexingJobSchema = new mongoose.Schema({
  repositoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'Repository', required: true },
  repository: { type: mongoose.Schema.Types.ObjectId, ref: 'Repository', required: true },
  owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  status: {
    type: String,
    enum: ['queued', 'running', 'completed', 'failed', 'cancelled'],
    default: 'queued',
  },
  error: { type: String },
  // identifier for the index version being built
  indexVersionId: { type: String, required: true },
}, { timestamps: true });

// Unique partial index on repositoryId for active jobs (queued or running).
IndexingJobSchema.index(
  { repositoryId: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ['queued', 'running'] } }, name: 'unique_active_repo' }
);

module.exports = mongoose.model('IndexingJob', IndexingJobSchema);
