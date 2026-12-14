// server/controllers/analysisController.js
/**
 * Analysis Controller – Milestone 3, Phase 7 implementation.
 *
 * Exposes read-only endpoints for repository analysis results:
 * - GET /api/repositories/:id/analysis/status
 * - GET /api/repositories/:id/analysis/files?path=...
 * - GET /api/repositories/:id/analysis/symbols?kind=...&page=...&limit=...
 * - GET /api/repositories/:id/analysis/dependencies?resolved=...&page=...&limit=...
 * - GET /api/repositories/:id/analysis/calls?callee=...&callType=...&page=...&limit=...
 *
 * Strict version safety:
 * - All data endpoints query ONLY Repository.activeAnalysisVersionId.
 * - Stale results from activeAnalysisVersionId are served with staleResults=true
 *   while analysis is running or failed.
 * - Unpublished partial results are never exposed.
 */

'use strict';

const mongoose = require('mongoose');
const Repository = require('../models/Repository');
const AnalysisJob = require('../models/AnalysisJob');
const AnalysisResult = require('../models/AnalysisResult');
const { resolveCallsForPage } = require('../services/callResolverService');

const VALID_SYMBOL_KINDS = new Set([
  'function',
  'arrowFunction',
  'class',
  'method',
  'reactComponent',
]);

const VALID_CALL_TYPES = new Set(['direct', 'method', 'new']);

/**
 * Validate repository ID, retrieve repository, and verify ownership.
 * Throws 400 on invalid ID, 404 if not found, 403 on ownership mismatch.
 */
async function getRepoAndAssertOwnership(req) {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    const err = new Error('Invalid repository ID');
    err.status = 400;
    throw err;
  }

  const repo = await Repository.findById(id);
  if (!repo) {
    const err = new Error('Repository not found');
    err.status = 404;
    throw err;
  }

  if (repo.owner.toString() !== req.userId) {
    const err = new Error('Forbidden');
    err.status = 403;
    throw err;
  }

  return repo;
}

/**
 * Calculate metadata including staleResults and source commit/version IDs.
 */
async function getAnalysisMetadata(repo) {
  const staleResults = Boolean(
    repo.activeAnalysisVersionId && (
      repo.analysisStatus === 'running' ||
      repo.analysisStatus === 'queued' ||
      repo.analysisStatus === 'failed' ||
      (repo.pendingAnalysisVersionId && repo.pendingAnalysisVersionId !== repo.activeAnalysisVersionId)
    )
  );

  let sourceIndexVersionId = repo.activeAnalysisVersionId || null;
  let sourceCommitSha = repo.activeCommitSha || null;

  if (repo.activeAnalysisVersionId) {
    const publishedJob = await AnalysisJob.findOne({
      repositoryId: repo._id,
      indexVersionId: repo.activeAnalysisVersionId,
    }).lean();

    if (publishedJob) {
      if (publishedJob.commitSha) {
        sourceCommitSha = publishedJob.commitSha;
      }
      if (publishedJob.indexVersionId) {
        sourceIndexVersionId = publishedJob.indexVersionId;
      }
    }
  }

  return {
    analysisVersionId: repo.activeAnalysisVersionId || null,
    sourceIndexVersionId,
    sourceCommitSha,
    analysisStatus: repo.analysisStatus || 'none',
    staleResults,
  };
}

/**
 * Parse and validate pagination parameters with maximum limits.
 */
function parsePagination(query, maxLimit = 200, defaultLimit = 50) {
  let page = 1;
  let limit = defaultLimit;

  if (query.page !== undefined) {
    const parsedPage = Number(query.page);
    if (!Number.isInteger(parsedPage) || parsedPage < 1) {
      const err = new Error('Invalid page parameter. Must be an integer >= 1');
      err.status = 400;
      throw err;
    }
    page = parsedPage;
  }

  if (query.limit !== undefined) {
    const parsedLimit = Number(query.limit);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1) {
      const err = new Error(`Invalid limit parameter. Must be an integer between 1 and ${maxLimit}`);
      err.status = 400;
      throw err;
    }
    if (parsedLimit > maxLimit) {
      const err = new Error(`Limit parameter exceeds maximum allowed of ${maxLimit}`);
      err.status = 400;
      throw err;
    }
    limit = parsedLimit;
  }

  return { page, limit };
}

/**
 * Validate file path query parameter:
 * - Required
 * - Max 1024 characters
 * - Relative POSIX path (no leading slash, no Windows drive, no backslashes)
 * - No path traversal ('..' or '.' segments)
 */
function validateFilePath(filePath) {
  if (filePath === undefined || filePath === null || typeof filePath !== 'string') {
    const err = new Error('Path query parameter is required');
    err.status = 400;
    throw err;
  }

  const trimmed = filePath.trim();
  if (trimmed.length === 0) {
    const err = new Error('Path query parameter cannot be empty');
    err.status = 400;
    throw err;
  }

  if (trimmed.length > 1024) {
    const err = new Error('Path exceeds maximum length of 1024 characters');
    err.status = 400;
    throw err;
  }

  if (
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    /^[a-zA-Z]:/.test(trimmed) ||
    trimmed.includes('\\')
  ) {
    const err = new Error('Path must be a relative POSIX path');
    err.status = 400;
    throw err;
  }

  const segments = trimmed.split('/');
  if (segments.some((seg) => seg === '..' || seg === '.' || seg === '')) {
    const err = new Error('Path contains invalid or traversal components');
    err.status = 400;
    throw err;
  }

  return trimmed;
}

/**
 * GET /api/repositories/:id/analysis/status
 */
async function getAnalysisStatus(req, res) {
  const repo = await getRepoAndAssertOwnership(req);
  return getAnalysisStatusForRepo(repo, req, res);
}

async function getAnalysisStatusForRepo(repo, req, res) {

  // Pick the target job: pending version if active/queued/failed, otherwise active version
  let targetVersionId = repo.pendingAnalysisVersionId || repo.activeAnalysisVersionId;
  let job = null;
  if (targetVersionId) {
    job = await AnalysisJob.findOne({
      repositoryId: repo._id,
      indexVersionId: targetVersionId,
    }).lean();
  }
  if (!job) {
    job = await AnalysisJob.findOne({ repositoryId: repo._id })
      .sort({ createdAt: -1 })
      .lean();
  }

  const staleResults = Boolean(
    repo.activeAnalysisVersionId && (
      repo.analysisStatus === 'running' ||
      repo.analysisStatus === 'queued' ||
      repo.analysisStatus === 'failed' ||
      (repo.pendingAnalysisVersionId && repo.pendingAnalysisVersionId !== repo.activeAnalysisVersionId)
    )
  );

  return res.status(200).json({
    analysisStatus: repo.analysisStatus || 'none',
    activeAnalysisVersionId: repo.activeAnalysisVersionId || null,
    pendingAnalysisVersionId: repo.pendingAnalysisVersionId || null,
    filesTotal: job?.filesTotal ?? 0,
    filesAnalysed: job?.filesAnalysed ?? 0,
    filesSkipped: job?.filesSkipped ?? 0,
    startedAt: job?.startedAt || null,
    completedAt: job?.completedAt || null,
    errorCode: repo.analysisErrorCode || job?.errorCode || null,
    errorMessage: repo.analysisError || job?.errorMessage || null,
    staleResults,
  });
}

/**
 * GET /api/repositories/:id/analysis/files?path=src/App.jsx
 */
async function getFileAnalysis(req, res) {
  const repo = await getRepoAndAssertOwnership(req);
  return getFileAnalysisForRepo(repo, req, res);
}

async function getFileAnalysisForRepo(repo, req, res) {

  if (!repo.activeAnalysisVersionId) {
    return res.status(404).json({ message: 'No published analysis results available' });
  }

  const filePath = validateFilePath(req.query.path);
  const meta = await getAnalysisMetadata(repo);

  const result = await AnalysisResult.findOne({
    repositoryId: repo._id,
    indexVersionId: repo.activeAnalysisVersionId,
    filePath,
  }).lean();

  if (!result) {
    return res.status(404).json({ message: 'Analysis result not found for the requested file path' });
  }

  const rawCalls = (result.calls || []).map((c) => ({
    ...c,
    filePath: result.filePath,
    fileId: result.fileId,
  }));
  const resolvedCalls = await resolveCallsForPage({
    repositoryId: repo._id,
    indexVersionId: repo.activeAnalysisVersionId,
    calls: rawCalls,
  });

  return res.status(200).json({
    analysisVersionId: meta.analysisVersionId,
    sourceIndexVersionId: meta.sourceIndexVersionId,
    sourceCommitSha: meta.sourceCommitSha,
    analysisStatus: meta.analysisStatus,
    staleResults: meta.staleResults,
    fileId: result.fileId,
    filePath: result.filePath,
    language: result.language,
    parseError: result.parseError || null,
    symbolsTruncated: result.symbolsTruncated || false,
    callsTruncated: result.callsTruncated || false,
    importsTruncated: result.importsTruncated || false,
    exportsTruncated: result.exportsTruncated || false,
    symbols: result.symbols || [],
    imports: result.imports || [],
    exports: result.exports || [],
    calls: resolvedCalls,
    createdAt: result.createdAt,
    updatedAt: result.updatedAt,
  });
}

/**
 * GET /api/repositories/:id/analysis/symbols?kind=reactComponent&page=1&limit=50
 */
async function getSymbols(req, res) {
  const repo = await getRepoAndAssertOwnership(req);
  return getSymbolsForRepo(repo, req, res);
}

async function getSymbolsForRepo(repo, req, res) {

  if (!repo.activeAnalysisVersionId) {
    return res.status(404).json({ message: 'No published analysis results available' });
  }

  if (req.query.kind !== undefined && !VALID_SYMBOL_KINDS.has(req.query.kind)) {
    return res.status(400).json({
      message: `Invalid symbol kind. Supported kinds: ${Array.from(VALID_SYMBOL_KINDS).join(', ')}`,
    });
  }

  const { page, limit } = parsePagination(req.query, 200, 50);
  const meta = await getAnalysisMetadata(repo);

  const matchStage = {
    repositoryId: repo._id,
    indexVersionId: repo.activeAnalysisVersionId,
  };

  const pipeline = [
    { $match: matchStage },
    { $unwind: '$symbols' },
  ];

  if (req.query.kind) {
    pipeline.push({
      $match: { 'symbols.kind': req.query.kind },
    });
  }

  pipeline.push({
    $facet: {
      total: [{ $count: 'count' }],
      results: [
        { $skip: (page - 1) * limit },
        { $limit: limit },
        {
          $project: {
            _id: 0,
            name: '$symbols.name',
            kind: '$symbols.kind',
            startLine: '$symbols.startLine',
            endLine: '$symbols.endLine',
            startColumn: '$symbols.startColumn',
            endColumn: '$symbols.endColumn',
            startOffset: '$symbols.startOffset',
            endOffset: '$symbols.endOffset',
            isExported: '$symbols.isExported',
            className: '$symbols.className',
            filePath: '$filePath',
            fileId: '$fileId',
          },
        },
      ],
    },
  });

  const [aggResult] = await AnalysisResult.aggregate(pipeline);
  const total = aggResult?.total[0]?.count || 0;
  const totalPages = Math.ceil(total / limit);
  const symbols = aggResult?.results || [];

  return res.status(200).json({
    analysisVersionId: meta.analysisVersionId,
    sourceIndexVersionId: meta.sourceIndexVersionId,
    sourceCommitSha: meta.sourceCommitSha,
    analysisStatus: meta.analysisStatus,
    staleResults: meta.staleResults,
    page,
    limit,
    total,
    totalPages,
    symbols,
    data: symbols,
  });
}

/**
 * GET /api/repositories/:id/analysis/dependencies?resolved=true&page=1&limit=100
 */
async function getDependencies(req, res) {
  const repo = await getRepoAndAssertOwnership(req);
  return getDependenciesForRepo(repo, req, res);
}

async function getDependenciesForRepo(repo, req, res) {

  if (!repo.activeAnalysisVersionId) {
    return res.status(404).json({ message: 'No published analysis results available' });
  }

  if (req.query.resolved !== undefined && req.query.resolved !== 'true' && req.query.resolved !== 'false') {
    return res.status(400).json({
      message: "Invalid resolved parameter. Must be 'true' or 'false'",
    });
  }

  const { page, limit } = parsePagination(req.query, 500, 100);
  const meta = await getAnalysisMetadata(repo);

  const matchStage = {
    repositoryId: repo._id,
    indexVersionId: repo.activeAnalysisVersionId,
  };

  const pipeline = [
    { $match: matchStage },
    { $unwind: '$imports' },
  ];

  if (req.query.resolved === 'true') {
    pipeline.push({
      $match: {
        'imports.resolvedPath': { $exists: true, $ne: null, $nin: ['', null] },
      },
    });
  } else if (req.query.resolved === 'false') {
    pipeline.push({
      $match: {
        $or: [
          { 'imports.resolvedPath': null },
          { 'imports.resolvedPath': { $exists: false } },
          { 'imports.resolvedPath': '' },
        ],
      },
    });
  }

  pipeline.push({
    $facet: {
      total: [{ $count: 'count' }],
      results: [
        { $skip: (page - 1) * limit },
        { $limit: limit },
        {
          $project: {
            _id: 0,
            source: '$imports.source',
            importedName: '$imports.importedName',
            localName: '$imports.localName',
            kind: '$imports.kind',
            moduleType: '$imports.moduleType',
            isRelative: '$imports.isRelative',
            resolvedPath: '$imports.resolvedPath',
            line: '$imports.line',
            filePath: '$filePath',
            fileId: '$fileId',
          },
        },
      ],
    },
  });

  const [aggResult] = await AnalysisResult.aggregate(pipeline);
  const total = aggResult?.total[0]?.count || 0;
  const totalPages = Math.ceil(total / limit);
  const dependencies = aggResult?.results || [];

  return res.status(200).json({
    analysisVersionId: meta.analysisVersionId,
    sourceIndexVersionId: meta.sourceIndexVersionId,
    sourceCommitSha: meta.sourceCommitSha,
    analysisStatus: meta.analysisStatus,
    staleResults: meta.staleResults,
    page,
    limit,
    total,
    totalPages,
    dependencies,
    data: dependencies,
  });
}

/**
 * GET /api/repositories/:id/analysis/calls?callee=useState&callType=direct&page=1&limit=50
 */
async function getCalls(req, res) {
  const repo = await getRepoAndAssertOwnership(req);
  return getCallsForRepo(repo, req, res);
}

async function getCallsForRepo(repo, req, res) {

  if (!repo.activeAnalysisVersionId) {
    return res.status(404).json({ message: 'No published analysis results available' });
  }

  if (req.query.callType !== undefined && !VALID_CALL_TYPES.has(req.query.callType)) {
    return res.status(400).json({
      message: `Invalid callType parameter. Supported types: ${Array.from(VALID_CALL_TYPES).join(', ')}`,
    });
  }

  if (req.query.callee !== undefined) {
    if (typeof req.query.callee !== 'string' || req.query.callee.length > 256) {
      return res.status(400).json({ message: 'Invalid callee parameter' });
    }
  }

  if (req.query.resolved !== undefined && req.query.resolved !== 'true' && req.query.resolved !== 'false') {
    return res.status(400).json({
      message: "Invalid resolved parameter. Must be 'true' or 'false'",
    });
  }

  const { page, limit } = parsePagination(req.query, 200, 50);
  const meta = await getAnalysisMetadata(repo);

  const matchStage = {
    repositoryId: repo._id,
    indexVersionId: repo.activeAnalysisVersionId,
  };

  const pipeline = [
    { $match: matchStage },
    { $unwind: '$calls' },
  ];

  const callMatch = {};
  if (req.query.callee) {
    callMatch['calls.callee'] = req.query.callee;
  }
  if (req.query.callType) {
    callMatch['calls.callType'] = req.query.callType;
  }
  if (Object.keys(callMatch).length > 0) {
    pipeline.push({ $match: callMatch });
  }

  const projectStage = {
    $project: {
      _id: 0,
      callee: '$calls.callee',
      callType: '$calls.callType',
      startLine: '$calls.startLine',
      endLine: '$calls.endLine',
      startColumn: '$calls.startColumn',
      endColumn: '$calls.endColumn',
      startOffset: '$calls.startOffset',
      endOffset: '$calls.endOffset',
      filePath: '$filePath',
      fileId: '$fileId',
    },
  };

  let total = 0;
  let totalPages = 0;
  let calls = [];

  if (req.query.resolved !== undefined) {
    const wantResolved = req.query.resolved === 'true';
    const allRawCalls = await AnalysisResult.aggregate([...pipeline, projectStage]);
    const allResolved = await resolveCallsForPage({
      repositoryId: repo._id,
      indexVersionId: repo.activeAnalysisVersionId,
      calls: allRawCalls,
    });
    const filtered = allResolved.filter((c) => c.resolved === wantResolved);
    total = filtered.length;
    totalPages = Math.ceil(total / limit);
    calls = filtered.slice((page - 1) * limit, page * limit);
  } else {
    pipeline.push({
      $facet: {
        total: [{ $count: 'count' }],
        results: [
          { $skip: (page - 1) * limit },
          { $limit: limit },
          projectStage,
        ],
      },
    });

    const [aggResult] = await AnalysisResult.aggregate(pipeline);
    total = aggResult?.total[0]?.count || 0;
    totalPages = Math.ceil(total / limit);
    const rawCalls = aggResult?.results || [];
    calls = await resolveCallsForPage({
      repositoryId: repo._id,
      indexVersionId: repo.activeAnalysisVersionId,
      calls: rawCalls,
    });
  }

  return res.status(200).json({
    analysisVersionId: meta.analysisVersionId,
    sourceIndexVersionId: meta.sourceIndexVersionId,
    sourceCommitSha: meta.sourceCommitSha,
    analysisStatus: meta.analysisStatus,
    staleResults: meta.staleResults,
    page,
    limit,
    total,
    totalPages,
    calls,
    data: calls,
  });
}

module.exports = {
  getAnalysisStatus,
  getFileAnalysis,
  getSymbols,
  getDependencies,
  getCalls,
  getAnalysisStatusForRepo,
  getFileAnalysisForRepo,
  getSymbolsForRepo,
  getDependenciesForRepo,
  getCallsForRepo,
  // Exported helpers for testing validation logic directly
  _helpers: {
    validateFilePath,
    parsePagination,
    getAnalysisMetadata,
  },
};
