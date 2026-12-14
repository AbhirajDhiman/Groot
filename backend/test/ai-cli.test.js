const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { test } = require('node:test');
const { Writable } = require('node:stream');
const { runAiCommand } = require('../ai/cli');
const { addFile } = require('../controllers/add');
const { commitChanges } = require('../controllers/commit');
const { initRepo } = require('../controllers/init');

const ollama = { GROOT_AI_PROVIDER: 'ollama', GROOT_AI_MODEL: 'test-model' };
const gemini = { GROOT_AI_PROVIDER: 'gemini', GROOT_AI_MODEL: 'test-model', GEMINI_API_KEY: 'mock-key-for-tests' };
const proposal = { message: 'feat: add sample utility', changes: ['Adds a sample utility function.'] };

async function withWorkspace(operation) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'groot-ai-cli-'));
  const previous = process.cwd();
  try {
    process.chdir(root);
    await initRepo('.');
    return await operation();
  } finally {
    process.chdir(previous);
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function stageSample() {
  await fs.writeFile('sample.js', 'function sample(value) {\n  return value + 1;\n}\n');
  assert.equal((await addFile('sample.js')).success, true);
}

async function command(name, { args, replies, env = ollama, answer = proposal, onPrompt } = {}) {
  let stdout = '';
  let stderr = '';
  const calls = [];
  let promptCount = 0;
  const output = new Writable({ write(chunk, encoding, done) { stdout += chunk; done(); } });
  const error = new Writable({ write(chunk, encoding, done) { stderr += chunk; done(); } });
  const code = await runAiCommand(name, args || {}, {
    env, input: { isTTY: Boolean(replies) }, output, error,
    prompt: async (label) => {
      const index = promptCount++;
      await onPrompt?.(label);
      assert.ok(index < replies.length, `Unexpected prompt ${label}`);
      return replies[index];
    },
    makeClient() {
      return { generate: async (request) => { calls.push(request); return answer; } };
    },
  });
  return { code, stdout, stderr, calls, promptCount };
}

async function head() {
  return (await fs.readFile('.groot/HEAD', 'utf8')).trim();
}

test('CLI is registered and status JSON omits credentials', async () => {
  await withWorkspace(async () => {
    const cli = path.resolve(__dirname, '../index.js');
    const help = execFileSync(process.execPath, [cli, 'ai', '--help'], { encoding: 'utf8' });
    assert.match(help, /ai explain/);
    assert.match(help, /ai suggest/);
    const result = await command('status', { env: gemini, args: { json: true } });
    assert.equal(JSON.parse(result.stdout).ready, true);
    assert.equal(JSON.parse(result.stdout).workspace, true);
    assert.doesNotMatch(result.stdout, /mock-key/);
  });
});

test('empty staging needs neither configuration nor an API call', async () => {
  await withWorkspace(async () => {
    const result = await command('commit', { env: {}, args: { json: true } });
    assert.equal(result.code, 0);
    assert.match(result.stdout, /No staged changes/);
    assert.equal(result.calls.length, 0);
  });
});

test('remote consent and commit approval are separate decisions', async () => {
  await withWorkspace(async () => {
    await stageSample();
    const noTerminal = await command('commit', { env: gemini });
    assert.equal(noTerminal.code, 1);
    assert.equal(noTerminal.calls.length, 0);
    assert.match(noTerminal.stderr, /explicit consent/);
    const denied = await command('commit', { env: gemini, replies: ['n'] });
    assert.equal(denied.calls.length, 0);
    assert.equal(denied.promptCount, 1);
    const preview = await command('commit', { env: gemini, replies: ['y', 'c'] });
    assert.equal(preview.calls[0].consent, true);
    assert.equal(preview.promptCount, 2);
    assert.equal(await head(), '');
    assert.deepEqual(await fs.readdir('.groot/staging'), ['sample.js']);
  });
});

test('regenerate and edit create one approved local commit, with staged bytes only', async () => {
  await withWorkspace(async () => {
    await stageSample();
    await fs.writeFile('sample.js', 'unstaged replacement');
    const result = await command('commit', { replies: ['r', 'e', 'feat: add reviewed sample', 'y'] });
    assert.equal(result.code, 0);
    assert.equal(result.calls.length, 2);
    assert.equal(result.calls[1].context.previous, proposal.message);
    const id = await head();
    const meta = JSON.parse(await fs.readFile(`.groot/commits/${id}/commit.json`, 'utf8'));
    assert.equal(meta.message, 'feat: add reviewed sample');
    assert.match(await fs.readFile(`.groot/commits/${id}/sample.js`, 'utf8'), /return value/);
    assert.equal(await fs.readFile('sample.js', 'utf8'), 'unstaged replacement');
    assert.deepEqual(await fs.readdir('.groot/staging'), []);
  });
});

test('staging changes during AI preview keep the stage and reject commit', async () => {
  await withWorkspace(async () => {
    await stageSample();
    const result = await command('commit', {
      replies: ['a'],
      onPrompt: async () => {
        await fs.writeFile('sample.js', 'const race = true;\n');
        await addFile('sample.js');
      },
    });
    assert.equal(result.code, 1);
    assert.equal(await head(), '');
    assert.equal(await fs.readFile('.groot/staging/sample.js', 'utf8'), 'const race = true;\n');
  });
});

test('dry run and malformed commit responses do not change the repository', async () => {
  await withWorkspace(async () => {
    await stageSample();
    const valid = await command('commit', { args: { dryRun: true }, replies: [] });
    assert.equal(valid.code, 0);
    assert.equal(valid.promptCount, 0);
    const malformed = await command('commit', { answer: { message: 'unstructured', changes: ['reason'] } });
    assert.equal(malformed.code, 1);
    assert.match(malformed.stderr, /invalid conventional/);
    assert.equal(await head(), '');
  });
});

test('review filters fabricated paths and lines and never changes files', async () => {
  await withWorkspace(async () => {
    await stageSample();
    const finding = {
      path: 'sample.js', startLine: 2, endLine: 2, severity: 'medium', category: 'testing',
      problem: 'Missing coverage', explanation: 'The sample has no stated tests.',
      suggestedFix: 'Add a boundary test.', confidence: 0.82,
    };
    const result = await command('review', {
      args: { json: true },
      answer: { findings: [finding, { ...finding, path: 'invented.js' }, { ...finding, endLine: 4 }] },
    });
    assert.equal(result.code, 0);
    const parsed = JSON.parse(result.stdout);
    assert.deepEqual(parsed.findings, [finding]);
    assert.equal(parsed.discardedFindings, 2);
    assert.deepEqual(await fs.readdir('.groot/staging'), ['sample.js']);
    assert.equal(await head(), '');
  });
});

test('explain resolves initial commits and separates recorded and inferred intent', async () => {
  await withWorkspace(async () => {
    await stageSample();
    const saved = await commitChanges('feat: add a sample');
    const result = await command('explain', {
      args: { commitId: saved.commitID.slice(0, 8), json: true },
      answer: { summary: 'Initial utility.', changes: ['Adds sample.js.'], impact: [], inferredIntent: ['May be a demonstration.'] },
    });
    assert.equal(result.code, 0);
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.commit.commitID, saved.commitID);
    assert.equal(parsed.commit.message, 'feat: add a sample');
    assert.equal(parsed.commit.parent, null);
    assert.deepEqual(parsed.inferredIntent, ['May be a demonstration.']);
    const invalid = await command('explain', { args: { commitId: '../escape' } });
    assert.equal(invalid.code, 1);
    assert.equal(invalid.calls.length, 0);
  });
});

test('suggest returns grounded recommendations supported by repository samples', async () => {
  await withWorkspace(async () => {
    await fs.writeFile('README.md', '# Demo\nTODO add install instructions.\n');
    const recommendation = {
      title: 'Document installation', priority: 'medium', category: 'documentation',
      description: 'Add the missing install instructions.',
      evidence: [{ path: 'README.md', line: 2, observation: 'The README contains an installation TODO.' }],
      affectedFiles: ['README.md'], proposedImplementation: 'Describe installation in the README.',
      acceptanceCriteria: ['The README lists the install command.'], complexity: 'easy',
      commitMessage: 'docs: explain installation',
    };
    const result = await command('suggest', {
      args: { json: true },
      answer: { recommendations: [recommendation, { ...recommendation, affectedFiles: ['fictional.md'] }] },
    });
    assert.equal(result.code, 0);
    const parsed = JSON.parse(result.stdout);
    assert.deepEqual(parsed.recommendations, [recommendation]);
    assert.equal(parsed.discardedRecommendations, 1);
    assert.equal(await head(), '');
  });
});
