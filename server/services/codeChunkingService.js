// server/services/codeChunkingService.js
/**
 * Code Chunking Service – Milestone 5, Phase 1.
 *
 * Produces deterministic, symbol-aware and line-bounded code chunks for the
 * active published analysis/index version of a repository.
 *
 * Design guarantees:
 * - Reads ONLY Repository.activeAnalysisVersionId (never pending versions).
 * - Fetches source exclusively via githubContentService using exact File.blobSha.
 * - Respects file size, skippedReason, binary, and UTF-8 restrictions.
 * - Never stores duplicate full source files in MongoDB.
 * - Generates deterministic UUID-formatted chunk IDs for idempotent upserts.
 */

'use strict';

const crypto = require('crypto');
const path = require('path').posix;
const Repository = require('../models/Repository');
const File = require('../models/File');
const AnalysisResult = require('../models/AnalysisResult');
const { fetchFileContent } = require('./githubContentService');
const logger = require('../utils/logger');

const MAX_FILE_SIZE_BYTES = 500 * 1024; // 500 KB (matches githubContentService)
const DEFAULT_MAX_CHUNK_LINES = 80;
const DEFAULT_OVERLAP_LINES = 15;
const DEFAULT_MAX_SYMBOL_LINES = 120;

const EXT_LANGUAGE_MAP = {
  '.js': 'js',
  '.mjs': 'js',
  '.cjs': 'js',
  '.jsx': 'jsx',
  '.ts': 'ts',
  '.tsx': 'tsx',
  '.json': 'json',
  '.md': 'markdown',
  '.yml': 'yaml',
  '.yaml': 'yaml',
  '.css': 'css',
  '.html': 'html',
};

const LOCKFILE_NAMES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'npm-shrinkwrap.json',
  'gemfile.lock',
  'poetry.lock',
  'cargo.lock',
  'composer.lock',
  'pipfile.lock',
]);

const SKIPPED_DIR_SEGMENTS = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  '.next',
  'coverage',
  'vendor',
  '.git',
  '__pycache__',
]);

const SKIPPED_BINARY_OR_DATA_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ico',
  '.pdf', '.zip', '.tar', '.gz', '.tgz', '.7z', '.rar',
  '.woff', '.woff2', '.ttf', '.eot', '.otf',
  '.mp4', '.mp3', '.wav', '.avi', '.mov',
  '.wasm', '.sqlite', '.db', '.bin', '.exe', '.dll', '.so',
  '.map', '.lock',
]);

/**
 * Conservative filter to skip lockfiles, minified/generated/bundled files,
 * build/vendored directories, and binary/large data files.
 */
function shouldSkipChunkingFile(filePath, options = {}) {
  const normalized = String(filePath || '').replace(/\\/g, '/').toLowerCase();
  if (!normalized) return 'empty_path';

  const segments = normalized.split('/');
  const baseName = segments[segments.length - 1];

  if (LOCKFILE_NAMES.has(baseName)) {
    return 'lockfile';
  }
  for (let i = 0; i < segments.length - 1; i++) {
    if (SKIPPED_DIR_SEGMENTS.has(segments[i])) {
      return 'vendored_or_build_dir';
    }
  }
  if (/(\.min\.(js|css)|\.bundle\.(js|css)|\.chunk\.(js|css))$/i.test(baseName)) {
    return 'minified_or_bundled';
  }
  const ext = path.extname(baseName);
  if (SKIPPED_BINARY_OR_DATA_EXTS.has(ext)) {
    return 'binary_or_data_file';
  }
  if (options.includeTests === false && (/(^|\/)(test|tests|__tests__|spec)\//i.test(normalized) || /\.(test|spec)\.[jt]sx?$/i.test(baseName))) {
    return 'test_file';
  }
  if (options.includeDocs === false && (ext === '.md' || ext === '.txt' || /(^|\/)docs?\//i.test(normalized))) {
    return 'doc_file';
  }
  return null;
}

/**
 * Merge very small adjacent line-only chunks (same file, no symbolName, <= 12 lines each)
 * up to maxMergedLines (30) while preserving exact line ranges and chunkId determinism.
 */
function mergeSmallAdjacentChunks(chunks, options = {}) {
  if (!Array.isArray(chunks) || chunks.length <= 1 || options.mergeSmallChunks === false) {
    return chunks;
  }
  const smallThresholdLines = options.smallChunkThresholdLines ?? 12;
  const maxMergedLines = options.maxMergedChunkLines ?? 30;
  const merged = [];

  for (const chunk of chunks) {
    const prev = merged[merged.length - 1];
    const prevLines = prev ? prev.endLine - prev.startLine + 1 : 0;
    const currLines = chunk.endLine - chunk.startLine + 1;

    const canMerge =
      prev &&
      prev.filePath === chunk.filePath &&
      prev.chunkType === 'line' &&
      chunk.chunkType === 'line' &&
      !prev.symbolName &&
      !chunk.symbolName &&
      chunk.startLine === prev.endLine + 1 &&
      currLines <= smallThresholdLines &&
      prevLines + currLines <= maxMergedLines;

    if (canMerge) {
      const combinedContent = `${prev.content}\n${chunk.content}`;
      prev.endLine = chunk.endLine;
      prev.content = combinedContent;
      prev.contentHash = hashContent(combinedContent);
      prev.chunkId = buildChunkId({
        repositoryId: prev.repositoryId,
        indexVersionId: prev.indexVersionId,
        filePath: prev.filePath,
        startLine: prev.startLine,
        endLine: prev.endLine,
        chunkType: prev.chunkType,
        symbolName: prev.symbolName || '',
      });
    } else {
      merged.push({ ...chunk });
    }
  }

  return merged;
}

/**
 * Infer a short language identifier from a repository file path.
 */
function inferLanguageFromPath(filePath) {
  const ext = path.extname(filePath || '').toLowerCase();
  return EXT_LANGUAGE_MAP[ext] || 'text';
}

/**
 * Generate a deterministic UUID v5-formatted string from chunk identity fields.
 * Qdrant requires point IDs to be unsigned integers or valid UUID strings.
 */
function buildChunkId({
  repositoryId,
  indexVersionId,
  filePath,
  startLine,
  endLine,
  chunkType,
  symbolName = '',
}) {
  const raw = [
    String(repositoryId),
    String(indexVersionId),
    String(filePath),
    String(startLine),
    String(endLine),
    String(chunkType),
    String(symbolName || ''),
  ].join(':');

  const hex = crypto.createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 32);
  // Set UUID version (5) and RFC 4122 variant (8..b) bits
  const chars = hex.split('');
  chars[12] = '5';
  const variantNibble = (parseInt(chars[16], 16) & 0x3) | 0x8;
  chars[16] = variantNibble.toString(16);
  const u = chars.join('');
  return `${u.slice(0, 8)}-${u.slice(8, 12)}-${u.slice(12, 16)}-${u.slice(16, 20)}-${u.slice(20, 32)}`;
}

/**
 * Compute SHA-256 hash of chunk content.
 */
function hashContent(content) {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * Slice 1-based inclusive line range from a pre-split lines array.
 */
function sliceLines(lines, startLine, endLine) {
  const s = Math.max(1, startLine);
  const e = Math.min(lines.length, endLine);
  if (s > e) return '';
  return lines.slice(s - 1, e).join('\n');
}

/**
 * Create bounded line-based chunks with overlap over [rangeStart..rangeEnd].
 */
function buildLineChunks(lines, rangeStart, rangeEnd, baseMeta, options = {}) {
  const maxLines = Math.max(1, options.maxChunkLines || DEFAULT_MAX_CHUNK_LINES);
  const overlap = Math.max(0, Math.min(options.overlapLines ?? DEFAULT_OVERLAP_LINES, maxLines - 1));
  const step = Math.max(1, maxLines - overlap);

  const chunks = [];
  let cursor = rangeStart;

  while (cursor <= rangeEnd) {
    const end = Math.min(rangeEnd, cursor + maxLines - 1);
    const content = sliceLines(lines, cursor, end);

    if (content.trim().length > 0) {
      const chunkType = baseMeta.chunkType || 'line';
      const symbolName = baseMeta.symbolName || null;
      chunks.push({
        chunkId: buildChunkId({
          repositoryId: baseMeta.repositoryId,
          indexVersionId: baseMeta.indexVersionId,
          filePath: baseMeta.filePath,
          startLine: cursor,
          endLine: end,
          chunkType,
          symbolName,
        }),
        userId: baseMeta.userId,
        repositoryId: baseMeta.repositoryId,
        commitSha: baseMeta.commitSha || null,
        indexVersionId: baseMeta.indexVersionId,
        fileId: baseMeta.fileId,
        filePath: baseMeta.filePath,
        language: baseMeta.language,
        chunkType,
        symbolName,
        symbolKind: baseMeta.symbolKind || null,
        className: baseMeta.className || null,
        symbolNames: baseMeta.symbolNames || (symbolName ? [symbolName] : []),
        startLine: cursor,
        endLine: end,
        content,
        contentHash: hashContent(content),
      });
    }

    if (end >= rangeEnd) break;
    cursor += step;
  }

  return chunks;
}

/**
 * Pure function: split a single file's source into symbol-aware and line-fallback chunks.
 */
function chunkFileSource({
  source,
  filePath,
  language,
  symbols = [],
  metadata = {},
  options = {},
}) {
  if (typeof source !== 'string' || source.trim().length === 0) {
    return [];
  }

  const lines = source.split(/\r?\n/);
  const totalLines = lines.length;
  const maxChunkLines = Math.max(1, options.maxChunkLines || DEFAULT_MAX_CHUNK_LINES);
  const maxSymbolLines = Math.max(maxChunkLines, options.maxSymbolLines || DEFAULT_MAX_SYMBOL_LINES);
  const overlapLines = Math.max(0, options.overlapLines ?? DEFAULT_OVERLAP_LINES);

  const baseMeta = {
    userId: metadata.userId ? String(metadata.userId) : '',
    repositoryId: metadata.repositoryId ? String(metadata.repositoryId) : '',
    commitSha: metadata.commitSha || null,
    indexVersionId: metadata.indexVersionId ? String(metadata.indexVersionId) : '',
    fileId: metadata.fileId ? String(metadata.fileId) : '',
    filePath,
    language: language || inferLanguageFromPath(filePath),
  };

  // Normalize and sort valid symbols
  const validSymbols = (symbols || [])
    .filter(
      (s) =>
        s &&
        typeof s.startLine === 'number' &&
        typeof s.endLine === 'number' &&
        s.startLine >= 1 &&
        s.endLine >= s.startLine &&
        s.startLine <= totalLines
    )
    .map((s) => ({
      ...s,
      startLine: Math.max(1, s.startLine),
      endLine: Math.min(totalLines, s.endLine),
    }))
    .sort((a, b) => a.startLine - b.startLine || b.endLine - a.endLine);

  // Select primary symbol regions:
  // - Keep classes that fit within maxSymbolLines (absorbing nested methods into symbolNames).
  // - For oversized classes, skip the outer class wrapper so individual methods become chunks.
  const selectedSymbols = [];
  const absorbedRanges = [];

  for (const sym of validSymbols) {
    const span = sym.endLine - sym.startLine + 1;

    if (sym.kind === 'class' && span <= maxSymbolLines) {
      const nestedMethods = validSymbols
        .filter(
          (other) =>
            other !== sym &&
            other.kind === 'method' &&
            other.startLine >= sym.startLine &&
            other.endLine <= sym.endLine
        )
        .map((m) => m.name);

      selectedSymbols.push({
        ...sym,
        symbolNames: [sym.name, ...nestedMethods],
      });
      absorbedRanges.push([sym.startLine, sym.endLine]);
      continue;
    }

    if (sym.kind === 'class' && span > maxSymbolLines) {
      // Oversized class: let its individual methods and line gaps be chunked instead
      continue;
    }

    const isInsideAbsorbedClass = absorbedRanges.some(
      ([cStart, cEnd]) => sym.startLine >= cStart && sym.endLine <= cEnd
    );
    if (isInsideAbsorbedClass) {
      continue;
    }

    selectedSymbols.push({
      ...sym,
      symbolNames: [sym.name],
    });
  }

  // Build symbol chunks and track covered lines
  const chunks = [];
  const coveredIntervals = [];

  for (const sym of selectedSymbols) {
    const span = sym.endLine - sym.startLine + 1;
    coveredIntervals.push([sym.startLine, sym.endLine]);

    if (span <= maxSymbolLines) {
      const content = sliceLines(lines, sym.startLine, sym.endLine);
      if (content.trim().length > 0) {
        chunks.push({
          chunkId: buildChunkId({
            repositoryId: baseMeta.repositoryId,
            indexVersionId: baseMeta.indexVersionId,
            filePath: baseMeta.filePath,
            startLine: sym.startLine,
            endLine: sym.endLine,
            chunkType: 'symbol',
            symbolName: sym.name,
          }),
          ...baseMeta,
          chunkType: 'symbol',
          symbolName: sym.name,
          symbolKind: sym.kind,
          className: sym.className || null,
          symbolNames: sym.symbolNames,
          startLine: sym.startLine,
          endLine: sym.endLine,
          content,
          contentHash: hashContent(content),
        });
      }
    } else {
      // Split oversized function/component into bounded overlapping sub-chunks
      const subChunks = buildLineChunks(
        lines,
        sym.startLine,
        sym.endLine,
        {
          ...baseMeta,
          chunkType: 'symbol',
          symbolName: sym.name,
          symbolKind: sym.kind,
          className: sym.className || null,
          symbolNames: sym.symbolNames,
        },
        { maxChunkLines, overlapLines }
      );
      chunks.push(...subChunks);
    }
  }

  // Merge covered intervals and fill uncovered gaps with line-based fallback chunks
  coveredIntervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const interval of coveredIntervals) {
    if (merged.length === 0 || interval[0] > merged[merged.length - 1][1] + 1) {
      merged.push([...interval]);
    } else {
      merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], interval[1]);
    }
  }

  let cursor = 1;
  for (const [covStart, covEnd] of merged) {
    if (cursor < covStart) {
      chunks.push(
        ...buildLineChunks(
          lines,
          cursor,
          covStart - 1,
          { ...baseMeta, chunkType: 'line' },
          { maxChunkLines, overlapLines }
        )
      );
    }
    cursor = Math.max(cursor, covEnd + 1);
  }

  if (cursor <= totalLines) {
    chunks.push(
      ...buildLineChunks(
        lines,
        cursor,
        totalLines,
        { ...baseMeta, chunkType: 'line' },
        { maxChunkLines, overlapLines }
      )
    );
  }

  // Deterministic ordering by startLine, endLine, chunkType
  chunks.sort(
    (a, b) =>
      a.startLine - b.startLine ||
      a.endLine - b.endLine ||
      a.chunkType.localeCompare(b.chunkType)
  );

  return chunks;
}

/**
 * Chunk all eligible files for a repository's active published analysis/index version.
 * Fetches source via githubContentService using exact stored blobSha.
 */
async function chunkRepositoryActiveVersion(repositoryId, options = {}) {
  const repo = await Repository.findById(repositoryId).lean();
  if (!repo) {
    const err = new Error('Repository not found');
    err.status = 404;
    throw err;
  }

  if (repo.deletionRequestedAt) {
    const err = new Error('Repository deletion is in progress');
    err.status = 409;
    throw err;
  }

  const activeVersionId = options.analysisVersionId || repo.activeAnalysisVersionId;
  if (!activeVersionId) {
    const err = new Error('No published analysis version available for chunking');
    err.status = 404;
    throw err;
  }

  const indexVersionId = options.indexVersionId || activeVersionId;
  const commitSha = options.commitSha ?? repo.activeCommitSha ?? null;
  const ragVersionId = options.ragVersionId || null;

  const files = await File.find({
    repositoryId: repo._id,
    indexVersionId,
    type: 'blob',
    $or: [{ skippedReason: null }, { skippedReason: { $exists: false } }],
  })
    .sort({ path: 1 })
    .lean();

  const analysisResults = await AnalysisResult.find({
    repositoryId: repo._id,
    indexVersionId: activeVersionId,
  })
    .select('fileId filePath language symbols')
    .lean();

  const analysisByPath = new Map(analysisResults.map((ar) => [ar.filePath, ar]));

  const fetchContentFn = options.fetchFileContent || fetchFileContent;
  const chunks = [];
  const skippedFiles = [];

  for (const file of files) {
    const skipReason = shouldSkipChunkingFile(file.path, options);
    if (skipReason) {
      skippedFiles.push({ filePath: file.path, reason: skipReason });
      continue;
    }

    if (!file.blobSha) {
      skippedFiles.push({ filePath: file.path, reason: 'missing_blob_sha' });
      continue;
    }

    if (typeof file.size === 'number' && file.size > MAX_FILE_SIZE_BYTES) {
      skippedFiles.push({ filePath: file.path, reason: 'exceeds_max_size' });
      continue;
    }

    const analysis = analysisByPath.get(file.path);
    // By default, chunk files that have an AnalysisResult; allow line-only chunking if configured
    if (!analysis && options.includeUnanalyzedFiles === false) {
      skippedFiles.push({ filePath: file.path, reason: 'no_analysis_result' });
      continue;
    }

    let source;
    try {
      source = await fetchContentFn(repo.githubOwner, repo.githubRepo, file.blobSha);
    } catch (err) {
      if (
        err.code === 'BlobTooLarge' ||
        err.code === 'BinaryContent' ||
        err.code === 'InvalidUtf8'
      ) {
        skippedFiles.push({ filePath: file.path, reason: err.code });
        continue;
      }
      logger.warn(
        { repositoryId: String(repo._id), filePath: file.path, code: err.code },
        `Skipping file during chunking: ${err.message}`
      );
      throw err;
    }

    const rawFileChunks = chunkFileSource({
      source,
      filePath: file.path,
      language: analysis ? analysis.language : inferLanguageFromPath(file.path),
      symbols: analysis ? analysis.symbols : [],
      metadata: {
        userId: repo.owner,
        repositoryId: repo._id,
        commitSha,
        indexVersionId,
        fileId: file._id,
      },
      options,
    });
    const fileChunks = mergeSmallAdjacentChunks(rawFileChunks, options).map((c) => ({
      ...c,
      analysisVersionId: activeVersionId,
      ...(ragVersionId ? { ragVersionId } : {}),
    }));

    chunks.push(...fileChunks);
  }

  return {
    repositoryId: String(repo._id),
    analysisVersionId: activeVersionId,
    indexVersionId,
    commitSha,
    totalFilesProcessed: files.length - skippedFiles.length,
    skippedFiles,
    chunks,
  };
}

module.exports = {
  chunkFileSource,
  chunkRepositoryActiveVersion,
  buildChunkId,
  inferLanguageFromPath,
  shouldSkipChunkingFile,
  mergeSmallAdjacentChunks,
  DEFAULT_MAX_CHUNK_LINES,
  DEFAULT_OVERLAP_LINES,
  DEFAULT_MAX_SYMBOL_LINES,
};
