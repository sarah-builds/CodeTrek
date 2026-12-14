// server/controllers/repositoryController.js
const { randomUUID: uuidv4 } = require('crypto');
const mongoose = require('mongoose');
const Repository = require('../models/Repository');
const IndexingJob = require('../models/IndexingJob');
const File = require('../models/File');
const AnalysisJob = require('../models/AnalysisJob');
const AnalysisResult = require('../models/AnalysisResult');
const RagJob = require('../models/RagJob');
const config = require('../config');
const logger = require('../utils/logger');
const {
  parseGitHubUrl,
  verifyRepoExists,
  fetchRepoMetadata,
  fetchLatestCommitSha,
  fetchTreeShaFromCommit,
  fetchRepoTreeWithFallback,
  evaluateEntryLimits,
} = require('../services/githubService');
const { enqueueIndexingJob, cancelJobForRepository } = require('../jobs/indexingJobRunner');
const { cancelAnalysisJobForRepository } = require('../jobs/analysisJobRunner');
const {
  cancelRagJobForRepository,
  createAndEnqueueRagJob,
  recoverInterruptedRagJobs,
  isRagConfigured,
  buildRagVersionId,
  _internal: ragRunnerInternal,
} = require('../jobs/ragJobRunner');
const { deleteRepositoryPoints } = require('../services/qdrantService');
const { awaitWorkerSettlement } = require('../services/analysisWorkerPool');
const { fetchFileContent } = require('../services/githubContentService');
const { _helpers: { validateFilePath } } = require('./analysisController');

/** Helper to ensure the requesting user owns the repository */
function assertOwnership(req, repo) {
  if (repo.owner.toString() !== req.userId) {
    const err = new Error('Forbidden');
    err.status = 403;
    throw err;
  }
}

/** POST /api/repositories */
async function createRepository(req, res) {
  const { url } = req.body;
  if (!url) {
    return res.status(400).json({ message: 'GitHub repository URL required' });
  }
  // Validate and extract owner/repo
  const { owner: githubOwner, repo: githubRepo } = parseGitHubUrl(url);

  // Prevent duplicates for this user
  const existing = await Repository.findOne({ owner: req.userId, githubOwner, githubRepo });
  if (existing) {
    return res.status(409).json({ message: 'Repository already added' });
  }

  // Verify repo exists (public) and fetch metadata
  await verifyRepoExists(githubOwner, githubRepo);
  const meta = await fetchRepoMetadata(githubOwner, githubRepo);
  if (!meta.defaultBranch) {
    const err = new Error('Repository default branch not found');
    err.status = 400;
    throw err;
  }

  // Get latest commit SHA for default branch
  const commitSha = await fetchLatestCommitSha(githubOwner, githubRepo, meta.defaultBranch);
  // Get tree SHA from commit
  const treeSha = await fetchTreeShaFromCommit(githubOwner, githubRepo, commitSha);

  // Create Repository record
  const repoDoc = await Repository.create({
    owner: req.userId,
    githubOwner,
    githubRepo,
    name: meta.name,
    description: meta.description,
    defaultBranch: meta.defaultBranch,
    visibility: meta.visibility,
    activeCommitSha: commitSha,
    activeTreeSha: treeSha,
    indexedAt: null,
    indexingStatus: 'pending', // pending → fetching → scanning → completed
  });

  // Create indexing job with a fresh version ID and queued status
  const indexVersionId = uuidv4();
  const job = await IndexingJob.create({
    repositoryId: repoDoc._id,
    repository: repoDoc._id,
    owner: req.userId,
    status: 'queued',
    indexVersionId,
  });

  // Update repository with pending version ID for later reference
  repoDoc.pendingIndexVersionId = indexVersionId;
  await repoDoc.save();

  // Enqueue job
  enqueueIndexingJob(job._id, {
    repositoryId: repoDoc._id,
    githubOwner,
    githubRepo,
    defaultBranch: meta.defaultBranch,
    commitSha,
    treeSha,
    indexVersionId,
  });

  return res.status(201).json({
    id: repoDoc._id,
    name: repoDoc.name,
    description: repoDoc.description,
    defaultBranch: repoDoc.defaultBranch,
    indexingStatus: repoDoc.indexingStatus,
  });
}

/** GET /api/repositories */
async function listRepositories(req, res) {
  const repos = await Repository.find({ owner: req.userId }).sort({ createdAt: -1 });
  return res.json(repos.map(r => ({
    id: r._id,
    name: r.name,
    description: r.description,
    defaultBranch: r.defaultBranch,
    indexingStatus: r.indexingStatus,
    indexedAt: r.indexedAt,
    ragStatus: r.ragStatus || 'none',
    activeRagVersionId: r.activeRagVersionId || null,
  })));
}

/** GET /api/repositories/:id */
async function getRepository(req, res) {
  const repo = await Repository.findById(req.params.id);
  if (!repo) return res.status(404).json({ message: 'Repository not found' });
  assertOwnership(req, repo);
  return res.json({
    id: repo._id,
    name: repo.name,
    description: repo.description,
    defaultBranch: repo.defaultBranch,
    visibility: repo.visibility,
    activeCommitSha: repo.activeCommitSha,
    activeTreeSha: repo.activeTreeSha,
    indexingStatus: repo.indexingStatus,
    indexingError: repo.indexingError,
    indexedAt: repo.indexedAt,
    ragStatus: repo.ragStatus || 'none',
    ragStage: repo.ragStage || null,
    ragErrorCode: repo.ragErrorCode || null,
    ragRetryAfter: repo.ragRetryAfter || null,
    activeRagVersionId: repo.activeRagVersionId || null,
    activeRagEmbeddingProvider: repo.activeRagEmbeddingProvider || null,
    activeRagEmbeddingModel: repo.activeRagEmbeddingModel || null,
    pendingRagVersionId: repo.pendingRagVersionId || null,
    ragIndexedAt: repo.ragIndexedAt || null,
  });
}

/** GET /api/repositories/:id/tree */
async function getRepositoryTree(req, res) {
  const repo = await Repository.findById(req.params.id);
  if (!repo) return res.status(404).json({ message: 'Repository not found' });
  assertOwnership(req, repo);
  return getRepositoryTreeForRepo(repo, res);
}

async function getRepositoryTreeForRepo(repo, res) {

  // Use activeIndexVersionId if indexing completed, otherwise pending version
  const versionId = repo.activeIndexVersionId || repo.pendingIndexVersionId;
  if (!versionId) {
    return res.status(404).json({ message: 'No indexed tree available' });
  }

  const files = await File.find({ repositoryId: repo._id, indexVersionId: versionId }).lean();
  // Build nested tree
  const buildTree = (items) => {
    const root = {};
    items.forEach(item => {
      const parts = item.path.split('/');
      let node = root;
      parts.forEach((part, idx) => {
        if (!node[part]) {
          node[part] = { __meta: null, __children: {} };
        }
        if (idx === parts.length - 1) {
          node[part].__meta = {
            type: item.type,
            size: item.size,
            skippedReason: item.skippedReason,
          };
        }
        node = node[part].__children;
      });
    });
    return root;
  };

  const tree = buildTree(files);
  return res.json({ tree, versionId });
}

/** GET /api/repositories/:id/files/content?path=... */
async function getFileContent(req, res) {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ message: 'Invalid repository ID' });
  }

  const repo = await Repository.findById(id);
  if (!repo) return res.status(404).json({ message: 'Repository not found' });
  assertOwnership(req, repo);

  return getFileContentForRepo(repo, req, res);
}

async function getFileContentForRepo(repo, req, res) {

  if (!repo.activeIndexVersionId) {
    return res.status(404).json({ message: 'No active indexed version available' });
  }

  const filePath = validateFilePath(req.query.path);

  const file = await File.findOne({
    repositoryId: repo._id,
    indexVersionId: repo.activeIndexVersionId,
    path: filePath,
  }).lean();

  if (!file) {
    return res.status(404).json({ message: 'File not found in active indexed version' });
  }

  if (file.type !== 'blob') {
    return res.status(400).json({ message: 'Requested path is not a file' });
  }

  if (file.skippedReason) {
    return res.status(422).json({
      message: `File was skipped during indexing (${file.skippedReason})`,
      code: 'FILE_SKIPPED',
      skippedReason: file.skippedReason,
    });
  }

  if (!file.blobSha) {
    return res.status(404).json({ message: 'File blob SHA is unavailable' });
  }

  if (typeof file.size === 'number' && file.size > 500 * 1024) {
    return res.status(413).json({
      message: 'File size exceeds maximum allowed (500KB)',
      code: 'BlobTooLarge',
    });
  }

  const content = await fetchFileContent(repo.githubOwner, repo.githubRepo, file.blobSha);

  return res.status(200).json({
    filePath: file.path,
    indexVersionId: repo.activeIndexVersionId,
    commitSha: repo.activeCommitSha || null,
    blobSha: file.blobSha,
    size: file.size ?? Buffer.byteLength(content, 'utf8'),
    content,
  });
}

/** DELETE /api/repositories/:id */
async function deleteRepository(req, res) {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ message: 'Invalid repository ID' });
  }

  // 1. Retrieve & assert ownership
  const repo = await Repository.findById(id);
  if (!repo) return res.status(404).json({ message: 'Repository not found' });
  assertOwnership(req, repo);

  // 2. Mark the repository with deletionRequestedAt using a conditional update
  await Repository.findOneAndUpdate(
    { _id: id, deletionRequestedAt: { $exists: false } },
    { $set: { deletionRequestedAt: new Date() } }
  );

  // 3 & 4 & 5. Cancel and await indexing work (internally awaits in-progress enqueue ops)
  await cancelJobForRepository(repo._id);

  // 6. Cancel and await analysis work (internally awaits in-progress enqueue ops)
  await cancelAnalysisJobForRepository(repo._id);

  // 6b. Cancel and await active RAG indexing work
  await cancelRagJobForRepository(repo._id);

  // 7. Terminate and await active parser workers
  if (typeof awaitWorkerSettlement === 'function') {
    await awaitWorkerSettlement();
  }

  // 8. Confirm no additional database writes can occur (runners have settled and stopped)

  // 8b. Delete Qdrant vectors for this repository if Qdrant is configured
  if (config.qdrantUrl) {
    try {
      await deleteRepositoryPoints(repo._id);
    } catch (qdrantErr) {
      logger.warn(
        { repositoryId: String(repo._id), error: qdrantErr.message },
        'Failed to delete Qdrant vectors during repository deletion'
      );
    }
  }

  // 9. Delete AnalysisResult documents
  await AnalysisResult.deleteMany({ repositoryId: repo._id });

  // 10. Delete AnalysisJob and RagJob documents
  await AnalysisJob.deleteMany({ repositoryId: repo._id });
  await RagJob.deleteMany({ repositoryId: repo._id });

  // 11. Delete File documents
  await File.deleteMany({ repositoryId: repo._id });

  // 12. Delete IndexingJob documents
  await IndexingJob.deleteMany({
    $or: [{ repository: repo._id }, { repositoryId: repo._id }],
  });

  // 13. Delete Repository
  await Repository.deleteOne({ _id: repo._id });

  // 14. Return HTTP 204
  return res.status(204).send();
}

/** POST /api/repositories/:id/rag/reindex */
async function reindexRag(req, res) {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ message: 'Invalid repository ID' });
  }

  const repo = await Repository.findById(id);
  if (!repo) {
    return res.status(404).json({ message: 'Repository not found' });
  }
  assertOwnership(req, repo);

  if (repo.deletionRequestedAt) {
    return res.status(409).json({ message: 'Repository deletion is in progress' });
  }

  if (!repo.activeAnalysisVersionId || repo.analysisStatus !== 'completed') {
    return res.status(409).json({
      message: 'AST analysis must complete before RAG indexing can run',
    });
  }

  if (!isRagConfigured()) {
    await Repository.updateOne(
      { _id: repo._id, activeRagVersionId: { $exists: false } },
      { $set: { ragStatus: 'skipped', ragErrorCode: 'RagNotConfigured' } }
    );
    return res.status(503).json({
      message: 'RAG indexing is not configured on this server',
      ragStatus: 'skipped',
      ragErrorCode: 'RagNotConfigured',
    });
  }

  // Check for existing active job; recover if orphaned by a prior server restart
  let existingActive = await RagJob.findOne({
    repositoryId: repo._id,
    status: { $in: ['queued', 'running'] },
  });

  if (
    existingActive &&
    !ragRunnerInternal.ragPromises.has(String(existingActive._id)) &&
    !ragRunnerInternal.enqueuePromises.has(String(repo._id))
  ) {
    await recoverInterruptedRagJobs();
    existingActive = await RagJob.findOne({
      repositoryId: repo._id,
      status: { $in: ['queued', 'running'] },
    });
  }

  if (existingActive) {
    return res.status(200).json({
      jobId: existingActive._id,
      status: existingActive.status,
      ragVersionId: existingActive.ragVersionId,
      ragStatus: repo.ragStatus || existingActive.status,
      alreadyActive: true,
    });
  }

  const analysisVersionId = repo.activeAnalysisVersionId;
  const indexVersionId = repo.activeIndexVersionId || analysisVersionId;
  const ragVersionId = buildRagVersionId(analysisVersionId, indexVersionId);

  const jobId = await createAndEnqueueRagJob(
    {
      repositoryId: repo._id,
      analysisVersionId,
      indexVersionId,
      commitSha: repo.activeCommitSha || null,
    },
    { waitForCompletion: false }
  );

  const job = jobId ? await RagJob.findById(jobId).select('status ragVersionId') : null;

  return res.status(202).json({
    jobId: job?._id || jobId,
    status: job?.status || 'queued',
    ragVersionId: job?.ragVersionId || ragVersionId,
    ragStatus: 'queued',
    alreadyActive: false,
  });
}

module.exports = {
  createRepository,
  listRepositories,
  getRepository,
  getRepositoryTree,
  getRepositoryTreeForRepo,
  getFileContent,
  getFileContentForRepo,
  deleteRepository,
  reindexRag,
};
