// server/scripts/generateDemoAnswers.js
const mongoose = require('mongoose');
const config = require('../config');
const Repository = require('../models/Repository');
const File = require('../models/File');
const DemoAnswer = require('../models/DemoAnswer');
const { getCuratedQuestionsForRepo } = require('../config/demoQuestions');
const { retrieveRelevantChunks } = require('../services/ragRetrievalService');
const { generateGroundedAnswer } = require('../services/ragAnswerService');
const { defaultDemoAskLimiter } = require('../utils/demoAskLimiter');

function sleep(ms) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isDailyQuotaError(err) {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  if (code === 'EMBEDDING_DAILY_QUOTA' || code === 'DAILY_QUOTA_EXCEEDED') {
    return true;
  }
  const msg = String(err.message || '').toLowerCase();
  if (err.status === 429 && (msg.includes('perday') || msg.includes('daily') || msg.includes('per_day'))) {
    return true;
  }
  return false;
}

/**
 * Validate citations against indexed files and valid positive line ranges.
 * Returns { validCitations, droppedCitations }.
 */
function validateDemoCitations(citations, indexedFilePathSet, retrievedChunks = []) {
  if (!Array.isArray(citations) || citations.length === 0) {
    return { validCitations: [], droppedCitations: [] };
  }

  const validCitations = [];
  const droppedCitations = [];
  const seen = new Set();

  for (const cit of citations) {
    if (!cit || typeof cit.filePath !== 'string' || !cit.filePath.trim()) {
      droppedCitations.push({ citation: cit, reason: 'missing_file_path' });
      continue;
    }

    const filePath = cit.filePath.trim();
    if (!indexedFilePathSet.has(filePath)) {
      droppedCitations.push({ citation: cit, reason: 'file_not_in_active_index' });
      continue;
    }

    const startLine = Number(cit.startLine);
    const endLine = Number(cit.endLine);
    if (
      !Number.isInteger(startLine) ||
      !Number.isInteger(endLine) ||
      startLine < 1 ||
      endLine < startLine
    ) {
      droppedCitations.push({ citation: cit, reason: 'invalid_line_range' });
      continue;
    }

    if (Array.isArray(retrievedChunks) && retrievedChunks.length > 0) {
      const matchesChunk = retrievedChunks.some(
        (chunk) =>
          chunk.filePath === filePath &&
          startLine <= chunk.endLine &&
          endLine >= chunk.startLine
      );
      if (!matchesChunk) {
        droppedCitations.push({ citation: cit, reason: 'outside_retrieved_chunks' });
        continue;
      }
    }

    const dedupeKey = `${filePath}:${startLine}-${endLine}`;
    if (seen.has(dedupeKey)) {
      continue;
    }
    seen.add(dedupeKey);

    validCitations.push({
      filePath,
      startLine,
      endLine,
      symbolName:
        typeof cit.symbolName === 'string' && cit.symbolName.trim()
          ? cit.symbolName.trim()
          : null,
    });
  }

  return { validCitations, droppedCitations };
}

/**
 * Generate pending_review DemoAnswer records for a demo repository.
 * Makes at most 1 embedding call and 1 generation call per generated question.
 */
async function generateDemoAnswersForRepo({
  repositoryId,
  force = false,
  delayMs = 1500,
  retrieveFn = retrieveRelevantChunks,
  generateFn = generateGroundedAnswer,
}) {
  if (!repositoryId || !mongoose.Types.ObjectId.isValid(String(repositoryId))) {
    throw new Error('Invalid repositoryId');
  }

  const repo = await Repository.findById(repositoryId).lean();
  if (!repo || repo.deletionRequestedAt) {
    throw new Error(`Repository not found: ${repositoryId}`);
  }
  if (!repo.isDemo) {
    throw new Error(`Refusing to generate demo answers: repository ${repositoryId} does not have isDemo=true`);
  }
  if (repo.analysisStatus !== 'completed') {
    throw new Error(
      `Refusing to generate demo answers: analysisStatus is '${repo.analysisStatus}' (expected 'completed')`
    );
  }
  if (!repo.activeRagVersionId) {
    throw new Error('Refusing to generate demo answers: repository has no activeRagVersionId');
  }

  const indexedFiles = repo.activeIndexVersionId
    ? await File.find({
        repositoryId: repo._id,
        indexVersionId: repo.activeIndexVersionId,
        type: 'blob',
      })
        .select('path')
        .lean()
    : [];
  const indexedFilePathSet = new Set(indexedFiles.map((f) => f.path));

  const questions = getCuratedQuestionsForRepo(repo.githubOwner, repo.githubRepo);
  const summary = {
    repositoryId: String(repo._id),
    repository: `${repo.githubOwner}/${repo.githubRepo}`,
    ragVersionId: repo.activeRagVersionId,
    totalConfigured: questions.length,
    generated: 0,
    skipped: 0,
    invalidCitationsDropped: 0,
    droppedDetails: [],
    stoppedEarlyReason: null,
  };

  for (let i = 0; i < questions.length; i += 1) {
    const question = String(questions[i] || '').trim();
    if (!question) continue;

    const normalizedQuestion = defaultDemoAskLimiter.normalizeQuestion(question);
    const existing = await DemoAnswer.findOne({
      repositoryId: repo._id,
      ragVersionId: repo.activeRagVersionId,
      normalizedQuestion,
    }).lean();

    if (existing && !force) {
      summary.skipped += 1;
      continue;
    }

    if (i > 0 && delayMs > 0) {
      await sleep(delayMs);
    }

    try {
      const retrieval = await retrieveFn({
        userId: String(repo.owner),
        repositoryId: String(repo._id),
        question,
        topK: config.demoAskTopK,
      });

      const chunks = Array.isArray(retrieval?.chunks) ? retrieval.chunks : [];
      const answerResult = await generateFn({
        question,
        chunks,
        repositoryName: retrieval?.repositoryName || `${repo.githubOwner}/${repo.githubRepo}`,
      });

      const { validCitations, droppedCitations } = validateDemoCitations(
        answerResult?.citations || [],
        indexedFilePathSet,
        chunks
      );

      if (droppedCitations.length > 0) {
        summary.invalidCitationsDropped += droppedCitations.length;
        summary.droppedDetails.push({
          question,
          dropped: droppedCitations,
        });
      }

      await DemoAnswer.findOneAndUpdate(
        {
          repositoryId: repo._id,
          ragVersionId: repo.activeRagVersionId,
          normalizedQuestion,
        },
        {
          $set: {
            commitSha: repo.activeCommitSha || null,
            question,
            answer: answerResult?.answer || '',
            citations: validCitations,
            insufficientContext: chunks.length === 0,
            status: 'pending_review',
            generatedAt: new Date(),
            approvedAt: null,
            embeddingProvider: repo.activeRagEmbeddingProvider || config.embeddingProvider || null,
            embeddingModel: repo.activeRagEmbeddingModel || config.embeddingModel || null,
            generationModel: config.geminiChatModel || null,
          },
        },
        { upsert: true, new: true }
      );

      summary.generated += 1;
    } catch (err) {
      if (isDailyQuotaError(err)) {
        summary.stoppedEarlyReason = `Daily quota exceeded: ${err.message}`;
        break;
      }
      throw err;
    }
  }

  return summary;
}

function parseCliArgs(argv) {
  const args = argv.slice(2);
  if (args.length < 1) return null;

  const parsed = {
    repositoryId: args[0],
    force: false,
    delayMs: 1500,
  };

  for (let i = 1; i < args.length; i += 1) {
    if (args[i] === '--force') {
      parsed.force = true;
    } else if (args[i] === '--delay-ms' && i + 1 < args.length) {
      parsed.delayMs = Math.max(0, Number(args[++i]) || 0);
    }
  }
  return parsed;
}

async function main() {
  const parsed = parseCliArgs(process.argv);
  if (!parsed) {
    // eslint-disable-next-line no-console
    console.error('Usage: node scripts/generateDemoAnswers.js <repositoryId> [--force] [--delay-ms 1500]');
    process.exit(1);
  }

  await mongoose.connect(config.mongoUri);
  try {
    const summary = await generateDemoAnswersForRepo(parsed);
    // eslint-disable-next-line no-console
    console.log(JSON.stringify(summary, null, 2));
    if (summary.stoppedEarlyReason) {
      process.exitCode = 2;
    }
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    // eslint-disable-next-line no-console
    console.error(err.message);
    process.exit(1);
  });
}

module.exports = {
  generateDemoAnswersForRepo,
  validateDemoCitations,
  isDailyQuotaError,
  parseCliArgs,
};
