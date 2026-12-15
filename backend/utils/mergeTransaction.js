const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { constants } = require('node:fs');
const { atomicWrite } = require('./repoUtils');
const { commitIdPattern, readRepositoryFile, regularDirectory } = require('./stagedState');
const { assertDistinctPaths, assertMergePath, digestFile, readBoundedJson } = require('./mergeHistory');

const JOURNAL = 'branch-transaction.json';
const PENDING = 'merge-state.json';

function sameFile(a, b) {
  return a?.sha === b?.sha && a?.size === b?.size;
}

async function readHead(grootDir) {
  const bytes = await readRepositoryFile(grootDir, 'HEAD', 128).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return Buffer.alloc(0);
  });
  const head = bytes?.toString().trim();
  if (head === undefined || (head && !commitIdPattern.test(head))) throw new Error('Invalid Groot HEAD.');
  return head || null;
}

async function workspacePath(root, relative, createParents = false) {
  const parts = assertMergePath(relative);
  let current = root;
  for (const part of parts.slice(0, -1)) {
    current = path.join(current, part);
    let info;
    try {
      info = await fs.lstat(current);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (!createParents) return path.join(root, ...parts);
      await fs.mkdir(current);
      info = await fs.lstat(current);
    }
    if (!info.isDirectory() || info.isSymbolicLink() || await fs.realpath(current) !== current) {
      throw new Error('The merge or branch switch would traverse a linked or non-directory path.');
    }
  }
  return path.join(root, ...parts);
}

async function readWorkspace(root, relative) {
  const filename = await workspacePath(root, relative);
  const stats = await fs.lstat(filename).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!stats) return null;
  if (!stats.isFile() || stats.isSymbolicLink()) throw new Error('The operation would overwrite a linked or non-file workspace path.');
  return digestFile(filename);
}

async function checkWorkspace(root, changes) {
  for (const entry of changes) {
    const current = await readWorkspace(root, entry.name);
    if (!sameFile(current, entry.before)) {
      throw new Error(`Workspace changes or an untracked file would be overwritten at ${entry.name}. Save your work before retrying.`);
    }
    entry.beforeMode = current?.mode ?? null;
  }
}

async function applyFile(root, grootDir, transaction, entry, reverse = false) {
  const [expected, desired] = reverse ? [entry.after, entry.before] : [entry.before, entry.after];
  const location = await workspacePath(root, entry.name);
  const suffix = createHash('sha256').update(entry.name).digest('hex').slice(0, 16);
  const tmp = path.join(path.dirname(location), '.groot-write-' + transaction + '-' + suffix);
  // A crash between linking a new file and unlinking its temporary name leaves
  // two names for the same inode. Retire that known temporary name first.
  await fs.rm(tmp, { force: true });
  const current = await readWorkspace(root, entry.name);
  if (sameFile(current, desired)) return;
  if (!sameFile(current, expected)) throw new Error(`A workspace edit must be preserved at ${entry.name}. Restore the expected contents before recovery.`);

  if (!desired) {
    await fs.unlink(location);
    return;
  }
  const snapshot = path.join(grootDir, 'commits', desired.id, entry.name);
  if (!sameFile(await digestFile(snapshot), desired)) throw new Error('A required snapshot file was changed or removed.');
  await workspacePath(root, entry.name, true);
  try {
    await fs.copyFile(snapshot, tmp, constants.COPYFILE_EXCL);
    await fs.chmod(tmp, entry.beforeMode ?? desired.mode);
    if (!sameFile(await readWorkspace(root, entry.name), expected)) {
      throw new Error('A workspace file changed while Groot was preparing to update it.');
    }
    if (expected) await fs.rename(tmp, location);
    else await fs.link(tmp, location); // Fails if an untracked file appeared.
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

function validRef(ref) {
  return ref === null || (ref && commitIdPattern.test(ref.id) && /^[0-9a-f]{64}$/.test(ref.sha) &&
    Number.isSafeInteger(ref.size) && ref.size >= 0 && Number.isSafeInteger(ref.mode) && ref.mode >= 0 && ref.mode <= 0o777);
}

async function loadJournal(grootDir) {
  const journal = await readBoundedJson(grootDir, JOURNAL);
  if (!journal) return null;
  if (journal.version !== 1 || typeof journal.id !== 'string' || !commitIdPattern.test(journal.id) ||
      !['switch', 'merge'].includes(journal.kind) ||
      journal.previousHead !== null && !commitIdPattern.test(journal.previousHead) ||
      journal.nextHead !== null && !commitIdPattern.test(journal.nextHead) ||
      journal.previousHead === journal.nextHead || !Array.isArray(journal.changes) ||
      journal.changes.some((entry) => !entry || !validRef(entry.before) || !validRef(entry.after) ||
        entry.beforeMode !== null && (!Number.isSafeInteger(entry.beforeMode) || entry.beforeMode < 0 || entry.beforeMode > 0o777))) {
    throw new Error('Groot branch recovery metadata is invalid.');
  }
  assertDistinctPaths(journal.changes.map(({ name }) => name));
  return journal;
}

async function updateLog(grootDir, entry, remove = false) {
  const log = await readBoundedJson(grootDir, 'log.json') ?? [];
  if (!Array.isArray(log)) throw new Error('Groot commit log is invalid.');
  const retained = log.filter((record) => record?.commitID !== entry.commitID);
  if (!remove) retained.unshift(entry);
  if (!remove || retained.length !== log.length) {
    await atomicWrite(path.join(grootDir, 'log.json'), JSON.stringify(retained, null, 2));
  }
}

async function finishJournal(grootDir, journal) {
  if (journal.kind === 'switch') {
    await atomicWrite(path.join(grootDir, 'branches.json'), JSON.stringify(journal.branches));
  } else {
    await fs.rm(path.join(grootDir, PENDING), { force: true });
  }
  await fs.rm(path.join(grootDir, JOURNAL), { force: true });
}

// Run only while holding Groot's repository write lock. HEAD is the commit point.
async function recoverBranchTransaction(grootDir) {
  const journal = await loadJournal(grootDir);
  if (!journal) return;
  const head = await readHead(grootDir);
  if (head === journal.nextHead) {
    await finishJournal(grootDir, journal);
  } else if (head === journal.previousHead) {
    const root = await regularDirectory(path.dirname(grootDir));
    for (const entry of journal.changes.toReversed()) await applyFile(root, grootDir, journal.id, entry, true);
    if (journal.kind === 'merge') {
      await updateLog(grootDir, { commitID: journal.nextHead }, true);
      const snapshot = path.join(grootDir, 'commits', journal.nextHead);
      const metadata = await readBoundedJson(snapshot, 'commit.json');
      if (metadata) {
        if (metadata.commitID !== journal.nextHead || metadata.branchTransaction !== journal.id) {
          throw new Error('A snapshot does not belong to the branch recovery transaction.');
        }
        await fs.rm(snapshot, { recursive: true });
      }
    }
    await fs.rm(path.join(grootDir, JOURNAL), { force: true });
  } else {
    throw new Error('Groot cannot recover the branch operation because HEAD does not match its journal.');
  }
}

async function applyJournal({ rootDir, grootDir }, journal, prepareCommit) {
  await checkWorkspace(rootDir, journal.changes);
  const contents = JSON.stringify({ version: 1, ...journal });
  if (Buffer.byteLength(contents) > 8 * 1024 * 1024) throw new Error('The branch operation exceeds the recovery journal limit.');

  await atomicWrite(path.join(grootDir, JOURNAL), contents);
  try {
    if (prepareCommit) await prepareCommit();
    for (const entry of journal.changes) await applyFile(rootDir, grootDir, journal.id, entry);
    if (journal.logEntry) await updateLog(grootDir, journal.logEntry);
    await atomicWrite(path.join(grootDir, 'HEAD'), journal.nextHead || '');
    await finishJournal(grootDir, journal);
  } catch (error) {
    const committed = (await readHead(grootDir)) === journal.nextHead;
    await recoverBranchTransaction(grootDir);
    if (!committed) throw error;
  }
}

module.exports = { PENDING, applyJournal, readHead, recoverBranchTransaction, sameFile };
