// scripts/check_migration.js
// Run with: node scripts/check_migration.js
// This script verifies the migration post‑conditions.

const mongoose = require('mongoose');
const config = require('../config'); // adjust path if needed

const IndexingJob = require('../models/IndexingJob');

async function main() {
  await mongoose.connect(config.mongoUri, { useNewUrlParser: true, useUnifiedTopology: true });
  console.log('Connected to MongoDB');

  // 1. List indexes on the IndexingJob collection
  const coll = IndexingJob.collection;
  const indexes = await coll.indexes();
  console.log('Indexes on IndexingJob:');
  console.log(JSON.stringify(indexes, null, 2));

  // 2. Verify unique partial index exists on repositoryId
  const hasPartial = indexes.some(idx => idx.key && idx.key.repositoryId && idx.unique && idx.partialFilterExpression && idx.partialFilterExpression.status && Array.isArray(idx.partialFilterExpression.status.$in) && idx.partialFilterExpression.status.$in.includes('queued') && idx.partialFilterExpression.status.$in.includes('running'));
  console.log('Partial unique index on repositoryId exists:', hasPartial);

  // 3. Verify that only one queued/running job per repository is allowed
  // Create a temporary repository document for testing
  const Repository = require('../models/Repository');
  const repo = await Repository.create({ owner: new mongoose.Types.ObjectId(), githubOwner: 'testOwner', githubRepo: 'testRepo' });
  try {
    // First job (queued)
    await IndexingJob.create({ repositoryId: repo._id, repository: repo._id, owner: repo.owner, status: 'queued', indexVersionId: 'v1' });
    console.log('First queued job created successfully');
    // Second job (queued) should fail due to unique constraint
    try {
      await IndexingJob.create({ repositoryId: repo._id, repository: repo._id, owner: repo.owner, status: 'queued', indexVersionId: 'v2' });
      console.log('ERROR: Second queued job was created – uniqueness not enforced');
    } catch (e) {
      console.log('Second queued job creation failed as expected:', e.message);
    }
    // Create a completed job – should be allowed
    await IndexingJob.create({ repositoryId: repo._id, repository: repo._id, owner: repo.owner, status: 'completed', indexVersionId: 'v3' });
    console.log('Completed job created successfully (not restricted)');
  } finally {
    // Clean up test data
    await IndexingJob.deleteMany({ repositoryId: repo._id });
    await Repository.deleteOne({ _id: repo._id });
    await mongoose.disconnect();
    console.log('Cleanup done');
  }
}

main().catch(err => {
  console.error('Error during verification:', err);
  process.exit(1);
});
