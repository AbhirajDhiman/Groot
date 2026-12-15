const { performance } = require('node:perf_hooks');
const { loadSearchDocuments, cleanText } = require('../core/searchHistory');
const { normalizedVector, readSearchIndex, saveSearchIndex, searchIndexName } = require('../core/searchIndex');
const { createEmbeddingClient, EMBEDDING_BATCH_SIZE } = require('../providers/embeddings');

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'by', 'commits', 'did', 'do', 'for', 'from', 'has', 'how',
  'in', 'is', 'it', 'of', 'on', 'or', 'the', 'this', 'to', 'was', 'were', 'when', 'with',
]);

function terms(value) {
  const words = value.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  return new Set(words.filter((word) => word.length > 1 && !STOP_WORDS.has(word)));
}

function cosine(first, second) {
  if (!first || !second) return 0;
  let dot = 0;
  for (let i = 0; i < first.length; i++) dot += first[i] * second[i];
  return Math.max(0, Math.min(1, dot));
}

function rankMatches(documents, indexed, query, vector, limit) {
  const queryTerms = [...terms(query)].slice(0, 32);
  const matches = [];
  for (const document of documents) {
    const fileTerms = terms(document.paths.join(' ') + ' ' +
      document.diffs.map((diff) => diff.kind).join(' '));
    const messageTerms = terms(document.message);
    let lexical = 0;
    const evidence = [];
    for (const term of queryTerms) {
      if (messageTerms.has(term) || fileTerms.has(term)) evidence.push(term);
      if (messageTerms.has(term)) lexical += 1;
      else if (fileTerms.has(term)) lexical += 0.8;
    }
    lexical /= queryTerms.length || 1;
    const semantic = cosine(vector, indexed.get(document.id)?.vector);
    const score = vector ? 0.86 * semantic + 0.14 * lexical : lexical;
    if (score > 0) matches.push({ id: document.id, date: document.date,
      message: document.message, score: Math.round(score * 10000) / 10000,
      evidence: { paths: document.paths, terms: evidence, changes: document.diffs } });
  }
  return matches.sort((first, second) => second.score - first.score ||
    second.date.localeCompare(first.date) || first.id.localeCompare(second.id)).slice(0, limit);
}

function historyLimit(env) {
  const size = env.GROOT_AI_SEARCH_HISTORY_LIMIT?.trim() || '1000';
  if (!/^\d+$/.test(size) || Number(size) < 1 || Number(size) > 5000) {
    throw new Error('GROOT_AI_SEARCH_HISTORY_LIMIT must be an integer from 1 to 5000.');
  }
  return Number(size);
}

async function searchCommits(repo, config, query, {
  consent = false, rebuild = false, limit = 10, env = process.env, model,
  client = createEmbeddingClient(config, { env, model }),
} = {}) {
  const started = performance.now();
  if (typeof query !== 'string' || !query.trim() || Buffer.byteLength(query) > 768) {
    throw new Error('Enter a non-empty search query of at most 768 UTF-8 bytes.');
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new Error('Search limit must be an integer from 1 to 50.');
  }
  if (config.external && consent !== true) {
    throw new Error('Explicit consent is required to send a query and filtered commit summaries for embeddings.');
  }
  if (!Number.isInteger(client.dimensions) || client.dimensions < 1 || client.dimensions > 768 ||
      typeof client.identity !== 'string' || typeof client.model !== 'string') {
    throw new Error('Invalid embedding client configuration.');
  }
  const secrets = { ...env, ...(config.apiKey && { API_KEY: config.apiKey }) };
  query = cleanText(query, secrets);
  if (!query || /redacted/i.test(query) && !query.replace(/\[redacted\]/gi, '').trim()) {
    throw new Error('Enter a search query after sensitive values have been removed.');
  }
  const { grootDir, documents, scanned, omitted, limited = false } = await loadSearchDocuments(repo, {
    limit: historyLimit(env), secrets,
  });
  const filename = searchIndexName(grootDir, client);
  const cached = await readSearchIndex(grootDir, filename, client.dimensions);
  const indexed = new Map();
  const additions = new Map();
  const pending = [];
  for (const document of documents) {
    const previous = cached.entries.get(document.id);
    if (!rebuild && previous?.digest === document.digest) indexed.set(document.id, previous);
    else pending.push(document);
  }

  const reused = indexed.size;
  let mode = 'semantic';
  let warning;
  let queryVector;
  if (documents.length) {
    try {
      for (let start = 0; start < pending.length; start += EMBEDDING_BATCH_SIZE) {
        const batch = pending.slice(start, start + EMBEDDING_BATCH_SIZE);
        const vectors = await client.embed(batch.map(({ text }) => text), { kind: 'document', consent });
        if (!Array.isArray(vectors) || vectors.length !== batch.length) {
          throw new Error('The embedding provider returned an incomplete batch.');
        }
        const rows = batch.map(({ id, digest }, index) => [id, {
          digest, vector: normalizedVector(vectors[index], client.dimensions),
        }]);
        for (const [id, row] of rows) {
          indexed.set(id, row);
          additions.set(id, row);
        }
      }
      const [queryEmbedding] = await client.embed([query], { kind: 'query', consent });
      queryVector = normalizedVector(queryEmbedding, client.dimensions);
    } catch {
      mode = 'keyword';
      warning = 'Semantic embeddings were unavailable. Showing keyword-only matches.';
    }
  }

  let persisted = true;
  if (additions.size || Array.from(cached.entries.keys()).some((id) => !indexed.has(id))) {
    // A failed rebuild can still reuse the matching vectors on disk later.
    persisted = await saveSearchIndex(grootDir, filename, client.dimensions, documents, additions);
  }
  const matches = rankMatches(documents, indexed, query, queryVector, limit);
  return { matches, mode, warning, elapsedMs: Math.round(performance.now() - started),
    index: { model: client.model, scanned, indexed: indexed.size, reused,
      updated: additions.size, omitted, limited, persisted } };
}

module.exports = { searchCommits };
