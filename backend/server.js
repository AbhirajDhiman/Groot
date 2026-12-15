const express = require('express');
const http = require('http');
const fs = require('node:fs');
const path = require('node:path');
const yargs = require('yargs/yargs');
const { hideBin } = require('yargs/helpers');
const mongoose = require('mongoose');
const dotenv = require('dotenv');
const bodyParser = require('body-parser');
const cors = require('cors');
// Load environment configuration
dotenv.config({ path: [path.resolve('.env'), path.join(__dirname, '.env')], quiet: true });

// Import Version Control System controllers
const { initRepo } = require('./controllers/init');
const { addFile } = require('./controllers/add');
const { commitChanges } = require('./controllers/commit');
const { publishCommit } = require('./controllers/publishCommit');
const { showLog } = require('./controllers/log');
const { repoStatus } = require('./controllers/status');
const { diffRepo } = require('./controllers/diff');
const { pullRepo } = require('./controllers/pull');
const { pushChanges } = require('./controllers/push');
const { revertCommit } = require('./controllers/revert');

// Import API routes
const mainRouter = require('./routes/main.router');
const browserSecurity = require('./middleware/browserSecurity');

// Optional Socket.io support
let SocketServer = null;
try {
  SocketServer = require('socket.io').Server;
} catch {
  // socket.io not installed, fallback gracefully
}

function createGrootApp() {
  const app = express();
  app.disable('x-powered-by');

  // Trust only the proxy addresses explicitly configured for this deployment.
  if (process.env.GROOT_TRUST_PROXY) app.set('trust proxy', process.env.GROOT_TRUST_PROXY);
  const allowedOrigins = (process.env.GROOT_WEB_ORIGINS || '').split(',').map((value) => value.trim()).filter(Boolean);
  app.use(browserSecurity);
  app.use(cors({ origin: process.env.NODE_ENV === 'production' ? allowedOrigins : '*' }));
  const authRoutes = /^\/(?:api\/)?(?:login|signup|updateProfile\/[^/]+|deleteProfile\/[^/]+)\/?$/i;
  const smallJson = bodyParser.json({ limit: '8kb' });
  const smallForm = bodyParser.urlencoded({ extended: false, limit: '8kb' });
  app.use((req, res, next) => {
    if (!authRoutes.test(req.path)) return next();
    smallJson(req, res, (err) => err ? next(err) : smallForm(req, res, next));
  });
  app.use(bodyParser.json({ limit: '10mb' }));
  app.use(bodyParser.urlencoded({ extended: true }));
  app.use(express.json());

  // Mount API routes
  app.use('/api', mainRouter);
  app.use('/api', (req, res) => res.status(404).json({ error: 'API route not found' }));

  const frontendDir = path.resolve(__dirname, '../frontend-main/dist');
  const frontendIndex = path.join(frontendDir, 'index.html');
  if (fs.existsSync(frontendIndex)) {
    app.use(express.static(frontendDir, { index: false }));
    app.get(['/', '/dashboard', '/auth', '/signup', '/create', '/profile', '/explore', '/customer-logos', '/repositories/:id'], (req, res) => {
      res.sendFile(frontendIndex);
    });
  }

  app.use('/', mainRouter);

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err.status === 413) return res.status(413).json({ error: 'Request body is too large.' });
    if (err.status === 400) return res.status(400).json({ error: 'Invalid request body.' });
    console.error('Groot request failed', err.name);
    return res.status(500).json({ error: 'Could not complete this request.' });
  });

  return app;
}

const app = createGrootApp();

async function startServer(customPort = null) {
  const port = customPort || process.env.PORT || 3000;
  const mongoUri =
    process.env.MONGO_URI || process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/groot';

  console.log('Connecting to Groot MongoDB database...');
  try {
    await mongoose.connect(mongoUri);
    const User = require('./models/userModel');
    await Promise.all([User.init(), require('./models/commitModel').init(), require('./models/rateLimitModel').init()]);
    console.log('Successfully connected to MongoDB!');
  } catch (err) {
    if (mongoose.connection.readyState === 1 || process.env.NODE_ENV === 'production') {
      await mongoose.disconnect();
      throw new Error(`Groot could not initialize its database (${err.code || err.name}).`);
    }
    console.warn(`MongoDB unavailable (${err.name}). Database-backed routes require a connection.`);
  }

  const httpServer = http.createServer(app);

  if (SocketServer) {
    const io = new SocketServer(httpServer, {
      cors: { origin: '*', methods: ['GET', 'POST'] },
    });

    io.on('connection', (socket) => {
      console.log(`Groot client connected: ${socket.id}`);

      socket.on('joinRoom', (roomID) => {
        socket.join(roomID);
        console.log(`Socket ${socket.id} joined room: ${roomID}`);
      });

      socket.on('disconnect', () => {
        console.log(`Groot client disconnected: ${socket.id}`);
      });
    });
  }

  return new Promise((resolve) => {
    httpServer.listen(port, () => {
      console.log(`\n🌳 Groot VCS Backend Server is listening on http://localhost:${port}`);
      console.log(`  - API Health: http://localhost:${port}/api`);
      console.log(`  - VCS Status: http://localhost:${port}/api/vcs/status\n`);
      resolve(httpServer);
    });
  });
}

// Setup CLI command parsing with yargs
const { registerBranchCommands } = require('./branchCli');
const parser = registerBranchCommands(yargs(hideBin(process.argv))
  .scriptName('groot')
  .usage('$0 <command> [options]')
  .command(
    'start',
    'Start the Groot backend server and API daemon',
    (y) => {
      y.option('port', {
        alias: 'p',
        describe: 'Port to bind server to',
        type: 'number',
      });
    },
    async (argv) => {
      await startServer(argv.port);
    }
  )
  .command(
    'init [dir]',
    'Initialize a new Groot repository',
    (y) => {
      y.positional('dir', {
        describe: 'Directory to initialize repository in',
        type: 'string',
        default: '.',
      });
    },
    async (argv) => {
      await initRepo(argv.dir);
      process.exit(0);
    }
  )
  .command(
    'add <files..>',
    'Stage files or directories for the next commit',
    (y) => {
      y.positional('files', {
        describe: 'File or directory path(s) to stage (or "." for all files)',
        type: 'string',
        array: true,
      });
    },
    async (argv) => {
      const result = await addFile(argv.files);
      process.exit(result.success ? 0 : 1);
    }
  )
  .command(
    'commit <message>',
    'Record staged snapshots to the repository history',
    (y) => {
      y.positional('message', {
        describe: 'Commit message describing the changes',
        type: 'string',
      });
      y.option('author', {
        alias: 'a',
        describe: 'Author name for the commit',
        type: 'string',
      });
      y.option('repository', { type: 'string', description: 'Publish to this Groot repository ID after committing' });
    },
    async (argv) => {
      const result = await commitChanges(argv.message, { author: argv.author });
      const repository = argv.repository || process.env.GROOT_REPOSITORY_ID;
      if (result.success && repository) {
        try {
          await publishCommit(repository, result.commitID);
        } catch (error) {
          console.error(`Saved locally. Could not publish to Groot: ${error.message}`);
          console.error(`Retry with publish-commit ${repository} ${result.commitID}.`);
          process.exit(1);
        }
      }
      process.exit(result.success ? 0 : 1);
    }
  )
  .command(
    'publish-commit <repository> [commitID]',
    'Publish a local commit to a Groot web repository',
    (y) => y
      .positional('repository', { type: 'string', describe: 'Repository ID from the Groot URL' })
      .positional('commitID', { type: 'string', describe: 'Full local commit ID (defaults to HEAD)' }),
    async (argv) => {
      await publishCommit(argv.repository, argv.commitID);
    }
  )
  .command(
    'status',
    'Show working tree and staging status',
    () => {},
    async () => {
      await repoStatus();
      process.exit(0);
    }
  )
  .command(
    'log',
    'Show commit logs and version history',
    (y) => {
      y.option('limit', {
        alias: 'n',
        describe: 'Number of commits to show',
        type: 'number',
      });
    },
    async (argv) => {
      await showLog({ limit: argv.limit });
      process.exit(0);
    }
  )
  .command(
    'diff [file]',
    'Show changes between commits, commit and working tree, etc.',
    (y) => {
      y.positional('file', {
        describe: 'Specific file to compare',
        type: 'string',
      });
      y.option('commitA', {
        describe: 'First commit ID to compare',
        type: 'string',
      });
      y.option('commitB', {
        describe: 'Second commit ID to compare',
        type: 'string',
      });
    },
    async (argv) => {
      await diffRepo(argv.file, argv.commitA, argv.commitB);
      process.exit(0);
    }
  )
  .command(
    'revert <commitID>',
    'Restore workspace files from a previous commit snapshot',
    (y) => {
      y.positional('commitID', {
        describe: 'Commit ID or prefix to revert to',
        type: 'string',
      });
    },
    async (argv) => {
      const result = await revertCommit(argv.commitID);
      process.exitCode = result.success ? 0 : 1;
    }
  )
  .command(
    'push',
    'Push local commits to remote storage (AWS S3)',
    (y) => y.option('remote', { type: 'string', description: 'Shared S3 repository name' }),
    async (argv) => {
      const result = await pushChanges({ remote: argv.remote });
      process.exitCode = result.success ? 0 : 1;
    }
  )
  .command(
    'pull',
    'Pull remote commits from storage (AWS S3)',
    (y) => y.option('remote', { type: 'string', description: 'Shared S3 repository name' }).option('legacy', { type: 'boolean', description: 'Read legacy bucket-root snapshots' }),
    async (argv) => {
      const result = await pullRepo({ remote: argv.remote, legacy: argv.legacy });
      process.exitCode = result.success ? 0 : 1;
    }
  )
  .command('ai', 'Use AI with the current Groot workspace', (y) => require('./ai/cli').registerAiCommands(y)))
  .help()
  .strict();

async function runCli() {
  const argv = await parser.parse();
  if (argv._.length === 0) await startServer();
}

if (require.main === module) runCli();

module.exports = {
  app,
  createGrootApp,
  runCli,
  startServer,
};
