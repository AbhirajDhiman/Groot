const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { DEFAULT_IGNORES, isEnvSecret, getRelativeFiles } = require('./repoUtils');
const { commitIdPattern, readRepositoryFile } = require('./stagedState');

const ignored = new Set(DEFAULT_IGNORES.map((name) => name.toLowerCase()));

function assertMergePath(filename) {
  const parts = typeof filename === 'string' ? filename.split('/') : [];
  if (!parts.length || filename.length > 512 || /[\\:\x00-\x1f\x7f-\x9f]/u.test(filename) ||
      filename.toLowerCase() === 'commit.json' ||
      parts.some((name) => !name || name === '.' || name === '..' || ignored.has(name.toLowerCase()) || isEnvSecret(name))) {
    throw new Error('A merge cannot operate on an invalid or reserved file path.');
  }
  return parts;
}

async function readBoundedJson(dir, name, maxBytes = 8 * 1024 * 1024) {
  let bytes;
  try {
    bytes = await readRepositoryFile(dir, name, maxBytes);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  if (!bytes) throw new Error('Groot metadata is too large to read safely.');
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new Error('Groot branch or merge metadata is invalid.');
  }
}

function makeHistory(grootDir) {
  const commits = path.join(grootDir, 'commits');
  const cache = new Map();
  const files = new Map();

  async function get(id) {
    if (!commitIdPattern.test(id)) throw new Error('Groot history contains an invalid commit ID.');
    if (!cache.has(id)) {
      const folder = path.join(commits, id);
      const metadata = await readBoundedJson(folder, 'commit.json', 2 * 1024 * 1024);
      if (metadata?.commitID !== id || [metadata.parent, metadata.mergeParent].some((p) => p != null && !commitIdPattern.test(p))) {
        throw new Error('A required Groot snapshot is missing or has invalid ancestry.');
      }
      const names = metadata.files ?? (await getRelativeFiles(folder, folder)).filter((name) => name !== 'commit.json');
      if (!Array.isArray(names) || new Set(names).size !== names.length) throw new Error('Invalid snapshot file list.');
      names.forEach(assertMergePath);
      cache.set(id, { parents: [metadata.parent, metadata.mergeParent].filter(Boolean), firstParent: metadata.parent, names });
    }
    return cache.get(id);
  }

  async function ancestors(tip) {
    const seen = new Set();
    const queue = tip ? [tip] : [];
    for (let index = 0; index < queue.length; index++) {
      const id = queue[index];
      if (seen.has(id)) continue;
      if (seen.size >= 100_000) throw new Error('Merge history exceeds the supported ancestry limit.');
      seen.add(id);
      queue.push(...(await get(id)).parents);
    }
    return seen;
  }

  return {
    async mergeBase(ours, theirs) {
      const left = await ancestors(ours);
      const right = await ancestors(theirs);
      const common = new Set([...left].filter((id) => right.has(id)));
      const candidates = new Set(common);
      for (const id of common) {
        for (const parent of (await get(id)).parents) candidates.delete(parent);
      }
      if (common.size && candidates.size !== 1) {
        throw new Error('Merge history has a cycle or multiple best common ancestors. Groot needs a single merge base.');
      }
      if (!common.size && ours && theirs) throw new Error('The branches share no merge base.');
      return candidates.values().next().value ?? null;
    },

    async tree(tip) {
      const tree = new Map();
      const visited = new Set();
      for (let id = tip; id;) {
        if (visited.has(id) || visited.size >= 100_000) throw new Error('Invalid or oversized Groot ancestry.');
        visited.add(id);
        const commit = await get(id);
        for (const name of commit.names) {
          if (!tree.has(name)) tree.set(name, id);
        }
        id = commit.firstParent;
      }
      return tree;
    },

    async file(id, name) {
      if (!id) return null;
      assertMergePath(name);
      const key = id + '/' + name;
      if (!files.has(key)) {
        const filename = path.join(commits, key);
        const details = await digestFile(filename);
        if (!details) throw new Error('A file from a required Groot snapshot is missing.');
        files.set(key, { id, ...details });
      }
      return files.get(key);
    },

    async bytes(id, name, limit) {
      const bytes = await readRepositoryFile(path.join(commits, id), name, limit);
      if (!bytes) throw new Error('A file exceeds the merge text limit.');
      return bytes;
    },
  };
}

async function digestFile(filename) {
  let handle;
  try {
    if (await fs.realpath(filename) !== filename) throw new Error('A file or parent directory is linked.');
    handle = await fs.open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = await handle.stat();
    if (!before.isFile() || before.nlink !== 1) throw new Error('A merge requires a regular unlinked file.');
    const digest = createHash('sha256');
    for await (const chunk of handle.createReadStream({ autoClose: false })) digest.update(chunk);
    const after = await fs.lstat(filename);
    if (after.ino !== before.ino || after.dev !== before.dev || after.size !== before.size ||
        after.mtimeMs !== before.mtimeMs || await fs.realpath(filename) !== filename) {
      throw new Error('A file changed during the merge safety check.');
    }
    return { sha: digest.digest('hex'), size: after.size, mode: after.mode & 0o777 };
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  } finally {
    await handle?.close();
  }
}

function assertDistinctPaths(paths) {
  const seen = new Map();
  for (const filename of paths) {
    const parts = assertMergePath(filename);
    let entry = '';
    for (const [index, name] of parts.entries()) {
      entry += '/' + name;
      const key = entry.normalize('NFC').toLowerCase();
      const isFile = index === parts.length - 1;
      const match = seen.get(key);
      if (match && (match.entry !== entry || match.isFile || isFile)) {
        throw new Error('The branch trees contain colliding file or directory names.');
      }
      seen.set(key, { entry, isFile });
    }
  }
}

module.exports = { assertDistinctPaths, assertMergePath, digestFile, makeHistory, readBoundedJson };
