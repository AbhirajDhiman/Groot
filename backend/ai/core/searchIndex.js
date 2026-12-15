const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { commitIdPattern, readRepositoryFile } = require('../../utils/stagedState');

const INDEX_VERSION = 1;
const MAX_INDEX_BYTES = 24 * 1024 * 1024;
const digestPattern = /^[a-f\d]{64}$/;

function searchIndexName(grootDir, client) {
  const id = createHash('sha256').update(JSON.stringify([
    INDEX_VERSION, grootDir, client.identity, client.dimensions,
  ])).digest('hex');
  return 'ai-search-' + id.slice(0, 24) + '.json';
}

function normalizedVector(values, dimensions) {
  if (!(Array.isArray(values) || ArrayBuffer.isView(values)) || values.length !== dimensions) {
    throw new Error('Unexpected embedding dimensions.');
  }
  if (!values.every(Number.isFinite)) throw new Error('The embedding contains non-numeric or non-finite values.');
  const norm = Math.hypot(...values);
  if (!Number.isFinite(norm) || norm === 0) throw new Error('The embedding is not a finite nonzero vector.');
  return Float32Array.from(values, (value) => value / norm);
}

function encodeVector(vector) {
  const bytes = Buffer.alloc(vector.length * 4);
  for (let i = 0; i < vector.length; i++) bytes.writeFloatLE(vector[i], i * 4);
  return bytes.toString('base64');
}

function decodeVector(value, dimensions) {
  const length = Math.ceil(dimensions * 4 / 3) * 4;
  if (typeof value !== 'string' || value.length !== length || !/^[a-z\d+/]+={0,2}$/i.test(value)) return null;
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length !== dimensions * 4) return null;
  const vector = Float32Array.from({ length: dimensions }, (_, index) => bytes.readFloatLE(index * 4));
  const norm = Math.hypot(...vector);
  return Math.abs(norm - 1) <= 0.001 ? vector : null;
}

async function readSearchIndex(grootDir, filename, dimensions) {
  let bytes;
  try {
    bytes = await readRepositoryFile(grootDir, filename, MAX_INDEX_BYTES);
  } catch (error) {
    if (error.code === 'ENOENT') return { entries: new Map(), exists: false };
    throw new Error('Could not safely read the local semantic index.');
  }

  let data;
  try {
    data = bytes && JSON.parse(bytes);
  } catch {
    // Broken caches can be regenerated from repository history.
  }
  const entries = new Map();
  if (data?.version === INDEX_VERSION && data.dimensions === dimensions && Array.isArray(data.entries)) {
    for (const row of data.entries) {
      if (typeof row?.id === 'string' && commitIdPattern.test(row.id) &&
          typeof row.digest === 'string' && digestPattern.test(row.digest)) {
        const vector = decodeVector(row.vector, dimensions);
        if (vector) entries.set(row.id, { digest: row.digest, vector, encoded: row.vector });
      }
    }
  }
  return { entries, exists: true };
}

async function acquireIndexLock(lock) {
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await fs.mkdir(lock, { mode: 0o700 });
      return true;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      await delay(15 * (2 ** attempt));
    }
  }
  return false;
}

async function saveSearchIndex(grootDir, filename, dimensions, documents, additions) {
  const target = path.join(grootDir, filename);
  const lock = target + '.lock';
  if (!await acquireIndexLock(lock)) return false;
  const temporary = target + '.' + randomUUID() + '.tmp';

  try {
    // Reopen the latest cache under its own short lock so overlapping searches
    // can reuse each other's work and do not block Groot's commit operations.
    const { entries: current } = await readSearchIndex(grootDir, filename, dimensions);
    const rows = [];
    for (const document of documents) {
      const entry = additions.get(document.id) || current.get(document.id);
      if (entry?.digest === document.digest) {
        rows.push({ id: document.id, digest: entry.digest, vector: entry.encoded || encodeVector(entry.vector) });
      }
    }
    const data = JSON.stringify({ version: INDEX_VERSION, dimensions, entries: rows });
    if (Buffer.byteLength(data) > MAX_INDEX_BYTES) throw new Error('The semantic index exceeds its local size limit.');
    await fs.writeFile(temporary, data, { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, target);
    return true;
  } finally {
    await fs.rm(temporary, { force: true });
    await fs.rmdir(lock);
  }
}

module.exports = { normalizedVector, readSearchIndex, saveSearchIndex, searchIndexName };
