const express = require('express');
const userRouter = require('./user.router');
const repoRouter = require('./repo.router');
const issueRouter = require('./issue.router');
const vcsRouter = require('./vcs.router');

const mainRouter = express.Router();

mainRouter.use(userRouter);
mainRouter.use(repoRouter);
mainRouter.use(issueRouter);
// This legacy API operates on the server's local workspace.
if (process.env.NODE_ENV !== 'production' && process.env.GROOT_ENABLE_LOCAL_VCS_HTTP === '1') {
  mainRouter.use((req, res, next) => {
    if (!req.path.startsWith('/vcs/')) return next();
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) return res.sendStatus(404);
    return vcsRouter(req, res, next);
  });
}

mainRouter.get('/', (req, res) => {
  res.json({
    name: 'Groot VCS Backend API',
    status: 'online',
    version: '1.0.0',
    documentation: {
      auth: ['POST /signup', 'POST /login', 'GET /allUsers', 'GET /userProfile/:id'],
      repos: ['POST /repo/create', 'GET /repo/all', 'GET /repo/:id', 'GET /repo/name/:name'],
      issues: ['POST /issue/create', 'GET /issue/repo/:id', 'PUT /issue/update/:id'],
      commits: ['GET /repo/:id/commits', 'POST /repo/:id/commits'],
    },
  });
});

module.exports = mainRouter;
