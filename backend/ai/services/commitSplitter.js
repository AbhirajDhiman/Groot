const path = require('node:path');
const { isEnvSecret, DEFAULT_IGNORES } = require('../../utils/repoUtils');
const { applySplitTransaction } = require('../../utils/splitTransaction');
const { generateVerified, list, number, object, text } = require('../core/responseValidator');
const { isCommitMessage } = require('./commitGenerator');

const maxFiles = 160;
const maxGroups = 12;
const group = object({
  message: text(100),
  reason: text(360),
  files: list(text(1024), maxFiles, 1),
  dependsOn: list(number('integer', 1, maxGroups), maxGroups - 1),
});
const responseShape = object({ groups: list(group, maxGroups, 1) });

function isValidFile(filename) {
  return typeof filename === 'string' && filename !== 'commit.json' &&
    !/[\\:\p{Cc}\p{Cf}]/u.test(filename) &&
    filename.split('/').every((part) =>
      part && part !== '.' && part !== '..' && !isEnvSecret(part) && !DEFAULT_IGNORES.includes(part)
    );
}

function normalizedFiles(files) {
  return files.map((filename) => filename.split(path.sep).join('/'));
}

function validatePlan(plan, expected) {
  const { groups } = responseShape.read(plan);
  const remaining = new Set(expected);
  for (const [index, entry] of groups.entries()) {
    if (!isCommitMessage(entry.message)) throw new Error('Each commit group needs a valid conventional commit message.');
    if (new Set(entry.dependsOn).size !== entry.dependsOn.length ||
        entry.dependsOn.some((dependency) => dependency > index)) {
      throw new Error('Split dependencies must refer to earlier groups, once each.');
    }
    for (const filename of entry.files) {
      if (!isValidFile(filename) || !remaining.delete(filename)) {
        throw new Error('Split groups contain an unexpected or repeated staged file.');
      }
    }
  }
  if (remaining.size) throw new Error('Split groups omit one or more staged files.');
  return { groups };
}

async function planSplit(client, staged, { consent } = {}) {
  const expected = normalizedFiles(staged.state.files);
  if (expected.length < 2) throw new Error('Stage at least two changed files to plan a split.');
  if (expected.length > maxFiles) throw new Error('Stage 160 files or fewer to plan a split.');
  const observed = new Set(staged.files.map(({ path: filename }) => filename));
  if (staged.omitted || staged.unchanged || expected.some((filename) => !isValidFile(filename) || !observed.has(filename))) {
    throw new Error('A split requires every staged file to have an eligible change. Narrow the staged selection or use the regular commit command.');
  }
  const proposal = await generateVerified(client, {
    shape: responseShape,
    consent,
    context: { files: staged.files },
    instruction: [
      'Plan an ordered sequence of local Groot commits for the exact supplied staged file changes.',
      'Each staged path must appear exactly once, with the identical path. Only group whole files.',
      'Keep closely related files together, for example an import and its implementation, or a behavior change and its tests.',
      'Separate genuinely independent changes. If the changes are one atomic concern, return one group.',
      'Use a conventional commit message of at most 100 characters and explain each group briefly.',
      'Provide groups in the order they can be safely committed.',
      'dependsOn lists the preceding group numbers using 1-based indexing, or is empty if none.',
    ].join(' '),
  });
  return validatePlan(proposal, expected);
}

async function executeSplit(plan, expectedStagedState, options) {
  const ordered = validatePlan(plan, normalizedFiles(expectedStagedState.files));
  return applySplitTransaction(ordered.groups, expectedStagedState, options);
}

module.exports = { executeSplit, planSplit };
