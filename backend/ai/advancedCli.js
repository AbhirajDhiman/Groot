const { askForExternalConsent, writeResult } = require('./cliOutput');
const { getStagedContext } = require('./core/context');
const { planSplit, executeSplit } = require('./services/commitSplitter');
const { proposeResolution, selectRegions } = require('./services/conflictResolver');
const { searchCommits } = require('./services/semanticSearch');

function assertProviderReady(config) {
  if (!config.status.ready) throw new Error(`Set ${config.status.missing.join(', ')} before using the ${config.provider} provider.`);
}

async function runSplit({ argv, config, repo, input, output, question, makeClient }) {
  const staged = await getStagedContext(repo, { maxContextBytes: config.maxContextBytes - 180 });
  if (staged.state.files.length < 2) throw new Error('Stage at least two files before planning a split.');
  assertProviderReady(config);
  const consent = await askForExternalConsent({
    argv, config, input, question, description: 'filtered staged changes',
  });
  if (config.external && !consent) return cancelled(output, argv.json);

  const plan = await planSplit(makeClient(config), staged, { consent });
  const lines = ['Proposed commit sequence'];
  for (const [index, group] of plan.groups.entries()) {
    lines.push('', `${index + 1}. ${group.message}`, group.reason, ...group.files.map((file) => `- ${file}`));
    if (group.dependsOn.length) lines.push(`Depends on ${group.dependsOn.join(', ')}`);
  }
  writeResult(output, argv.json, plan, lines);
  if (argv.json || argv.dryRun || !input.isTTY) return 0;

  const reply = (await question(`Create ${plan.groups.length} local commits using this plan? [y/N] `)).trim().toLowerCase();
  if (!['y', 'yes'].includes(reply)) return cancelled(output, false);
  const result = await executeSplit(plan, staged.state);
  for (const commit of result.commits) output.write(`[Groot commit ${commit.commitID.slice(0, 8)}] ${commit.message}\n`);
  return 0;
}

async function runResolve({ argv, config, repo, input, output, question, makeClient }) {
  const { readMergeState, applyMergeResolution } = require('../controllers/merge');
  const state = await readMergeState();
  if (!state) throw new Error('Start a merge with groot merge <branch> before requesting assistance.');
  const { regions, omitted } = await selectRegions(repo, state, {
    selectedPath: argv.path, selectedRegion: argv.region, maxContextBytes: config.maxContextBytes,
  });
  if (!regions.length) {
    const message = 'No unresolved regions are eligible for AI assistance. Use groot merge-take for a manual choice.';
    writeResult(output, argv.json, { omitted, message }, [message]);
    return 0;
  }

  assertProviderReady(config);
  const consent = await askForExternalConsent({
    argv, config, input, question, description: `${regions.length} filtered conflict region(s)`,
  });
  if (config.external && !consent) return cancelled(output, argv.json);

  const client = makeClient(config);
  const proposals = [];
  for (const region of regions) {
    const proposal = await proposeResolution(client, region, { consent });
    proposals.push({ path: region.path, region: region.index, ...proposal });
    if (!argv.json) {
      const { base, ours, theirs } = region.context;
      output.write([
        `${region.path} · region ${region.index}`,
        'Base', base, 'Current branch', ours, 'Incoming branch', theirs,
        'Proposed replacement', proposal.resolution, proposal.explanation,
        ...proposal.possibleLoss.map((line) => `Possible loss — ${line}`),
        '',
      ].join('\n'));
    }

    if (argv.json || argv.dryRun || !input.isTTY) continue;
    const reply = (await question('Record this proposal as the resolution for this region? [y/N] ')).trim().toLowerCase();
    if (['y', 'yes'].includes(reply)) {
      await applyMergeResolution(state.id, region.path, region.index, { text: proposal.resolution }, { approved: true });
      output.write('Resolution recorded. Run groot merge-finish --apply once all regions are resolved.\n');
    }
  }
  if (argv.json) writeResult(output, true, { proposals, omitted }, []);
  else if (omitted) output.write(`${omitted} region(s) omitted by the privacy, input-size or per-run limits.\n`);
  return 0;
}

async function runSearch({ argv, config, repo, input, output, question, env }) {
  const consent = await askForExternalConsent({
    argv, config, input, question, description: 'the search query and filtered commit summaries',
  });
  if (config.external && !consent) return cancelled(output, argv.json);
  const result = await searchCommits(repo, config, argv.query, {
    consent, env, rebuild: argv.rebuild, limit: argv.limit, model: argv.embeddingModel,
  });
  const lines = [result.matches.length ? 'Matching Groot commits' : 'No matching Groot commits found.'];
  if (result.warning) lines.unshift(result.warning);
  for (const match of result.matches) {
    lines.push(`${match.id.slice(0, 8)}  ${match.date}  ${match.score.toFixed(3)}  ${match.message}`);
    const evidence = [...match.evidence.terms, ...match.evidence.paths];
    if (evidence.length) lines.push(`  ${evidence.join(' · ')}`);
  }
  lines.push(`Indexed ${result.index.indexed} commits · ${result.index.reused} reused · ${Math.round(result.elapsedMs)} ms`);
  if (result.index.limited) lines.push(`History search was limited to ${result.index.scanned} snapshots.`);
  if (!result.index.persisted) lines.push('The local index was busy. This search returned results without updating it.');
  writeResult(output, argv.json, result, lines);
  return 0;
}

function cancelled(output, json) {
  writeResult(output, json, { cancelled: true }, ['Cancelled.']);
  return 0;
}

module.exports = { runSplit, runResolve, runSearch };
