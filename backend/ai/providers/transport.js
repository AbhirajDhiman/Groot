const { setTimeout: delay } = require('node:timers/promises');

const TRANSIENT_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const MAX_RETRY_WAIT = 10000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

function retryAfterMs(headers) {
  const value = headers.get('retry-after');
  if (!value) return 0;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  return Math.max(0, Date.parse(value) - Date.now()) || 0;
}

async function readProviderResponse(response, provider) {
  if (!response.body) throw new Error(provider + ' returned an empty response.');
  const reader = response.body.getReader();
  const chunks = [];
  let byteCount = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      byteCount += value.byteLength;
      if (byteCount > MAX_RESPONSE_BYTES) {
        throw new Error(provider + ' response exceeds the allowed size.');
      }
      chunks.push(value);
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  try {
    return JSON.parse(Buffer.concat(chunks, byteCount).toString('utf8'));
  } catch {
    throw new Error(provider + ' returned an invalid API response.');
  }
}

function providerStatusError(provider, status) {
  const prefix = provider + ' returned HTTP ' + status + '. ';
  if (status === 429) return new Error(prefix + 'Try again after the provider rate limit resets.');
  if (status === 401 || status === 403) return new Error(prefix + 'Check your API key and model access.');
  if (status === 400 || status === 404) return new Error(prefix + 'Check the model name and its support for structured output.');
  return new Error(prefix + 'The AI request failed.');
}


async function requestProviderJson(config, { url, headers, body }, {
  fetchImpl = globalThis.fetch, sleep = delay,
} = {}) {
  const serializedBody = JSON.stringify(body);
  for (let attempt = 0; attempt <= config.maxRetries; attempt++) {
    const signal = AbortSignal.timeout(config.timeoutMs);
    const backoff = 250 * (2 ** attempt);
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: serializedBody,
        redirect: 'error',
        signal,
      });
    } catch {
      if (attempt < config.maxRetries) {
        await sleep(backoff);
        continue;
      }
      throw new Error(config.provider + (signal.aborted ? ' request timed out.' : ' is unreachable.'));
    }

    if (!response.ok) {
      const wait = retryAfterMs(response.headers);
      void response.body?.cancel().catch(() => {});
      if (TRANSIENT_STATUSES.has(response.status) && attempt < config.maxRetries && wait <= MAX_RETRY_WAIT) {
        await sleep(Math.max(backoff, wait));
        continue;
      }
      throw providerStatusError(config.provider, response.status);
    }

    try {
      return await readProviderResponse(response, config.provider);
    } catch (error) {
      if (signal.aborted && attempt < config.maxRetries) {
        await sleep(backoff);
        continue;
      }
      if (signal.aborted) throw new Error(config.provider + ' request timed out.');
      if (error instanceof TypeError) throw new Error(config.provider + ' response could not be read.');
      throw error;
    }
  }
}

module.exports = { requestProviderJson };
