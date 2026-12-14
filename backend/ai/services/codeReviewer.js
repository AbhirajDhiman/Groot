const { choice, generateVerified, list, number, object, text } = require('../core/responseValidator');

const finding = object({
  path: text(500),
  startLine: number('integer', 1, Number.MAX_SAFE_INTEGER),
  endLine: number('integer', 1, Number.MAX_SAFE_INTEGER),
  severity: choice('critical', 'high', 'medium', 'low', 'informational'),
  category: choice('logic', 'security', 'performance', 'error-handling', 'maintainability', 'testing', 'compatibility'),
  problem: text(220),
  explanation: text(550),
  suggestedFix: text(550),
  confidence: number('number', 0, 1),
});
const responseShape = object({ findings: list(finding, 20) });

async function reviewChanges(client, staged, { consent } = {}) {
  const response = await generateVerified(client, {
    shape: responseShape,
    instruction: [
      'Perform a defensive review of these staged changes. Anchor every finding in the staged source.',
      'Consider logic, defensive security, performance, error handling, maintainability, missing tests and compatibility.',
      'Include only evidence-based findings. An empty list is valid.',
      'Use paths and post-change line numbers from the supplied excerpts. Avoid regions outside the supplied text.',
      'Describe how to fix an issue without exploit code, attack instructions, or vulnerability reproduction steps.',
    ].join(' '),
    context: { files: staged.files, omitted: staged.omitted },
    consent,
  });
  const files = new Map(staged.files.map((file) => [file.path, file]));
  const findings = response.findings.filter((item) => {
    const file = files.get(item.path);
    return file && item.startLine >= file.startLine &&
      item.startLine <= item.endLine && item.endLine <= file.endLine;
  });
  return { findings, discardedFindings: response.findings.length - findings.length };
}

module.exports = { reviewChanges };
