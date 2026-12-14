const mongoose = require('mongoose');

const RepositorySchema = new mongoose.Schema({
  owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }, // Codetrek user ID
  githubOwner: { type: String, required: true }, // GitHub repository owner
  githubRepo: { type: String, required: true }, // GitHub repository name
  name: { type: String }, // Human readable repo name (from GitHub)
  description: { type: String },
  defaultBranch: { type: String },
  visibility: { type: String, enum: ['public'], default: 'public' },
  activeCommitSha: { type: String }, // latest known commit SHA for the default branch
  activeTreeSha: { type: String }, // tree SHA for the commit
  activeIndexVersionId: { type: String }, // version identifier for the latest completed index
  pendingIndexVersionId: { type: String }, // identifier for the index currently being built
  indexedAt: { type: Date }, // when indexing completed
  indexingStatus: {
    type: String,
    enum: ['pending', 'fetching', 'scanning', 'completed', 'failed'],
    default: 'pending',
  },
  indexingError: { type: String },
  // ----- Analysis fields (new) -----
  activeAnalysisVersionId: { type: String },
  pendingAnalysisVersionId: { type: String },
  analysisStatus: { type: String, enum: ['none','queued','running','completed','failed','cancelled'], default: 'none' },
  analysisError: { type: String },
  analysisErrorCode: { type: String },
  // ----- RAG indexing fields (Milestone 5) -----
  activeRagVersionId: { type: String },
  pendingRagVersionId: { type: String },
  activeRagAnalysisVersionId: { type: String },
  activeRagIndexVersionId: { type: String },
  activeRagCommitSha: { type: String },
  activeRagEmbeddingProvider: { type: String },
  activeRagEmbeddingModel: { type: String },
  activeRagEmbeddingDimensions: { type: Number },
  activeRagCollection: { type: String },
  ragStatus: {
    type: String,
    enum: ['none', 'queued', 'running', 'completed', 'failed', 'cancelled', 'skipped'],
    default: 'none',
  },
  ragStage: { type: String },
  ragError: { type: String },
  ragErrorCode: { type: String },
  ragRetryAfter: { type: Date },
  ragIndexedAt: { type: Date },
  deletionRequestedAt: { type: Date },
  isDemo: { type: Boolean, default: false, index: true },
  demoTitle: { type: String, trim: true },
  demoDescription: { type: String, trim: true },
  demoSortOrder: { type: Number, default: 0 },
}, { timestamps: true });

// Ensure a user cannot add the same GitHub repo twice
RepositorySchema.index({ owner: 1, githubOwner: 1, githubRepo: 1 }, { unique: true });

module.exports = mongoose.model('Repository', RepositorySchema);
