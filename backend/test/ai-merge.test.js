const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { initRepo } = require('../controllers/init');
const { addFile } = require('../controllers/add');
const { commitChanges } = require('../controllers/commit');
const { mergeText } = require('../utils/mergeText');
const { readHead } = require('../utils/mergeTransaction');
const {
  createBranch, listBranches, switchBranch, startMerge, readMergeState,
  applyMergeResolution, finishMerge, abortMerge,
} = require('../controllers/merge');

async function withWorkspace(fn) {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'groot-branches-test-'));
  const oldDirectory = process.cwd();
  process.chdir(workspace);
  try {
    assert.equal((await initRepo()).success, true);
    await fn(path.join(process.cwd(), '.groot'));
  } finally {
    process.chdir(oldDirectory);
    await fs.rm(workspace, { recursive: true, force: true });
  }
}

async function commit(files, message) {
  const names = Object.keys(files);
  for (const [filename, contents] of Object.entries(files)) {
    await fs.mkdir(path.dirname(filename), { recursive: true });
    await fs.writeFile(filename, contents);
  }
  const staged = await addFile(names);
  assert.equal(staged.success, true);
  const revision = await commitChanges(message);
  assert.equal(revision.success, true);
  return revision.commitID;
}

const approved = { approved: true };
const read = (filename) => fs.readFile(filename, 'utf8');

test('three-way line merge accepts adjacent edits and preserves unresolved ranges', () => {
  assert.equal(mergeText('a\nb\n', 'A\nb\n', 'a\nB\n').parts.join(''), 'A\nB\n');
  const plan = mergeText('one\ntwo\nthree\nfour\nfive\n', 'ONE\ntwo\nTHREE\nfour\nfive\n',
    'one\ntwo\nOTHER\nfour\nFIVE\n');
  assert.deepEqual(plan.regions, [{
    index: 0, startLine: 3, base: 'three\n', ours: 'THREE\n', theirs: 'OTHER\n',
    before: 'one\ntwo\n', after: 'four\nfive\n',
  }]);
  assert.equal(plan.parts.map((part) => part === 0 ? 'MERGED\n' : part).join(''), 'ONE\ntwo\nMERGED\nfour\nFIVE\n');
});

test('clean branch merge preserves untouched files and records both parents', () => withWorkspace(async (grootDir) => {
  const base = await commit({ 'note.txt': 'top\nbottom\n', 'untouched.txt': 'keep\n' }, 'base');
  await createBranch('topic');
  const ours = await commit({ 'note.txt': 'main\nbottom\n' }, 'main edit');
  await assert.rejects(switchBranch('topic'), /approval/);
  await switchBranch('topic', approved);
  assert.equal(await read('note.txt'), 'top\nbottom\n');
  const theirs = await commit({ 'note.txt': 'top\ntopic\n', 'extra.txt': 'new\n' }, 'topic edit');
  await switchBranch('main', approved);
  assert.equal(await read('note.txt'), 'main\nbottom\n');
  await assert.rejects(read('extra.txt'), { code: 'ENOENT' });

  const pending = await startMerge('topic');
  assert.equal(pending.status, 'ready');
  assert.equal(pending.base, base);
  assert.equal(await readHead(grootDir), ours);
  assert.equal(await read('note.txt'), 'main\nbottom\n');
  await assert.rejects(finishMerge(pending.id), /approval/);
  const merged = await finishMerge(pending.id, approved);

  assert.equal(merged.parent, ours);
  assert.equal(merged.mergeParent, theirs);
  assert.equal(await read('note.txt'), 'main\ntopic\n');
  assert.equal(await read('extra.txt'), 'new\n');
  assert.equal(await read('untouched.txt'), 'keep\n');
  assert.deepEqual(merged.files, ['extra.txt', 'note.txt']);
  assert.equal(await readHead(grootDir), merged.commitID);
  assert.equal(await readMergeState(), null);
  assert.equal((await startMerge('topic')).status, 'up-to-date');
  assert.deepEqual(await listBranches(), { active: 'main', branches: [
    { name: 'main', head: merged.commitID },
    { name: 'topic', head: theirs },
  ] });
}));

test('conflict resolution is recorded separately and respects previews, dirty files and validation', () =>
  withWorkspace(async (grootDir) => {
    await commit({ 'source.js': 'const value = 0;\n' }, 'base');
    await createBranch('topic');
    const ours = await commit({ 'source.js': 'const value = 1;\n' }, 'main edit');
    await switchBranch('topic', approved);
    await commit({ 'source.js': 'const value = 2;\n' }, 'topic edit');
    await switchBranch('main', approved);
    const pending = await startMerge('topic');
    assert.equal(pending.status, 'conflicts');
    const conflict = pending.conflicts[0];
    assert.equal(conflict.path, 'source.js');
    assert.equal(conflict.kind, 'text');
    assert.equal(conflict.regions[0].resolved, false);
    await assert.rejects(finishMerge(pending.id, approved), /remaining conflict/);
    await assert.rejects(applyMergeResolution(pending.id, conflict.path, 0, { take: 'ours' }), /approval/);
    await assert.rejects(applyMergeResolution(pending.id, '../other', 0, { take: 'ours' }, approved), /path and region/);

    const updated = await applyMergeResolution(pending.id, conflict.path, 0, { text: 'const value = 3;\n' }, approved);
    assert.equal(updated.status, 'ready');
    assert.equal(await read('source.js'), 'const value = 1;\n');
    await assert.rejects(finishMerge(pending.id, {
      ...approved, validateFile() { throw new Error('validation fixture'); },
    }), /validation fixture/);
    assert.equal(await readHead(grootDir), ours);
    await fs.writeFile('source.js', 'local dirty edit\n');
    await assert.rejects(finishMerge(pending.id, approved), /would be overwritten/);
    assert.equal(await read('source.js'), 'local dirty edit\n');
    await fs.writeFile('source.js', 'const value = 1;\n');
    await finishMerge(pending.id, { ...approved, validateFile(filename, bytes) {
      assert.equal(filename, 'source.js');
      assert.equal(bytes.toString(), 'const value = 3;\n');
    } });
    assert.equal(await read('source.js'), 'const value = 3;\n');
  }));

test('a branch switch preserves staged, untracked and linked files', () => withWorkspace(async () => {
  await commit({ 'untouched.txt': 'keep\n' }, 'base');
  await createBranch('topic');
  await switchBranch('topic', approved);
  await commit({ 'local.txt': 'topic data\n' }, 'topic edit');
  await switchBranch('main', approved);

  await fs.writeFile('local.txt', 'untracked bytes\n');
  await assert.rejects(switchBranch('topic', approved), /would be overwritten/);
  assert.equal(await read('local.txt'), 'untracked bytes\n');
  await fs.unlink('local.txt');
  await fs.symlink('untouched.txt', 'local.txt');
  await assert.rejects(switchBranch('topic', approved), /linked/);
  assert.equal(await read('untouched.txt'), 'keep\n');
  await fs.unlink('local.txt');

  await fs.writeFile('staged.txt', 'local staging\n');
  const staged = await addFile(['staged.txt']);
  assert.equal(staged.success, true);
  await assert.rejects(switchBranch('topic', approved), /staged changes/);
  assert.equal(await read('.groot/staging/staged.txt'), 'local staging\n');
}));

test('binary conflicts only accept an explicit side and abort preserves worktree', () => withWorkspace(async () => {
  const binary = (value) => Buffer.from([0, value, 255]);
  await commit({ 'logo.bin': binary(1) }, 'base');
  await createBranch('topic');
  await commit({ 'logo.bin': binary(2) }, 'main edit');
  await switchBranch('topic', approved);
  await commit({ 'logo.bin': binary(3) }, 'topic edit');
  await switchBranch('main', approved);
  let pending = await startMerge('topic');
  assert.equal(pending.conflicts[0].kind, 'binary');
  await assert.rejects(applyMergeResolution(pending.id, 'logo.bin', 0, { text: 'replacement' }, approved),
    /choose the current or incoming side/);
  await abortMerge(pending.id, approved);
  assert.deepEqual(await fs.readFile('logo.bin'), binary(2));

  pending = await startMerge('topic');
  await applyMergeResolution(pending.id, 'logo.bin', 0, { take: 'theirs' }, approved);
  await finishMerge(pending.id, approved);
  assert.deepEqual(await fs.readFile('logo.bin'), binary(3));
}));

test('changed HEAD invalidates even an approved merge without consuming the pending state', () =>
  withWorkspace(async (grootDir) => {
    const base = await commit({ 'note.txt': 'base\n' }, 'base');
    await createBranch('topic');
    await commit({ 'note.txt': 'main\n' }, 'main edit');
    await switchBranch('topic', approved);
    await commit({ 'note.txt': 'topic\n' }, 'topic edit');
    await switchBranch('main', approved);
    const pending = await startMerge('topic');
    await fs.writeFile(path.join(grootDir, 'HEAD'), base);
    await assert.rejects(finishMerge(pending.id, approved), /changed after the preview/);
    assert.equal(await read('note.txt'), 'main\n');
    await abortMerge(pending.id, approved);
    assert.equal(await readMergeState(), null);
  }));

test('recovery removes its temporary hardlink and rolls back an interrupted branch switch', () =>
  withWorkspace(async (grootDir) => {
    const { randomUUID, createHash } = require('node:crypto');
    const { digestFile } = require('../utils/mergeHistory');
    const previousHead = await commit({ 'main.txt': 'main state\n' }, 'base');
    await createBranch('topic');
    await switchBranch('topic', approved);
    const nextHead = await commit({ 'added.txt': 'incoming data\n' }, 'topic edit');
    await switchBranch('main', approved);
    const id = randomUUID();
    const filename = 'added.txt';
    const before = null;
    const source = path.join(grootDir, 'commits', nextHead, filename);
    const after = { id: nextHead, ...await digestFile(source) };
    const suffix = createHash('sha256').update(filename).digest('hex').slice(0, 16);
    const temp = '.groot-write-' + id + '-' + suffix;
    await fs.copyFile(source, temp);
    await fs.link(temp, filename);
    await fs.writeFile(path.join(grootDir, 'branch-transaction.json'), JSON.stringify({
      version: 1, id, kind: 'switch', previousHead, nextHead,
      branches: { active: 'topic', branches: [['main', previousHead], ['topic', nextHead]] },
      changes: [{ name: filename, before, after, beforeMode: null }],
    }));

    assert.equal((await listBranches()).active, 'main');
    assert.equal(await readHead(grootDir), previousHead);
    assert.equal(await read('main.txt'), 'main state\n');
    await assert.rejects(fs.lstat(temp), { code: 'ENOENT' });
    await assert.rejects(fs.lstat(filename), { code: 'ENOENT' });
    await assert.rejects(fs.lstat(path.join(grootDir, 'branch-transaction.json')), { code: 'ENOENT' });
    assert.equal(await read(source), 'incoming data\n');
  }));

test('overlapping trees cannot replace a file with a directory using a branch switch', () =>
  withWorkspace(async () => {
    await createBranch('empty');
    await commit({ 'folder': 'tracked file\n' }, 'file on main');
    await switchBranch('empty', approved);
    await commit({ 'folder/item.txt': 'tracked nested file\n' }, 'directory on topic');
    await assert.rejects(switchBranch('main', approved), /colliding file or directory names/);
    assert.equal(await read('folder/item.txt'), 'tracked nested file\n');
  }));
