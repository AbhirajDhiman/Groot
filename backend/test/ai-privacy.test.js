const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createPathFilter, redactSecrets, readBoundedFile } = require('../ai/core/privacy');
const { getRepositoryContext } = require('../ai/core/repositoryContext');

async function workspace(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'groot-ai-context-'));
  t.after(() => fs.rm(root, { force: true, recursive: true }));
  return fs.realpath(root);
}

test('redacts credential values while preserving source line counts', () => {
  const originals = [
    'synthetic-value-123',
    'mock-repo-password',
    'mock-connection-password',
    'multi-line-key-filler',
    'block-secret-filler',
    'partial-template-filler',
    'encoded-token-placeholder',
  ];
  const source = [
    'const text = "synthetic-value-123";',
    '  password: "mock-repo-password",',
    'mongodb+srv://tester:mock-connection-password@example.test/groot',
    '-----BEGIN PRIVATE KEY-----',
    'multi-line-key-filler',
    '-----END PRIVATE KEY-----',
    'client_secret: |',
    '  block-secret-filler',
    'option: true',
    'Authorization: Bearer encoded-token-placeholder',
    'const apiKey = `partial-template-filler',
  ].join('\n');
  const result = redactSecrets(source, { GEMINI_API_KEY: originals[0] });
  assert.equal(result.split('\n').length, source.split('\n').length);
  assert.ok(result.includes('option: true'));
  for (const secret of originals) assert.ok(!result.includes(secret));
  assert.equal(redactSecrets('\x1b[31msafe\x1b[0m\x1b]8;;https://example.test\x07 label\x1b]8;;\x07'), 'safe label');
  assert.equal(redactSecrets(result), result);
});

test('path exclusions reject secret files and respect rooted and basename patterns', async (t) => {
  const root = await workspace(t);
  await fs.writeFile(path.join(root, '.grootaiignore'), '# ignore test files\n/cache/\n*.tmp\nservices/**/fixtures/\n');
  const skip = await createPathFilter(root);
  for (const relative of [
    '.env', 'project/.env.production', '.groot/log.json', 'backend/node_modules/index.js',
    'private_key.pem', 'deep/credentials.json', 'deep/id_ed25519', 'backend/config/keys.p12',
    'cache/item.js', 'nested/file.tmp', 'services/one/two/fixtures/config.js',
    '../config.js', '/config.js', 'directory\\config.js', 'x\u202E.js',
  ]) assert.ok(skip(relative), relative);
  for (const relative of ['source/server.js', 'deep/cache/item.js', 'client/Font.css']) {
    assert.ok(!skip(relative), relative);
  }
});

test('AI ignore file must be regular, bounded and valid', async (t) => {
  const root = await workspace(t);
  const ignorePath = path.join(root, '.grootaiignore');
  await fs.symlink(path.join(root, 'missing'), ignorePath);
  await assert.rejects(createPathFilter(root), /regular file/);
  await fs.unlink(ignorePath);
  await fs.writeFile(ignorePath, Buffer.from([0xff]));
  await assert.rejects(createPathFilter(root), /UTF-8/);
  await fs.writeFile(ignorePath, Buffer.alloc(17 * 1024, 97));
  await assert.rejects(createPathFilter(root), /16 KiB/);
  await fs.writeFile(ignorePath, '!something\n');
  await assert.rejects(createPathFilter(root), /unsupported pattern/);
});

test('bounded reads reject link paths, hardlinks and unauthorized traversal', async (t) => {
  const root = await workspace(t);
  const outside = await workspace(t);
  await fs.writeFile(path.join(outside, 'real.txt'), 'synthetic credential sample');
  await fs.symlink(path.join(outside, 'real.txt'), path.join(root, 'link.txt'));
  await fs.symlink(outside, path.join(root, 'linked-dir'));
  await fs.link(path.join(outside, 'real.txt'), path.join(root, 'hardlink.txt'));
  assert.equal(await readBoundedFile(root, 'link.txt', 10), null);
  assert.equal(await readBoundedFile(root, 'linked-dir/real.txt', 10), null);
  assert.equal(await readBoundedFile(root, 'hardlink.txt', 10), null);
  assert.equal(await readBoundedFile(root, '../real.txt', 10), null);
  await fs.writeFile(path.join(root, 'public.txt'), 'word '.repeat(30));
  assert.equal((await readBoundedFile(root, 'public.txt', 10)).length, 11);
});

test('suggestion context is bounded and grounded in current sources and real commits', async (t) => {
  const rootDir = await workspace(t);
  const grootDir = path.join(rootDir, '.groot');
  const id = '00000000-0000-4000-8000-000000000123';
  const snapshot = path.join(grootDir, 'commits', id);
  await fs.mkdir(snapshot, { recursive: true });
  await fs.writeFile(path.join(grootDir, 'HEAD'), id);
  await fs.writeFile(path.join(snapshot, 'commit.json'), JSON.stringify({
    commitID: id,
    date: '2025-01-01T00:00:00.000Z',
    message: 'Record docs. token=synthetic-commit-secret',
    parent: null,
    files: ['README.md', '.env'],
  }));
  await fs.writeFile(path.join(rootDir, 'README.md'), 'TODO: finish the parser.\n');
  await fs.writeFile(path.join(rootDir, 'large.js'), 'export const sample = "x";\n'.repeat(10000));
  await fs.writeFile(path.join(rootDir, 'image.txt'), Buffer.from([0, 2, 46, 3]));
  await fs.writeFile(path.join(rootDir, '.env'), 'SYNTHETIC_KEY=mock-env-secret\n');
  await fs.symlink(path.join(rootDir, '.env'), path.join(rootDir, 'linked.txt'));

  const result = await getRepositoryContext({ rootDir, grootDir }, { maxContextBytes: 2048 });
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 2048);
  assert.equal(result.files[0].path, 'README.md');
  assert.ok(result.files[0].text.includes('TODO: finish the parser.'));
  assert.equal(result.files[1].path, 'large.js');
  assert.equal(result.files[1].truncated, true);
  assert.equal(result.history[0].id, id);
  assert.deepEqual(result.history[0].files, ['README.md']);
  assert.doesNotMatch(JSON.stringify(result), /mock-env-secret|synthetic-commit-secret|linked\.txt|image\.txt/);
});
