const { generateVerified, list, object, text } = require('../core/responseValidator');

const responseShape = object({
  summary: text(420),
  changes: list(text(300), 8),
  impact: list(text(300), 6),
  inferredIntent: list(text(300), 4),
});

async function explainCommit(client, historical, { consent } = {}) {
  const { commitID, message, date, parent } = historical.commit;
  const response = await generateVerified(client, {
    shape: responseShape,
    instruction: [
      'Explain a historical Groot commit in plain language. Summarize observable behavior and affected functionality.',
      'Use the recorded message as a source, and separate inferred intent into its own list.',
      'List potential compatibility or architectural impact only when supported by the diff.',
      'The supplied files may be a partial snapshot. Do not infer deletion from absent paths.',
    ].join(' '),
    context: { commit: { commitID, message, date, parent }, files: historical.files, omitted: historical.omitted },
    consent,
  });
  return { commit: historical.commit, ...response };
}

module.exports = { explainCommit };
