function writeResult(output, json, result, lines) {
  output.write(json ? JSON.stringify(result, null, 2) + '\n' : lines.join('\n') + '\n');
}

async function askForExternalConsent({ argv, config, input, question, description }) {
  if (!config.external || argv.allowExternal) return Boolean(argv.allowExternal);
  if (!input.isTTY) throw new Error('External AI needs explicit consent. Pass --allow-external to send filtered repository context.');
  const answer = await question('Send ' + description + ' to ' + config.provider + '? [y/N] ');
  return ['y', 'yes'].includes(answer.trim().toLowerCase());
}

module.exports = { askForExternalConsent, writeResult };
