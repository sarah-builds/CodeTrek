const mongoose = require('mongoose');
const config = require('../config');

const Repository = require('../models/Repository');
const AnalysisJob = require('../models/AnalysisJob');

async function main() {
  await mongoose.connect(config.mongoUri);

  try {
    const repo = await Repository.findOne({
      githubOwner: 'abhi01-01',
      githubRepo: 'Shopie.'
    }).lean();

    if (!repo) {
      console.log('Shopie repository not found');
      return;
    }

    const jobs = await AnalysisJob.find({
      repositoryId: repo._id
    }).sort({ updatedAt: -1 }).limit(5).lean();

    console.log('\n--- SHOPIE REPOSITORY ---');
    console.log(JSON.stringify({
      id: String(repo._id),
      indexingStatus: repo.indexingStatus,
      activeIndexVersionId: repo.activeIndexVersionId,
      analysisStatus: repo.analysisStatus,
      activeAnalysisVersionId: repo.activeAnalysisVersionId,
      pendingAnalysisVersionId: repo.pendingAnalysisVersionId,
      analysisError: repo.analysisError,
      analysisErrorCode: repo.analysisErrorCode
    }, null, 2));

    console.log('\n--- ANALYSIS JOBS ---');
    console.log(JSON.stringify(jobs.map(j => ({
      id: String(j._id),
      status: j.status,
      indexVersionId: j.indexVersionId,
      filesTotal: j.filesTotal,
      filesAnalysed: j.filesAnalysed,
      filesSkipped: j.filesSkipped,
      errorCode: j.errorCode,
      errorMessage: j.errorMessage,
      startedAt: j.startedAt,
      updatedAt: j.updatedAt,
      completedAt: j.completedAt
    })), null, 2));

  } finally {
    await mongoose.disconnect();
  }
}

main().catch(err => {
  console.error(err.message);
  process.exitCode = 1;
});
