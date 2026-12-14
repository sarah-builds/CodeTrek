// server/scripts/setDemoRepository.js
const mongoose = require('mongoose');
const config = require('../config');
const Repository = require('../models/Repository');

/**
 * Enable or disable demo mode for an existing pre-indexed repository.
 * Refuses to enable demo mode unless analysisStatus === 'completed' and activeRagVersionId is set.
 * Never modifies activeRagVersionId or any indexing/analysis fields.
 */
async function setDemoRepository({
  repositoryId,
  isDemo,
  demoTitle,
  demoDescription,
  demoSortOrder,
}) {
  if (!repositoryId || !mongoose.Types.ObjectId.isValid(String(repositoryId))) {
    throw new Error('Invalid repositoryId');
  }
  if (typeof isDemo !== 'boolean') {
    throw new Error('isDemo must be a boolean');
  }

  const repo = await Repository.findById(repositoryId);
  if (!repo || repo.deletionRequestedAt) {
    throw new Error(`Repository not found: ${repositoryId}`);
  }

  if (isDemo) {
    if (repo.analysisStatus !== 'completed') {
      throw new Error(
        `Refusing to enable demo mode: analysisStatus is '${repo.analysisStatus}' (expected 'completed')`
      );
    }
    if (!repo.activeRagVersionId) {
      throw new Error(
        'Refusing to enable demo mode: repository has no activeRagVersionId'
      );
    }
  }

  const updateFields = { isDemo };
  if (demoTitle !== undefined) {
    updateFields.demoTitle = demoTitle;
  }
  if (demoDescription !== undefined) {
    updateFields.demoDescription = demoDescription;
  }
  if (demoSortOrder !== undefined && Number.isFinite(Number(demoSortOrder))) {
    updateFields.demoSortOrder = Number(demoSortOrder);
  }

  const updated = await Repository.findByIdAndUpdate(
    repositoryId,
    { $set: updateFields },
    { new: true }
  );

  return updated;
}

function parseCliArgs(argv) {
  const args = argv.slice(2);
  if (args.length < 2) {
    return null;
  }

  const repositoryId = args[0];
  const flagRaw = String(args[1]).toLowerCase();
  if (flagRaw !== 'true' && flagRaw !== 'false') {
    throw new Error(`Second argument must be 'true' or 'false', got '${args[1]}'`);
  }

  const parsed = {
    repositoryId,
    isDemo: flagRaw === 'true',
  };

  for (let i = 2; i < args.length; i += 1) {
    const token = args[i];
    if (token === '--title' && i + 1 < args.length) {
      parsed.demoTitle = args[++i];
    } else if (token === '--description' && i + 1 < args.length) {
      parsed.demoDescription = args[++i];
    } else if (token === '--sort' && i + 1 < args.length) {
      parsed.demoSortOrder = Number(args[++i]);
    }
  }

  return parsed;
}

async function main() {
  const parsed = parseCliArgs(process.argv);
  if (!parsed) {
    // eslint-disable-next-line no-console
    console.error(
      'Usage: node scripts/setDemoRepository.js <repositoryId> <true|false> [--title "..."] [--description "..."] [--sort 0]'
    );
    process.exit(1);
  }

  await mongoose.connect(config.mongoUri);
  try {
    const updated = await setDemoRepository(parsed);
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        id: String(updated._id),
        githubOwner: updated.githubOwner,
        githubRepo: updated.githubRepo,
        isDemo: updated.isDemo,
        demoTitle: updated.demoTitle || null,
        demoSortOrder: updated.demoSortOrder ?? 0,
      })
    );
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
  setDemoRepository,
  parseCliArgs,
};
