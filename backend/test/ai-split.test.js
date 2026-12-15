const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { test } = require('node:test');
const { repoStatus } = require('../controllers/status');
const { pullRepo } = require('../controllers/pull');
const { initRepo } = require('../controllers/init');
const { addFile } = require('../controllers/add');
const { commitChanges } = require('../controllers/commit');
const { getStagedContext } = require('../ai/core/context');
const { runSplit } = require('../ai/advancedCli');
const { executeSplit, planSplit } = require('../ai/services/commitSplitter');
const { withRepositoryLock } = require('../utils/repoUtils');

const proposal = {
  groups: [
    { message: 'feat: add the sample utility', reason: 'Keep utility changes together.', files: ['src/util.js'], dependsOn: [] },
    { message: 'docs: document the sample utility', reason: 'Explain usage after implementation.', files: ['docs.md'], dependsOn: [1] },
  ],
};

async function withWorkspace(t, operation) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'groot-ai-split-'));
  const previous = process.cwd();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  try {
    process.chdir(root);
    const { repoPath } = await initRepo(root);
    await fs.mkdir('src');
    await fs.writeFile('src/util.js', 'export const getValue = () => 42;\n');
    await fs.writeFile('docs.md', '# Use the sample utility\n');
    await addFile(['src/util.js', 'docs.md']);
    return await operation({ rootDir: root, grootDir: repoPath });
  } finally {
    process.chdir(previous);
  }
}

function model(result = proposal) {
  return { async generate(request) {
    assert.equal(request.consent, true);
    assert.deepEqual(request.context.files.map((entry) => entry.path), ['docs.md', 'src/util.js']);
    return structuredClone(result);
  } };
}

test('split produces an ordered plan for every eligible staged file', async (t) => {
  await withWorkspace(t, async (repo) => {
    const staged = await getStagedContext(repo);
    assert.deepEqual(await planSplit(model(), staged, { consent: true }), proposal);
    assert.deepEqual((await getStagedContext(repo)).state, staged.state);
    assert.equal(await fs.readFile('.groot/HEAD', 'utf8'), '');
  });
});

test('split CLI can preview, decline cloud sharing, or cancel without changing staging', async (t) => {
  await withWorkspace(t, async (repo) => {
    const staged = await getStagedContext(repo);
    let calls = 0;
    const messages = [];
    const output = { write: (text) => messages.push(text) };
    const common = {
      repo, output, input: { isTTY: true },
      config: { provider: 'gemini', external: true, maxContextBytes: 32000, status: { ready: true } },
      makeClient: () => { calls += 1; return model(); },
    };
    assert.equal(await runSplit({ ...common, argv: {}, question: async () => 'n' }), 0);
    assert.equal(calls, 0);
    assert.match(messages.join(''), /Cancelled/);

    messages.length = 0;
    assert.equal(await runSplit({
      ...common,
      argv: { allowExternal: true, dryRun: true },
      question: async () => assert.fail('Dry run must not request write approval.'),
    }), 0);
    assert.match(messages.join(''), /Proposed commit sequence/);

    messages.length = 0;
    assert.equal(await runSplit({
      ...common,
      argv: { allowExternal: true },
      question: async (prompt) => { assert.match(prompt, /Create 2 local commits/); return ''; },
    }), 0);
    assert.match(messages.join(''), /Cancelled/);
    assert.equal(calls, 2);
    assert.deepEqual((await getStagedContext(repo)).state, staged.state);
    assert.deepEqual(await fs.readdir('.groot/commits'), []);
  });
});

test('split rejects duplicate, missing, fabricated and out-of-order model entries', async (t) => {
  await withWorkspace(t, async (repo) => {
    const staged = await getStagedContext(repo);
    const cases = [
      [(plan) => { plan.groups[1].files = ['src/util.js']; }, /unexpected or repeated/],
      [(plan) => { plan.groups.pop(); }, /omit/],
      [(plan) => { plan.groups[1].files = ['../docs.md']; }, /unexpected or repeated/],
      [(plan) => { plan.groups[0].dependsOn = [2]; }, /earlier groups/],
      [(plan) => { plan.groups[1].dependsOn = [1, 1]; }, /once each/],
      [(plan) => { plan.groups[1].message = 'perform a shell command'; }, /conventional commit/],
      [(plan) => { plan.groups[1].script = 'unexpected field'; }, /required format/],
    ];
    for (const [mutate, failure] of cases) {
      const plan = structuredClone(proposal);
      mutate(plan);
      await assert.rejects(planSplit(model(plan), staged, { consent: true }), failure);
    }
    assert.deepEqual((await getStagedContext(repo)).state, staged.state);
    assert.deepEqual(await fs.readdir('.groot/commits'), []);
  });
});

test('split refuses partial context and never transmits ignored staged files', async (t) => {
  await withWorkspace(t, async (repo) => {
    await fs.writeFile('.grootaiignore', 'docs.md\n');
    const staged = await getStagedContext(repo);
    assert.equal(staged.omitted, 1);
    let calls = 0;
    const provider = { async generate() { calls += 1; } };
    await assert.rejects(planSplit(provider, staged, { consent: true }), /eligible change/);
    assert.equal(calls, 0);
    assert.deepEqual(await fs.readdir('.groot/staging'), ['docs.md', 'src']);
  });
});

test('approved split commits use the existing history format and keep unstaged changes', async (t) => {
  await withWorkspace(t, async (repo) => {
    const staged = await getStagedContext(repo);
    await fs.writeFile('src/util.js', 'unstaged local edits');
    await fs.writeFile('scratch.txt', 'untracked file');
    const { commits } = await executeSplit(proposal, staged.state);
    assert.equal(commits.length, 2);
    assert.equal(commits[0].parent, null);
    assert.equal(commits[1].parent, commits[0].commitID);
    assert.equal(await fs.readFile('.groot/HEAD', 'utf8'), commits[1].commitID);
    const log = JSON.parse(await fs.readFile('.groot/log.json', 'utf8'));
    assert.deepEqual(log.map(({ commitID }) => commitID), [commits[1].commitID, commits[0].commitID]);
    assert.equal(await fs.readFile(`.groot/commits/${commits[0].commitID}/src/util.js`, 'utf8'), 'export const getValue = () => 42;\n');
    assert.equal(await fs.readFile(`.groot/commits/${commits[1].commitID}/docs.md`, 'utf8'), '# Use the sample utility\n');
    assert.equal(await fs.readFile('src/util.js', 'utf8'), 'unstaged local edits');
    assert.equal(await fs.readFile('scratch.txt', 'utf8'), 'untracked file');
    assert.deepEqual(await fs.readdir('.groot/staging'), []);
    const status = await repoStatus();
    assert.equal(status.success, true);
    assert.deepEqual(status.unstaged, [{ file: 'src/util.js', type: 'modified' }]);
    assert.deepEqual(status.untracked, ['scratch.txt']);
    await addFile('src/util.js');
    const regular = await commitChanges('fix: refine sample utility');
    assert.equal(regular.success, true);
    const metadata = JSON.parse(await fs.readFile(`.groot/commits/${regular.commitID}/commit.json`, 'utf8'));
    assert.equal(metadata.parent, commits[1].commitID);
  });
});

test('split rejects changed staging, a concurrent writer and pending merge state', async (t) => {
  await withWorkspace(t, async (repo) => {
    const staged = await getStagedContext(repo);
    await withRepositoryLock(repo.grootDir, () =>
      assert.rejects(executeSplit(proposal, staged.state), /already being updated/));
    await fs.writeFile('.groot/merge-state.json', '{}');
    await assert.rejects(executeSplit(proposal, staged.state), /active merge/);
    const blocked = [
      await addFile('docs.md'),
      await commitChanges('docs: make an unrelated change'),
      await pullRepo({ remote: 'must-not-contact' }),
    ];
    for (const result of blocked) {
      assert.equal(result.success, false);
      assert.match(result.error, /active merge/);
    }
    assert.deepEqual((await getStagedContext(repo)).state, staged.state);
    await fs.unlink('.groot/merge-state.json');
    await fs.writeFile('docs.md', '# Other version\n');
    await addFile('docs.md');
    await assert.rejects(executeSplit(proposal, staged.state), /Staging or HEAD changed/);
    assert.equal(await fs.readFile('.groot/staging/docs.md', 'utf8'), '# Other version\n');
    assert.deepEqual(await fs.readdir('.groot/commits'), []);
  });
});

test('split rolls back pre-HEAD failure and preserves logically committed changes after HEAD', async (t) => {
  await withWorkspace(t, async (repo) => {
    const staged = await getStagedContext(repo);
    const originalLog = await fs.readFile('.groot/log.json', 'utf8');
    for (const point of ['snapshot', 'stage', 'log']) {
      await assert.rejects(executeSplit(proposal, staged.state, {
        checkpoint(name) { if (name === point) throw new Error('simulated transaction failure'); },
      }), /rolled back/);
      assert.deepEqual((await getStagedContext(repo)).state, staged.state);
      assert.deepEqual(await fs.readdir('.groot/commits'), []);
      assert.equal(await fs.readFile('.groot/log.json', 'utf8'), originalLog);
    }
    const result = await executeSplit(proposal, staged.state, {
      checkpoint(name) { if (name === 'head') throw new Error('simulated post-commit failure'); },
    });
    assert.equal(result.recovered, true);
    assert.equal(await fs.readFile('.groot/HEAD', 'utf8'), result.commits[1].commitID);
    await assert.rejects(fs.lstat('.groot/split-transaction'), { code: 'ENOENT' });
  });
});

test('an actual killed process recovers its interrupted split on the next lock acquisition', { timeout: 10000 }, async (t) => {
  await withWorkspace(t, async (repo) => {
    const staged = await getStagedContext(repo);
    const worker = String.raw`
      process.on('message', () => {});
      const { executeSplit } = require(process.argv[1]);
      executeSplit(JSON.parse(process.argv[2]), JSON.parse(process.argv[3]), {
        async checkpoint(name) {
          if (name !== 'log') return;
          process.send('interrupted');
          await new Promise(() => {});
        },
      }).catch((error) => { console.error(error.message); process.exit(1); });
    `;
    const child = spawn(process.execPath, [
      '-e', worker, require.resolve('../ai/services/commitSplitter'), JSON.stringify(proposal), JSON.stringify(staged.state),
    ], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
    const exited = once(child, 'exit');
    const result = await Promise.race([
      once(child, 'message').then(([message]) => message),
      exited.then(([code]) => `exited ${code}`),
    ]);
    assert.equal(result, 'interrupted');
    assert.equal(child.kill('SIGKILL'), true);
    await exited;

    assert.deepEqual((await getStagedContext(repo)).state, staged.state);
    assert.deepEqual(await fs.readdir('.groot/commits'), []);
    assert.deepEqual(JSON.parse(await fs.readFile('.groot/log.json', 'utf8')), []);
    await assert.rejects(fs.lstat('.groot/split-transaction'), { code: 'ENOENT' });
  });
});
