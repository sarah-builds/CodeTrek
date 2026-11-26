const mongoose = require('mongoose');

const FileSchema = new mongoose.Schema({
  repositoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'Repository', required: true },
  indexVersionId: { type: String, required: true }, // ties to a specific indexing run
  path: { type: String, required: true }, // full relative path within repo
  type: { type: String, enum: ['blob', 'tree'], required: true }, // file or folder
  size: { type: Number }, // size in bytes (for blobs)
  blobSha: { type: String }, // Git blob SHA (if type blob)
  skippedReason: { type: String }, // when file is omitted due to limits
}, { timestamps: true });

// Ensure each path appears once per repo & index version
FileSchema.index({ repositoryId: 1, indexVersionId: 1, path: 1 }, { unique: true });

module.exports = mongoose.model('File', FileSchema);
