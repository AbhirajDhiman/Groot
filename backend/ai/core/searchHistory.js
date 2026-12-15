const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createPathFilter, redactSecrets } = require('./privacy');
const { commitIdPattern, readRepositoryFile, regularDirectory } = require('../../utils/stagedState');
const { EMBEDDING_MAX_BYTES } = require('../providers/embeddings');

const HISTORY_BYTES = 8 * 1024 * 1024;
const METADATA_BYTES = 256 * 1024;
const MAX_PATHS = 12;
const MAX_DIFFS = 3;
const DIFF_BYTES = 16 * 1024;
const PARENT_DEPTH = 48;
const decoder = new TextDecoder('utf-8', { fatal: true });

async function readJson(directory, file, maxBytes) {
  const bytes = await readRepositoryFile(directory, file, maxBytes);
  if (bytes === null) return null;
  return JSON.parse(decoder.decode(bytes));
}

async function listCommitIds(grootDir, commitsDir, limit) {
  let index;
  try {
    index = await readJson(grootDir, 'log.json', HISTORY_BYTES);
    if (!Array.isArray(index)) throw new Error('invalid log');
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('Commit log is invalid or exceeds the history size limit.');
  }
  if (index?.length) {
    const ids = new Set();
    let invalid = 0;
    for (const record of index) {
      if (typeof record?.commitID === 'string' && commitIdPattern.test(record.commitID)) {
        ids.add(record.commitID);
      } else {
        invalid++;
      }
    }
    return {
      ids: Array.from(ids).slice(0, limit),
      omitted: invalid + Math.max(0, ids.size - limit),
      limited: ids.size > limit,
    };
  }

  // Legacy workspaces can have snapshots without a log.
  const ids = [];
  let visited = 0;
  const directory = await fs.opendir(commitsDir);
  for await (const entry of directory) {
    if (visited++ >= limit) return { ids, omitted: 1, limited: true };
    if (entry.isDirectory() && commitIdPattern.test(entry.name)) ids.push(entry.name);
  }
  return { ids, omitted: 0 };
}

function cleanText(value, secrets) {
  return redactSecrets(value, secrets).replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim();
}

function trimBytes(text, maxBytes) {
  const bytes = Buffer.from(text);
  if (bytes.length <= maxBytes) return text;
  let end = maxBytes;
  while ((bytes[end] & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString('utf8');
}

async function listLegacyPaths(directory, limit) {
  const paths = [];
  const directories = [''];
  let visited = 0;
  for (const relative of directories) {
    const cursor = await fs.opendir(path.resolve(directory, relative));
    for await (const entry of cursor) {
      if (visited++ > 128 || paths.length >= limit) return paths;
      const file = relative ? relative + '/' + entry.name : entry.name;
      if (entry.isDirectory()) directories.push(file);
      if (entry.isFile() && file !== 'commit.json') paths.push(file);
    }
  }
  return paths;
}

function lineSummary(previous, current) {
  if (previous?.equals(current)) return [0, 0];
  const lines = (bytes) => {
    if (!bytes?.length) return [];
    const text = decoder.decode(bytes);
    if (text.includes('\0')) throw new Error('binary');
    return text.match(/[^\n]*\n|[^\n]+$/g) || [];
  };
  try {
    const before = lines(previous);
    const after = lines(current);
    let prefix = 0;
    while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
    let suffix = 0;
    while (suffix < before.length - prefix && suffix < after.length - prefix &&
        before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
    return [after.length - prefix - suffix, before.length - prefix - suffix];
  } catch {
    return null;
  }
}

async function assembleDocument(record, readRecord, excluded, secrets) {
  const paths = [];
  const diffs = [];
  const selected = record.files.filter((name) => name !== 'commit.json' && !excluded(name) &&
    cleanText(name, secrets) === name && Buffer.byteLength(name) <= 240).slice(0, MAX_PATHS);

  // Compare the latest stored version in the primary ancestry. An older
  // version can be reached through many sparse commit snapshots.
  for (const filename of selected) {
    let current;
    try {
      current = await readRepositoryFile(record.directory, filename, diffs.length < MAX_DIFFS ? DIFF_BYTES : 0);
    } catch {
      continue;
    }
    paths.push(filename);
    if (!current || diffs.length >= MAX_DIFFS) continue;

    let ancestorId = record.parent;
    let previous;
    for (let depth = 0; ancestorId && depth < PARENT_DEPTH; depth++) {
      const ancestor = await readRecord(ancestorId);
      if (!ancestor) break;
      if (ancestor.files.includes(filename)) {
        try {
          previous = await readRepositoryFile(ancestor.directory, filename, DIFF_BYTES);
        } catch {
          previous = null;
        }
        ancestorId = null;
        break;
      }
      ancestorId = ancestor.parent;
    }
    if (ancestorId || previous === null) continue;
    const counts = lineSummary(previous, current);
    if (counts) {
      diffs.push({ path: filename, kind: previous ? 'updated' : 'added',
        newSpanLines: counts[0], previousSpanLines: counts[1] });
    }
  }

  const filteredMessage = cleanText(record.message, secrets);
  const foldedMessage = filteredMessage.toLowerCase();
  const messageMentionsHiddenPath = record.files.some((name) => !paths.includes(name) &&
    foldedMessage.includes(name.toLowerCase()));
  const message = messageMentionsHiddenPath ? '(commit message withheld by path filters)' :
    trimBytes(filteredMessage, 600) || '(empty message)';

  // No source snippets, author details, checkout path or environment values
  // are sent. Include deterministic text-span counts as search evidence.
  const summary = diffs.map((diff) =>
    diff.path + ' ' + diff.kind + ' (' + diff.newSpanLines + ' new-span lines, ' +
    diff.previousSpanLines + ' prior-span lines)').join('; ');
  const text = trimBytes(
    'Commit message: ' + message +
    '\nChanged filenames: ' + paths.join(', ') +
    (record.mergeParent ? '\nCommit type: merge' : '') +
    (summary ? '\nChange summary: ' + summary : ''),
    EMBEDDING_MAX_BYTES
  );
  const digest = createHash('sha256').update(text).digest('hex');
  return { id: record.id, date: record.date, message, paths, diffs, text, digest };
}

async function loadSearchDocuments(repo, { limit, secrets }) {
  const root = await regularDirectory(repo.rootDir);
  const grootDir = await regularDirectory(repo.grootDir);
  if (path.dirname(grootDir) !== root || !/^\.groot$/i.test(path.basename(grootDir))) {
    throw new Error('Groot metadata must be a real directory inside the current workspace.');
  }
  let commitsDir;
  try {
    commitsDir = await regularDirectory(path.join(grootDir, 'commits'));
  } catch (error) {
    if (error.code === 'ENOENT') return { grootDir, documents: [], scanned: 0, omitted: 0 };
    throw error;
  }

  const excluded = await createPathFilter(root);
  const { ids, omitted, limited } = await listCommitIds(grootDir, commitsDir, limit);
  const records = new Map();
  const maxRecords = limit + PARENT_DEPTH * 4;
  async function readRecord(id) {
    if (!id || !commitIdPattern.test(id)) return null;
    if (records.has(id)) return records.get(id);
    const directory = path.join(commitsDir, id);
    let record;
    try {
      const meta = await readJson(commitsDir, id + '/commit.json', METADATA_BYTES);
      if (id === meta?.commitID && typeof meta.message === 'string' && Number.isFinite(Date.parse(meta.date))) {
        const files = Array.isArray(meta.files) ? meta.files
          .filter((name) => typeof name === 'string' && name.length > 0)
          .map((name) => name.split(path.sep).join('/')) : await listLegacyPaths(directory, MAX_PATHS);
        record = { id, directory, date: new Date(meta.date).toISOString(),
          message: meta.message.slice(0, 8192), files: Array.from(new Set(files)),
          parent: typeof meta.parent === 'string' ? meta.parent : null,
          mergeParent: typeof meta.mergeParent === 'string' && commitIdPattern.test(meta.mergeParent) };
      }
    } catch {
      // Invalid, oversized or linked snapshots do not enter the index.
    }
    if (records.size >= maxRecords) records.delete(records.keys().next().value);
    records.set(id, record || null);
    return record;
  }

  const documents = [];
  for (const id of ids) {
    const record = await readRecord(id);
    if (record) documents.push(await assembleDocument(record, readRecord, excluded, secrets));
  }
  documents.sort((first, second) => second.date.localeCompare(first.date) || first.id.localeCompare(second.id));
  return { grootDir, documents, scanned: ids.length, omitted: omitted + ids.length - documents.length,
    limited: Boolean(limited) };
}

module.exports = { loadSearchDocuments, cleanText };
