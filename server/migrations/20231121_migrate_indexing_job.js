// migrations/20231121_migrate_indexing_job.js
// Run with: node migrations/20231121_migrate_indexing_job.js
// This script is idempotent and safe for development DB.

const mongoose = require('mongoose');
const config = require('../config'); // adjust path if needed

// Import models (use existing schema definitions)
const IndexingJob = require('../models/IndexingJob');
const Repository = require('../models/Repository');

// Mapping from old statuses to new statuses
const statusMap = {
  pending: 'queued',
  fetching: 'running',
  scanning: 'running',
  completed: 'completed',
  failed: 'failed',
  cancelled: 'cancelled',
};

async function migrate() {
  // Connect to DB
  await mongoose.connect(config.mongoUri, { useNewUrlParser: true, useUnifiedTopology: true });
  console.log('Connected to MongoDB');

  // 1. Stop workers – in this simple dev setup we assume no jobs are running during migration.

  // 2. Update existing IndexingJob statuses
  for (const [oldStatus, newStatus] of Object.entries(statusMap)) {
    const result = await IndexingJob.updateMany({ status: oldStatus }, { status: newStatus });
    console.log(`Updated IndexingJob status ${oldStatus} -> ${newStatus}: ${result.nModified}`);
  }

  // 3. Update Repository cancelled status to failed with specific error
  const repoResult = await Repository.updateMany(
    { indexingStatus: 'cancelled' },
    { indexingStatus: 'failed', indexingError: 'INDEXING_CANCELLED' }
  );
  console.log(`Updated Repository cancelled -> failed: ${repoResult.nModified}`);

  // 4. Inspect duplicate active jobs
  const dupes = await IndexingJob.aggregate([
    { $match: { status: { $in: ['queued', 'running'] } } },
    { $group: { _id: '$repository', count: { $sum: 1 }, ids: { $push: '$_id' } } },
    { $match: { count: { $gt: 1 } } },
  ]);
  if (dupes.length) {
    console.warn('Found duplicate active jobs for repositories:');
    for (const d of dupes) {
      console.warn(`Repo ${d._id} has ${d.count} active jobs. Keeping the most recent.`);
      const sorted = d.ids.sort(); // ObjectId sort roughly by creation time
      const toCancel = sorted.slice(0, -1);
      await IndexingJob.updateMany({ _id: { $in: toCancel } }, { status: 'cancelled', error: 'Duplicate active job cancelled by migration' });
    }
  } else {
    console.log('No duplicate active jobs found.');
  }

  // 5. Drop outdated unique index (if exists). Old index likely includes status field.
  const coll = IndexingJob.collection;
  const indexes = await coll.indexes();
  for (const idx of indexes) {
    if (idx.key && idx.key.repository && idx.key.status) {
      console.log(`Dropping old index ${idx.name}`);
      await coll.dropIndex(idx.name);
    }
  }

  // 6. Create new partial unique index on repositoryId only.
  const indexName = 'repositoryId_1_unique_active';
  try {
    await coll.createIndex({ repositoryId: 1 }, { unique: true, partialFilterExpression: { status: { $in: ['queued', 'running'] } }, name: indexName });
    console.log('Created new partial unique index on repositoryId');
  } catch (e) {
    if (e.codeName === 'IndexOptionsConflict') {
      console.log('Index already exists, skipping creation');
    } else {
      throw e;
    }
  }

  console.log('Migration completed successfully');
  await mongoose.disconnect();
}

migrate().catch(err => {
  console.error('Migration failed:', err);
  process.exit(1);
});
