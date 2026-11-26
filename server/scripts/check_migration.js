// server/scripts/check_migration.js
// Run with: node server/scripts/check_migration.js
// Verifies post‑migration conditions for IndexingJob.

const path = require('path');
const mongoose = require('mongoose');
const config = require('../config'); // server config

const IndexingJob = require('../models/IndexingJob');
const Repository = require('../models/Repository');

async function main() {
  await mongoose.connect(config.mongoUri, { useNewUrlParser: true, useUnifiedTopology: true });
  console.log('Connected to MongoDB');

  // 1. List indexes on IndexingJob
  const coll = IndexingJob.collection;
  const indexes = await coll.indexes();
  console.log('Indexes on IndexingJob:');
  console.log(JSON.stringify(indexes, null, 2));

  // 2. Verify partial unique index on repositoryId exists
  const hasPartial = indexes.some(idx =>
    idx.key && idx.key.repositoryId && idx.unique &&
    idx.partialFilterExpression && idx.partialFilterExpression.status &&
    Array.isArray(idx.partialFilterExpression.status.$in) &&
    idx.partialFilterExpression.status.$in.includes('queued') &&
    idx.partialFilterExpression.status.$in.includes('running')
  );
  console.log('Partial unique index on repositoryId exists:', hasPartial);

  // 3. Verify uniqueness constraint
  const repo = await Repository.create({ owner: new mongoose.Types.ObjectId(), githubOwner: 'testOwner', githubRepo: 'testRepo' });
  try {
    // First queued job should succeed
    await IndexingJob.create({ repositoryId: repo._id, repository: repo._id, owner: repo.owner, status: 'queued', indexVersionId: 'v1' });
    console.log('First queued job created successfully');
    // Second queued job should fail
    try {
      await IndexingJob.create({ repositoryId: repo._id, repository: repo._id, owner: repo.owner, status: 'queued', indexVersionId: 'v2' });
      console.log('ERROR: second queued job created – uniqueness not enforced');
    } catch (e) {
      console.log('Second queued job creation failed as expected:', e.message);
    }
    // Completed job should succeed (not restricted)
    await IndexingJob.create({ repositoryId: repo._id, repository: repo._id, owner: repo.owner, status: 'completed', indexVersionId: 'v3' });
    console.log('Completed job created successfully (no restriction)');
  } finally {
    // Cleanup test data
    await IndexingJob.deleteMany({ repositoryId: repo._id });
    await Repository.deleteOne({ _id: repo._id });
    await mongoose.disconnect();
    console.log('Cleanup done');
  }
}

main().catch(err => {
  console.error('Verification error:', err);
  process.exit(1);
});
