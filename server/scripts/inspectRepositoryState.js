const mongoose = require('mongoose');
const config = require('../config');

const Repository = require('../models/Repository');
const RagJob = require('../models/RagJob');
const AnalysisJob = require('../models/AnalysisJob');
const IndexingJob = require('../models/IndexingJob');

const repositoryId = '6b2007a1f313262d48e5f87b';

async function main() {
  try {
    await mongoose.connect(config.mongoUri);

    const repo = await Repository.findById(repositoryId).lean();

    if (!repo) {
      throw new Error('Axios repository not found');
    }

    const [ragJobs, analysisJobs, indexingJobs] = await Promise.all([
      RagJob.find({ repositoryId: repo._id })
        .sort({ updatedAt: -1 }).limit(5).lean(),

      AnalysisJob.find({ repositoryId: repo._id })
        .sort({ updatedAt: -1 }).limit(5).lean(),

      IndexingJob.find({ repositoryId: repo._id })
        .sort({ updatedAt: -1 }).limit(5).lean()
    ]);

    const safeJob = (job) => ({
      id: String(job._id),
      status: job.status,
      ragVersionId: job.ragVersionId,
      analysisVersionId: job.analysisVersionId,
      indexVersionId: job.indexVersionId,
      filesTotal: job.filesTotal,
      filesProcessed: job.filesProcessed,
      filesAnalysed: job.filesAnalysed,
      filesSkipped: job.filesSkipped,
      chunksTotal: job.chunksTotal,
      chunksEmbedded: job.chunksEmbedded,
      vectorsUpserted: job.vectorsUpserted,
      errorCode: job.errorCode,
      errorMessage: String(job.errorMessage || job.error || '').slice(0, 300) || null,
      startedAt: job.startedAt,
      updatedAt: job.updatedAt,
      completedAt: job.completedAt
    });

    console.log('\n========== AXIOS REPOSITORY ==========');
    console.log(JSON.stringify({
      id: String(repo._id),
      githubRepo: `${repo.githubOwner}/${repo.githubRepo}`,
      isDemo: repo.isDemo,
      indexingStatus: repo.indexingStatus,
      activeIndexVersionId: repo.activeIndexVersionId,
      analysisStatus: repo.analysisStatus,
      activeAnalysisVersionId: repo.activeAnalysisVersionId,
      ragStatus: repo.ragStatus,
      ragStage: repo.ragStage,
      ragErrorCode: repo.ragErrorCode,
      activeRagVersionId: repo.activeRagVersionId,
      pendingRagVersionId: repo.pendingRagVersionId,
      activeRagEmbeddingProvider: repo.activeRagEmbeddingProvider,
      activeRagEmbeddingModel: repo.activeRagEmbeddingModel,
      activeRagCollection: repo.activeRagCollection
    }, null, 2));

    console.log('\n========== RAG JOBS ==========');
    console.log(JSON.stringify(ragJobs.map(safeJob), null, 2));

    console.log('\n========== ANALYSIS JOBS ==========');
    console.log(JSON.stringify(analysisJobs.map(safeJob), null, 2));

    console.log('\n========== INDEXING JOBS ==========');
    console.log(JSON.stringify(indexingJobs.map(safeJob), null, 2));

  } finally {
    await mongoose.disconnect();
  }
}

main().catch(err => {
  console.error('Inspection failed:', err.message);
  process.exitCode = 1;
});
