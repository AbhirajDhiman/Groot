const limits = require('../middleware/rateLimit');
const express = require('express');
const invitations = require('../controllers/invitations');
const commits = require('../controllers/repositoryCommits');
const repoController = require('../controllers/repoController');
const authenticateToken = require('../middleware/authMiddleware');

const { optionalAuthentication } = authenticateToken;

const repoRouter = express.Router();

// Repository reads allow guests and filter by visibility.
repoRouter.get('/repo/all', limits.publicList, optionalAuthentication, repoController.getAllRepositories);
repoRouter.get('/repo/name/:name', optionalAuthentication, repoController.fetchRepositoryByName);
repoRouter.get('/repo/user/:userID', optionalAuthentication, repoController.fetchRepositoriesForCurrentUser);
repoRouter.get('/repo/:id', optionalAuthentication, repoController.fetchRepositoryById);

// Repository changes require a signed-in owner.
repoRouter.post('/repo/create', authenticateToken, limits.repoCreate, repoController.createRepository);
repoRouter.put('/repo/update/:id', authenticateToken, repoController.updateRepositoryById);
repoRouter.patch('/repo/toggle/:id', authenticateToken, repoController.toggleVisibilityById);
repoRouter.delete('/repo/delete/:id', authenticateToken, repoController.deleteRepositoryById);

repoRouter.post('/repo/:id/collaborators', authenticateToken, limits.invite, invitations.invite);
repoRouter.patch('/repo/:id/invitations/:invitationId', authenticateToken, invitations.respond);
repoRouter.delete('/repo/:id/invitations/:invitationId', authenticateToken, invitations.cancel);
repoRouter.delete('/repo/:id/collaborators/:userId', authenticateToken, repoController.removeCollaborator);

repoRouter.get('/repo/:id/commits', optionalAuthentication, commits.listCommits);
repoRouter.get('/repo/:id/commits/:commitId', optionalAuthentication, commits.readCommit);
repoRouter.post('/repo/:id/commits', authenticateToken, limits.commit, commits.createCommit);

module.exports = repoRouter;
