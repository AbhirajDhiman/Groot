const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');

const ignoredNames = new Set([
  '.groot', '.grootaiignore', '.git', '.simplegit', '.hg', '.svn',
  '.aws', '.ssh', '.gnupg', '.npmrc', '.pypirc', '.netrc', '.docker',
  '.kube', '.envrc', '.ds_store', '.terraform', '.cache', '.next',
  '.nuxt', 'node_modules', 'dist', 'build', 'coverage', 'vendor',
  'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock',
]);
const privateName = /(?:^|[._-])(?:credentials?|secrets?|passwords?|tokens?|private[-_]?keys?)(?:[._-]|$)/i;
const privateFile = /^(?:\.env(?:\.|$)|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.|$))|\.(?:pem|key|pfx|p12|jks|keystore|tfstate)(?:\.|$)/i;
const unsafeCharacters = /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u;
const credentialName = /(?:api[_-]?key|access[_-]?key|passwd|password|token|secret|credential|(?:^|_)(?:pwd|private_key|mongo(?:db)?_uri|database_url|db_url|connection_string)(?:$|_))/i;
const privateAssignment = /\b([\w.-]{0,64}(?:api[_-]?key|access[_-]?key|password|passwd|pwd|token|secret|credential|private[_-]?key|mongo(?:db)?[_-]?uri|database[_-]?url|db[_-]?url|connection[_-]?string)s?["']?[ \t]{0,12}[:=][ \t]{0,12})(?:\[REDACTED\]|"(?:\\[^\r\n]|[^"\\\r\n])*"|'(?:\\[^\r\n]|[^'\\\r\n])*'|`(?:\\[\s\S]|[^`\\])*(?:`|$)|[^\s,;#&}\]]+)/gi;
const privateToken = /\b(?:AKIA[A-Z0-9]{16}|ASIA[A-Z0-9]{16}|AIza[\w-]{35}|gh[pousr]_[\w]{20,}|github_pat_[\w]{20,}|sk-[\w-]{20,}|xox[abprs]-[\w-]{10,}|eyJ[\w-]{5,}\.eyJ[\w-]{5,}\.[\w-]{8,})\b/g;
const maxIgnoreBytes = 16 * 1024;

function pathSegments(relativePath) {
  if (typeof relativePath !== 'string' || !relativePath || relativePath.length > 1024 ||
      path.posix.isAbsolute(relativePath) || path.win32.isAbsolute(relativePath) ||
      relativePath.includes('\\') || relativePath.includes(':') || unsafeCharacters.test(relativePath)) return null;
  const segments = relativePath.split('/');
  return segments.some((part) => !part || part === '.' || part === '..') ? null : segments;
}

function replaceSecret(value) {
  // Preserve source line positions for review and evidence references.
  return '[REDACTED]' + (value.match(/\n/g) || []).join('');
}

function redactSecrets(text, env = process.env) {
  let redacted = text.replace(/\u001b\][^\r\n\u0007]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, '')
    .replace(/-----BEGIN [^-\r\n]{0,64}PRIVATE KEY-----[\s\S]*?(?:-----END [^-\r\n]{0,64}PRIVATE KEY-----|$)/g, replaceSecret);

  const knownSecrets = Object.entries(env)
    .filter(([name, value]) => credentialName.test(name) && typeof value === 'string' && value.trim().length >= 6)
    .map(([, value]) => value)
    .sort((a, b) => b.length - a.length);
  for (const value of new Set(knownSecrets)) {
    redacted = redacted.replaceAll(value, () => replaceSecret(value));
    const trimmed = value.trim();
    if (trimmed !== value) redacted = redacted.replaceAll(trimmed, () => replaceSecret(trimmed));
  }

  return redacted
    .replace(/\b([a-z][a-z\d+.-]*:\/\/)[^\s<>/"'`]+@/gi, '$1[REDACTED]@')
    .replace(/\b((?:bearer|basic)\s+)[\w+./=-]{6,}/gi, '$1[REDACTED]')
    .replace(privateToken, '[REDACTED]')
    .replace(/^([ \t]{0,60}["']?[\w.-]{0,64}(?:secret|token|password|api[_-]?key|private[_-]?key)["']? *: *)(?:[|>][-+]? *(?:\n[ \t]+[^\n]*)+)/gim,
      (match, prefix) => prefix + replaceSecret(match.slice(prefix.length)))
    .replace(privateAssignment, (match, prefix) => prefix + replaceSecret(match.slice(prefix.length)));
}

/**
 * Reads up to maxBytes + 1 bytes of a rooted regular file. Rejects symlinks,
 * hardlinks and non-files. Callers can discard an oversized result or take
 * a bounded sample from it.
 */
async function readBoundedFile(rootDir, relativePath, maxBytes) {
  const parts = pathSegments(relativePath);
  if (!parts) return null;
  const root = await fs.realpath(rootDir);
  const filename = path.join(root, ...parts);
  if (await fs.realpath(filename) !== filename) return null;

  const file = await fs.open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stats = await file.stat();
    if (!stats.isFile() || stats.nlink !== 1 || await fs.realpath(filename) !== filename) return null;
    const linked = await fs.lstat(filename);
    if (!linked.isFile() || stats.ino !== linked.ino || stats.dev !== linked.dev) return null;
    const bytes = Buffer.alloc(Math.min(stats.size + 1, maxBytes + 1));
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    return bytes.subarray(0, length);
  } finally {
    await file.close();
  }
}

async function createPathFilter(rootDir) {
  let contents;
  try {
    contents = await readBoundedFile(rootDir, '.grootaiignore', maxIgnoreBytes);
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('Unable to read .grootaiignore as a regular UTF-8 file.');
    const configured = await fs.lstat(path.join(rootDir, '.grootaiignore')).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (configured) throw new Error('Unable to follow .grootaiignore. Use a regular file.');
  }
  if (contents === null) throw new Error('Unable to read .grootaiignore. Use a regular file.');
  if (contents?.length > maxIgnoreBytes) throw new Error('.grootaiignore exceeds 16 KiB.');

  let config = '';
  if (contents) {
    try {
      config = new TextDecoder('utf-8', { fatal: true }).decode(contents);
    } catch {
      throw new Error('.grootaiignore must be UTF-8.');
    }
  }
  const patterns = config.split(/\r?\n/).map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
  if (patterns.length > 128 || patterns.some((line) =>
    line.startsWith('!') || line.length > 160 || unsafeCharacters.test(line) ||
    /[\\{}]/.test(line) || /(?:[!?+*@]\()/.test(line) ||
    /(^|\/)\.\.(?:\/|$)/.test(line) || line.includes('//'))) {
    throw new Error('.grootaiignore contains an unsupported pattern. Use positive POSIX globs without braces.');
  }

  const rules = patterns.map((line) => {
    const pattern = line.replace(/^\//, '').replace(/\/$/, '');
    return { pattern, basename: !line.startsWith('/') && !pattern.includes('/') };
  });

  return (relativePath) => {
    const parts = pathSegments(relativePath);
    if (!parts || redactSecrets(relativePath) !== relativePath ||
        parts.some((part) => ignoredNames.has(part.toLowerCase()) ||
          privateName.test(part) || privateFile.test(part))) return true;
    for (const { pattern, basename } of rules) {
      let prefix = '';
      for (const part of parts) {
        prefix = prefix ? `${prefix}/${part}` : part;
        if (path.posix.matchesGlob(basename ? part : prefix, pattern)) return true;
      }
    }
    return false;
  };
}

module.exports = { createPathFilter, redactSecrets, readBoundedFile };
