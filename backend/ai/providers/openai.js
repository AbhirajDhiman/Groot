function request(config, instruction, data, schema) {
  return {
    url: 'https://api.openai.com/v1/chat/completions',
    headers: { Authorization: 'Bearer ' + config.apiKey },
    body: {
      model: config.model,
      store: false,
      messages: [{ role: 'system', content: instruction }, { role: 'user', content: data }],
      max_completion_tokens: config.maxOutputTokens,
      response_format: schema
        ? { type: 'json_schema', json_schema: { name: 'groot_result', strict: true, schema } }
        : { type: 'json_object' },
    },
  };
}

function readText(response) {
  const choice = response?.choices?.[0];
  if (choice?.finish_reason && choice.finish_reason !== 'stop') return '';
  if (choice?.message?.refusal) return '';
  return choice?.message?.content;
}

module.exports = { request, readText };
