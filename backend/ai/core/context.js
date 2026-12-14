const fs = require('node:fs/promises');
const path = require('node:path');
const { getRelativeFiles, withRepositoryLock } = require('../../utils/repoUtils');
const { captureStagedState, commitIdPattern, readRepositoryFile, regularDirectory } = require('../../utils/stagedState');
const { createPathFilter, redactSecrets } = require('./privacy');

const maxFileBytes = 96 * 1024;
const surroundingLines = 5;
const maxMetadataBytes = 2 * 1024 * 1024;
const invalidText = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;

function normalizedPath(filename) {
  return filename.split(path.sep).join('/');
}

function isRelativeFile(filename) {
  return typeof filename === 'string' && filename !== 'commit.json' && !filename.includes('\0') &&
    !path.isAbsolute(filename) && !path.win32.isAbsolute(filename) &&
    filename.split('/').every((part) => part && part !== '.' && part !== '..');
}

function isContextPath(filename) {
  return isRelativeFile(filename) && !/[\\:\u0000-\u001f\u007f]/u.test(filename);
}

async function commitsDirectory(grootDir) {
  const root = await regularDirectory(grootDir);
  return regularDirectory(path.join(root, 'commits'));
}

async function readCommit(commits, id) {
  if (!commitIdPattern.test(id)) throw new Error('Groot history contains an invalid commit ID.');
  const directory = path.join(commits, id);
  let metadata;
  try {
    const bytes = await readRepositoryFile(directory, 'commit.json', maxMetadataBytes);
    if (!bytes) throw new Error('Commit metadata exceeds the size limit.');
    metadata = JSON.parse(bytes);
  } catch (error) {
    throw new Error(`Could not read Groot commit ${id}. Its snapshot may be missing or invalid.`, { cause: error });
  }
  if (metadata?.commitID !== id ||
      (metadata.parent != null && !commitIdPattern.test(metadata.parent)) ||
      typeof metadata.message !== 'string' || !Number.isFinite(Date.parse(metadata.date)) ||
      (metadata.files !== undefined &&
        (!Array.isArray(metadata.files) || metadata.files.some((name) => !isRelativeFile(name)) ||
          new Set(metadata.files).size !== metadata.files.length))) {
    throw new Error(`Groot commit ${id} contains invalid metadata.`);
  }
  const files = metadata.files || (await getRelativeFiles(directory, directory))
    .map(normalizedPath).filter(isContextPath);
  return { directory, metadata, files };
}

async function parentVersions(commits, head, files) {
  const remaining = new Set(files);
  const versions = new Map();
  const visited = new Set();
  for (let id = head; id && remaining.size; ) {
    if (visited.has(id)) throw new Error('Groot history contains a cycle.');
    visited.add(id);
    const parent = await readCommit(commits, id);
    for (const filename of parent.files) {
      if (remaining.delete(filename)) versions.set(filename, parent.directory);
    }
    id = parent.metadata.parent;
  }
  return versions;
}

function decode(bytes) {
  const text = bytes.toString('utf8');
  return invalidText.test(text) || !Buffer.from(text, 'utf8').equals(bytes) ? undefined : text;
}

function sourceLines(text) {
  return text.match(/[^\n]*\n|[^\n]+$/g) || [];
}

function changedExcerpt(beforeText, afterText) {
  const before = sourceLines(beforeText ?? '');
  const after = sourceLines(afterText);
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
  let suffix = 0;
  while (suffix < before.length - prefix && suffix < after.length - prefix &&
      before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;

  const start = Math.max(0, prefix - surroundingLines);
  const trailing = Math.max(0, suffix - surroundingLines);
  const excerpt = {
    startLine: start + 1,
    endLine: after.length - trailing,
    lineCount: after.length,
    before: beforeText === undefined ? undefined : redactSecrets(beforeText),
    after: redactSecrets(afterText),
  };
  // Redact before slicing so a private key that crosses the excerpt boundary
  // cannot become an unrecognizable fragment in the provider payload.
  if (start || trailing) {
    if (excerpt.before !== undefined) {
      excerpt.before = sourceLines(excerpt.before).slice(start, before.length - trailing).join('');
    }
    excerpt.after = sourceLines(excerpt.after).slice(start, excerpt.endLine).join('');
  }
  return excerpt;
}

async function collectFiles(repo, directory, filenames, parent, maxContextBytes) {
  const skipPath = await createPathFilter(repo.rootDir);
  const candidates = filenames.map(normalizedPath).filter((name) =>
    isContextPath(name) && !skipPath(name)
  );
  const versions = parent && candidates.length
    ? await parentVersions(await commitsDirectory(repo.grootDir), parent, candidates)
    : new Map();
  let omitted = filenames.length - candidates.length;
  let unchanged = 0;
  let remaining = maxContextBytes ?? 48 * 1024;
  if (!Number.isSafeInteger(remaining) || remaining < 1) {
    throw new Error('The AI context byte limit must be a positive integer.');
  }
  const files = [];
  for (const name of candidates) {
    const parentDir = versions.get(name);
    if (remaining <= 0) {
      omitted += 1;
      continue;
    }
    const after = await readRepositoryFile(directory, name, maxFileBytes);
    const before = parentDir ? await readRepositoryFile(parentDir, name, maxFileBytes) : undefined;
    if (after && before?.equals(after)) {
      unchanged += 1;
      continue;
    }
    const afterText = after && decode(after);
    const beforeText = before && decode(before);
    if (typeof afterText !== 'string' || (parentDir && typeof beforeText !== 'string')) {
      omitted += 1;
      continue;
    }

    const change = {
      path: name,
      kind: parentDir ? 'modified' : 'added',
      ...changedExcerpt(beforeText, afterText),
    };
    const size = Buffer.byteLength(JSON.stringify(change)) + 1;
    if (size > remaining) {
      omitted += 1;
      continue;
    }
    files.push(change);
    remaining -= size;
  }
  return { files, omitted, unchanged };
}

async function getStagedContext(repo, { maxContextBytes } = {}) {
  // Validate the repository directory before creating a lock inside it.
  const grootDir = await regularDirectory(repo.grootDir);
  return withRepositoryLock(grootDir, async () => {
    const state = await captureStagedState(grootDir);
    const files = await collectFiles(
      repo, path.join(grootDir, 'staging'), state.files, state.head, maxContextBytes
    );
    return { state, ...files };
  });
}

function safeMetadataText(value, max = 2000) {
  return redactSecrets(value).replace(/[\u0000-\u001f\u007f]/gu, ' ').slice(0, max);
}

async function getCommitContext(repo, id, { maxContextBytes } = {}) {
  if (typeof id !== 'string' || !/^[0-9a-f][0-9a-f-]{0,35}$/i.test(id)) {
    throw new Error('Use a valid Groot commit ID or unique prefix.');
  }
  const commits = await commitsDirectory(repo.grootDir);
  const prefix = id.toLowerCase();
  const entries = await fs.readdir(commits, { withFileTypes: true });
  const matches = entries.filter((entry) =>
    entry.isDirectory() && commitIdPattern.test(entry.name) && entry.name.toLowerCase().startsWith(prefix)
  );
  if (matches.length !== 1) {
    throw new Error(matches.length ? 'That Groot commit prefix is ambiguous.' : 'Groot commit not found.');
  }
  const { directory, metadata, files } = await readCommit(commits, matches[0].name);
  const { commitID, message, author, date, parent } = metadata;
  const commit = {
    commitID,
    message: safeMetadataText(message),
    author: typeof author === 'string' ? safeMetadataText(author, 200) : undefined,
    date: new Date(date).toISOString(),
    parent: parent || null,
  };
  let remaining = (maxContextBytes ?? 48 * 1024) - Buffer.byteLength(JSON.stringify(commit));
  if (remaining < 1) {
    commit.message = 'Recorded message exceeds the AI context limit.';
    delete commit.author;
    remaining = Math.max(0, (maxContextBytes ?? 48 * 1024) - Buffer.byteLength(JSON.stringify(commit)));
  }
  if (!remaining) return { commit, files: [], omitted: files.length, unchanged: 0 };
  return { commit, ...await collectFiles(repo, directory, files, parent, remaining) };
}

module.exports = { getStagedContext, getCommitContext };
