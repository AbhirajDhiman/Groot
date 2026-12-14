function request(config, instruction, data, schema) {
  const model = config.model.replace(/^models\//, '');
  return {
    url: 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent',
    headers: { 'x-goog-api-key': config.apiKey },
    body: {
      systemInstruction: { parts: [{ text: instruction }] },
      contents: [{ role: 'user', parts: [{ text: data }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        responseJsonSchema: schema,
        maxOutputTokens: config.maxOutputTokens,
      },
    },
  };
}

function readText(response) {
  const candidate = response?.candidates?.[0];
  if (candidate?.finishReason && candidate.finishReason !== 'STOP') return '';
  const parts = candidate?.content?.parts;
  if (!Array.isArray(parts)) return '';
  return parts.filter((part) => !part?.thought && typeof part?.text === 'string')
    .map((part) => part.text).join('');
}

module.exports = { request, readText };
