const { requestProviderJson } = require('./transport');

const DEFAULT_MODELS = {
  gemini: 'gemini-embedding-2',
  openai: 'text-embedding-3-small',
  ollama: 'embeddinggemma',
};
const EMBEDDING_DIMENSIONS = 768;
const EMBEDDING_BATCH_SIZE = 16;
const EMBEDDING_MAX_BYTES = 4096;

function createEmbeddingClient(config, {
  env = process.env, model = env.GROOT_AI_EMBEDDING_MODEL || DEFAULT_MODELS[config.provider],
  fetchImpl, sleep,
} = {}) {
  const provider = config.provider;
  if (!Object.hasOwn(DEFAULT_MODELS, provider)) throw new Error('Unsupported embedding provider.');
  if (typeof model !== 'string') throw new Error('Use a valid embedding model ID.');
  model = model.trim().replace(/^models\//, '');
  if (!/^[a-z\d][a-z\d._/:-]{0,149}$/i.test(model) ||
      (provider === 'ollama' && /(?:[:-]cloud)(?:$|[:/])/i.test(model))) {
    throw new Error('Use a valid embedding model ID. Ollama embeddings require an installed local model.');
  }
  const external = provider !== 'ollama';
  const identity = JSON.stringify([provider, model, EMBEDDING_DIMENSIONS, config.ollamaOrigin || null]);
  return {
    model,
    identity,
    dimensions: EMBEDDING_DIMENSIONS,
    async embed(inputs, { kind, consent = false } = {}) {
      if (external && consent !== true) throw new Error('External embeddings require explicit consent.');
      if (external && !config.apiKey) {
        const name = provider === 'gemini' ? 'GEMINI_API_KEY' : 'OPENAI_API_KEY';
        throw new Error('Set ' + name + ' to use this embedding provider.');
      }
      if (!['query', 'document'].includes(kind) || !Array.isArray(inputs) || !inputs.length ||
          inputs.length > EMBEDDING_BATCH_SIZE || inputs.some((value) => typeof value !== 'string' ||
            !value.trim() || Buffer.byteLength(value) > EMBEDDING_MAX_BYTES)) {
        throw new Error('Invalid or oversized embedding input.');
      }
      const response = await requestProviderJson(
        config, createRequest(config, model, inputs, kind), { fetchImpl, sleep }
      );
      return readEmbeddings(provider, response, inputs.length);
    },
  };
}

function createRequest(config, model, inputs, kind) {
  if (config.provider === 'gemini') {
    const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model);
    const headers = { 'x-goog-api-key': config.apiKey };
    const taskType = kind === 'query' ? 'RETRIEVAL_QUERY' : 'RETRIEVAL_DOCUMENT';
    const legacy = model === 'gemini-embedding-001';
    const format = (value) => legacy ? value : kind === 'query'
      ? 'task: search result | query: ' + value
      : 'title: Groot commit | text: ' + value;
    const requests = inputs.map((value) => ({
      model: 'models/' + model,
      content: { parts: [{ text: format(value) }] },
      outputDimensionality: EMBEDDING_DIMENSIONS,
      ...(legacy && { taskType }),
    }));
    return {
      url: url + (inputs.length === 1 ? ':embedContent' : ':batchEmbedContents'),
      headers,
      body: inputs.length === 1 ? requests[0] : { requests },
    };
  }
  if (config.provider === 'openai') {
    return {
      url: 'https://api.openai.com/v1/embeddings',
      headers: { Authorization: 'Bearer ' + config.apiKey },
      body: { model, input: inputs, dimensions: EMBEDDING_DIMENSIONS, encoding_format: 'float' },
    };
  }
  return {
    url: config.ollamaOrigin + '/api/embed',
    body: {
      model,
      input: inputs,
      truncate: false,
      dimensions: EMBEDDING_DIMENSIONS,
    },
  };
}

function readEmbeddings(provider, response, count) {
  let values;
  if (provider === 'gemini') {
    values = count === 1 ? [response?.embedding?.values] : response?.embeddings?.map((item) => item?.values);
  } else if (provider === 'openai') {
    values = new Array(count).fill(null);
    for (const row of Array.isArray(response?.data) ? response.data : []) {
      if (!Number.isInteger(row?.index) || row.index < 0 || row.index >= count || values[row.index]) {
        throw new Error('The embedding provider returned invalid document positions.');
      }
      values[row.index] = row.embedding;
    }
  } else {
    values = response?.embeddings;
  }
  if (!Array.isArray(values) || values.length !== count || values.some((vector) =>
    !Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS || !vector.every(Number.isFinite) ||
    !vector.some((value) => value !== 0))) {
    throw new Error('The embedding provider returned an invalid vector batch.');
  }
  return values;
}

module.exports = { createEmbeddingClient, EMBEDDING_BATCH_SIZE, EMBEDDING_MAX_BYTES };
