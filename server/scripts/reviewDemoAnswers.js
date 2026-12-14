// server/scripts/reviewDemoAnswers.js
const mongoose = require('mongoose');
const config = require('../config');
const DemoAnswer = require('../models/DemoAnswer');

async function listPendingDemoAnswers(repositoryId) {
  if (!repositoryId || !mongoose.Types.ObjectId.isValid(String(repositoryId))) {
    throw new Error('Invalid repositoryId');
  }
  return DemoAnswer.find({
    repositoryId,
    status: 'pending_review',
  })
    .sort({ generatedAt: 1 })
    .lean();
}

async function approveDemoAnswers(repositoryId, target) {
  if (!repositoryId || !mongoose.Types.ObjectId.isValid(String(repositoryId))) {
    throw new Error('Invalid repositoryId');
  }
  if (!target) {
    throw new Error('Approval target (<id> or "all") is required');
  }

  const now = new Date();
  if (target === 'all') {
    const result = await DemoAnswer.updateMany(
      { repositoryId, status: 'pending_review' },
      { $set: { status: 'approved', approvedAt: now } }
    );
    return { modifiedCount: result.modifiedCount ?? result.nModified ?? 0 };
  }

  if (!mongoose.Types.ObjectId.isValid(String(target))) {
    throw new Error(`Invalid DemoAnswer ID: ${target}`);
  }

  const updated = await DemoAnswer.findOneAndUpdate(
    { _id: target, repositoryId },
    { $set: { status: 'approved', approvedAt: now } },
    { new: true }
  ).lean();

  if (!updated) {
    throw new Error(`DemoAnswer not found for repository: ${target}`);
  }

  return { modifiedCount: 1, approvedId: String(updated._id) };
}

async function rejectDemoAnswer(repositoryId, targetId) {
  if (!repositoryId || !mongoose.Types.ObjectId.isValid(String(repositoryId))) {
    throw new Error('Invalid repositoryId');
  }
  if (!targetId || !mongoose.Types.ObjectId.isValid(String(targetId))) {
    throw new Error(`Invalid DemoAnswer ID: ${targetId}`);
  }

  const deleted = await DemoAnswer.findOneAndDelete({
    _id: targetId,
    repositoryId,
  }).lean();

  if (!deleted) {
    throw new Error(`DemoAnswer not found for repository: ${targetId}`);
  }

  return { deletedId: String(deleted._id) };
}

function parseCliArgs(argv) {
  const args = argv.slice(2);
  if (args.length < 1) return null;

  const parsed = {
    repositoryId: args[0],
    action: 'list',
    target: null,
  };

  for (let i = 1; i < args.length; i += 1) {
    if (args[i] === '--approve' && i + 1 < args.length) {
      parsed.action = 'approve';
      parsed.target = args[++i];
    } else if (args[i] === '--reject' && i + 1 < args.length) {
      parsed.action = 'reject';
      parsed.target = args[++i];
    }
  }

  return parsed;
}

async function main() {
  const parsed = parseCliArgs(process.argv);
  if (!parsed) {
    // eslint-disable-next-line no-console
    console.error(
      'Usage: node scripts/reviewDemoAnswers.js <repositoryId> [--approve <id|all>] [--reject <id>]'
    );
    process.exit(1);
  }

  await mongoose.connect(config.mongoUri);
  try {
    if (parsed.action === 'approve') {
      const res = await approveDemoAnswers(parsed.repositoryId, parsed.target);
      // eslint-disable-next-line no-console
      console.log(JSON.stringify(res, null, 2));
    } else if (parsed.action === 'reject') {
      const res = await rejectDemoAnswer(parsed.repositoryId, parsed.target);
      // eslint-disable-next-line no-console
      console.log(JSON.stringify(res, null, 2));
    } else {
      const pending = await listPendingDemoAnswers(parsed.repositoryId);
      // eslint-disable-next-line no-console
      console.log(
        JSON.stringify(
          pending.map((item) => ({
            id: String(item._id),
            ragVersionId: item.ragVersionId,
            question: item.question,
            answer: item.answer,
            citations: item.citations || [],
            generatedAt: item.generatedAt,
          })),
          null,
          2
        )
      );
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
  listPendingDemoAnswers,
  approveDemoAnswers,
  rejectDemoAnswer,
  parseCliArgs,
};
