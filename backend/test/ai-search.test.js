const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { getAiConfig } = require('../ai/config');
const { createEmbeddingClient } = require('../ai/providers/embeddings');
const { searchCommits } = require('../ai/services/semanticSearch');

const fakeKey = 'synthetic-test-key-8439';
const env = { GEMINI_API_KEY: fakeKey, GROOT_AI_MAX_RETRIES: '1' };
const config = getAiConfig({}, env);
const options = { consent: true, env };

async function workspace(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'groot-ai-search-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const rootDir = await fs.realpath(root);
  const grootDir = path.join(rootDir, '.groot');
  await fs.mkdir(path.join(grootDir, 'commits'), { recursive: true });
  const log = [];
  return {
    rootDir,
    grootDir,
    async commit(message, files = {}, metadata = {}) {
      const commitID = randomUUID();
      const dir = path.join(grootDir, 'commits', commitID);
      await fs.mkdir(dir);
      log.unshift(commitID);
      const date = new Date(Date.UTC(2025, 0, log.length)).toISOString();
      await fs.writeFile(path.join(dir, 'commit.json'), JSON.stringify({
        commitID, message, date, files: Object.keys(files), parent: log[1] || null, ...metadata,
      }));
      for (const [filename, value] of Object.entries(files)) {
        const target = path.join(dir, filename);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, value);
      }
      await fs.writeFile(path.join(grootDir, 'log.json'), JSON.stringify(log.map((id) => ({ commitID: id }))));
      return { commitID, dir };
    },
  };
}

function fakeEmbeddings(model = 'test-model') {
  const calls = [];
  const dimensions = 3;
  const client = {
    model,
    identity: model,
    dimensions,
    async embed(inputs, { kind, consent }) {
      calls.push({ inputs, kind, consent });
      return inputs.map((text) => {
        if (/color|theme|appearance/i.test(text)) return [1, 0, 0];
        if (/docs|guide/i.test(text)) return [0, 1, 0];
        return [0, 0, 1];
      });
    },
  };
  return { calls, client };
}

test('ranks supported commits and incrementally persists one vector per changed document', async (t) => {
  const repo = await workspace(t);
  const first = await repo.commit('Update docs', { 'README.md': 'Guide\n' });
  const second = await repo.commit('Build the theme palette', { 'theme.js': 'export const color = "teal";\n' });
  const fake = fakeEmbeddings();
  const one = await searchCommits(repo, config, 'appearance', { ...options, client: fake.client });
  assert.equal(one.mode, 'semantic');
  assert.equal(one.index.updated, 2);
  assert.equal(one.index.reused, 0);
  assert.equal(one.matches[0].id, second.commitID);
  assert.deepEqual(one.matches[0].evidence.changes[0], {
    path: 'theme.js', kind: 'added', newSpanLines: 1, previousSpanLines: 0,
  });
  assert.ok(one.index.persisted);
  const [indexFile] = (await fs.readdir(repo.grootDir)).filter((name) => name.startsWith('ai-search-'));
  const saved = await fs.readFile(path.join(repo.grootDir, indexFile), 'utf8');
  assert.ok(saved.includes(first.commitID));
  assert.doesNotMatch(saved, /palette|color|teal|synthetic/);

  const third = await repo.commit('Adjust the base theme', { 'theme.js': 'export const color = "amber";\n' });
  const next = await searchCommits(repo, config, 'appearance', { ...options, client: fake.client });
  assert.equal(next.index.reused, 2);
  assert.equal(next.index.updated, 1);
  assert.equal(next.matches[0].id, third.commitID);
  assert.equal(next.matches[0].evidence.changes[0].kind, 'updated');
  assert.deepEqual(fake.calls.map(({ kind, inputs }) => [kind, inputs.length]), [
    ['document', 2], ['query', 1], ['document', 1], ['query', 1],
  ]);

  const rebuilt = await searchCommits(repo, config, 'appearance', { ...options, client: fake.client, rebuild: true });
  assert.equal(rebuilt.index.reused, 0);
  assert.equal(rebuilt.index.updated, 3);
});

test('requires consent and withholds snippets, key values, and ignored or unsafe paths from provider payloads', async (t) => {
  const repo = await workspace(t);
  await fs.writeFile(path.join(repo.rootDir, '.grootaiignore'), '/private-notes.md\n');
  await repo.commit('Color adjustments token=' + fakeKey, {
    'theme.js': 'const x = "THIS SOURCE LINE MUST NOT LEAVE";\n',
    '.env': 'GEMINI_API_KEY=' + fakeKey,
    'private-notes.md': 'sensitive test data',
  });
  await repo.commit('Fix Private-Notes.md', { 'private-notes.md': 'note changes' });
  const fake = fakeEmbeddings();
  await assert.rejects(searchCommits(repo, config, 'color', { client: fake.client }), /Explicit consent/);
  assert.equal(fake.calls.length, 0);

  await searchCommits(repo, config, 'color ' + fakeKey, { ...options, client: fake.client });
  assert.ok(fake.calls.every(({ consent }) => consent === true));
  const serialized = JSON.stringify(fake.calls);
  assert.match(serialized, /theme\.js/);
  assert.match(serialized, /\[REDACTED\]/);
  assert.doesNotMatch(serialized, /\.env|private-notes|THIS SOURCE LINE MUST NOT LEAVE|synthetic-test-key/i);
});

test('keyword fallback is explicit and preserves a warm index during provider failure', async (t) => {
  const repo = await workspace(t);
  const match = await repo.commit('Improve theme appearance', { 'theme.js': 'const x = 1;\n' });
  await repo.commit('Update docs', { 'README.md': 'Updated guide\n' });
  const fake = fakeEmbeddings();
  await searchCommits(repo, config, 'theme', { ...options, client: fake.client });
  const offline = { ...fake.client, async embed() { throw new Error('internal provider error ' + fakeKey); } };
  const fallback = await searchCommits(repo, config, 'theme', { ...options, client: offline });
  assert.equal(fallback.mode, 'keyword');
  assert.match(fallback.warning, /keyword-only/);
  assert.doesNotMatch(JSON.stringify(fallback), /synthetic-test-key|internal provider error/);
  assert.equal(fallback.matches[0].id, match.commitID);
  assert.equal(fallback.index.reused, 2);
  const warm = await searchCommits(repo, config, 'theme', { ...options, client: fake.client });
  assert.equal(warm.index.reused, 2);
});

test('a changed ignore filter invalidates vectors and model-specific indexes stay separate', async (t) => {
  const repo = await workspace(t);
  await repo.commit('Improve docs', { 'README.md': 'Guide\n' });
  const one = fakeEmbeddings();
  const two = fakeEmbeddings('second-model');
  await searchCommits(repo, config, 'docs', { ...options, client: one.client });
  const alternate = await searchCommits(repo, config, 'docs', { ...options, client: two.client });
  assert.equal(alternate.index.reused, 0);
  await fs.writeFile(path.join(repo.rootDir, '.grootaiignore'), '/README.md\n');
  const after = await searchCommits(repo, config, 'docs', { ...options, client: one.client });
  assert.equal(after.index.reused, 0);
  assert.equal(after.index.updated, 1);
  assert.deepEqual(after.matches[0].evidence.paths, []);
  assert.equal((await fs.readdir(repo.grootDir)).filter((name) => name.endsWith('.json')).length, 3);
});

test('workspace identity prevents a copied index from crossing repositories', async (t) => {
  const one = await workspace(t);
  const two = await workspace(t);
  const original = await one.commit('Improve theme', { 'theme.js': 'const color = "red";\n' });
  const other = await two.commit('Update appearance', { 'appearance.js': 'const x = 8;\n' });
  const fake = fakeEmbeddings();
  await searchCommits(one, config, 'appearance', { ...options, client: fake.client });
  const [cache] = (await fs.readdir(one.grootDir)).filter((name) => name.startsWith('ai-search-'));
  await fs.copyFile(path.join(one.grootDir, cache), path.join(two.grootDir, cache));
  const result = await searchCommits(two, config, 'appearance', { ...options, client: fake.client });
  assert.equal(result.index.reused, 0);
  assert.deepEqual(result.matches.map(({ id }) => id), [other.commitID]);
  assert.ok(result.matches.every(({ id }) => id !== original.commitID));
  await assert.rejects(searchCommits({ rootDir: one.rootDir, grootDir: two.grootDir }, config,
    'appearance', { ...options, client: fake.client }), /inside the current workspace/);
});

test('history bounds and concurrent reads produce a reusable complete index', async (t) => {
  const repo = await workspace(t);
  for (let number = 0; number < 20; number++) {
    await repo.commit('Theme review ' + number);
  }
  const fake = fakeEmbeddings();
  const bounded = { ...options, env: { ...env, GROOT_AI_SEARCH_HISTORY_LIMIT: '8' }, client: fake.client };
  const twoSearches = await Promise.all([
    searchCommits(repo, config, 'theme', { ...bounded, limit: 5 }),
    searchCommits(repo, config, 'theme', { ...bounded, limit: 3 }),
  ]);
  assert.deepEqual(twoSearches.map(({ matches }) => matches.length), [5, 3]);
  for (const { index } of twoSearches) {
    assert.equal(index.scanned, 8);
    assert.equal(index.limited, true);
    assert.equal(index.omitted, 12);
    assert.ok(index.persisted);
  }
  const next = await searchCommits(repo, config, 'theme', bounded);
  assert.equal(next.index.reused, 8);
  assert.equal(next.index.updated, 0);
});

test('Gemini embedding transport retries rate limits and validates vectors', async () => {
  const requests = [];
  const waits = [];
  const embedding = { values: Array.from({ length: 768 }, (_, index) => index === 0 ? 1 : 0) };
  const client = createEmbeddingClient(config, {
    env,
    async fetchImpl(url, options) {
      requests.push({ url, options });
      if (requests.length === 1) return new Response('{}', { status: 429, headers: { 'retry-after': '1' } });
      if (requests.length === 2) return Response.json({ embeddings: [embedding, embedding] });
      return Response.json({ embedding: { values: ['invalid'] } });
    },
    async sleep(ms) { waits.push(ms); },
  });
  await assert.rejects(client.embed(['one'], { kind: 'document' }), /explicit consent/);
  assert.equal(requests.length, 0);
  const vectors = await client.embed(['one', 'two'], { kind: 'document', consent: true });
  assert.equal(vectors.length, 2);
  assert.equal(vectors[0].length, 768);
  assert.deepEqual(waits, [1000]);
  const request = requests[1];
  assert.match(request.url, /gemini-embedding-2:batchEmbedContents$/);
  assert.equal(request.options.headers['x-goog-api-key'], fakeKey);
  assert.ok(!request.options.body.includes(fakeKey));
  assert.match(JSON.parse(request.options.body).requests[0].content.parts[0].text, /^title: Groot commit/);
  await assert.rejects(client.embed(['one'], { kind: 'query', consent: true }), /invalid vector/);
  assert.match(requests[2].url, /:embedContent$/);
  assert.match(JSON.parse(requests[2].options.body).content.parts[0].text, /^task: search result/);
});
