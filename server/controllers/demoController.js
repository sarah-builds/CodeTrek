// server/controllers/demoController.js
const mongoose = require('mongoose');
const config = require('../config');
const Repository = require('../models/Repository');
const File = require('../models/File');
const AnalysisResult = require('../models/AnalysisResult');
const DemoAnswer = require('../models/DemoAnswer');
const { getCuratedQuestionsForRepo } = require('../config/demoQuestions');
const {
  getRepositoryTreeForRepo,
  getFileContentForRepo,
} = require('./repositoryController');
const {
  getAnalysisStatusForRepo,
  getFileAnalysisForRepo,
  getSymbolsForRepo,
  getDependenciesForRepo,
  getCallsForRepo,
} = require('./analysisController');
const { retrieveRelevantChunks } = require('../services/ragRetrievalService');
const {
  generateGroundedAnswer,
  generateGroundedAnswerStream,
} = require('../services/ragAnswerService');
const { defaultDemoAskLimiter } = require('../utils/demoAskLimiter');
const { logger } = require('../utils/logger');

async function getDemoRepoOr404(id) {
  if (!id || !mongoose.Types.ObjectId.isValid(String(id))) {
    return null;
  }
  const repo = await Repository.findOne({
    _id: id,
    isDemo: true,
    deletionRequestedAt: null,
    analysisStatus: 'completed',
    activeRagVersionId: { $nin: [null, ''] },
  });
  return repo || null;
}

async function computeSafeRepoStats(repo) {
  const [fileCount, nodeCount, edgeAgg] = await Promise.all([
    repo.activeIndexVersionId
      ? File.countDocuments({
          repositoryId: repo._id,
          indexVersionId: repo.activeIndexVersionId,
          type: 'blob',
        })
      : 0,
    repo.activeAnalysisVersionId
      ? AnalysisResult.countDocuments({
          repositoryId: repo._id,
          indexVersionId: repo.activeAnalysisVersionId,
        })
      : 0,
    repo.activeAnalysisVersionId
      ? AnalysisResult.aggregate([
          {
            $match: {
              repositoryId: repo._id,
              indexVersionId: repo.activeAnalysisVersionId,
            },
          },
          {
            $project: {
              importCount: { $size: { $ifNull: ['$imports', []] } },
            },
          },
          {
            $group: {
              _id: null,
              totalEdges: { $sum: '$importCount' },
            },
          },
        ])
      : [],
  ]);

  return {
    fileCount: fileCount || 0,
    nodeCount: nodeCount || 0,
    edgeCount: edgeAgg?.[0]?.totalEdges || 0,
  };
}

function serializeDemoRepository(repo, stats) {
  return {
    id: String(repo._id),
    _id: String(repo._id),
    owner: repo.githubOwner,
    githubOwner: repo.githubOwner,
    githubRepo: repo.githubRepo,
    name: repo.name || repo.githubRepo,
    description: repo.demoDescription || repo.description || '',
    demoTitle: repo.demoTitle || `${repo.githubOwner}/${repo.githubRepo}`,
    demoDescription: repo.demoDescription || repo.description || '',
    defaultBranch: repo.defaultBranch || 'main',
    activeCommitSha: repo.activeCommitSha || null,
    indexingStatus: repo.indexingStatus || 'completed',
    analysisStatus: repo.analysisStatus,
    ragStatus: repo.ragStatus || 'completed',
    isDemo: true,
    fileCount: stats.fileCount,
    nodeCount: stats.nodeCount,
    edgeCount: stats.edgeCount,
  };
}

/**
 * GET /api/demo/repositories
 */
async function listDemoRepositories(req, res) {
  const repos = await Repository.find({
    isDemo: true,
    deletionRequestedAt: null,
    analysisStatus: 'completed',
    activeRagVersionId: { $nin: [null, ''] },
  })
    .sort({ demoSortOrder: 1, createdAt: 1 })
    .lean();

  const items = await Promise.all(
    repos.map(async (repo) => {
      const stats = await computeSafeRepoStats(repo);
      return serializeDemoRepository(repo, stats);
    })
  );

  return res.status(200).json({ repositories: items });
}

/**
 * GET /api/demo/repositories/:id
 */
async function getDemoRepository(req, res) {
  const repo = await getDemoRepoOr404(req.params.id);
  if (!repo) {
    return res.status(404).json({ message: 'Demo repository not found' });
  }
  const stats = await computeSafeRepoStats(repo);
  return res.status(200).json(serializeDemoRepository(repo, stats));
}

/**
 * GET /api/demo/repositories/:id/tree
 */
async function getDemoTree(req, res) {
  const repo = await getDemoRepoOr404(req.params.id);
  if (!repo) {
    return res.status(404).json({ message: 'Demo repository not found' });
  }
  return getRepositoryTreeForRepo(repo, res);
}

/**
 * GET /api/demo/repositories/:id/files
 */
async function getDemoFiles(req, res) {
  const repo = await getDemoRepoOr404(req.params.id);
  if (!repo) {
    return res.status(404).json({ message: 'Demo repository not found' });
  }
  if (!repo.activeIndexVersionId) {
    return res.status(404).json({ message: 'No indexed files available' });
  }

  const files = await File.find({
    repositoryId: repo._id,
    indexVersionId: repo.activeIndexVersionId,
  })
    .select('path type size skippedReason -_id')
    .sort({ path: 1 })
    .lean();

  return res.status(200).json({ files });
}

/**
 * GET /api/demo/repositories/:id/files/content?path=...
 */
async function getDemoFileContent(req, res) {
  const repo = await getDemoRepoOr404(req.params.id);
  if (!repo) {
    return res.status(404).json({ message: 'Demo repository not found' });
  }
  return getFileContentForRepo(repo, req, res);
}

/**
 * GET /api/demo/repositories/:id/analysis/status
 */
async function getDemoAnalysisStatus(req, res) {
  const repo = await getDemoRepoOr404(req.params.id);
  if (!repo) {
    return res.status(404).json({ message: 'Demo repository not found' });
  }
  return getAnalysisStatusForRepo(repo, req, res);
}

/**
 * GET /api/demo/repositories/:id/analysis/files?path=...
 */
async function getDemoFileAnalysis(req, res) {
  const repo = await getDemoRepoOr404(req.params.id);
  if (!repo) {
    return res.status(404).json({ message: 'Demo repository not found' });
  }
  return getFileAnalysisForRepo(repo, req, res);
}

/**
 * GET /api/demo/repositories/:id/analysis/symbols
 */
async function getDemoSymbols(req, res) {
  const repo = await getDemoRepoOr404(req.params.id);
  if (!repo) {
    return res.status(404).json({ message: 'Demo repository not found' });
  }
  return getSymbolsForRepo(repo, req, res);
}

/**
 * GET /api/demo/repositories/:id/analysis/dependencies
 * Also mounted at GET /api/demo/repositories/:id/graph
 */
async function getDemoDependencies(req, res) {
  const repo = await getDemoRepoOr404(req.params.id);
  if (!repo) {
    return res.status(404).json({ message: 'Demo repository not found' });
  }
  return getDependenciesForRepo(repo, req, res);
}

/**
 * GET /api/demo/repositories/:id/analysis/calls
 */
async function getDemoCalls(req, res) {
  const repo = await getDemoRepoOr404(req.params.id);
  if (!repo) {
    return res.status(404).json({ message: 'Demo repository not found' });
  }
  return getCallsForRepo(repo, req, res);
}

function writeSseEvent(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/**
 * POST /api/demo/repositories/:id/ask
 */
async function askDemoRepository(req, res) {
  const repo = await getDemoRepoOr404(req.params.id);
  if (!repo) {
    return res.status(404).json({ message: 'Demo repository not found' });
  }

  const rawQuestion = req.body?.question;
  if (typeof rawQuestion !== 'string' || !rawQuestion.trim()) {
    return res.status(400).json({ message: 'question is required and must be a non-empty string' });
  }

  const question = rawQuestion.trim();
  if (question.length > config.demoAskMaxQuestionLength) {
    return res.status(400).json({
      message: `Question must be at most ${config.demoAskMaxQuestionLength} characters in demo mode`,
      code: 'QUESTION_TOO_LONG',
    });
  }

  const wantStream = req.query.stream === 'true' || req.query.stream === '1';
  const normalizedQuestion = defaultDemoAskLimiter.normalizeQuestion(question);

  // 0. Pre-generated approved DemoAnswer for current activeRagVersionId
  // Served immediately without calling Jina/Gemini and without consuming rate limit or daily cap.
  const preGenerated = await DemoAnswer.findOne({
    repositoryId: repo._id,
    ragVersionId: repo.activeRagVersionId,
    normalizedQuestion,
    status: 'approved',
  }).lean();

  if (preGenerated) {
    const prePayload = {
      answer: preGenerated.answer,
      citations: preGenerated.citations || [],
      insufficientContext: Boolean(preGenerated.insufficientContext),
      preGenerated: true,
    };

    if (wantStream) {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      if (prePayload.answer) {
        writeSseEvent(res, 'delta', { text: prePayload.answer });
      }
      writeSseEvent(res, 'done', prePayload);
      return res.end();
    }

    return res.status(200).json(prePayload);
  }

  // 1. Per-IP rate limit
  const rateCheck = defaultDemoAskLimiter.checkRateLimit(req.ip);
  if (!rateCheck.allowed) {
    res.setHeader('Retry-After', String(rateCheck.retryAfterSeconds));
    return res.status(429).json({
      message: rateCheck.message,
      code: 'DEMO_RATE_LIMIT',
      retryAfterSeconds: rateCheck.retryAfterSeconds,
    });
  }

  // 2. Normalized question cache hit (does not consume daily quota)
  const cached = defaultDemoAskLimiter.getCachedAnswer(
    repo._id,
    repo.activeRagVersionId,
    question
  );

  if (cached) {
    if (wantStream) {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      if (cached.answer) {
        writeSseEvent(res, 'delta', { text: cached.answer });
      }
      writeSseEvent(res, 'done', {
        answer: cached.answer,
        citations: cached.citations || [],
        insufficientContext: Boolean(cached.insufficientContext),
        cached: true,
      });
      return res.end();
    }

    return res.status(200).json({
      ...cached,
      cached: true,
    });
  }

  // 3. Global daily cap check
  const capCheck = defaultDemoAskLimiter.consumeDailyCap();
  if (!capCheck.allowed) {
    res.setHeader('Retry-After', String(capCheck.retryAfterSeconds));
    return res.status(429).json({
      message: capCheck.message,
      code: 'DEMO_DAILY_CAP',
      resetsAt: capCheck.resetsAt,
      retryAfterSeconds: capCheck.retryAfterSeconds,
    });
  }

  // 4. Retrieve chunks using internal repo.owner (never returned to client)
  const retrieval = await retrieveRelevantChunks({
    userId: String(repo.owner),
    repositoryId: String(repo._id),
    question,
    topK: config.demoAskTopK,
  });

  const insufficientContext = (retrieval.chunks || []).length === 0;

  if (wantStream && typeof generateGroundedAnswerStream === 'function') {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    try {
      const result = await generateGroundedAnswerStream({
        question,
        chunks: retrieval.chunks,
        repositoryName: retrieval.repositoryName || `${repo.githubOwner}/${repo.githubRepo}`,
        signal: abortController.signal,
        onDelta: (text) => {
          if (!res.writableEnded) {
            writeSseEvent(res, 'delta', { text });
          }
        },
      });

      const payload = {
        answer: result.answer,
        citations: result.citations || [],
        insufficientContext,
      };
      defaultDemoAskLimiter.setCachedAnswer(
        repo._id,
        repo.activeRagVersionId,
        question,
        payload
      );

      if (!res.writableEnded) {
        writeSseEvent(res, 'done', { ...payload, cached: false, preGenerated: false });
        res.end();
      }
    } catch (err) {
      if (abortController.signal.aborted) {
        if (!res.writableEnded) res.end();
        return;
      }
      logger.error({ repositoryId: String(repo._id), err: err.message }, 'Demo ask stream failed');
      if (!res.writableEnded) {
        writeSseEvent(res, 'error', {
          error: err.message || 'Failed to generate answer',
          code: err.code || 'DEMO_ASK_ERROR',
        });
        res.end();
      }
    }
    return;
  }

  const result = await generateGroundedAnswer({
    question,
    chunks: retrieval.chunks,
    repositoryName: retrieval.repositoryName || `${repo.githubOwner}/${repo.githubRepo}`,
  });

  const payload = {
    answer: result.answer,
    citations: result.citations || [],
    insufficientContext,
  };

  defaultDemoAskLimiter.setCachedAnswer(
    repo._id,
    repo.activeRagVersionId,
    question,
    payload
  );

  return res.status(200).json({
    ...payload,
    cached: false,
    preGenerated: false,
  });
}

/**
 * GET /api/demo/repositories/:id/suggested-questions
 */
async function getDemoSuggestedQuestions(req, res) {
  const repo = await getDemoRepoOr404(req.params.id);
  if (!repo) {
    return res.status(404).json({ message: 'Demo repository not found' });
  }

  const approvedAnswers = await DemoAnswer.find({
    repositoryId: repo._id,
    ragVersionId: repo.activeRagVersionId,
    status: 'approved',
  })
    .sort({ approvedAt: 1, generatedAt: 1 })
    .lean();

  const approvedByNorm = new Map();
  for (const item of approvedAnswers) {
    approvedByNorm.set(item.normalizedQuestion, item);
  }

  const curated = getCuratedQuestionsForRepo(repo.githubOwner, repo.githubRepo);
  const seenNorm = new Set();
  const questions = [];

  for (const q of curated) {
    const norm = defaultDemoAskLimiter.normalizeQuestion(q);
    seenNorm.add(norm);
    const match = approvedByNorm.get(norm);
    if (match) {
      questions.push({
        question: match.question || q,
        preGenerated: true,
        answer: match.answer,
        citations: match.citations || [],
        insufficientContext: Boolean(match.insufficientContext),
        approvedAt: match.approvedAt || null,
      });
    } else {
      questions.push({
        question: q,
        preGenerated: false,
      });
    }
  }

  for (const item of approvedAnswers) {
    if (!seenNorm.has(item.normalizedQuestion)) {
      seenNorm.add(item.normalizedQuestion);
      questions.push({
        question: item.question,
        preGenerated: true,
        answer: item.answer,
        citations: item.citations || [],
        insufficientContext: Boolean(item.insufficientContext),
        approvedAt: item.approvedAt || null,
      });
    }
  }

  return res.status(200).json({ questions });
}

module.exports = {
  listDemoRepositories,
  getDemoRepository,
  getDemoTree,
  getDemoFiles,
  getDemoFileContent,
  getDemoAnalysisStatus,
  getDemoFileAnalysis,
  getDemoSymbols,
  getDemoDependencies,
  getDemoCalls,
  askDemoRepository,
  getDemoSuggestedQuestions,
};
