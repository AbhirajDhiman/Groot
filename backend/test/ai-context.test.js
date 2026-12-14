const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { captureStagedState } = require('../utils/stagedState');
const { getStagedContext, getCommitContext } = require('../ai/core/context');

const initial = '90ac6001-15a6-4a9d-92fd-7cbdc4720a60';
const latest = '0b18d441-3e9d-4516-a71c-f8d6b807714b';

async function fixture(t, dirName = '.groot') {
  const rootDir = await fs.mkdtemp(path.join(tmpdir(), 'groot-ai-context-'));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  const grootDir = path.join(rootDir, dirName);
  const staging = path.join(grootDir, 'staging');
  const commits = path.join(grootDir, 'commits');
  await fs.mkdir(staging, { recursive: true });
  await fs.mkdir(commits);
  return { rootDir, grootDir, staging, commits };
}

async function snapshot(repo, id, files, { parent = null, legacy = false } = {}) {
  const directory = path.join(repo.commits, id);
  await fs.mkdir(directory);
  for (const [name, content] of Object.entries(files)) {
    const filename = path.join(directory, name);
    await fs.mkdir(path.dirname(filename), { recursive: true });
    await fs.writeFile(filename, content);
  }
  const metadata = { commitID: id, message: 'Record changes', date: '2025-01-01T00:00:00.000Z' };
  if (!legacy) Object.assign(metadata, { parent, files: Object.keys(files) });
  await fs.writeFile(path.join(directory, 'commit.json'), JSON.stringify(metadata));
  await fs.writeFile(path.join(repo.grootDir, 'HEAD'), id);
}

test('staged context walks sparse ancestors and uses the staged snapshot', async (t) => {
  const repo = await fixture(t);
  await snapshot(repo, initial, { 'older.js': 'original\n', 'same.js': 'unchanged' });
  await snapshot(repo, latest, { 'more.js': 'newer' }, { parent: initial });
  await fs.writeFile(path.join(repo.staging, 'older.js'), 'updated\ncontent\n');
  await fs.writeFile(path.join(repo.staging, 'same.js'), 'unchanged');
  await fs.writeFile(path.join(repo.staging, 'empty.txt'), '');
  await fs.writeFile(path.join(repo.rootDir, 'older.js'), 'unstaged edits');

  const context = await getStagedContext(repo);

  assert.deepEqual(context.files, [
    { path: 'empty.txt', kind: 'added', before: undefined, after: '', lineCount: 0, startLine: 1, endLine: 0 },
    { path: 'older.js', kind: 'modified', before: 'original\n', after: 'updated\ncontent\n', lineCount: 2, startLine: 1, endLine: 2 },
  ]);
  assert.equal(context.unchanged, 1);
  assert.equal(context.omitted, 0);
  assert.equal(context.state.head, latest);
  assert.deepEqual(context.state, await captureStagedState(repo.grootDir));
  await fs.writeFile(path.join(repo.staging, 'older.js'), 'changed staged bytes');
  assert.notEqual(context.state.fingerprint, (await captureStagedState(repo.grootDir)).fingerprint);
});

test('private, binary, and oversized files are absent from provider context', async (t) => {
  const repo = await fixture(t);
  await fs.writeFile(path.join(repo.rootDir, '.grootaiignore'), 'kept-local.txt\n');
  await fs.writeFile(path.join(repo.staging, '.env'), 'EXAMPLE=excluded');
  await fs.writeFile(path.join(repo.staging, 'kept-local.txt'), 'private');
  await fs.writeFile(path.join(repo.staging, 'photo.jpg'), Buffer.from([0, 255, 127]));
  await fs.writeFile(path.join(repo.staging, 'large.txt'), 'a'.repeat(100000));
  await fs.writeFile(path.join(repo.staging, 'hello.txt'), 'visible');
  await fs.symlink(path.join(repo.rootDir, '.grootaiignore'), path.join(repo.staging, 'linked.txt'));

  const { files, state, omitted } = await getStagedContext(repo);
  assert.deepEqual(files.map((file) => file.path), ['hello.txt']);
  assert.equal(omitted, 4);
  assert.deepEqual(state.files, ['.env', 'hello.txt', 'kept-local.txt', 'large.txt', 'photo.jpg']);
});

test('historical context resolves a prefix including legacy snapshots', async (t) => {
  const repo = await fixture(t, '.Groot');
  await snapshot(repo, initial, { 'docs/notes.txt': 'first\n' }, { legacy: true });
  await snapshot(repo, latest, { 'docs/notes.txt': 'second\n' }, { parent: initial });

  const current = await getCommitContext(repo, latest.slice(0, 7));
  assert.equal(current.commit.commitID, latest);
  assert.equal(current.commit.parent, initial);
  assert.deepEqual(current.files, [
    { path: 'docs/notes.txt', kind: 'modified', before: 'first\n', after: 'second\n', lineCount: 1, startLine: 1, endLine: 1 },
  ]);
  const first = await getCommitContext(repo, initial);
  assert.equal(first.commit.parent, null);
  assert.equal(first.files[0].kind, 'added');
  await assert.rejects(getCommitContext(repo, '../HEAD'), /valid Groot commit ID/);
  await fs.rm(path.join(repo.commits, initial), { recursive: true });
  await assert.rejects(getCommitContext(repo, latest), /snapshot may be missing or invalid/);
});

test('malformed metadata and symbolic links cannot provide a file', async (t) => {
  const repo = await fixture(t);
  await snapshot(repo, initial, { 'visible.txt': 'visible' });
  const stagedName = path.join(repo.staging, 'visible.txt');
  await fs.writeFile(stagedName, 'safe input');
  const snapshotFile = path.join(repo.commits, initial, 'visible.txt');
  await fs.unlink(snapshotFile);
  await fs.symlink(stagedName, snapshotFile);
  await assert.rejects(getCommitContext(repo, initial), /Refusing to read/);
  await fs.writeFile(path.join(repo.grootDir, 'HEAD'), '../something');
  await assert.rejects(getStagedContext(repo), /valid commit ID/);
});

test('a small edit in a larger file exports only the changed span and nearby lines', async (t) => {
  const repo = await fixture(t);
  const lines = Array.from({ length: 2200 }, (_, index) => `const sample${index} = ${index};\n`);
  await snapshot(repo, initial, { 'large.js': lines.join('') });
  lines[999] = 'const updated = true;\n';
  await fs.writeFile(path.join(repo.staging, 'large.js'), lines.join(''));

  const { files, omitted } = await getStagedContext(repo, { maxContextBytes: 1800 });
  assert.equal(omitted, 0);
  assert.equal(files[0].startLine, 995);
  assert.equal(files[0].endLine, 1005);
  assert.equal(files[0].lineCount, 2200);
  assert.match(files[0].after, /const updated = true/);
  assert.doesNotMatch(files[0].after, /sample0\b|sample2100\b/);
});
