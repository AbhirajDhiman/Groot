const mongoose = require('mongoose');
const Repository = require('../models/repoModel');
const User = require('../models/userModel');
const Issue = require('../models/issueModel');
const Commit = require('../models/commitModel');
const { withLatestCommit } = require('../utils/repositoryCommits');
const readableRepositories = require('../utils/repositoryAccess');

async function withRepositoryIssues(repositories) {
  if (!repositories.length) return repositories;
  const issues = await Issue.find({ repository: { $in: repositories.map((repo) => repo._id) } }).lean();
  const byRepository = new Map(repositories.map((repo) => [String(repo._id), []]));
  for (const issue of issues) byRepository.get(String(issue.repository)).push(issue);
  return repositories.map((repo) => ({ ...repo, issues: byRepository.get(String(repo._id)) }));
}


/**
 * Creates a new remote repository entry in Groot.
 */
async function createRepository(req, res) {
  const { name, description, visibility, content, issues } = req.body || {};

  try {
    if (!name || typeof name !== 'string' || name.trim().length === 0) {
      return res.status(400).json({ error: 'Repository name is required' });
    }

    if (issues !== undefined && (!Array.isArray(issues) || issues.length)) {
      return res.status(400).json({ error: 'Create issues from the repository after it has been saved.' });
    }

    const ownerId = req.user.id;
    if (!ownerId || !mongoose.Types.ObjectId.isValid(ownerId)) {
      return res.status(400).json({ error: 'Valid Owner User ID is required' });
    }

    const user = await User.findById(ownerId);
    if (!user) {
      return res.status(404).json({ error: 'Owner user does not exist' });
    }

    const existingRepo = await Repository.findOne({ name: name.trim() });
    if (existingRepo) {
      return res.status(400).json({ error: `Repository with name "${name.trim()}" already exists` });
    }

    const newRepository = new Repository({
      name: name.trim(),
      description: description || '',
      visibility: visibility !== undefined ? visibility : true,
      owner: ownerId,
      content: Array.isArray(content) ? content : [],
    });

    const savedRepo = await newRepository.save();

    // Link repo to owner's repositories array
    user.repositories.push(savedRepo._id);
    await user.save();

    res.status(201).json({
      message: 'Groot repository created successfully!',
      repositoryID: savedRepo._id,
      repository: savedRepo,
    });
  } catch (err) {
    console.error('Error creating repository:', err);
    res.status(500).json({ error: 'Server error during repository creation', details: err.message });
  }
}

/**
 * Retrieves all repositories with owner and issues populated.
 */
async function getAllRepositories(req, res) {
  try {
    const repositories = await Repository.find({ visibility: true })
      .populate('owner', 'username avatarVersion').lean();

    res.json(await withLatestCommit(await withRepositoryIssues(repositories)));
  } catch (err) {
    console.error('Error fetching repositories:', err);
    res.status(500).json({ error: 'Server error fetching repositories', details: err.message });
  }
}

/**
 * Retrieves a repository by its unique ObjectId.
 */
async function fetchRepositoryById(req, res) {
  const { id } = req.params;

  try {
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: 'Invalid Repository ID format' });
    }

    const repository = await Repository.findOne({ _id: id, ...readableRepositories(req.user?.id) })
      .select('+collaborators +contributors')
      .populate('owner', 'username avatarVersion');

    if (!repository) {
      return res.status(404).json({ error: 'Repository not found' });
    }

    const result = repository.toObject();
    const isOwner = String(repository.owner?._id) === req.user?.id;
    const contributors = new Set(repository.contributors.map(String));
    const isCollaborator = repository.collaborators.some((id) => String(id) === req.user?.id);
    result.canCommit = isOwner || (isCollaborator && contributors.has(req.user.id));
    delete result.collaborators;
    delete result.contributors;
    if (isOwner) {
      const access = await Repository.findById(id).select('+collaborators +invitations')
        .populate('collaborators', 'username avatarVersion')
        .populate('invitations.recipient', 'username avatarVersion');
      result.collaborators = (access?.collaborators || []).map((user) => ({
        ...user.toObject(), canCommit: contributors.has(String(user._id)),
      }));
      result.invitations = (access?.invitations || []).filter(({ recipient }) => recipient);
    }
    const [response] = await withRepositoryIssues([result]);
    res.json(response);
  } catch (err) {
    console.error('Error fetching repository:', err);
    res.status(500).json({ error: 'Server error fetching repository', details: err.message });
  }
}

/**
 * Retrieves a repository by its name.
 */
async function fetchRepositoryByName(req, res) {
  const { name } = req.params;

  try {
    if (!name) {
      return res.status(400).json({ error: 'Repository name parameter is required' });
    }

    const repository = await Repository.findOne({ name: name.trim(), ...readableRepositories(req.user?.id) })
      .populate('owner', 'username avatarVersion');

    if (!repository) {
      return res.status(404).json({ error: `Repository "${name}" not found` });
    }

    const [response] = await withRepositoryIssues([repository.toObject()]);
    res.json(response);
  } catch (err) {
    console.error('Error fetching repository by name:', err);
    res.status(500).json({ error: 'Server error fetching repository', details: err.message });
  }
}

/**
 * Retrieves all repositories owned by a specific user.
 */
async function fetchRepositoriesForCurrentUser(req, res) {
  const { userID } = req.params;

  try {
    if (!mongoose.Types.ObjectId.isValid(userID)) {
      return res.status(400).json({ error: 'Invalid User ID format' });
    }

    const includeShared = req.query.includeShared === 'true' && userID === req.user?.id;
    const filter = includeShared
      ? { $or: [{ owner: userID }, { collaborators: userID }] }
      : { owner: userID, ...readableRepositories(req.user?.id) };
    const repositories = await Repository.find(filter)
      .populate('owner', 'username avatarVersion').lean();

    res.json({
      message: 'Repositories fetched successfully',
      count: repositories.length,
      repositories: await withLatestCommit(await withRepositoryIssues(repositories)),
    });
  } catch (err) {
    console.error('Error fetching user repositories:', err);
    res.status(500).json({ error: 'Server error fetching user repositories', details: err.message });
  }
}

/**
 * Updates repository metadata (content, description).
 */
async function updateRepositoryById(req, res) {
  const { id } = req.params;
  const { content, description } = req.body;

  try {
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: 'Invalid Repository ID format' });
    }

    const repository = await Repository.findOne({ _id: id, owner: req.user.id });
    if (!repository) {
      return res.status(404).json({ error: 'Repository not found' });
    }

    if (content !== undefined) {
      if (Array.isArray(content)) {
        repository.content = content;
      } else {
        repository.content.push(content);
      }
    }

    if (description !== undefined) {
      repository.description = description;
    }

    const updatedRepository = await repository.save();

    res.json({
      message: 'Repository updated successfully!',
      repository: updatedRepository,
    });
  } catch (err) {
    console.error('Error updating repository:', err);
    res.status(500).json({ error: 'Server error updating repository', details: err.message });
  }
}

/**
 * Toggles public/private repository visibility.
 */
async function toggleVisibilityById(req, res) {
  const { id } = req.params;

  try {
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: 'Invalid Repository ID format' });
    }

    const repository = await Repository.findOne({ _id: id, owner: req.user.id });
    if (!repository) {
      return res.status(404).json({ error: 'Repository not found' });
    }

    repository.visibility = !repository.visibility;
    const updatedRepository = await repository.save();

    res.json({
      message: `Repository visibility updated to ${updatedRepository.visibility ? 'Public' : 'Private'}`,
      repository: updatedRepository,
    });
  } catch (err) {
    console.error('Error toggling repository visibility:', err);
    res.status(500).json({ error: 'Server error toggling visibility', details: err.message });
  }
}

/**
 * Deletes repository and cleans up references.
 */
async function deleteRepositoryById(req, res) {
  const { id } = req.params;
  if (!mongoose.isObjectIdOrHexString(id)) {
    return res.status(400).json({ error: 'Invalid repository ID.' });
  }

  try {
    const owner = req.user.id;
    const repository = await Repository.findOne({ _id: id, owner }).select('name').lean();
    if (!repository) return res.status(404).json({ error: 'Repository not found.' });
    if (req.body?.confirmation !== `delete ${repository.name}`) {
      return res.status(400).json({ error: 'Type the exact confirmation phrase to delete this repository.' });
    }

    const filter = { _id: id, owner, name: repository.name };
    const remove = (session) => Repository.findOneAndDelete(filter, { session }).collation({ locale: 'simple' });
    const cleanups = [
      (session) => User.updateMany(
        { $or: [{ repositories: id }, { starRepos: id }] },
        { $pull: { repositories: id, starRepos: id } },
        { session },
      ),
      (session) => Issue.deleteMany({ repository: id }, { session }),
      (session) => Commit.deleteMany({ repository: id }, { session }),
    ];

    // A standalone development MongoDB cannot run a multi-document transaction.
    const topology = await mongoose.connection.db.admin().command({ hello: 1 });
    let removed;
    let cleanupIncomplete = false;
    if (topology.setName || topology.msg === 'isdbgrid') {
      await mongoose.connection.transaction(async (session) => {
        removed = await remove(session);
        if (removed) for (const cleanup of cleanups) await cleanup(session);
      });
    } else {
      removed = await remove();
      if (removed) {
        const results = await Promise.allSettled(cleanups.map((cleanup) => cleanup()));
        cleanupIncomplete = results.some(({ status }) => status === 'rejected');
        if (cleanupIncomplete) console.error('Repository deletion left related records to clean up', id);
      }
    }

    if (!removed) return res.status(409).json({ error: 'The repository changed. Refresh it and try again.' });
    res.json({ message: 'Repository deleted.', cleanupIncomplete });
  } catch (error) {
    console.error('Repository deletion failed', error.name);
    res.status(500).json({ error: 'Could not delete the repository.' });
  }
}

async function removeCollaborator(req, res) {
  const { id, userId } = req.params;
  if (!mongoose.isValidObjectId(id) || !mongoose.isValidObjectId(userId)) {
    return res.status(400).json({ error: 'A repository ID and a user ID are required' });
  }
  const result = await Repository.updateOne(
    { _id: id, owner: req.user.id },
    { $pull: { collaborators: userId, contributors: userId } },
  );
  if (!result.matchedCount) return res.status(404).json({ error: 'Repository not found' });
  res.sendStatus(204);
}

module.exports = {
  removeCollaborator,
  createRepository,
  getAllRepositories,
  fetchRepositoryById,
  fetchRepositoryByName,
  fetchRepositoriesForCurrentUser,
  updateRepositoryById,
  toggleVisibilityById,
  deleteRepositoryById,
};
