const express = require('express');
const { inbox } = require('../controllers/invitations');
const commits = require('../controllers/repositoryCommits');
const { avatarTypes, uploadAvatar, readAvatar } = require('../controllers/avatarController');
const userController = require('../controllers/userController');
const authenticateToken = require('../middleware/authMiddleware');

const limits = require('../middleware/rateLimit');

const userRouter = express.Router();

// Public routes
userRouter.get('/users/username-availability', limits.usernameLookup, userController.usernameAvailability);
userRouter.get('/me', authenticateToken, userController.session);
userRouter.post('/signup', limits.signup, userController.signup);
userRouter.post('/login', limits.loginIp, limits.loginAccount, userController.login);
userRouter.get('/allUsers', limits.publicList, userController.getAllUsers);
userRouter.get('/userProfile/:id', authenticateToken.optionalAuthentication, userController.getUserProfile);

userRouter.get('/users/:id/avatar', readAvatar);
userRouter.put('/me/avatar', authenticateToken, express.raw({ type: avatarTypes, limit: '1mb' }), uploadAvatar);
userRouter.get('/me/invitations', authenticateToken, inbox);
userRouter.get('/me/commits', authenticateToken, commits.recentByAuthor);
userRouter.get('/me/activity', authenticateToken, commits.activity);

// Protected routes
userRouter.put('/updateProfile/:id', authenticateToken, limits.accountChange, userController.updateUserProfile);
userRouter.delete('/deleteProfile/:id', authenticateToken, limits.accountChange, userController.deleteUserProfile);

module.exports = userRouter;
