const limits = require('../middleware/rateLimit');
const express = require('express');
const issueController = require('../controllers/issueController');

const authenticateToken = require('../middleware/authMiddleware');
const { optionalAuthentication } = authenticateToken;

const issueRouter = express.Router();

issueRouter.post('/issue/create', authenticateToken, limits.issueCreate, issueController.createIssue);
issueRouter.post('/issue/create/:id', authenticateToken, limits.issueCreate, issueController.createIssue);
issueRouter.get('/issue/all', optionalAuthentication, issueController.getAllIssues);
issueRouter.get('/issue/repo/:id', optionalAuthentication, issueController.getAllIssues);
issueRouter.get('/issue/:id', optionalAuthentication, issueController.getIssueById);
issueRouter.put('/issue/update/:id', authenticateToken, issueController.updateIssueById);
issueRouter.delete('/issue/delete/:id', authenticateToken, issueController.deleteIssueById);

module.exports = issueRouter;
