const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { ensureRepoRoot, readJson } = require('../utils/repoUtils');

const fullCommitId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function snapshotFile(snapshot, name) {
  const filename = path.resolve(snapshot, name);
  if (!filename.startsWith(snapshot + path.sep)) throw new Error('Invalid file path in the local commit.');
  return filename;
}

async function fileDigest(filename) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}

async function parentVersions(commitsDir, metadata) {
  const remaining = new Set(metadata.files);
  const versions = new Map();
  const visited = new Set();
  let parent = metadata.parent;
  while (parent && remaining.size) {
    if (!fullCommitId.test(parent) || visited.has(parent)) throw new Error('Invalid local commit history.');
    visited.add(parent);
    const snapshot = path.join(commitsDir, parent);
    const entry = await readJson(path.join(snapshot, 'commit.json'));
    if (!Array.isArray(entry?.files)) throw new Error('A parent snapshot is missing from the local history.');
    for (const name of entry.files) {
      if (!remaining.delete(name)) continue;
      versions.set(name, await fileDigest(snapshotFile(snapshot, name)));
    }
    parent = entry.parent;
  }
  return versions;
}

async function publishCommit(repository, commitId) {
  const token = process.env.GROOT_TOKEN;
  if (!token) throw new Error('Set GROOT_TOKEN to your Groot account token before publishing.');
  if (!/^[0-9a-f]{24}$/i.test(repository)) throw new Error('Use the repository ID from the Groot URL.');

  const origin = new URL(process.env.GROOT_API_URL || 'http://127.0.0.1:3000');
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
  if (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && loopback)) {
    throw new Error('Use HTTPS for a remote Groot server.');
  }
  const { grootDir } = await ensureRepoRoot();
  const sourceId = commitId || (await fs.readFile(path.join(grootDir, 'HEAD'), 'utf8')).trim();
  if (!fullCommitId.test(sourceId)) throw new Error('Use a full local commit ID.');
  const snapshot = path.join(grootDir, 'commits', sourceId);
  const metadata = await readJson(path.join(snapshot, 'commit.json'));
  if (!metadata?.files?.length) throw new Error('No local commit snapshot found.');

  const parents = await parentVersions(path.join(grootDir, 'commits'), metadata);
  const changes = [];
  let textBudget = 1024 * 1024;
  for (const name of metadata.files) {
    const filename = snapshotFile(snapshot, name);
    const stats = await fs.stat(filename);
    let text = null;
    if (stats.isFile() && stats.size <= Math.min(50000, textBudget)) {
      const bytes = await fs.readFile(filename);
      const decoded = bytes.toString('utf8');
      if (!decoded.includes('\0') && Buffer.from(decoded).equals(bytes)) {
        text = decoded;
        textBudget -= bytes.length;
      }
    }
    changes.push({ path: name, text, digest: await fileDigest(filename), baseDigest: parents.get(name) || null });
  }

  const response = await fetch(new URL(`/api/repo/${repository}/commits`, origin), {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    body: JSON.stringify({ message: metadata.message, sourceId, sourceDate: metadata.date, changes }),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const conflictingPaths = data.code === 'FILE_CONFLICT' && data.files?.map((file) => file.path).join(', ');
    throw new Error(conflictingPaths
      ? `Remote file revisions differ: ${conflictingPaths}. Your local commit is intact.`
      : data.error || `Groot returned HTTP ${response.status}`);
  }
  const remote = await response.json();
  console.log(`Published ${sourceId.slice(0, 8)} to Groot as ${remote._id}.`);
}

module.exports = { publishCommit };
