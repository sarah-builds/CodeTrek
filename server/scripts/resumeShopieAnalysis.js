const mongoose = require('mongoose');
const config = require('../config');

const Repository = require('../models/Repository');
const AnalysisJob = require('../models/AnalysisJob');

const {
  enqueueAnalysisJob
} = require('../jobs/analysisJobRunner');

const {
  close: closeWorkerPool
} = require('../services/analysisWorkerPool');

const REPO_ID = '6b2023f775e16ecfdff39a15';
const JOB_ID = '6b20242983ac37dd94fdbcc6';
const VERSION_ID = 'ee0b9478-dd9d-4145-bcb2-0c40183a3bc7';

async function main() {
  await mongoose.connect(config.mongoUri);

  try {
    const repo = await Repository.findById(REPO_ID);
    const job = await AnalysisJob.findById(JOB_ID);

    if (!repo || !job) {
      throw new Error('Shopie repository or analysis job not found');
    }

    if (repo.deletionRequestedAt) {
      throw new Error('Repository deletion is in progress');
    }

    if (
      repo.indexingStatus !== 'completed' ||
      repo.activeIndexVersionId !== VERSION_ID ||
      repo.pendingAnalysisVersionId !== VERSION_ID
    ) {
      throw new Error('Repository/index version does not match expected state');
    }

    if (repo.analysisStatus !== 'running' || job.status !== 'running') {
      throw new Error(
        `Expected an interrupted running job. Current states: repo=${repo.analysisStatus}, job=${job.status}`
      );
    }

    const ageMs = Date.now() - new Date(job.updatedAt).getTime();

    if (ageMs < 5 * 60 * 1000) {
      throw new Error('Job was updated recently. Refusing to restart it.');
    }

    const otherActive = await AnalysisJob.findOne({
      repositoryId: repo._id,
      status: { $in: ['queued', 'running'] },
      _id: { $ne: job._id }
    });

    if (otherActive) {
      throw new Error('Another active analysis job exists for Shopie');
    }

    console.log('Verified interrupted Shopie analysis.');
    console.log('Reusing existing job:', String(job._id));
    console.log('Reprocessing the existing indexed version:', VERSION_ID);

    const resetJob = await AnalysisJob.findOneAndUpdate(
      { _id: job._id, status: 'running', updatedAt: job.updatedAt },
      {
        $set: {
          status: 'queued',
          filesTotal: 86,
          filesAnalysed: 0,
          filesSkipped: 0,
          sourceBytesTotal: 0,
          startedAt: null,
          completedAt: null,
          errorCode: null,
          errorMessage: null
        }
      },
      { new: true }
    );

    if (!resetJob) {
      throw new Error('Job changed during recovery. Please inspect its state.');
    }

    const updatedRepo = await Repository.findOneAndUpdate(
      {
        _id: repo._id,
        activeIndexVersionId: VERSION_ID,
        pendingAnalysisVersionId: VERSION_ID,
        analysisStatus: 'running'
      },
      {
        $set: {
          analysisStatus: 'queued',
          analysisError: null,
          analysisErrorCode: null
        }
      },
      { new: true }
    );

    if (!updatedRepo) {
      throw new Error('Repository state changed. Inspect before retrying.');
    }

    console.log('Existing job reset to queued.');
    console.log('Starting AST analysis...');

    await enqueueAnalysisJob(job._id, {
      repositoryId: repo._id,
      indexVersionId: VERSION_ID,
      commitSha: repo.activeCommitSha,
      githubOwner: repo.githubOwner,
      githubRepo: repo.githubRepo
    });

    const finalJob = await AnalysisJob.findById(job._id).lean();
    const finalRepo = await Repository.findById(repo._id).lean();

    console.log('\n--- FINAL STATUS ---');
    console.log(JSON.stringify({
      repository: `${repo.githubOwner}/${repo.githubRepo}`,
      analysisStatus: finalRepo.analysisStatus,
      jobStatus: finalJob.status,
      filesTotal: finalJob.filesTotal,
      filesAnalysed: finalJob.filesAnalysed,
      filesSkipped: finalJob.filesSkipped,
      activeAnalysisVersionId: finalRepo.activeAnalysisVersionId,
      ragStatus: finalRepo.ragStatus
    }, null, 2));

  } finally {
    try {
      await closeWorkerPool();
    } catch (_) {}

    await mongoose.disconnect();
  }
}

main().catch(err => {
  console.error('Recovery failed:', err.message);
  process.exitCode = 1;
});
