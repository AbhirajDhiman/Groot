const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { assertNoPendingMerge, ensureRepoRoot, atomicWrite, withRepositoryLock, writeJson } = require('./repoUtils');
const { captureStagedState, commitIdPattern, createStagedFingerprint, readHead, readRepositoryFile, regularDirectory } = require('./stagedState');
const { createCommitMetadata, toLogEntry, writeCommitSnapshot } = require('./commitSnapshot');

const transactionName = 'split-transaction';
const maxLogBytes = 32 * 1024 * 1024;
const maxMetadataBytes = 2 * 1024 * 1024;

function layout(root, transaction = path.join(root, transactionName)) {
  return {
    transaction,
    commits: path.join(root, 'commits'),
    snapshots: path.join(transaction, 'snapshots'),
    stage: path.join(root, 'staging'),
    backupStage: path.join(transaction, 'staging-backup'),
    log: path.join(root, 'log.json'),
    head: path.join(root, 'HEAD'),
  };
}

async function exists(filename) {
  try {
    await fs.lstat(filename);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function readOptionalLog(root) {
  const data = await readRepositoryFile(root, 'log.json', maxLogBytes).catch((error) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (data === null) throw new Error('Groot history exceeds the split transaction limit.');
  return data;
}

async function verifyStagingInventory(directory, expected) {
  const remaining = new Set(expected);
  const visit = async (relative = '') => {
    const entries = await fs.readdir(path.join(directory, relative), { withFileTypes: true });
    for (const entry of entries) {
      const filename = path.join(relative, entry.name);
      if (entry.isDirectory()) {
        await visit(filename);
      } else if (!entry.isFile() || !remaining.delete(filename)) {
        throw new Error('Groot staging contains an unsupported entry. Your staged files were kept.');
      }
    }
  };
  await visit();
  if (remaining.size) throw new Error('Groot staging changed. Your staged files were kept.');
}

function isCommitId(value) {
  return typeof value === 'string' && commitIdPattern.test(value);
}

async function readJournal(directory) {
  const bytes = await readRepositoryFile(directory, 'journal.json', 4096);
  const journal = bytes ? JSON.parse(bytes) : null;
  if (journal?.version !== 1 || !isCommitId(journal.id) ||
      (journal.oldHead !== null && !isCommitId(journal.oldHead)) ||
      !Array.isArray(journal.commits) || !journal.commits.length || journal.commits.length > 12 ||
      journal.commits.some((id) => !isCommitId(id) || id === journal.oldHead) ||
      new Set(journal.commits).size !== journal.commits.length || typeof journal.hadLog !== 'boolean') {
    throw new Error('The split recovery journal is invalid.');
  }
  return journal;
}

async function retireTransaction(root, transaction) {
  const retired = path.join(root, `split-cleanup-${randomUUID()}`);
  await fs.rename(transaction, retired);
  // The live journal is gone. An interrupted cleanup can only leave an orphaned temp directory.
  await fs.rm(retired, { recursive: true, force: true });
}

async function recoverSplitTransaction(root) {
  const state = layout(root);
  if (!(await exists(state.transaction))) return false;
  const transaction = await regularDirectory(state.transaction);
  const journal = await readJournal(transaction);
  const currentHead = await readHead(root);
  const newHead = journal.commits.at(-1);
  if (currentHead === newHead) {
    await retireTransaction(root, transaction);
    return true;
  }
  if (currentHead !== journal.oldHead) {
    throw new Error('HEAD changed during a split transaction. Keep the recovery journal and inspect the workspace.');
  }

  if (await exists(state.backupStage)) {
    await regularDirectory(state.backupStage);
    // The replacement staging directory is empty. Preserve unexpected files by failing closed.
    await fs.rmdir(state.stage).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    await fs.rename(state.backupStage, state.stage);
  }

  if (journal.hadLog) {
    const backup = await readRepositoryFile(transaction, 'log-before.json', maxLogBytes);
    if (!backup) throw new Error('The split history backup is missing or too large.');
    await atomicWrite(state.log, backup);
  } else {
    await fs.rm(state.log, { force: true });
  }

  await regularDirectory(state.commits);
  await regularDirectory(state.snapshots);
  for (const id of journal.commits) {
    const live = path.join(state.commits, id);
    if (!(await exists(live))) continue;
    const bytes = await readRepositoryFile(live, 'commit.json', maxMetadataBytes);
    const metadata = bytes ? JSON.parse(bytes) : null;
    if (metadata?.commitID !== id || metadata.splitTransaction !== journal.id) {
      throw new Error('A snapshot does not belong to the split recovery transaction.');
    }
    const temporary = path.join(state.snapshots, id);
    if (await exists(temporary)) throw new Error('A split snapshot has conflicting recovery copies.');
    // Moving the whole directory is repeatable if recovery itself is interrupted.
    await fs.rename(live, temporary);
  }

  await retireTransaction(root, transaction);
  return true;
}

async function prepareSplit(root, groups, current, draft) {
  const state = layout(root, draft);
  await regularDirectory(state.commits);
  await regularDirectory(state.stage);
  await verifyStagingInventory(state.stage, current.files);
  const logBefore = await readOptionalLog(root);
  const log = logBefore ? JSON.parse(logBefore) : [];
  if (!Array.isArray(log)) throw new Error('Groot history is invalid. Your staged files were kept.');

  const journal = { version: 1, id: randomUUID(), oldHead: current.head, hadLog: Boolean(logBefore), commits: [] };
  const commits = [];
  const digests = new Map();
  let parent = current.head;
  await fs.mkdir(state.snapshots);
  for (const [index, group] of groups.entries()) {
    const metadata = createCommitMetadata(group.message, group.files, {
      parent, splitTransaction: journal.id, date: new Date(Date.now() + index).toISOString(),
    });
    const { commitID } = metadata;
    if (await exists(path.join(state.commits, commitID))) throw new Error('Split commit ID collision. Try again.');
    const selected = await writeCommitSnapshot(
      state.stage, path.join(state.snapshots, commitID), metadata, { selectedOnly: true }
    );
    for (const [filename, digest] of selected) digests.set(filename, digest);
    commits.push(metadata);
    journal.commits.push(commitID);
    parent = commitID;
  }

  // Bind the files actually copied into the snapshots to the approved preview.
  const fingerprint = createStagedFingerprint(current.head, current.files);
  for (const filename of current.files) fingerprint.update(digests.get(filename.split(path.sep).join('/')));
  if (fingerprint.digest('hex') !== current.fingerprint) {
    throw new Error('A staged file changed while the split was being prepared. Your staged files were kept.');
  }

  const newLog = JSON.stringify([...commits].reverse().map(toLogEntry).concat(log), null, 2);
  if (Buffer.byteLength(newLog) > maxLogBytes) throw new Error('Split would exceed the Groot history size limit.');
  if (logBefore) await fs.writeFile(path.join(draft, 'log-before.json'), logBefore);
  await writeJson(path.join(draft, 'journal.json'), journal);
  return { commits, newLog };
}

async function applySplitTransaction(groups, expected, { checkpoint = () => {} } = {}) {
  const { grootDir } = await ensureRepoRoot();
  const root = await regularDirectory(grootDir);
  return withRepositoryLock(root, async () => {
    await assertNoPendingMerge(root, 'splitting staged changes');
    const current = await captureStagedState(root);
    if (current.head !== expected.head || current.fingerprint !== expected.fingerprint) {
      throw new Error('Staging or HEAD changed since the split preview. Your staged files were kept.');
    }

    const state = layout(root);
    const draft = await fs.mkdtemp(path.join(root, 'split-preparation-'));
    let published = false;
    let committed = false;
    let commits;
    try {
      const prepared = await prepareSplit(root, groups, current, draft);
      commits = prepared.commits;
      await fs.rename(draft, state.transaction);
      published = true;
      for (const { commitID } of commits) {
        await fs.rename(path.join(state.snapshots, commitID), path.join(state.commits, commitID));
        await checkpoint('snapshot');
      }
      await fs.rename(state.stage, state.backupStage);
      await fs.mkdir(state.stage);
      await checkpoint('stage');
      await atomicWrite(state.log, prepared.newLog);
      await checkpoint('log');
      await atomicWrite(state.head, commits.at(-1).commitID);
      committed = true;
      await checkpoint('head');
      await retireTransaction(root, state.transaction);
      return { commits };
    } catch (error) {
      if (!published) throw error;
      try {
        const reachedHead = committed || (await readHead(root)) === commits.at(-1).commitID;
        await recoverSplitTransaction(root);
        if (reachedHead) return { commits, recovered: true };
      } catch (recoveryError) {
        throw new Error('Split recovery needs attention. Keep the workspace recovery journal.', { cause: recoveryError });
      }
      throw new Error('Split failed and was rolled back. Your staged files were restored.', { cause: error });
    } finally {
      if (!published) await fs.rm(draft, { recursive: true, force: true });
    }
  });
}

module.exports = { applySplitTransaction, recoverSplitTransaction };
