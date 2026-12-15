const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { copyDirectoryRecursive, writeJson } = require('./repoUtils');
const { readRepositoryFile } = require('./stagedState');

function createCommitMetadata(message, files, { parent, date = new Date().toISOString(), author, splitTransaction } = {}) {
  const metadata = {
    commitID: randomUUID(),
    message: message.trim(),
    author: author || process.env.GROOT_AUTHOR || process.env.USER || 'Groot Developer',
    date,
    parent: parent || null,
    files,
  };
  if (splitTransaction) metadata.splitTransaction = splitTransaction;
  return metadata;
}

function toLogEntry({ commitID, message, author, date, parent, files }) {
  return { commitID, message, author, date, parent, fileCount: files.length };
}

async function writeCommitSnapshot(staging, destination, metadata, { selectedOnly = false } = {}) {
  const digests = selectedOnly ? new Map() : null;
  if (selectedOnly) {
    await fs.mkdir(destination);
    for (const filename of metadata.files) {
      const bytes = await readRepositoryFile(staging, filename, 96 * 1024);
      if (!bytes) throw new Error('A staged file exceeds the split snapshot size limit.');
      const target = path.join(destination, filename);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, bytes, { flag: 'wx' });
      digests.set(filename, createHash('sha256').update(bytes).digest());
    }
  } else {
    await copyDirectoryRecursive(staging, destination);
  }
  await writeJson(path.join(destination, 'commit.json'), metadata);
  return digests;
}

module.exports = { createCommitMetadata, toLogEntry, writeCommitSnapshot };
