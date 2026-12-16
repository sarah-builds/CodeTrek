const mongoose = require('mongoose');
const config = require('../config');

const Repository = require('../models/Repository');
const DemoAnswer = require('../models/DemoAnswer');

async function main() {
  await mongoose.connect(config.mongoUri);

  try {
    const repos = await Repository.find({ isDemo: true }).lean();

    for (const repo of repos) {
      const answers = await DemoAnswer.find({
        repositoryId: repo._id
      }).sort({ generatedAt: 1 }).lean();

      const current = answers.filter(
        a => a.ragVersionId === repo.activeRagVersionId
      );

      console.log('\n================================');
      console.log(`${repo.githubOwner}/${repo.githubRepo}`);
      console.log('Active RAG version:', repo.activeRagVersionId);
      console.log('Total answer records:', answers.length);
      console.log('Answers for current RAG version:', current.length);
      console.log('Approved:', current.filter(a => a.status === 'approved').length);
      console.log('Pending review:', current.filter(a => a.status === 'pending_review').length);

      console.log('\nQuestions:');
      console.log(JSON.stringify(current.map(a => ({
        question: a.question,
        status: a.status,
        citations: a.citations?.length || 0,
        generatedAt: a.generatedAt,
        approvedAt: a.approvedAt
      })), null, 2));
    }
  } finally {
    await mongoose.disconnect();
  }
}

main().catch(err => {
  console.error(err.message);
  process.exitCode = 1;
});
