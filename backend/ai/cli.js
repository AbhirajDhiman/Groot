const { createInterface } = require('node:readline/promises');
const { getAiConfig } = require('./config');
const { createAiClient } = require('./providers');
const { ensureRepoRoot, findRepoRoot } = require('../utils/repoUtils');
const { commitChanges } = require('../controllers/commit');
const { getCommitContext, getStagedContext } = require('./core/context');
const { getRepositoryContext } = require('./core/repositoryContext');
const { generateCommit, isCommitMessage } = require('./services/commitGenerator');
const { reviewChanges } = require('./services/codeReviewer');
const { explainCommit } = require('./services/commitExplainer');
const { suggestImprovements } = require('./services/suggestionEngine');

const { askForExternalConsent, writeResult } = require('./cliOutput');

function printReview(output, json, result) {
  const lines = result.findings.length ? ['AI review findings'] : ['No grounded findings in the supplied changes.'];
  for (const finding of result.findings) {
    const location = finding.startLine === finding.endLine
      ? finding.startLine : `${finding.startLine}–${finding.endLine}`;
    lines.push(
      '',
      `[${finding.severity.toUpperCase()}] ${finding.path}:${location} · ${finding.category}`,
      finding.problem,
      finding.explanation,
      `Suggested fix — ${finding.suggestedFix}`,
      `AI confidence ${Math.round(finding.confidence * 100)}%`,
    );
  }
  if (result.discardedFindings) lines.push(`Discarded ${result.discardedFindings} finding(s) with invalid source references.`);
  writeResult(output, json, result, lines);
}

function printExplanation(output, json, result) {
  const lines = [`Commit ${result.commit.commitID}`, `Recorded message — ${result.commit.message}`, '', result.summary];
  lines.push('', 'Changes', ...result.changes.map((line) => `- ${line}`));
  if (result.impact.length) lines.push('', 'Potential impact', ...result.impact.map((line) => `- ${line}`));
  if (result.inferredIntent.length) lines.push('', 'Inferred intent', ...result.inferredIntent.map((line) => `- ${line}`));
  writeResult(output, json, result, lines);
}

function printSuggestions(output, json, result) {
  const lines = result.recommendations.length ? [] : ['No grounded recommendations in the repository sample.'];
  for (const entry of result.recommendations) {
    lines.push(
      `[${entry.priority.toUpperCase()}] ${entry.title} · ${entry.category} · ${entry.complexity}`,
      entry.description,
      ...entry.evidence.map(({ path, line, observation }) => `- ${path}${line ? ':' + line : ''} — ${observation}`),
      `Affected files — ${entry.affectedFiles.join(', ')}`,
      `Implementation — ${entry.proposedImplementation}`,
      ...entry.acceptanceCriteria.map((criterion) => `- Verify ${criterion}`),
      `Commit — ${entry.commitMessage}`,
      '',
    );
  }
  if (result.discardedRecommendations) {
    lines.push(`Discarded ${result.discardedRecommendations} recommendation(s) with invalid evidence or commit messages.`);
  }
  writeResult(output, json, result, lines);
}

async function proposeCommit({ client, context, consent, argv, output, input, question, saveCommit }) {
  let previous;
  while (true) {
    const proposal = await generateCommit(client, context, { consent, previous });
    writeResult(output, argv.json, { ...proposal, omitted: context.omitted }, [
      `Suggested commit for ${context.state.files.length} staged file(s)`,
      proposal.message,
      ...proposal.changes.map((change) => `- ${change}`),
    ]);
    if (argv.json || argv.dryRun || !input.isTTY) return 0;

    while (true) {
      const action = (await question('[a]ccept, [e]dit, [r]egenerate, [c]ancel (default) ')).trim().toLowerCase();
      if (!action || ['c', 'cancel'].includes(action)) {
        output.write('Commit cancelled.\n');
        return 0;
      }
      if (['r', 'regenerate'].includes(action)) {
        previous = proposal.message;
        break;
      }
      let message = proposal.message;
      if (['e', 'edit'].includes(action)) {
        message = (await question('Enter a conventional commit message, or leave blank to go back. ')).trim();
        if (!message) continue;
        if (!isCommitMessage(message)) {
          output.write('Use a conventional commit message of up to 100 characters.\n');
          continue;
        }
        const confirm = (await question(`Create this commit? ${message} [y/N] `)).trim().toLowerCase();
        if (!['y', 'yes'].includes(confirm)) continue;
      } else if (!['a', 'accept'].includes(action)) {
        output.write('Choose accept, edit, regenerate, or cancel.\n');
        continue;
      }
      const result = await saveCommit(message, { expectedStagedState: context.state });
      return result.success ? 0 : 1;
    }
  }
}

async function runAiCommand(command, argv, {
  input = process.stdin,
  output = process.stdout,
  error = process.stderr,
  env = process.env,
  makeClient = createAiClient,
  saveCommit = commitChanges,
  prompt,
} = {}) {
  let terminal;
  const question = prompt || ((label) => {
    terminal ||= createInterface({ input, output: error });
    return terminal.question(label);
  });

  try {
    const config = getAiConfig(argv, env);
    if (command === 'config' || command === 'status') {
      const { provider, model, external, maxContextBytes, status } = config;
      const details = { provider, model, external, maxContextBytes, ...status };
      const lines = [
        `Provider — ${provider}`,
        `Model — ${model || 'unset'}`,
        `Execution — ${external ? 'external with consent' : 'local'}`,
        `Context limit — ${maxContextBytes} bytes`,
        status.ready ? 'Configuration ready.' : `Set ${status.missing.join(', ')} before using this provider.`,
      ];
      if (command === 'status') {
        details.workspace = Boolean(await findRepoRoot());
        lines.push(details.workspace ? 'Groot workspace detected.' : 'Run this command inside a Groot workspace to analyse changes.');
      }
      writeResult(output, argv.json, details, lines);
      return 0;
    }

    const repo = await ensureRepoRoot();
    if (['split', 'resolve', 'search'].includes(command)) {
      const { runSplit, runResolve, runSearch } = require('./advancedCli');
      return await { split: runSplit, resolve: runResolve, search: runSearch }[command]({
        argv, config, repo, input, output, question, makeClient, env,
      });
    }
    const limits = { maxContextBytes: config.maxContextBytes - 180 };
    const context = command === 'explain' ? await getCommitContext(repo, argv.commitId, limits)
      : command === 'suggest' ? await getRepositoryContext(repo, limits)
      : await getStagedContext(repo, limits);

    if (!context.files.length && command !== 'explain') {
      const message = context.state && !context.state.files.length
        ? 'No staged changes. Use groot add before running this command.'
        : 'No eligible source changes or files after filtering.';
      writeResult(output, argv.json, { message, omitted: context.omitted }, [message]);
      return 0;
    }
    if (!config.status.ready) throw new Error(`Set ${config.status.missing.join(', ')} before using the ${config.provider} provider.`);

    if (context.omitted && (typeof context.omitted === 'number' || Object.values(context.omitted).some(Boolean))) {
      error.write('Some context was omitted by privacy filters or size limits. The analysis is partial.\n');
    }

    const consent = await askForExternalConsent({
      argv, config, input, question, description: `filtered context from ${context.files.length} file(s)`,
    });
    if (config.external && !consent) {
      writeResult(output, argv.json, { cancelled: true }, ['Cancelled.']);
      return 0;
    }

    const client = makeClient(config);
    if (command === 'commit') return await proposeCommit({ client, context, consent, argv, output, input, question, saveCommit });
    if (command === 'review') {
      const result = await reviewChanges(client, context, { consent });
      printReview(output, argv.json, { ...result, omitted: context.omitted });
    } else if (command === 'explain') {
      const result = await explainCommit(client, context, { consent });
      printExplanation(output, argv.json, { ...result, omitted: context.omitted });
    } else {
      const result = await suggestImprovements(client, context, { consent });
      printSuggestions(output, argv.json, { ...result, omitted: context.omitted });
    }
    return 0;
  } catch (cause) {
    error.write(`Groot AI: ${cause.message}\n`);
    return 1;
  } finally {
    terminal?.close();
  }
}

function registerAiCommands(yargs) {
  const run = (command) => async (argv) => { process.exitCode = await runAiCommand(command, argv); };
  return yargs
    .option('provider', { choices: ['gemini', 'openai', 'ollama'], description: 'Select an AI provider' })
    .option('model', { type: 'string', description: 'Select a model for this run' })
    .option('json', { type: 'boolean', description: 'Output JSON without applying changes' })
    .option('allow-external', { type: 'boolean', description: 'Consent to send filtered context to the selected remote provider' })
    .command('commit', 'Draft a commit message from staged changes', (y) => y
      .option('dry-run', { type: 'boolean', description: 'Generate a suggestion without creating a commit' }), run('commit'))
    .command('review', 'Review staged changes', (y) => y, run('review'))
    .command('explain <commitId>', 'Explain a historical commit', (y) => y
      .positional('commitId', { type: 'string', description: 'Full commit ID or unique prefix' }), run('explain'))
    .command('suggest', 'Identify improvements from repository evidence', (y) => y, run('suggest'))
    .command('config', 'Show effective AI settings', (y) => y, run('config'))
    .command('split', 'Plan staged changes as separate local commits', (y) => y
      .option('dry-run', { type: 'boolean', description: 'Show a plan without creating commits' }), run('split'))
    .command('resolve', 'Propose resolutions for recorded merge conflicts', (y) => y
      .option('path', { type: 'string', description: 'A specific conflict file' })
      .option('region', { type: 'number', description: 'A specific conflict region within --path' })
      .option('dry-run', { type: 'boolean', description: 'Generate proposals without recording them' }), run('resolve'))
    .command('search <query>', 'Search reachable commit history by meaning', (y) => y
      .positional('query', { type: 'string', description: 'A natural language search query' })
      .option('limit', { type: 'number', default: 10, description: 'Maximum results' })
      .option('embedding-model', { type: 'string', description: 'Override the provider embedding model' })
      .option('rebuild', { type: 'boolean', description: 'Rebuild the local semantic index' }), run('search'))
    .command('status', 'Show provider and workspace readiness', (y) => y, run('status'))
    .demandCommand(1);
}

module.exports = { registerAiCommands, runAiCommand };
