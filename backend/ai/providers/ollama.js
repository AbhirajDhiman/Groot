function request(config, instruction, data, schema) {
  return {
    url: config.ollamaOrigin + '/api/chat',
    body: {
      model: config.model,
      messages: [{ role: 'system', content: instruction }, { role: 'user', content: data }],
      format: schema ?? 'json',
      stream: false,
      options: { num_predict: config.maxOutputTokens },
    },
  };
}

function readText(response) {
  if (response?.done === false || (response?.done_reason && response.done_reason !== 'stop')) return '';
  return response?.message?.content;
}

module.exports = { request, readText };
