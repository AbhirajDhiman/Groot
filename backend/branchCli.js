const path = require('node:path');
const { redactSecrets, readBoundedFile } = require('./ai/core/privacy');
const { validateResolvedFile } = require('./ai/services/conflictResolver');
const { ensureRepoRoot } = require('./utils/repoUtils');

function print(value, json) {
  console.log(json ? JSON.stringify(value, null, 2) : value);
}

function safeDisplay(value) {
  return redactSecrets(String(value)).replace(/[\p{Cc}\p{Cf}]/gu, ' ');
}

function handler(operation) {
  return async (argv) => {
    try {
      await operation(require('./controllers/merge'), argv);
    } catch (error) {
      console.error('Groot: ' + safeDisplay(error.message));
      process.exitCode = 1;
    }
  };
}

async function pending(engine) {
  const state = await engine.readMergeState();
  if (!state) throw new Error('No merge is pending.');
  return state;
}

function currentConflicts(state) {
  return state.conflicts.map(({ path: filename, kind, regions }) => ({
    path: safeDisplay(filename), kind, regions: regions.map(({ index, resolved }) => ({ index, resolved })),
  }));
}

function useApply(yargs) {
  return yargs.option('apply', { type: 'boolean', description: 'Explicitly authorize the local change' });
}

function requireApply(argv) {
  if (!argv.apply) throw new Error('Pass --apply to authorize this local change.');
}

function textArg(yargs, name) {
  return yargs.positional(name, { type: 'string' });
}

function registerBranchCommands(parser) {
  return parser
    .command('branch [name]', 'List local branches or create one at HEAD', (y) =>
      textArg(y, 'name').option('json', { type: 'boolean' }), handler(async (engine, argv) => {
      if (argv.name) {
        const result = await engine.createBranch(argv.name);
        print(argv.json ? result : 'Created branch ' + safeDisplay(argv.name) + '.', argv.json);
      } else {
        const result = await engine.listBranches();
        print(argv.json ? result : result.branches.map(({ name, head }) =>
          `${name === result.active ? '*' : ' '} ${safeDisplay(name)} ${head?.slice(0, 8) || '(empty)'}`).join('\n'), argv.json);
      }
    }))
    .command('switch <name>', 'Switch branches with explicit approval', (y) =>
      useApply(textArg(y, 'name')), handler(async (engine, argv) => {
      requireApply(argv);
      await engine.switchBranch(argv.name, { approved: true });
      print('Switched to ' + safeDisplay(argv.name) + '.');
    }))
    .command('merge <name>', 'Prepare a three-way merge from a local branch', (y) =>
      textArg(y, 'name').option('json', { type: 'boolean' }), handler(async (engine, argv) => {
      const result = await engine.startMerge(argv.name);
      if (result.status === 'up-to-date') {
        print(argv.json ? { status: result.status } : 'Current branch already contains the incoming history.', argv.json);
        return;
      }
      const state = await pending(engine);
      const conflicts = currentConflicts(state);
      const lines = conflicts.map(({ path: name, regions }) => `${name} · unresolved regions ${regions.map(({ index }) => index).join(', ')}`);
      print(argv.json ? { status: result.status, id: state.id, conflicts } : conflicts.length
        ? ['Resolve the following conflicts with groot ai resolve or groot merge-take.', ...lines].join('\n')
        : 'No conflicts. Run groot merge-finish --apply to save the merge.', argv.json);
    }))
    .command('merge-take <path> <region> <side>', 'Record the current or incoming side for a conflict', (y) =>
      useApply(textArg(y, 'path').positional('region', { type: 'number' })
        .positional('side', { choices: ['ours', 'theirs'], type: 'string' })), handler(async (engine, argv) => {
      requireApply(argv);
      const state = await pending(engine);
      await engine.applyMergeResolution(state.id, argv.path, argv.region, { take: argv.side }, { approved: true });
      print('Resolution recorded.');
    }))
    .command('merge-edit <path> <region> <file>', 'Record edited replacement text from a file in the workspace', (y) =>
      useApply(textArg(textArg(y, 'path'), 'file').positional('region', { type: 'number' })), handler(async (engine, argv) => {
      requireApply(argv);
      const state = await pending(engine);
      const { rootDir } = await ensureRepoRoot();
      const filename = path.relative(rootDir, path.resolve(argv.file)).split(path.sep).join('/');
      const maxBytes = 24 * 1024;
      const contents = await readBoundedFile(rootDir, filename, maxBytes);
      if (!contents || contents.length > maxBytes || contents.includes(0)) {
        throw new Error('Use a regular UTF-8 replacement file of at most 24 KiB inside the workspace.');
      }
      let replacement;
      try {
        replacement = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(contents);
      } catch {
        throw new Error('The replacement file must be UTF-8.');
      }
      await engine.applyMergeResolution(state.id, argv.path, argv.region, { text: replacement }, { approved: true });
      print('Edited resolution recorded.');
    }))
    .command('merge-finish', 'Validate and save the pending merge', (y) =>
      useApply(y.option('message', { type: 'string' }).option('json', { type: 'boolean' })), handler(async (engine, argv) => {
      requireApply(argv);
      const state = await pending(engine);
      const result = await engine.finishMerge(state.id, {
        approved: true,
        message: argv.message,
        validateFile: validateResolvedFile,
      });
      print(argv.json ? result : 'Merge committed as ' + result.commitID.slice(0, 8) + '.', argv.json);
    }))
    .command('merge-abort', 'Discard a pending merge preview', useApply, handler(async (engine, argv) => {
      requireApply(argv);
      const state = await pending(engine);
      await engine.abortMerge(state.id, { approved: true });
      print('Merge preview discarded.');
    }));
}

module.exports = { registerBranchCommands };
