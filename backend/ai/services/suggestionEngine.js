const { choice, generateVerified, list, number, object, text } = require('../core/responseValidator');
const { isCommitMessage } = require('./commitGenerator');

const evidence = object({
  path: text(500),
  line: number('integer', 0, Number.MAX_SAFE_INTEGER),
  observation: text(350),
});
const responseShape = object({
  recommendations: list(object({
    title: text(150),
    priority: choice('high', 'medium', 'low'),
    category: choice('correctness', 'security', 'performance', 'tests', 'documentation', 'maintainability', 'feature'),
    description: text(450),
    evidence: list(evidence, 4, 1),
    affectedFiles: list(text(500), 8, 1),
    proposedImplementation: text(550),
    acceptanceCriteria: list(text(260), 5, 1),
    complexity: choice('easy', 'medium', 'hard'),
    commitMessage: text(100),
  }), 8),
});

async function suggestImprovements(client, repository, { consent } = {}) {
  const response = await generateVerified(client, {
    shape: responseShape,
    instruction: [
      'Recommend concrete repository improvements in priority order, considering recent changes.',
      'Use only the sampled source, docs, tests, manifests and commit history supplied.',
      'Only recommend work supported by provided evidence, and avoid work already implemented.',
      'Use affected files present in the sample and point each observation to a sampled path.',
      'Use line 0 for evidence applying to a whole file and one-based line numbers for excerpts.',
      'Include a conventional commit header and verifiable acceptance criteria.',
      'For security work, give defensive improvements without exploit code or attack steps.',
      'Return an empty list if the evidence is insufficient.',
    ].join(' '),
    context: repository,
    consent,
  });
  const files = new Map(repository.files.map((file) => [file.path, file]));
  const recommendations = response.recommendations.filter((entry) =>
    isCommitMessage(entry.commitMessage) &&
    entry.affectedFiles.every((file) => files.has(file)) &&
    entry.evidence.every(({ path, line }) => files.has(path) && line <= files.get(path).lineCount));
  return { recommendations, discardedRecommendations: response.recommendations.length - recommendations.length };
}

module.exports = { suggestImprovements };
