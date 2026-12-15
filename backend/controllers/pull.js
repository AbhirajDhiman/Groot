const fs = require('node:fs/promises');
const path = require('node:path');
const { s3 } = require('../config/aws-config');
const { assertNoPendingMerge, atomicWrite, ensureRepoRoot, readJson, withRepositoryLock } = require('../utils/repoUtils');
const {
  commitIdPattern, downloadFile, installSnapshot, listKeys,
  readManifest, remoteFor, validateMetadata,
} = require('../utils/s3Repository');

async function updateLocalHistory(grootDir, remoteIds) {
  const commitsDir = path.join(grootDir, 'commits');
  const entries = await fs.readdir(commitsDir, { withFileTypes: true });
  const historyFile = path.join(grootDir, 'log.json');
  const previous = await readJson(historyFile, []);
  const commits = new Map();
  for (const entry of entries) {
    if (!entry.isDirectory() || !commitIdPattern.test(entry.name)) continue;
    const metadata = await readJson(path.join(commitsDir, entry.name, 'commit.json'));
    if (metadata?.commitID === entry.name) commits.set(entry.name, metadata);
  }
  const history = new Map(previous.map((entry) => [entry.commitID, entry]));
  for (const [id, { files, ...metadata }] of commits) history.set(id, { ...metadata, fileCount: files.length });
  const ordered = Array.from(history.values()).sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  await atomicWrite(historyFile, JSON.stringify(ordered, null, 2));

  function descendsFrom(id, ancestor) {
    const seen = new Set();
    for (let current = id; current && !seen.has(current); current = commits.get(current)?.parent) {
      if (current === ancestor) return true;
      seen.add(current);
    }
    return false;
  }

  const ancestors = new Set();
  for (const id of remoteIds) {
    for (let parent = commits.get(id)?.parent; parent && !ancestors.has(parent); parent = commits.get(parent)?.parent) {
      ancestors.add(parent);
    }
  }
  const heads = [...remoteIds].filter((id) => !ancestors.has(id));
  if (!heads.length) return;
  const headPath = path.join(grootDir, 'HEAD');
  const localHead = (await fs.readFile(headPath, 'utf8')).trim();
  if (heads.length === 1 && (!localHead || descendsFrom(heads[0], localHead))) {
    await atomicWrite(headPath, heads[0]);
  } else if (heads.some((id) => !descendsFrom(localHead, id))) {
    console.log(`Divergent history preserved. Local HEAD kept; remote tips: ${heads.join(', ')}.`);
  }
}

async function pullRepo(options = {}) {
  try {
    const { grootDir } = await ensureRepoRoot();
    return await withRepositoryLock(grootDir, async () => {
      await assertNoPendingMerge(grootDir, 'pulling remote changes');
      const { Bucket, prefix } = await remoteFor(grootDir, options.remote);
      let pulledCount = 0;
      const ids = new Set();
      if (!prefix && !options.legacy) throw new Error('Specify --remote or GROOT_S3_REMOTE, or use --legacy to import older S3 history.');
      if (options.legacy && prefix) throw new Error('Use --legacy without a configured remote name.');

      const commitPrefix = `${prefix}commits/`;
      await fs.mkdir(path.join(grootDir, 'commits'), { recursive: true });
      for await (const key of listKeys(Bucket, commitPrefix)) {
        const name = key.slice(commitPrefix.length);
        const id = options.legacy
          ? name.match(/^([^/]+)\/commit\.json$/)?.[1]
          : name.match(/^([^/]+)\.json$/)?.[1];
        if (!id || !commitIdPattern.test(id)) continue;
        let manifest;
        if (options.legacy) {
          const object = await s3.getObject({ Bucket, Key: key }).promise();
          manifest = { metadata: JSON.parse(object.Body.toString('utf8')) };
        } else {
          manifest = await readManifest(Bucket, key, id);
        }
        const files = validateMetadata(manifest.metadata, id);
        pulledCount += await installSnapshot(grootDir, manifest, async (stage) => {
          const descriptors = [];
          for (const [index, filename] of files.entries()) {
            const descriptor = manifest.files?.[index];
            const source = options.legacy ? `commits/${id}/${filename}` : `${prefix}blobs/${descriptor.sha256}`;
            const details = await downloadFile(Bucket, source, path.join(stage, filename), descriptor);
            descriptors.push({ path: filename, ...details });
          }
          return descriptors;
        });
        ids.add(id);
      }
      await updateLocalHistory(grootDir, ids);
      console.log(`Verified ${ids.size} remote commit snapshots (${pulledCount} files downloaded).`);
      return { success: true, pulledCount, commitCount: ids.size };
    });
  } catch (error) {
    console.error('Pull failed:', error.message);
    return { success: false, error: error.message };
  }
}

module.exports = { pullRepo };
