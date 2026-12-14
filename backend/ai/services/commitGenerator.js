const { generateVerified, list, object, text } = require('../core/responseValidator');

const messagePattern = /^(?:feat|fix|refactor|perf|docs|test|chore|style|build|ci|revert)(?:\([a-z\d][a-z\d/_.-]*\))?!?: \S.*$/;
const responseShape = object({ message: text(100), changes: list(text(240), 5, 1) });

function isCommitMessage(value) {
  return typeof value === 'string' && value.length <= 100 &&
    !/[\p{Cc}\p{Cf}]/u.test(value) && messagePattern.test(value);
}

async function generateCommit(client, staged, { consent, previous } = {}) {
  const proposal = await generateVerified(client, {
    shape: responseShape,
    instruction: [
      'Draft one conventional commit header and one to five short explanations from the staged changes.',
      'Derive the main purpose from evidence. Use at most 100 characters in the header.',
      'Use one of feat, fix, refactor, perf, docs, test, chore, style, build, ci or revert.',
      'Mention only changes supported by context. Never infer a deletion from a missing file.',
      'If an earlier proposal is supplied, give a materially different useful alternative.',
    ].join(' '),
    context: { files: staged.files, omitted: staged.omitted, previous },
    consent,
  });
  if (!isCommitMessage(proposal.message)) {
    throw new Error('The AI provider returned an invalid conventional commit message. Try again.');
  }
  return proposal;
}

module.exports = { generateCommit, isCommitMessage };
