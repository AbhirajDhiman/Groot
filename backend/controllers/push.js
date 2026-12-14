const fs = require('node:fs/promises');
const path = require('node:path');
const { ensureRepoRoot, isEnvSecret, withRepositoryLock } = require('../utils/repoUtils');
const { commitIdPattern, localManifest, publishSnapshot, remoteFor } = require('../utils/s3Repository');

async function pushChanges(options = {}) {
  try {
    const { grootDir } = await ensureRepoRoot();
    return await withRepositoryLock(grootDir, async () => {
      const remote = await remoteFor(grootDir, options.remote);
      if (!remote.prefix) throw new Error('Specify the shared repository name with --remote or GROOT_S3_REMOTE.');
      const commitsDir = path.join(grootDir, 'commits');
      const entries = await fs.readdir(commitsDir, { withFileTypes: true });
      const manifests = new Map();
      for (const entry of entries) {
        if (entry.isDirectory() && commitIdPattern.test(entry.name)) {
          manifests.set(entry.name, await localManifest(commitsDir, entry.name));
        }
      }

      for (const { files } of manifests.values()) {
        if (files.some((file) => isEnvSecret(path.posix.basename(file.path)))) {
          throw new Error('A local snapshot contains an environment file. Remove it from the history before pushing. Local snapshots were kept.');
        }
      }
      let uploadedCount = 0;
      const published = new Set();
      const visiting = new Set();
      async function publish(id) {
        if (published.has(id) || !manifests.has(id)) return;
        if (visiting.has(id)) throw new Error('Local commit history contains a cycle.');
        visiting.add(id);
        const manifest = manifests.get(id);
        await publish(manifest.metadata.parent);
        uploadedCount += await publishSnapshot(remote, commitsDir, manifest);
        visiting.delete(id);
        published.add(id);
      }
      for (const id of manifests.keys()) await publish(id);
      console.log(`Verified ${published.size} commit snapshots in S3 (${uploadedCount} new file objects).`);
      return { success: true, uploadedCount, commitCount: published.size };
    });
  } catch (error) {
    console.error('Push failed:', error.message);
    return { success: false, error: error.message };
  }
}

module.exports = { pushChanges };
