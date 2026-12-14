const fs = require('node:fs/promises');
const path = require('node:path');
const { createPathFilter, readBoundedFile, redactSecrets } = require('./privacy');

const MAX_SCAN_ENTRIES = 3000;
const MAX_DEPTH = 8;
const MAX_FILE_BYTES = 12 * 1024;
const MAX_HISTORY = 12;
const COMMIT_ID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|jsonc?|ya?ml|toml|ini|mdx?|rst|txt|html?|css|scss|sass|less|sql|sh|bash|zsh|py|rb|php|go|rs|java|kt|swift|c|h|cc|cpp|hpp|cs|xml|graphql|gql|proto|tf)$/i;
const PROJECT_FILE = /^(?:readme|todo|contributing|architecture|changelog)(?:\.|$)|^(?:dockerfile|makefile|gemfile|rakefile|justfile)(?:\.|$)|^(?:package\.json|go\.mod|cargo\.toml|pyproject\.toml|requirements\.txt|pom\.xml)$/i;

function filePriority(relativePath) {
  const basename = path.posix.basename(relativePath);
  if (/^(?:readme|todo|architecture)(?:\.|$)/i.test(basename)) return 0;
  if (PROJECT_FILE.test(basename)) return 1;
  if (/(?:^|\/)(?:tests?|__tests__)(?:\/|$)|\.(?:test|spec)\./i.test(relativePath)) return 2;
  if (/(?:^|\/)(?:src|lib|app|backend|frontend)(?:\/|$)/i.test(relativePath)) return 3;
  return 4;
}

async function scanSources(root, excluded) {
  const directories = [{ relative: '', depth: 0 }];
  const candidates = [];
  let entryCount = 0;
  let scanLimited = false;
  for (const { relative, depth } of directories) {
    const directory = path.resolve(root, relative);
    if (await fs.realpath(directory).catch(() => null) !== directory) continue;
    const handle = await fs.opendir(directory).catch(() => null);
    if (!handle) continue;
    for await (const entry of handle) {
      if (++entryCount > MAX_SCAN_ENTRIES) return { candidates, scanLimited: true };
      const relativePath = relative ? `${relative}/${entry.name}` : entry.name;
      if (excluded(relativePath)) continue;
      if (entry.isDirectory()) {
        if (depth === MAX_DEPTH) scanLimited = true;
        else directories.push({ relative: relativePath, depth: depth + 1 });
      } else if (entry.isFile() && (PROJECT_FILE.test(entry.name) || SOURCE_FILE.test(entry.name))) {
        candidates.push({ path: relativePath, priority: filePriority(relativePath) });
      }
    }
  }
  return { candidates, scanLimited };
}

async function readTextSample(root, relativePath, maxBytes) {
  const bytes = await readBoundedFile(root, relativePath, maxBytes).catch(() => null);
  if (!bytes) return null;
  const truncated = bytes.length > maxBytes;
  const end = truncated ? bytes.lastIndexOf(10, maxBytes - 1) + 1 : bytes.length;
  if (!end) return null;
  const sample = bytes.subarray(0, end);
  if (sample.includes(0)) return null;
  try {
    const text = redactSecrets(new TextDecoder('utf-8', { fatal: true }).decode(sample));
    return { text, truncated, lineCount: text.split('\n').length };
  } catch {
    return null;
  }
}

async function readHistory(root, grootDir, excluded, maxBytes) {
  const metadataRoot = path.relative(root, grootDir).split(path.sep).join('/');
  if (!/^\.groot$/i.test(metadataRoot)) return [];
  const head = await readBoundedFile(root, `${metadataRoot}/HEAD`, 64).catch(() => null);
  let commitId = head?.toString('utf8').trim();
  const visited = new Set();
  const history = [];
  let remaining = maxBytes;
  while (COMMIT_ID.test(commitId) && !visited.has(commitId) && history.length < MAX_HISTORY) {
    visited.add(commitId);
    const raw = await readBoundedFile(root, `${metadataRoot}/commits/${commitId}/commit.json`, 64 * 1024)
      .catch(() => null);
    if (!raw || raw.length > 64 * 1024) break;
    let record;
    try {
      record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    } catch {
      break;
    }
    if (record?.commitID !== commitId || typeof record.message !== 'string') break;
    const timestamp = typeof record.date === 'string' ? Date.parse(record.date) : NaN;
    const entry = {
      id: commitId,
      date: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null,
      message: redactSecrets(record.message).slice(0, 512),
      files: Array.isArray(record.files) ? record.files.filter((file) => !excluded(file)).slice(0, 8) : [],
    };
    remaining -= Buffer.byteLength(JSON.stringify(entry)) + 1;
    if (remaining < 0) break;
    history.push(entry);
    commitId = typeof record.parent === 'string' ? record.parent : null;
  }
  return history;
}

async function getRepositoryContext(repo, { maxContextBytes }) {
  const root = await fs.realpath(repo.rootDir);
  const grootDir = path.join(root, path.relative(repo.rootDir, repo.grootDir));
  const excluded = await createPathFilter(root);
  const { candidates, scanLimited } = await scanSources(root, excluded);
  candidates.sort((a, b) => a.priority - b.priority || a.path.localeCompare(b.path));

  const history = await readHistory(root, grootDir, excluded, Math.floor(maxContextBytes / 5));
  const files = [];
  let remaining = maxContextBytes - Buffer.byteLength(JSON.stringify({ files, history })) - 128;
  for (const candidate of candidates) {
    const allowance = Math.min(MAX_FILE_BYTES, Math.floor(remaining / 2));
    if (allowance < 128) break;
    const sample = await readTextSample(root, candidate.path, allowance);
    if (!sample) continue;
    const entry = { path: candidate.path, ...sample };
    const size = Buffer.byteLength(JSON.stringify(entry)) + 1;
    if (size > remaining) continue;
    files.push(entry);
    remaining -= size;
  }

  return {
    files,
    history,
    omitted: { files: candidates.length - files.length, scanLimited },
  };
}

module.exports = { getRepositoryContext };
