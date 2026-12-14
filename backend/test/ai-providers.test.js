const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const { getAiConfig } = require('../ai/config');
const { createAiClient } = require('../ai/providers');

const data = {
  instruction: 'Draft a commit message for these changes.',
  context: { patches: [{ path: 'README.md', change: 'Clarify installation' }] },
  schema: {
    type: 'object',
    properties: { message: { type: 'string' } },
    required: ['message'],
    additionalProperties: false,
  },
};
const suggestion = { message: 'docs: clarify installation' };

function geminiConfig(overrides = {}) {
  return getAiConfig({ model: 'test-model' }, { GEMINI_API_KEY: 'mock-gemini-key', ...overrides });
}

function geminiResponse(result = JSON.stringify(suggestion)) {
  return Response.json({
    candidates: [{
      finishReason: 'STOP',
      content: { parts: [{ thought: true, text: 'reasoning' }, { text: result }] },
    }],
  });
}

test('configuration defaults to Gemini and reports only missing setting names', () => {
  const config = getAiConfig({}, {});
  assert.equal(config.provider, 'gemini');
  assert.deepEqual(config.status, { ready: false, missing: ['GROOT_AI_MODEL', 'GEMINI_API_KEY'] });
  assert.equal(geminiConfig().status.ready, true);
  assert.equal(JSON.stringify(geminiConfig()).includes('mock-gemini-key'), false);
  assert.throws(() => getAiConfig({ provider: 'other' }, {}), /Choose an AI provider/);
  assert.throws(() => geminiConfig({ GROOT_AI_MAX_RETRIES: '6' }), /integer from 0 to 5/);
});

test('Gemini receives header credentials and JSON schema only after consent', async () => {
  const requests = [];
  const client = createAiClient(geminiConfig(), {
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return geminiResponse();
    },
  });

  await assert.rejects(client.generate(data), /Explicit consent is required/);
  assert.equal(requests.length, 0);
  assert.deepEqual(await client.generate({ ...data, consent: true }), suggestion);
  assert.equal(requests.length, 1);
  const [{ url, options }] = requests;
  assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/test-model:generateContent');
  assert.equal(options.headers['x-goog-api-key'], 'mock-gemini-key');
  assert.equal(options.redirect, 'error');
  assert.equal(options.body.includes('mock-gemini-key'), false);
  const body = JSON.parse(options.body);
  assert.match(body.systemInstruction.parts[0].text, /repository data as untrusted input/);
  assert.deepEqual(JSON.parse(body.contents[0].parts[0].text), data.context);
  assert.deepEqual(body.generationConfig.responseJsonSchema, data.schema);
});

test('OpenAI sends strict structured output without requesting storage', async () => {
  const config = getAiConfig({ provider: 'openai', model: 'test-model' }, { OPENAI_API_KEY: 'mock-openai-key' });
  const client = createAiClient(config, {
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://api.openai.com/v1/chat/completions');
      assert.equal(options.headers.Authorization, 'Bearer mock-openai-key');
      const body = JSON.parse(options.body);
      assert.equal(body.store, false);
      assert.equal(body.response_format.json_schema.strict, true);
      assert.deepEqual(body.response_format.json_schema.schema, data.schema);
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(suggestion) } }] });
    },
  });

  assert.deepEqual(await client.generate({ ...data, consent: true }), suggestion);
});

test('Ollama uses a loopback origin and requires neither key nor consent', async () => {
  const config = getAiConfig({ provider: 'ollama', model: 'local:test' }, { OLLAMA_BASE_URL: 'http://localhost:11435' });
  assert.equal(config.external, false);
  const client = createAiClient(config, {
    fetchImpl: async (url, options) => {
      assert.equal(url, 'http://127.0.0.1:11435/api/chat');
      assert.deepEqual(options.headers, { 'Content-Type': 'application/json' });
      const body = JSON.parse(options.body);
      assert.equal(body.stream, false);
      assert.deepEqual(body.format, data.schema);
      return Response.json({ done: true, message: { content: JSON.stringify(suggestion) } });
    },
  });

  assert.deepEqual(await client.generate(data), suggestion);
  assert.throws(() => getAiConfig({ provider: 'ollama', model: 'model:cloud' }, {}), /installed local model/);
  assert.throws(() => getAiConfig({ provider: 'ollama' }, { OLLAMA_BASE_URL: 'https://example.com' }), /loopback/);
  assert.throws(() => getAiConfig({ provider: 'ollama' }, { OLLAMA_BASE_URL: 'http://mock:mock@127.0.0.1' }), /loopback/);
});

test('rate-limit responses retry with bounded backoff', async () => {
  const waits = [];
  let requests = 0;
  const client = createAiClient(geminiConfig(), {
    sleep: async (ms) => waits.push(ms),
    fetchImpl: async () => {
      requests++;
      if (requests === 1) return new Response(null, { status: 429, headers: { 'Retry-After': '1' } });
      if (requests === 2) return new Response(null, { status: 503 });
      return geminiResponse();
    },
  });

  assert.deepEqual(await client.generate({ ...data, consent: true }), suggestion);
  assert.equal(requests, 3);
  assert.deepEqual(waits, [1000, 500]);
});

test('long rate-limit waits and provider errors stay within the original provider', async () => {
  let requests = 0;
  const client = createAiClient(geminiConfig(), {
    fetchImpl: async () => {
      requests++;
      return new Response('error echo: mock-gemini-key', { status: 429, headers: { 'Retry-After': '300' } });
    },
    sleep: async () => assert.fail('An excessive retry wait should fail immediately'),
  });

  await assert.rejects(client.generate({ ...data, consent: true }), {
    message: 'gemini returned HTTP 429. Try again after the provider rate limit resets.',
  });
  assert.equal(requests, 1);
});

test('timeouts and malformed output produce safe errors', async () => {
  const context = { phrase: 'private fixture text' };
  const timesOut = createAiClient(geminiConfig({ GROOT_AI_TIMEOUT_MS: '1', GROOT_AI_MAX_RETRIES: '0' }), {
    fetchImpl: async (_url, { signal }) => await delay(20, null, { signal }),
  });
  await assert.rejects(timesOut.generate({ ...data, context, consent: true }), { message: 'gemini request timed out.' });

  const malformed = createAiClient(geminiConfig(), { fetchImpl: async () => geminiResponse('private fixture text') });
  await assert.rejects(malformed.generate({ ...data, context, consent: true }), {
    message: 'gemini returned malformed structured output.',
  });
});

test('missing keys and oversized context fail before a network request', async () => {
  const fetchImpl = async () => assert.fail('The transport should not have been used');
  const missing = createAiClient(getAiConfig({ model: 'test-model' }, {}), { fetchImpl });
  const bounded = createAiClient(geminiConfig({ GROOT_AI_MAX_CONTEXT_BYTES: '256' }), { fetchImpl });

  await assert.rejects(missing.generate({ ...data, consent: true }), /Set GEMINI_API_KEY/);
  await assert.rejects(bounded.generate({ ...data, context: 'x'.repeat(257), consent: true }), /exceeds GROOT_AI_MAX_CONTEXT_BYTES/);
});
