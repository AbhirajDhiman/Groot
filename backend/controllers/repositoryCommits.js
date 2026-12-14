const mongoose = require('mongoose');
const Repository = require('../models/repoModel');
const Commit = require('../models/commitModel');
const readableRepositories = require('../utils/repositoryAccess');
const { digest, fileHeads, recordCommit } = require('../utils/repositoryCommits');

const newestFirst = { date: -1, _id: -1 };

async function listCommits(req, res) {
  const { id } = req.params;
  if (!mongoose.isObjectIdOrHexString(id) ||
      !await Repository.exists({ _id: id, ...readableRepositories(req.user?.id) })) {
    return res.status(404).json({ error: 'Repository unavailable' });
  }
  const repository = new mongoose.Types.ObjectId(id);
  const [commits, files] = await Promise.all([
    Commit.find({ repository }).sort(newestFirst).limit(30).select('-changes').lean(),
    fileHeads(repository),
  ]);
  res.json({ commits, files: files.map(({ _id, commitId }) => ({ _id, commitId })) });
}

async function readCommit(req, res) {
  const { id, commitId } = req.params;
  if (!mongoose.isObjectIdOrHexString(id) || !mongoose.isObjectIdOrHexString(commitId) ||
      !await Repository.exists({ _id: id, ...readableRepositories(req.user?.id) })) {
    return res.status(404).json({ error: 'Commit unavailable' });
  }
  const commit = await Commit.findOne({ _id: commitId, repository: id }).lean();
  if (!commit) return res.status(404).json({ error: 'Commit unavailable' });
  res.json(commit);
}

function validPath(filename) {
  return typeof filename === 'string' && filename.trim() === filename && filename.length <= 160 &&
    !/[\\\u0000-\u001f\u007f]/u.test(filename) && filename.split('/').every((part) => part && part !== '.' && part !== '..');
}

async function createCommit(req, res) {
  const { id } = req.params;
  const { message, path, text, sourceId, sourceDate, changes, baseCommitId, requestId } = req.body || {};
  if (typeof message !== 'string' || !message.trim() || message.trim().length > 120) {
    return res.status(400).json({ error: 'Enter a commit message of 1–120 characters.' });
  }

  const imported = sourceId !== undefined;
  const files = imported ? changes : [{ path: typeof path === 'string' ? path.trim() : '', text }];
  if (!Array.isArray(files) || !files.length || files.length > 1000 ||
      files.some((file) => !validPath(file?.path) ||
        (!(imported && file.text === null) && (typeof file.text !== 'string' || file.text.length > 50000))) ||
      new Set(files.map((file) => file.path)).size !== files.length) {
    return res.status(400).json({ error: 'Each file needs a unique relative path and up to 50,000 characters of text.' });
  }
  const date = imported && typeof sourceDate === 'string' ? new Date(sourceDate) : new Date();
  if (imported && (typeof sourceDate !== 'string' || typeof sourceId !== 'string' ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sourceId) ||
      !Number.isFinite(+date) || +date > Date.now() + 60000)) {
    return res.status(400).json({ error: 'The local commit ID or timestamp is invalid.' });
  }

  const authorId = req.user.id;
  if (!mongoose.isObjectIdOrHexString(id) ||
      !await Repository.exists({ _id: id, $or: [{ owner: authorId }, { collaborators: authorId, contributors: authorId }] })) {
    return res.status(404).json({ error: 'Repository unavailable or you do not have commit access.' });
  }
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const sha256 = /^[0-9a-f]{64}$/;
  const base = baseCommitId ?? null;
  if ((!imported && base !== null && !mongoose.isObjectIdOrHexString(base)) ||
      (requestId !== undefined && (typeof requestId !== 'string' || !uuid.test(requestId))) ||
      (imported && files.some((file) => (file.digest != null && !sha256.test(file.digest)) ||
        (file.baseDigest != null && !sha256.test(file.baseDigest))))) {
    return res.status(400).json({ error: 'Invalid file revision or commit request.' });
  }

  const savedFiles = files.map((file) => ({
    path: file.path,
    text: file.text,
    digest: typeof file.text === 'string' ? digest(file.text) : file.digest || undefined,
  }));
  const key = imported ? sourceId.toLowerCase() : requestId ? `web:${authorId}:${requestId.toLowerCase()}` : null;
  const commitId = key
    ? new mongoose.Types.ObjectId(digest(`${id}:${key}`).slice(0, 24))
    : new mongoose.Types.ObjectId();
  const fingerprint = digest(JSON.stringify({
    authorId, message: message.trim(), savedFiles,
    base: imported ? files.map((file) => file.baseDigest ?? null) : base,
    sourceDate: imported ? sourceDate : null,
  }));

  function sendSaved(commit) {
    const { changes: omittedChanges, predecessors, requestDigest, ...summary } = commit;
    return res.status(201).json(summary);
  }

  async function existingCommit() {
    return Commit.findById(commitId).select('+requestDigest').lean();
  }

  function returnExisting(commit) {
    if (commit.requestDigest === fingerprint && String(commit.author) === authorId) return sendSaved(commit);
    if (imported && !commit.requestDigest && String(commit.author) === authorId &&
        commit.message === message.trim() && +commit.date === +date &&
        JSON.stringify(commit.changes.map(({ path, text }) => ({ path, text }))) ===
          JSON.stringify(savedFiles.map(({ path, text }) => ({ path, text })))) {
      return sendSaved(commit);
    }
    return res.status(409).json({ error: 'This commit identifier was already used for a different request.' });
  }

  const existing = await existingCommit();
  if (existing) return returnExisting(existing);

  const heads = new Map((await fileHeads(id, files.map((file) => file.path))).map((head) => [head._id, head]));
  const outOfDate = files.filter((file) => {
    const head = heads.get(file.path);
    if (!imported) return (head ? String(head.commitId) : null) !== base;
    const currentDigest = head?.change.digest ||
      (typeof head?.change.text === 'string' ? digest(head.change.text) : null);
    return head ? !currentDigest || currentDigest !== file.baseDigest : file.baseDigest != null;
  });
  if (outOfDate.length) {
    const saved = await existingCommit();
    if (saved) return returnExisting(saved);
    return res.status(409).json({
      error: 'A file changed since your starting revision. Review the latest version before committing.',
      code: 'FILE_CONFLICT',
      files: outOfDate.map(({ path }) => ({ path, latestCommitId: heads.get(path)?.commitId || null })),
    });
  }

  const predecessors = files.map(({ path }) => `${digest(path)}:${heads.get(path)?.commitId || 'new'}`);
  const publishedAt = new Date(Math.max(Date.now(), ...Array.from(heads.values(), (head) => +head.revisionTime + 1)));
  try {
    const commit = await recordCommit({
      id: commitId, repository: id, author: authorId, authorName: req.user.username,
      message: message.trim(), changes: savedFiles, date, publishedAt, predecessors, requestDigest: fingerprint,
    });
    // An identical request may already have inserted this ID while we were reading file heads.
    const saved = await existingCommit();
    return saved ? returnExisting(saved) : sendSaved(commit);
  } catch (error) {
    if (error.code !== 11000) throw error;
    const saved = await existingCommit();
    if (saved) return returnExisting(saved);
    const latest = await fileHeads(id, files.map((file) => file.path));
    const changed = latest.filter((head) => String(head.commitId) !== String(heads.get(head._id)?.commitId));
    return res.status(409).json({
      error: 'A teammate committed to the same file. Review the latest version before committing.',
      code: 'FILE_CONFLICT',
      files: changed.map((head) => ({ path: head._id, latestCommitId: head.commitId })),
    });
  }
}

async function activity(req, res) {
  const zone = typeof req.query.timezone === 'string' ? req.query.timezone : 'UTC';
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
  } catch {
    return res.status(400).json({ error: 'Invalid time zone.' });
  }
  if (!mongoose.isObjectIdOrHexString(req.user.id)) return res.sendStatus(401);
  const since = new Date(Date.now() - 368 * 24 * 60 * 60 * 1000);
  const days = await Commit.aggregate([
    { $match: { author: new mongoose.Types.ObjectId(req.user.id), date: { $gte: since } } },
    { $lookup: {
      from: Repository.collection.name, localField: 'repository', foreignField: '_id',
      pipeline: [{ $project: { _id: 1 } }], as: 'repo',
    } },
    { $match: { 'repo.0': { $exists: true } } },
    { $group: { _id: { $dateToString: { date: '$date', timezone: zone, format: '%Y-%m-%d' } }, count: { $sum: 1 } } },
    { $project: { _id: 0, date: '$_id', count: 1 } },
  ]);
  res.set('Cache-Control', 'no-store').json(days);
}

async function recentByAuthor(req, res) {
  const author = new mongoose.Types.ObjectId(req.user.id);
  const commits = await Commit.aggregate([
    { $match: { author } },
    { $sort: newestFirst },
    { $lookup: { from: Repository.collection.name, localField: 'repository', foreignField: '_id', as: 'repo' } },
    { $unwind: '$repo' },
    { $match: { $or: [{ 'repo.visibility': true }, { 'repo.owner': author }, { 'repo.collaborators': author }] } },
    { $limit: 5 },
    { $project: {
      message: 1, date: 1, sample: 1, repository: 1, repositoryName: '$repo.name',
    } },
  ]);
  res.set('Cache-Control', 'no-store').json(commits);
}

module.exports = { activity, createCommit, listCommits, readCommit, recentByAuthor };
