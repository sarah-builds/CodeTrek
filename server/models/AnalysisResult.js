// server/models/AnalysisResult.js
/**
 * One document per source file containing the full parser output.
 * Embedded subdocuments use `_id: false` to avoid extra IDs.
 */
const mongoose = require('mongoose');

const SymbolSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ['function','arrowFunction','class','method','reactComponent'], required: true },
    name: { type: String, required: true },
    startLine: { type: Number, required: true },
    endLine: { type: Number, required: true },
    startColumn: { type: Number, required: true },
    endColumn: { type: Number, required: true },
    startOffset: { type: Number, required: true },
    endOffset: { type: Number, required: true },
    isExported: { type: Boolean, default: false },
    className: { type: String },
  },
  { _id: false }
);

const ImportSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ['default','named','namespace','sideEffect','require'], required: true },
    moduleType: { type: String, enum: ['esm','cjs','unknown'], required: true },
    source: { type: String, required: true },
    importedName: { type: String },
    localName: { type: String },
    isRelative: { type: Boolean },
    resolvedPath: { type: String },
    line: { type: Number },
  },
  { _id: false }
);

const ExportSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ['default','named','reExport','moduleExports','exportsProperty'], required: true },
    moduleType: { type: String, enum: ['esm','cjs','unknown'], required: true },
    exportedName: { type: String },
    localName: { type: String },
    source: { type: String },
    line: { type: Number },
  },
  { _id: false }
);

const CallSchema = new mongoose.Schema(
  {
    callee: { type: String, required: true },
    callType: { type: String, enum: ['direct','method','new'], required: true },
    startLine: { type: Number, required: true },
    endLine: { type: Number, required: true },
    startColumn: { type: Number, required: true },
    endColumn: { type: Number, required: true },
    startOffset: { type: Number, required: true },
    endOffset: { type: Number, required: true },
  },
  { _id: false }
);

const AnalysisResultSchema = new mongoose.Schema(
  {
    repositoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'Repository', required: true },
    indexVersionId: { type: String, required: true },
    fileId: { type: mongoose.Schema.Types.ObjectId, ref: 'File', required: true },
    filePath: { type: String, required: true },
    language: { type: String, enum: ['js','jsx','ts','tsx'], required: true },
    parseError: { type: String },
    symbolsTruncated: { type: Boolean, default: false },
    callsTruncated: { type: Boolean, default: false },
    importsTruncated: { type: Boolean, default: false },
    exportsTruncated: { type: Boolean, default: false },
    symbols: [SymbolSchema],
    imports: [ImportSchema],
    exports: [ExportSchema],
    calls: [CallSchema],
  },
  { timestamps: true }
);

// Unique per repository/version/filePath – prevents duplicate results
AnalysisResultSchema.index({ repositoryId: 1, indexVersionId: 1, filePath: 1 }, { unique: true });
// Fast lookup by fileId
AnalysisResultSchema.index({ fileId: 1 });
// Fast lookup of all results for a repo+version
AnalysisResultSchema.index({ repositoryId: 1, indexVersionId: 1 });

module.exports = mongoose.model('AnalysisResult', AnalysisResultSchema);
