const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { ensureRepoRoot, withRepositoryLock, atomicWrite, writeJson } = require('../utils/repoUtils');
const { commitIdPattern, regularDirectory } = require('../utils/stagedState');
const { createCommitMetadata, toLogEntry } = require('../utils/commitSnapshot');
const { assertDistinctPaths, digestFile, makeHistory, readBoundedJson } = require('../utils/mergeHistory');
const { mergeText, readMergeText } = require('../utils/mergeText');
const {
  PENDING, applyJournal, readHead, recoverBranchTransaction, sameFile,
} = require('../utils/mergeTransaction');

const BRANCHES = 'branches.json';
const defaultBranch = 'main';
const maxBranches = 256;
const maxTextBytes = 96 * 1024;
const maxPlanTextBytes = 8 * 1024 * 1024;
const maxResolutionBytes = 96 * 1024;
const maxStateBytes = 8 * 1024 * 1024;

function validBranch(name) {
  return typeof name === 'string' && /^[a-z0-9][a-z0-9_-]{0,62}$/.test(name);
}

function requireBranch(name) {
  if (!validBranch(name)) throw new Error('Use a branch name of 1–63 lowercase letters, digits, dashes or underscores.');
}

function validId(id) {
  return typeof id === 'string' && commitIdPattern.test(id);
}

function requireApproval(approved) {
  if (approved !== true) throw new Error('Explicit approval is required for this branch or merge change.');
}

async function locked(action) {
  const { grootDir } = await ensureRepoRoot();
  const root = await regularDirectory(grootDir);
  return withRepositoryLock(root, async () => {
    await regularDirectory(path.join(root, 'commits'));
    return action({ grootDir: root, rootDir: path.dirname(root) });
  });
}

async function readBranches(grootDir, head) {
  const data = await readBoundedJson(grootDir, BRANCHES);
  if (!data) return { active: defaultBranch, tips: new Map([[defaultBranch, head]]) };
  if (!validBranch(data.active) || !Array.isArray(data.branches) ||
      data.branches.length > maxBranches || data.branches.some((entry) =>
        !Array.isArray(entry) || entry.length !== 2 || !validBranch(entry[0]) ||
        (entry[1] !== null && !validId(entry[1])))) {
    throw new Error('Branch metadata is invalid.');
  }
  const tips = new Map(data.branches);
  if (!tips.has(data.active) || tips.size !== data.branches.length) throw new Error('Branch metadata is invalid.');
  // The active branch follows HEAD, including commits made by the original CLI.
  tips.set(data.active, head);
  return { active: data.active, tips };
}

function branchDocument(active, tips) {
  return { active, branches: [...tips].sort(([a], [b]) => a.localeCompare(b)) };
}

async function ensureEmptyStage(grootDir) {
  const staging = path.join(grootDir, 'staging');
  const entries = await regularDirectory(staging).then(() => fs.readdir(staging)).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  });
  if (entries.length) throw new Error('Finish or clear your staged changes before changing branches or merging.');
}

async function noActiveMerge(grootDir) {
  if (await readPending(grootDir)) throw new Error('Finish or abort the active merge before starting another branch operation.');
}

async function createBranch(name) {
  requireBranch(name);
  return locked(async ({ grootDir }) => {
    await noActiveMerge(grootDir);
    const head = await readHead(grootDir);
    const { active, tips } = await readBranches(grootDir, head);
    if (tips.has(name)) throw new Error('That Groot branch already exists.');
    if (tips.size >= maxBranches) throw new Error('This workspace reached the local branch limit.');
    tips.set(name, head);
    await atomicWrite(path.join(grootDir, BRANCHES), JSON.stringify(branchDocument(active, tips)));
    return { name, head };
  });
}

async function listBranches() {
  return locked(async ({ grootDir }) => {
    const { active, tips } = await readBranches(grootDir, await readHead(grootDir));
    return { active, branches: branchDocument(active, tips).branches.map(([name, head]) => ({ name, head })) };
  });
}

async function switchBranch(name, { approved } = {}) {
  requireBranch(name);
  requireApproval(approved);
  return locked(async (repo) => {
    const { grootDir } = repo;
    await noActiveMerge(grootDir);
    await ensureEmptyStage(grootDir);
    const previousHead = await readHead(grootDir);
    const { active, tips } = await readBranches(grootDir, previousHead);
    if (!tips.has(name)) throw new Error('That Groot branch does not exist.');
    const nextHead = tips.get(name);
    const branches = branchDocument(name, tips);
    if (previousHead === nextHead) {
      if (name !== active) await atomicWrite(path.join(grootDir, BRANCHES), JSON.stringify(branches));
      return { branch: name, head: nextHead, changedFiles: 0 };
    }

    const history = makeHistory(grootDir);
    const beforeTree = await history.tree(previousHead);
    const afterTree = await history.tree(nextHead);
    const names = orderedPaths(beforeTree, afterTree);
    const changes = [];
    for (const filename of names) {
      if (beforeTree.get(filename) === afterTree.get(filename)) continue;
      const before = await history.file(beforeTree.get(filename), filename);
      const after = await history.file(afterTree.get(filename), filename);
      if (!sameFile(before, after)) changes.push({ name: filename, before, after });
    }
    await applyJournal(repo, { id: randomUUID(), kind: 'switch', previousHead, nextHead, changes, branches });
    return { branch: name, head: nextHead, changedFiles: changes.length };
  });
}

function orderedPaths(...trees) {
  const names = [...new Set(trees.flatMap((tree) => [...tree.keys()]))].sort();
  assertDistinctPaths(names);
  return names;
}

async function describeTextMerge(history, filename, base, ours, theirs) {
  if ([base, ours, theirs].some((file) => file && file.size > maxTextBytes)) return { kind: 'large' };
  const texts = [];
  for (const file of [base, ours, theirs]) {
    const bytes = file ? await history.bytes(file.id, filename, maxTextBytes) : null;
    texts.push(readMergeText(bytes));
  }
  if (texts.includes(null)) return { kind: 'binary' };
  const merged = mergeText(...texts);
  if (!merged) return { kind: 'large' };
  return { kind: 'text', ...merged };
}

async function makePlan(history, { base, ours, theirs }) {
  const original = await history.tree(base);
  const current = await history.tree(ours);
  const incoming = await history.tree(theirs);
  const names = orderedPaths(original, current, incoming);
  const entries = [];
  const checksum = createHash('sha256');
  let textBytes = 0;
  for (const name of names) {
    const currentId = current.get(name);
    const incomingId = incoming.get(name);
    if (currentId === incomingId || incomingId === original.get(name)) continue;
    const left = await history.file(currentId, name);
    const right = await history.file(incomingId, name);
    if (sameFile(left, right)) continue;
    const ancestor = await history.file(original.get(name), name);
    if (sameFile(right, ancestor)) continue;
    const entry = { name, left, right };
    if (sameFile(left, ancestor)) {
      entry.kind = 'incoming';
    } else {
      Object.assign(entry, await describeTextMerge(history, name, ancestor, left, right));
      if (entry.kind === 'text') {
        textBytes += Buffer.byteLength(JSON.stringify({ parts: entry.parts, regions: entry.regions }));
        if (textBytes > maxPlanTextBytes) throw new Error('The merge exceeds the workspace text planning limit.');
      }
    }
    checksum.update(JSON.stringify({ ancestor, ...entry }));
    entries.push(entry);
  }
  return { entries, fingerprint: checksum.digest('hex') };
}

function getRegions(entry) {
  if (entry.kind === 'text') return entry.regions;
  if (entry.kind === 'incoming') return [];
  return [{ index: 0, startLine: 1 }];
}

function summary(state, plan) {
  const resolvedByKey = new Map(state.resolutions.map((value) => [JSON.stringify([value.path, value.index]), value]));
  const conflicts = [];
  for (const entry of plan.entries) {
    const regions = getRegions(entry).map((region) => ({
      ...region,
      resolved: resolvedByKey.has(JSON.stringify([entry.name, region.index])),
    }));
    if (regions.length) conflicts.push({ path: entry.name, kind: entry.kind, regions });
  }
  const { id, base, ours, theirs, branch, sourceBranch } = state;
  const status = conflicts.some((conflict) => conflict.regions.some((region) => !region.resolved))
    ? 'conflicts' : 'ready';
  return { id, base, ours, theirs, branch, sourceBranch, status, conflicts };
}

async function readPending(grootDir) {
  const pending = await readBoundedJson(grootDir, PENDING, maxStateBytes);
  if (!pending) return null;
  if (pending.version !== 1 || !validId(pending.id) || !validId(pending.theirs) ||
      [pending.base, pending.ours].some((id) => id !== null && !validId(id)) ||
      !validBranch(pending.branch) || !validBranch(pending.sourceBranch) ||
      pending.branch === pending.sourceBranch ||
      typeof pending.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(pending.fingerprint) || !Array.isArray(pending.resolutions)) {
    throw new Error('The pending merge state is invalid.');
  }
  return pending;
}

async function writePending(grootDir, state) {
  const contents = JSON.stringify(state);
  if (Buffer.byteLength(contents) > maxStateBytes) throw new Error('The pending merge state is too large.');
  await atomicWrite(path.join(grootDir, PENDING), contents);
}

function validateResolution(kind, resolution) {
  if (resolution && ['ours', 'theirs'].includes(resolution.take) && !Object.hasOwn(resolution, 'text')) {
    return { take: resolution.take };
  }
  if (kind === 'text' && typeof resolution?.text === 'string' &&
      !Object.hasOwn(resolution, 'take') && Buffer.byteLength(resolution.text) <= maxResolutionBytes &&
      !resolution.text.includes('\0')) {
    return { text: resolution.text };
  }
  throw new Error('Use an approved text replacement or choose the current or incoming side.');
}

async function loadPlan(grootDir, id) {
  const [head, state] = await Promise.all([readHead(grootDir), readPending(grootDir)]);
  if (!state) return null;
  if (id !== undefined && id !== state.id) throw new Error('The selected merge changed. Inspect its state again.');
  const { active, tips } = await readBranches(grootDir, head);
  if (head !== state.ours || active !== state.branch || tips.get(state.sourceBranch) !== state.theirs) {
    throw new Error('A merge branch changed after the preview. Abort and start a new merge.');
  }
  const history = makeHistory(grootDir);
  const plan = await makePlan(history, state);
  if (state.fingerprint !== plan.fingerprint) throw new Error('Merge snapshots changed after the preview.');
  const available = new Map(plan.entries.map((entry) => [entry.name, entry]));
  const known = new Set();
  for (const value of state.resolutions) {
    const entry = value && available.get(value.path);
    const key = entry && JSON.stringify([value.path, value.index]);
    if (!entry || !getRegions(entry).some(({ index }) => index === value.index) || known.has(key)) {
      throw new Error('A recorded resolution does not refer to a known merge region.');
    }
    validateResolution(entry.kind, value.resolution);
    known.add(key);
  }
  return { state, plan, history };
}

async function startMerge(name) {
  requireBranch(name);
  return locked(async ({ grootDir }) => {
    await noActiveMerge(grootDir);
    await ensureEmptyStage(grootDir);
    const ours = await readHead(grootDir);
    const { active, tips } = await readBranches(grootDir, ours);
    if (!tips.has(name)) throw new Error('That Groot branch does not exist.');
    if (name === active) throw new Error('Switch to the branch you want to merge into first.');
    const theirs = tips.get(name);
    if (!theirs || ours === theirs) return { status: 'up-to-date', ours, theirs, conflicts: [] };

    const history = makeHistory(grootDir);
    const base = await history.mergeBase(ours, theirs);
    if (base === theirs) return { status: 'up-to-date', ours, theirs, base, conflicts: [] };
    const state = {
      version: 1, id: randomUUID(), base, ours, theirs, branch: active, sourceBranch: name, resolutions: [],
    };
    const plan = await makePlan(history, state);
    state.fingerprint = plan.fingerprint;
    await writePending(grootDir, state);
    return summary(state, plan);
  });
}

async function readMergeState() {
  return locked(async ({ grootDir }) => {
    const result = await loadPlan(grootDir);
    return result ? summary(result.state, result.plan) : null;
  });
}

async function applyMergeResolution(id, filename, index, resolution, { approved } = {}) {
  requireApproval(approved);
  return locked(async ({ grootDir }) => {
    const active = await loadPlan(grootDir, id);
    if (!active) throw new Error('There is no active merge.');
    const { state, plan } = active;
    const entry = plan.entries.find(({ name }) => name === filename);
    if (!entry || !getRegions(entry).some((item) => item.index === index)) {
      throw new Error('That path and region do not identify an active conflict.');
    }
    const checked = validateResolution(entry.kind, resolution);
    state.resolutions = state.resolutions.filter((row) => row.path !== filename || row.index !== index);
    state.resolutions.push({ path: filename, index, resolution: checked });
    await writePending(grootDir, state);
    return summary(state, plan);
  });
}

function chooseFile(entry, resolutions) {
  if (entry.kind === 'incoming') return { file: entry.right };
  if (entry.kind !== 'text') return { file: resolutions.get(0).take === 'ours' ? entry.left : entry.right };
  const output = entry.parts.map((part) => {
    if (typeof part === 'string') return part;
    const choice = resolutions.get(part);
    return Object.hasOwn(choice, 'text') ? choice.text : entry.regions[part][choice.take];
  }).join('');
  const bytes = Buffer.from(output);
  if (bytes.length > 1024 * 1024) throw new Error('A proposed merged file exceeds the 1 MiB materialization limit.');
  return { bytes };
}

async function writeMergedSnapshot(repo, plan, state, metadata, temporary, validateFile) {
  const byPath = new Map();
  for (const { path: filename, index, resolution } of state.resolutions) {
    if (!byPath.has(filename)) byPath.set(filename, new Map());
    byPath.get(filename).set(index, resolution);
  }
  const changes = [];
  for (const entry of plan.entries) {
    const { bytes, file } = chooseFile(entry, byPath.get(entry.name));
    if (!bytes && sameFile(entry.left, file)) continue;
    const target = path.join(temporary, entry.name);
    await fs.mkdir(path.dirname(target), { recursive: true });
    if (bytes) {
      await fs.writeFile(target, bytes, { flag: 'wx', mode: entry.left?.mode ?? entry.right?.mode ?? 0o644 });
    } else if (file) {
      const origin = path.join(repo.grootDir, 'commits', file.id, entry.name);
      if (!sameFile(await digestFile(origin), file)) throw new Error('A required snapshot changed before merging.');
      await fs.copyFile(origin, target);
      await fs.chmod(target, file.mode);
    } else {
      throw new Error('Groot does not support recording file deletions in merge commits.');
    }
    const result = await digestFile(target);
    if (sameFile(result, entry.left)) {
      await fs.unlink(target);
      continue;
    }
    if (validateFile && result.size <= 1024 * 1024) {
      const contents = bytes ?? await fs.readFile(target);
      if (readMergeText(contents) !== null) await validateFile(entry.name, contents);
    }
    changes.push({ name: entry.name, before: entry.left, after: { id: metadata.commitID, ...result } });
  }
  metadata.files = changes.map(({ name }) => name);
  await writeJson(path.join(temporary, 'commit.json'), metadata);
  return changes;
}

async function finishMerge(id, { approved, message, validateFile } = {}) {
  requireApproval(approved);
  return locked(async (repo) => {
    const { grootDir } = repo;
    const result = await loadPlan(grootDir, id);
    if (!result) throw new Error('There is no active merge.');
    const { state, plan } = result;
    if (summary(state, plan).status !== 'ready') throw new Error('Resolve each remaining conflict before finishing the merge.');
    await ensureEmptyStage(grootDir);
    const title = message === undefined ? 'Merge branch ' + state.sourceBranch : message;
    if (typeof title !== 'string' || !title.trim() || title.length > 500 || /[\x00-\x1f\x7f]/.test(title)) {
      throw new Error('Enter a single-line merge commit message of at most 500 characters.');
    }
    const metadata = createCommitMetadata(title, [], { parent: state.ours });
    metadata.mergeParent = state.theirs;
    metadata.branchTransaction = state.id;
    const temporary = await fs.mkdtemp(path.join(grootDir, 'merge-snapshot-'));
    try {
      const changes = await writeMergedSnapshot(repo, plan, state, metadata, temporary, validateFile);
      const journal = {
        id: state.id, kind: 'merge', previousHead: state.ours, nextHead: metadata.commitID,
        changes, logEntry: { ...toLogEntry(metadata), mergeParent: state.theirs },
      };
      await applyJournal(repo, journal, () =>
        fs.rename(temporary, path.join(grootDir, 'commits', metadata.commitID)));
      return metadata;
    } finally {
      await fs.rm(temporary, { recursive: true, force: true });
    }
  });
}

async function abortMerge(id, { approved } = {}) {
  requireApproval(approved);
  return locked(async ({ grootDir }) => {
    const state = await readPending(grootDir);
    if (!state || (id !== undefined && state.id !== id)) throw new Error('The selected merge is no longer active.');
    await fs.unlink(path.join(grootDir, PENDING));
    return { aborted: true };
  });
}

module.exports = {
  createBranch, listBranches, switchBranch, startMerge, readMergeState, applyMergeResolution,
  finishMerge, abortMerge, recoverBranchTransaction,
};
