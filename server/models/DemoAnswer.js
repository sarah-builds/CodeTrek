// server/models/DemoAnswer.js
const mongoose = require('mongoose');

const CitationSchema = new mongoose.Schema(
  {
    filePath: { type: String, required: true },
    startLine: { type: Number, required: true },
    endLine: { type: Number, required: true },
    symbolName: { type: String, default: null },
  },
  { _id: false }
);

const DemoAnswerSchema = new mongoose.Schema(
  {
    repositoryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Repository',
      required: true,
    },
    ragVersionId: {
      type: String,
      required: true,
      trim: true,
    },
    commitSha: {
      type: String,
      default: null,
    },
    question: {
      type: String,
      required: true,
      trim: true,
    },
    normalizedQuestion: {
      type: String,
      required: true,
      trim: true,
    },
    answer: {
      type: String,
      required: true,
    },
    citations: {
      type: [CitationSchema],
      default: [],
    },
    insufficientContext: {
      type: Boolean,
      default: false,
    },
    status: {
      type: String,
      enum: ['pending_review', 'approved'],
      default: 'pending_review',
      index: true,
    },
    generatedAt: {
      type: Date,
      default: Date.now,
    },
    approvedAt: {
      type: Date,
      default: null,
    },
    embeddingProvider: {
      type: String,
      default: null,
    },
    embeddingModel: {
      type: String,
      default: null,
    },
    generationModel: {
      type: String,
      default: null,
    },
  },
  { timestamps: true }
);

DemoAnswerSchema.index(
  { repositoryId: 1, ragVersionId: 1, normalizedQuestion: 1 },
  { unique: true }
);

module.exports = mongoose.model('DemoAnswer', DemoAnswerSchema);
