const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { getRelativeFiles } = require('./repoUtils');

const commitIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function regularDirectory(directory) {
  const info = await fs.lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new Error('Groot metadata must be stored in a regular directory.');
  }
  return fs.realpath(directory);
}

async function openRepositoryFile(directory, relative) {
  const base = await regularDirectory(directory);
  const filename = path.resolve(base, relative);
  if (!filename.startsWith(base + path.sep)) {
    throw new Error('Refusing to read a file outside Groot metadata.');
  }
  const expected = await fs.lstat(filename);
  if (!expected.isFile() || expected.nlink !== 1 || (await fs.realpath(filename)) !== filename) {
    throw new Error('Refusing to read a linked file or a file outside Groot metadata.');
  }
  const file = await fs.open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    const actual = await fs.lstat(filename);
    if (!info.isFile() || info.nlink !== 1 || info.ino !== expected.ino || info.dev !== expected.dev ||
        info.ino !== actual.ino || info.dev !== actual.dev ||
        (await fs.realpath(filename)) !== filename) {
      throw new Error('Refusing to read an unsafe file from Groot metadata.');
    }
    return { file, size: info.size };
  } catch (error) {
    await file.close();
    throw error;
  }
}

async function readRepositoryFile(directory, relative, maxBytes) {
  const { file, size } = await openRepositoryFile(directory, relative);
  try {
    if (size > maxBytes) return null;
    const bytes = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const { bytesRead } = await file.read(bytes, offset, size - offset, offset);
      if (bytesRead === 0) throw new Error('A Groot metadata file changed while it was being read.');
      offset += bytesRead;
    }
    if ((await file.stat()).size !== size) throw new Error('A Groot metadata file changed while it was being read.');
    return bytes;
  } finally {
    await file.close();
  }
}

async function readHead(grootDir) {
  let bytes;
  try {
    bytes = await readRepositoryFile(grootDir, 'HEAD', 128);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
  const head = bytes?.toString('utf8').trim();
  if (head === undefined || (head && !commitIdPattern.test(head))) {
    throw new Error('Groot HEAD does not contain a valid commit ID.');
  }
  return head || null;
}

function createStagedFingerprint(head, files) {
  return createHash('sha256').update(JSON.stringify([head, files]));
}

// The caller holds Groot's repository lock when using this to authorize a write.
async function captureStagedState(grootDir) {
  const root = await regularDirectory(grootDir);
  const head = await readHead(root);
  const staging = path.join(root, 'staging');
  let files = [];
  try {
    await regularDirectory(staging);
    files = (await getRelativeFiles(staging, staging)).sort();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const fingerprint = createStagedFingerprint(head, files);
  for (const name of files) {
    const { file } = await openRepositoryFile(staging, name);
    try {
      const digest = createHash('sha256');
      for await (const chunk of file.createReadStream({ autoClose: false })) digest.update(chunk);
      fingerprint.update(digest.digest());
    } finally {
      await file.close();
    }
  }
  return { head, fingerprint: fingerprint.digest('hex'), files };
}

module.exports = { captureStagedState, commitIdPattern, createStagedFingerprint, readHead, readRepositoryFile, regularDirectory };
