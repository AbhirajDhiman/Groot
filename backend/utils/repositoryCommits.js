const { createHash } = require('node:crypto');
const mongoose = require('mongoose');
const Commit = require('../models/commitModel');

async function recordCommit({ id = new mongoose.Types.ObjectId(), repository, author, authorName, message, changes, date = new Date(), sample = false, publishedAt, predecessors, requestDigest }) {
  const commit = new Commit({ _id: id, repository, author, authorName, message, changes, sample, date, publishedAt, predecessors, requestDigest });
  await commit.validate();
  await Commit.updateOne({ _id: id }, { $setOnInsert: commit.toObject() }, { upsert: true });
  return Commit.findById(id).lean();
}

async function withLatestCommit(repositories) {
  if (!repositories.length) return [];
  const latest = await Commit.aggregate([
    { $match: { repository: { $in: repositories.map((repo) => repo._id) } } },
    { $sort: { repository: 1, date: -1, _id: -1 } },
    { $group: {
      _id: '$repository',
      commit: { $first: { _id: '$_id', message: '$message', authorName: '$authorName', date: '$date', sample: '$sample' } },
    } },
  ]);
  const byRepository = new Map(latest.map((item) => [String(item._id), item.commit]));
  return repositories.map((repo) => ({ ...repo, latestCommit: byRepository.get(String(repo._id)) || null }));
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

async function fileHeads(repository, paths) {
  const matchPath = paths ? [{ $match: { 'changes.path': { $in: paths } } }] : [];
  return Commit.aggregate([
    { $match: {
      repository: new mongoose.Types.ObjectId(repository),
      ...(paths ? { 'changes.path': { $in: paths } } : {}),
    } },
    { $project: { changes: 1, revisionTime: { $ifNull: ['$publishedAt', '$date'] } } },
    { $sort: { revisionTime: -1, _id: -1 } },
    { $unwind: '$changes' },
    ...matchPath,
    { $group: {
      _id: '$changes.path',
      commitId: { $first: '$_id' },
      revisionTime: { $first: '$revisionTime' },
      ...(paths ? { change: { $first: '$changes' } } : {}),
    } },
    { $sort: { _id: 1 } },
  ]);
}

module.exports = { digest, fileHeads, recordCommit, withLatestCommit };
