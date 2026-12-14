const PROVIDER_KEYS = {
  gemini: 'GEMINI_API_KEY',
  openai: 'OPENAI_API_KEY',
};

const PROVIDERS = ['gemini', 'openai', 'ollama'];
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

function readLimit(env, name, { fallback, min, max }) {
  const value = env[name]?.trim();
  if (!value) return fallback;
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < min || number > max) {
    throw new Error(name + ' must be an integer from ' + min + ' to ' + max + '.');
  }
  return number;
}

function ollamaOrigin(value) {
  if (!value) return 'http://127.0.0.1:11434';
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('OLLAMA_BASE_URL must be an HTTP or HTTPS loopback origin.');
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !LOOPBACK_HOSTS.includes(url.hostname) ||
    url.username || url.password || url.pathname !== '/' || url.search || url.hash
  ) {
    throw new Error('OLLAMA_BASE_URL must be an HTTP or HTTPS loopback origin.');
  }

  // Use the usual local alias without consulting DNS or the hosts file.
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  return url.origin;
}

function getAiConfig({ provider, model } = {}, env = process.env) {
  provider = (provider ?? env.GROOT_AI_PROVIDER ?? 'gemini').trim().toLowerCase() || 'gemini';
  if (!PROVIDERS.includes(provider)) throw new Error('Choose an AI provider: gemini, openai, or ollama.');

  model = (model ?? env.GROOT_AI_MODEL ?? '').trim();
  if (model && !/^[a-z0-9][a-z0-9._/:-]{0,199}$/i.test(model)) {
    throw new Error('Choose a valid model identifier with --model or GROOT_AI_MODEL.');
  }
  if (provider === 'ollama' && /(?:[:-]cloud)(?:$|[:/])/i.test(model)) {
    throw new Error('Choose an installed local model for Ollama.');
  }

  const keyVariable = PROVIDER_KEYS[provider];
  const apiKey = keyVariable ? (env[keyVariable] ?? '').trim() : '';
  const missing = [];
  if (!model) missing.push('GROOT_AI_MODEL');
  if (keyVariable && !apiKey) missing.push(keyVariable);

  const config = {
    provider,
    model,
    external: provider !== 'ollama',
    maxContextBytes: readLimit(env, 'GROOT_AI_MAX_CONTEXT_BYTES', { fallback: 32000, min: 256, max: 1048576 }),
    maxOutputTokens: readLimit(env, 'GROOT_AI_MAX_OUTPUT_TOKENS', { fallback: 2048, min: 128, max: 32768 }),
    timeoutMs: readLimit(env, 'GROOT_AI_TIMEOUT_MS', { fallback: 30000, min: 1, max: 300000 }),
    maxRetries: readLimit(env, 'GROOT_AI_MAX_RETRIES', { fallback: 2, min: 0, max: 5 }),
    status: Object.freeze({ ready: missing.length === 0, missing: Object.freeze(missing) }),
  };
  if (provider === 'ollama') config.ollamaOrigin = ollamaOrigin(env.OLLAMA_BASE_URL);
  Object.defineProperty(config, 'apiKey', { value: apiKey });
  return Object.freeze(config);
}

module.exports = { getAiConfig };
