const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createPathFilter, redactSecrets } = require('../core/privacy');
const { generateVerified, list, object, text } = require('../core/responseValidator');

const conflictMarker = /^(?:<{7}|={7}|>{7}|\|{7})(?:\s|$)/m;
const limit = 24 * 1024;
const maxRegionsPerRequest = 8;

const sourceText = {
  schema: { type: 'string' },
  read(value) {
    if (typeof value !== 'string' || Buffer.byteLength(value) > limit ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value) ||
        conflictMarker.test(value) || redactSecrets(value.replace(/\r\n/g, '\n')) !== value.replace(/\r\n/g, '\n')) {
      throw new Error('Unsafe proposed content.');
    }
    return value;
  },
};
const responseShape = object({
  resolution: sourceText,
  explanation: text(500),
  possibleLoss: list(text(300), 4),
});

async function selectRegions(repo, state, { selectedPath, selectedRegion, maxContextBytes }) {
  if (selectedRegion !== undefined && !selectedPath) throw new Error('Use --path with --region.');
  const skip = await createPathFilter(repo.rootDir);
  const matching = state.conflicts.filter((conflict) => !selectedPath || conflict.path === selectedPath);
  if (selectedPath && !matching.length) throw new Error('That file has no recorded conflicts in this merge.');
  const proposals = [];
  let omitted = 0;
  let found = false;
  for (const conflict of matching) {
    for (const region of conflict.regions) {
      if (selectedRegion !== undefined && region.index !== selectedRegion) continue;
      found = true;
      if (region.resolved) continue;

      const context = {
        path: conflict.path,
        startLine: region.startLine,
        base: region.base,
        ours: region.ours,
        theirs: region.theirs,
        before: region.before,
        after: region.after,
      };
      const parts = [context.base, context.ours, context.theirs, context.before, context.after];
      // Withhold the whole region when redaction would change its contents. A
      // replacement based on redacted code could overwrite the original secret.
      if (conflict.kind !== 'text' || skip(conflict.path) || parts.some((part) => {
        if (typeof part !== 'string') return true;
        const normalized = part.replace(/\r\n/g, '\n');
        return redactSecrets(normalized) !== normalized;
      }) || Buffer.byteLength(JSON.stringify(context)) > Math.min(maxContextBytes, limit) ||
        proposals.length >= maxRegionsPerRequest) {
        omitted++;
        continue;
      }
      proposals.push({ path: conflict.path, index: region.index, context });
    }
  }
  if (selectedRegion !== undefined && !found) throw new Error('That region does not exist in the selected file.');
  return { regions: proposals, omitted };
}

async function proposeResolution(client, region, { consent } = {}) {
  return generateVerified(client, {
    shape: responseShape,
    instruction: [
      'Suggest a replacement for only the shown unresolved merge region.',
      'The deterministic merge will keep nearby before and after lines unchanged.',
      'Preserve both sides where compatible. Explain any behavior that could be lost and any uncertainty.',
      'Return raw replacement text, including its indentation and final newline when appropriate.',
      'Do not include Markdown fences, context lines or conflict markers.',
    ].join(' '),
    context: region.context,
    consent,
  });
}

function validateResolvedFile(filename, bytes) {
  const extension = path.extname(filename).toLowerCase();
  if (!['.json', '.js', '.mjs', '.cjs'].includes(extension)) return;
  const source = bytes.toString('utf8');
  try {
    if (extension === '.json') {
      JSON.parse(source);
      return;
    }
    // The fixed Node invocation parses from stdin. It does not execute repository code.
    const modes = extension === '.js' ? ['commonjs', 'module'] : [extension === '.mjs' ? 'module' : 'commonjs'];
    if (modes.some((mode) => spawnSync(process.execPath, ['--check', '--input-type=' + mode], {
      input: source, env: {}, stdio: ['pipe', 'ignore', 'ignore'], timeout: 5000,
    }).status === 0)) return;
  } catch {
    // Report a safe diagnostic without printing source or arbitrary stderr.
  }
  throw new Error('Merge syntax check failed for ' + filename + '. Update or replace its resolution and retry.');
}

module.exports = { proposeResolution, selectRegions, validateResolvedFile };
