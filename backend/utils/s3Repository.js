const fs = require('node:fs/promises');
const { createReadStream, createWriteStream } = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { s3, S3_BUCKET } = require('../config/aws-config');
const { getRelativeFiles, readJson } = require('./repoUtils');

const commitIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const digestPattern = /^[0-9a-f]{64}$/;

async function remoteFor(grootDir, remote) {
  const config = await readJson(path.join(grootDir, 'config.json'), {});
  const bucket = config.bucket || S3_BUCKET;
  const name = remote || process.env.GROOT_S3_REMOTE || config.remote;
  if (!bucket) throw new Error('Configure an S3 bucket before syncing.');
  if (name && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(name)) {
    throw new Error('Use a remote name with letters, numbers, dots, underscores, or hyphens.');
  }
  return { Bucket: bucket, prefix: name ? `groot/v2/${name}/` : '' };
}

async function* listKeys(Bucket, Prefix) {
  let ContinuationToken;
  do {
    const page = await s3.listObjectsV2({ Bucket, Prefix, ContinuationToken }).promise();
    for (const item of page.Contents || []) yield item.Key;
    ContinuationToken = page.NextContinuationToken;
    if (page.IsTruncated && !ContinuationToken) throw new Error('S3 returned an incomplete listing.');
  } while (ContinuationToken);
}

function safeFile(relative) {
  if (typeof relative !== 'string' || relative === 'commit.json' ||
      /[\\:\u0000-\u001f\u007f]/.test(relative) ||
      relative.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new Error('A snapshot contains an invalid file path.');
  }
  return relative;
}

function validateMetadata(metadata, id) {
  if (!metadata || metadata.commitID !== id || !commitIdPattern.test(id) ||
      (metadata.parent != null && !commitIdPattern.test(metadata.parent)) ||
      !Array.isArray(metadata.files) || !Number.isFinite(Date.parse(metadata.date))) {
    throw new Error(`Commit ${id} has invalid metadata.`);
  }
  const files = metadata.files.map(safeFile).sort();
  if (new Set(files).size !== files.length) throw new Error(`Commit ${id} has duplicate paths.`);
  return files;
}

async function hashFile(filename) {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(filename)) {
    size += chunk.length;
    hash.update(chunk);
  }
  return { sha256: hash.digest('hex'), size };
}

async function localManifest(commitsDir, id) {
  const folder = path.join(commitsDir, id);
  const metadata = JSON.parse(await fs.readFile(path.join(folder, 'commit.json'), 'utf8'));
  const expected = validateMetadata(metadata, id);
  const actual = (await getRelativeFiles(folder, folder, []))
    .map((filename) => filename.split(path.sep).join('/')).filter((filename) => filename !== 'commit.json').sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`Commit ${id} has missing or unexpected files.`);
  const files = [];
  for (const filename of actual) files.push({ path: filename, ...await hashFile(path.join(folder, filename)) });
  return { version: 2, metadata, files };
}

async function readManifest(Bucket, Key, id) {
  const response = await s3.getObject({ Bucket, Key }).promise();
  const manifest = JSON.parse(response.Body.toString('utf8'));
  const paths = validateMetadata(manifest.metadata, id);
  if (manifest.version !== 2 || !Array.isArray(manifest.files) ||
      manifest.files.some((file) => !file || !digestPattern.test(file.sha256) ||
        !Number.isSafeInteger(file.size) || file.size < 0) ||
      JSON.stringify(manifest.files.map((file) => file.path)) !== JSON.stringify(paths)) {
    throw new Error(`Commit ${id} has an invalid S3 manifest.`);
  }
  return manifest;
}

async function putOnce(params, verifyExisting) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const Body = params.openBody();
    const { openBody, ...request } = params;
    try {
      await s3.putObject({ ...request, Body, IfNoneMatch: '*' }).promise();
      return true;
    } catch (error) {
      if (error.statusCode === 412 || error.code === 'PreconditionFailed') {
        await verifyExisting();
        return false;
      }
      if (error.statusCode !== 409 || attempt === 2) throw error;
    } finally {
      if (typeof Body.destroy === 'function') Body.destroy();
    }
  }
}

async function publishSnapshot(remote, commitsDir, manifest) {
  const { Bucket, prefix } = remote;
  const id = manifest.metadata.commitID;
  let transferred = 0;
  for (const file of manifest.files) {
    const Key = `${prefix}blobs/${file.sha256}`;
    if (await putOnce({
      Bucket, Key, ContentLength: file.size, Metadata: { sha256: file.sha256 },
      ChecksumSHA256: Buffer.from(file.sha256, 'hex').toString('base64'),
      openBody: () => createReadStream(path.join(commitsDir, id, file.path)),
    }, async () => {
      const existing = await s3.headObject({ Bucket, Key }).promise();
      if (existing.ContentLength !== file.size || existing.Metadata?.sha256 !== file.sha256) {
        throw new Error(`Stored file checksum metadata differs for ${file.path}.`);
      }
    })) transferred++;
  }

  const Key = `${prefix}commits/${id}.json`;
  const body = Buffer.from(JSON.stringify(manifest));
  await putOnce({ Bucket, Key, ContentType: 'application/json', openBody: () => body }, async () => {
    const existing = await readManifest(Bucket, Key, id);
    if (JSON.stringify(existing) !== body.toString('utf8')) throw new Error(`Commit ${id} already exists with different contents.`);
  });
  return transferred;
}

async function downloadFile(Bucket, Key, destination, expected) {
  const hash = createHash('sha256');
  let size = 0;
  const meter = new Transform({
    transform(chunk, encoding, callback) {
      size += chunk.length;
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await pipeline(s3.getObject({ Bucket, Key }).createReadStream(), meter, createWriteStream(destination, { flags: 'wx' }));
  const sha256 = hash.digest('hex');
  if (expected && (size !== expected.size || sha256 !== expected.sha256)) {
    throw new Error(`Checksum mismatch for ${expected.path}.`);
  }
  return { size, sha256 };
}

async function installSnapshot(grootDir, manifest, copyFiles) {
  const id = manifest.metadata.commitID;
  const commitsDir = path.join(grootDir, 'commits');
  const destination = path.join(commitsDir, id);
  let existing;
  try { existing = await fs.lstat(destination); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }

  if (existing && manifest.files) {
    if (!existing.isDirectory() || JSON.stringify(await localManifest(commitsDir, id)) !== JSON.stringify(manifest)) {
      throw new Error(`Local commit ${id} differs from S3. Both copies were preserved.`);
    }
    return 0;
  }

  const stage = await fs.mkdtemp(path.join(grootDir, 'incoming-'));
  try {
    const expected = await copyFiles(stage);
    await fs.writeFile(path.join(stage, 'commit.json'), JSON.stringify(manifest.metadata, null, 2), { flag: 'wx' });
    if (existing) {
      const downloaded = { version: 2, metadata: manifest.metadata, files: expected };
      if (!existing.isDirectory() || JSON.stringify(await localManifest(commitsDir, id)) !== JSON.stringify(downloaded)) {
        throw new Error(`Local commit ${id} differs from legacy S3 storage. Both copies were preserved.`);
      }
      return 0;
    }
    await fs.rename(stage, destination);
    return expected.length;
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
}

module.exports = {
  commitIdPattern, downloadFile, installSnapshot, listKeys, localManifest,
  publishSnapshot, readManifest, remoteFor, validateMetadata,
};
