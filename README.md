# 🌳 Groot: Backend Version Control System

> A lightweight, robust Version Control System and Git/GitHub alternative backend built from scratch with Node.js, Express, MongoDB, and AWS S3.

Groot provides full version control capabilities: tracking changes, staging files with directory tree preservation, creating commit snapshots with unique UUIDs, inspecting chronological commit logs, checking repository status, calculating unified line-by-line diffs, reverting files to past states, and synchronizing with remote cloud storage. In addition, Groot provides a complete RESTful API and WebSocket layer for managing users, repositories, issues, and VCS operations over HTTP.

---

## 📑 Table of Contents

- [Features](#-features)
- [Architecture & Directory Structure](#-architecture--directory-structure)
- [Internal Repository Structure (`.groot/`)](#-internal-repository-structure-groot)
- [Configuration & Environment Variables](#-configuration--environment-variables)
- [Quick Start](#-quick-start)
- [Groot AI CLI](#groot-ai-cli)
- [CLI Command Reference](#-cli-command-reference)
- [REST API Specification](#-rest-api-specification)
  - [Authentication & Users](#authentication--users)
  - [Repositories](#repositories)
  - [Issues](#issues)
  - [Version Control System (HTTP API)](#version-control-system-http-api)
- [Real-time Collaboration (Socket.io)](#-real-time-collaboration-socketio)
- [Security & Engineering Highlights](#-security--engineering-highlights)
- [Testing & Verification](#-testing--verification)

---

## ✨ Features

- **Repository Initialization**: Initializes an isolated `.groot` repository metadata directory with zero configuration.
- **Hierarchical Staging Area**: Stage single files, multiple paths, nested directories, or the entire repository (`.`). Preserves relative directory hierarchy instead of flattening file names.
- **Commit Snapshots**: Fast, atomic commit creation storing full snapshots, commit metadata (`commit.json`), author information, ISO timestamps, and parent commit tracking.
- **Working Tree & Staging Status**: `groot status` detects and color-codes staged changes, unstaged modified files, and untracked files.
- **Commit History & Log**: `groot log` displays chronological commit records with pagination and parent hash inspection.
- **Unified Diff Engine**: `groot diff` computes line-by-line unified diffs between the working tree, staging area, or between two arbitrary commit snapshots.
- **Safe Revert & Rollback**: `groot revert <commitID>` restores files from any historical snapshot with short-hash prefix resolution and path traversal protection.
- **Cloud Sync with AWS S3**: Push and pull commit trees, snapshots, and metadata to and from AWS S3 buckets.
- **RESTful API Backend**: Full Express backend for user registration, JWT authentication, repository CRUD, and issue tracking.
- **HTTP Version Control**: Perform VCS operations (init, stage, commit, status, log, revert) directly via REST endpoints.
- **Real-time WebSockets**: Socket.io room support for live repository collaboration.

---

## 📌 Architecture & Directory Structure

Groot enforces a clear separation of concerns between the **VCS Engine**, **Database Models**, **REST Controllers**, and **API Routers**:

```text
Groot/
├── backend/
│   ├── config/
│   │   └── aws-config.js          # AWS SDK & S3 bucket configuration
│   ├── controllers/
│   │   ├── init.js                # Repository initialization logic
│   │   ├── add.js                 # Directory-aware staging logic
│   │   ├── commit.js              # Commit snapshotting, parent linking & HEAD tracking
│   │   ├── log.js                 # Commit history formatter & reader
│   │   ├── status.js              # Working tree vs staging vs HEAD detector
│   │   ├── diff.js                # Line-by-line unified diff calculator
│   │   ├── revert.js              # Workspace restoration engine
│   │   ├── push.js                # S3 remote push synchronizer
│   │   ├── pull.js                # S3 remote pull synchronizer
│   │   ├── userController.js      # User registration, login & profile management
│   │   ├── repoController.js      # Repository CRUD, ownership & visibility
│   │   ├── issueController.js     # Issue tracking & resolution
│   │   └── vcsController.js       # HTTP REST endpoints for VCS operations
│   ├── middleware/
│   │   ├── authMiddleware.js      # JWT token validation & req.user injection
│   │   └── authorizeMiddleware.js # Resource authorization & owner checks
│   ├── models/
│   │   ├── userModel.js           # Mongoose User schema & relations
│   │   ├── repoModel.js           # Mongoose Repository schema & relations
│   │   └── issueModel.js          # Mongoose Issue schema & relations
│   ├── routes/
│   │   ├── user.router.js         # User & authentication routes
│   │   ├── repo.router.js         # Repository management routes
│   │   ├── issue.router.js        # Issue management routes
│   │   ├── vcs.router.js          # Version control HTTP endpoints
│   │   └── main.router.js         # Aggregated main API router
│   ├── utils/
│   │   ├── repoUtils.js           # Root discovery, path safety & JSON utilities
│   │   └── authUtils.js           # Password hashing (bcrypt + scrypt) & JWT helpers
│   ├── test/
│   │   ├── vcs.test.js            # Automated VCS workflow test suite
│   │   ├── api.test.js            # API, auth & schema verification tests
│   │   └── test.js                # Master test runner
│   ├── server.js                  # Dual-mode server & CLI runner (yargs)
│   ├── index.js                   # Executable binary entry point
│   ├── package.json               # Backend dependencies & npm scripts
│   └── .env                       # Local environment configuration
├── package.json                   # Root workspace manifest
├── .gitignore                     # Git ignore rules (.groot, .env, logs)
└── README.md                      # Project documentation
```

---

## 📂 Internal Repository Structure (`.groot/`)

When `groot init` is run, Groot creates an isolated metadata directory:

```text
.groot/
├── commits/
│   ├── <commit-uuid-1>/
│   │   ├── commit.json            # Snapshot metadata (commitID, message, author, date, parent)
│   │   ├── file1.txt              # Snapshot copy of file1.txt
│   │   └── src/
│   │       └── index.js           # Snapshot copy preserving subdirectory structure
│   └── <commit-uuid-2>/
├── staging/                       # Working stage preserving relative paths
│   └── src/
│       └── index.js
├── config.json                    # Repository config (target S3 bucket, version, creation timestamp)
├── HEAD                           # Identifier of the latest commit
└── log.json                       # Fast-access index of all historical commits
```

---

## ⚙️ Configuration & Environment Variables

Groot reads configuration from `Groot/backend/.env`. A template is provided below:

```ini
# Server Configuration
PORT=3000

# Database Connection (MongoDB)
MONGO_URI=mongodb://127.0.0.1:27017/groot

# Security & Authentication
JWT_SECRET_KEY=replace-with-a-random-secret-of-at-least-32-bytes

# Version Control Defaults
GROOT_AUTHOR="Groot Developer"

# Remote Storage (AWS S3)
AWS_REGION=ap-south-1
S3_BUCKET=groot-vcs-bucket
AWS_ACCESS_KEY_ID=your_aws_access_key_id
AWS_SECRET_ACCESS_KEY=your_aws_secret_access_key
```

---

## 🚀 Quick Start

Install both packages from the repository root and make sure the MongoDB instance configured in `backend/.env` is running.

```bash
npm ci --prefix backend
npm ci --prefix frontend-main
```

### Development

Run the backend and frontend in separate terminals from the repository root.

```bash
npm run backend
```

```bash
npm run frontend
```

Open `http://localhost:5173`. Vite forwards `/api` to the backend using `PORT` from the environment or `backend/.env` (default `3000`). If you change the backend port through an environment variable, use the same value in both terminals.

### Serve the built app

```bash
npm run build
npm start
```

Open `http://localhost:3000` or use your configured port. Express serves the React app and `/api` on the same origin. The frontend defaults to `/api`. Set `VITE_API_URL` before building only if you deploy the API on a separate origin.

Run `npm test` from the repository root to check the backend.

Production startup (`NODE_ENV=production`) requires a configured JWT signing secret and a working MongoDB connection. The server waits for the username uniqueness index before accepting requests. New usernames are unique regardless of letter case, and existing names keep their display casing. If an older database contains case-equivalent names, resolve the affected accounts before building the unique index.

The legacy `/api/vcs/*` endpoints operate on the server workspace. They are off by default and only available for local development with `GROOT_ENABLE_LOCAL_VCS_HTTP=1`. The authenticated repository-scoped API is the production path for shared commits.

### Authentication and abuse controls

Groot uses shared MongoDB rate counters across backend instances. It limits sign-in by IP and by IP plus username or email, limits signups and public lookups by IP, and limits invitation and other write bursts by account. A blocked request returns HTTP 429 with `Retry-After`. Signups also include a hidden field to catch simple form bots.

Set `GROOT_TRUST_PROXY` to the trusted proxy addresses or CIDRs only when deploying behind a proxy that replaces incoming forwarded headers. The default uses the socket address. Use `GROOT_WEB_ORIGINS` for a comma-separated production CORS allowlist if the frontend is on a different origin, and `GROOT_API_ORIGIN` if the built frontend connects to a separate API origin. Production responses set browser security headers, and HTTPS responses send HSTS. Use an edge rate limiter for volumetric traffic.

Change passwords from the profile. The current password is required, and a successful change invalidates existing sessions and replaces the token in the active browser.

### Repository history and collaboration

Use **New commit** to save a file revision to a Groot web repository. Published commits appear in Recent commits and count toward the signed-in author's profile activity. To publish from the local CLI, set `GROOT_REPOSITORY_ID` to the ID in the repository URL and provide your Groot bearer token in the local `GROOT_TOKEN` environment variable. The default API origin is `http://127.0.0.1:3000`. Set `GROOT_API_URL` to the HTTPS origin for a remote instance.

A local commit can also be published explicitly by running the following from its workspace with the Groot CLI available. Retrying the same local commit for a given web repository only counts it once.

```bash
groot publish-commit <repository-id> [local-commit-id]
```

The web history shows file paths for all published revisions and previews small UTF-8 text files. Two collaborators can commit to different files independently. If a file changed since it was opened, Groot keeps the draft and shows the latest revision so the author can merge the changes before retrying. Retries of the same save do not create another commit.

CLI publishing compares each changed file with its previous local snapshot and rejects a publication when that starting version differs from the web repository. The local commit remains available in the CLI. Use the web editor to reconcile competing edits. Repository owners can send invitations under **Sharing and access**. Recipients accept or decline through the notification bell. Owners and collaborators who accept an invitation can commit or open a private repository. Existing read-only collaborators keep their view access.


---

## Groot AI CLI

Use the installed `groot` CLI from a local Groot workspace. You can also run `node /path/to/Groot/backend/index.js ai --help` after installing the backend dependencies.

### Configure a provider

| Provider | Configuration |
| --- | --- |
| Gemini (default) | Set `GROOT_AI_MODEL` to a Gemini model that supports structured output. Supply your `GEMINI_API_KEY` through the shell or the ignored `backend/.env`. |
| OpenAI | Set `GROOT_AI_PROVIDER=openai`, a structured-output model in `GROOT_AI_MODEL`, and `OPENAI_API_KEY`. |
| Ollama | Set `GROOT_AI_PROVIDER=ollama` and the name of an installed local model in `GROOT_AI_MODEL`. The default address is `http://127.0.0.1:11434`. `OLLAMA_BASE_URL` supports loopback origins. |

Use `--provider` and `--model` to override these settings for one run. `groot ai config` and `groot ai status` report readiness without showing key values. The optional limits are `GROOT_AI_MAX_CONTEXT_BYTES`, `GROOT_AI_MAX_OUTPUT_TOKENS`, `GROOT_AI_TIMEOUT_MS`, and `GROOT_AI_MAX_RETRIES`.

### Try the commands

```bash
groot add src/app.js
groot ai commit --dry-run
groot ai review
groot ai commit
groot ai explain <commit-id>
groot ai suggest --json
```

- `commit` offers accept, edit, regenerate and cancel. It creates a local commit only after interactive approval and checks that the staged bytes and HEAD still match the preview. JSON and dry-run mode produce suggestions without creating commits.
- `review` inspects staged changes and checks returned paths and line ranges against the supplied excerpts. Use the findings as leads to verify during review.
- `explain` accepts a full commit ID or unique prefix. It shows the recorded message and separates inferred intent.
- `suggest` samples current workspace files and recent Groot history. It returns recommendations with file evidence, acceptance criteria and a suggested commit message.

### Split staged work into commits

```bash
groot add docs/setup.md src/format.js
groot ai split --dry-run
groot ai split
```

The plan uses whole files. Each staged path must appear exactly once, and dependencies must refer to earlier groups. The interactive command shows the complete plan before requesting approval. Groot rechecks the staging contents and HEAD under the repository lock. The local transaction rolls back incomplete writes or finishes cleanup the next time a Groot writer acquires the lock. A plan requires between 2 and 160 eligible changed files. A tightly related set may produce one group.

### Prepare and resolve a local merge

With a committed starting point and a clean workspace, run the following sequence. The active branch is shown by `groot branch`. These examples assume it is `main`.

```bash
groot branch feature
groot switch feature --apply
# Edit and commit your files on feature.
groot switch main --apply
# Make and commit your changes on main.
groot merge feature
groot ai resolve --dry-run
groot ai resolve
groot merge-finish --apply
```

Three-way merge applies compatible changes and records overlapping text regions in a pending merge. Only eligible unresolved regions go to the selected AI provider. Approve each proposal before Groot records it. Use `groot merge-take path/to/file 0 ours --apply` to choose a side, or `groot merge-edit path/to/file 0 replacement.txt --apply` to record a manually edited replacement. Region numbering starts at zero. When all regions are resolved, `merge-finish` can save a local merge commit. It checks changed JavaScript and JSON syntax without executing the source. `groot merge-abort --apply` discards a pending preview. Branches and resolutions belong to the local Groot workspace.

### Search local commit history

```bash
groot ai search "where did we change the login flow"
groot ai search "private repository access" --limit 5
groot ai search "commit snapshot recovery" --rebuild
```

Groot combines embedding similarity with keyword evidence and returns actual commit IDs from reachable history. It reuses vectors for unchanged summaries in a separate local index per workspace and embedding model. Gemini uses `gemini-embedding-2` by default. Set `GROOT_AI_EMBEDDING_MODEL` or `--embedding-model` to choose a supported embedding model. This setting is independent of the model used to write reviews and suggestions. Cloud search sends the query and filtered commit summaries after consent. When embeddings fail, Groot labels the keyword fallback. `GROOT_AI_SEARCH_HISTORY_LIMIT` bounds the scan and defaults to 1,000 commits.

The AI workflows use the CLI. The web interface supports repository commits, collaboration, and activity views.

### Context and privacy

```text
Groot staging, snapshots or workspace
        |
        v
Bounded context, path filters and redaction
        |
        v
Chosen provider -> JSON schema and source checks -> CLI output
                                                      |
                                     Approved commit only
                                                      v
                                   Groot lock and commit engine
```

Cloud providers receive filtered context after the user consents for that run. In non-interactive mode, `--allow-external` records that consent. For sensitive repositories, choose an installed local Ollama model.

Add a `.grootaiignore` at the workspace root to exclude paths from AI requests. It supports positive root-relative POSIX globs, basename globs and comment lines starting with `#`. For example, `internal/` excludes directories named `internal` and `/data/customer-*.csv` matches files under the root `data` directory. Built-in filters exclude environment files, known credential files, repository metadata, dependencies and build output. Text redaction covers common credential formats and configured credential values. It cannot identify every sensitive value.

Groot stores only the files staged in each snapshot. The AI commands walk parent commits to find the latest previous version for each staged path. The scan is linear in the metadata entries inspected and stops when it resolves all candidate paths or reaches the initial commit. The stage fingerprint streams the staged bytes twice for an approved commit, once for the preview and once under the commit lock. Groot reports inputs omitted by the context limit. Staged file deletion is currently unsupported.

Run `npm test` for the VCS, API and AI suites. The AI suite uses mocked providers so it can run without an API key.

---

## 🛠️ CLI Command Reference

Groot commands can be executed using `node server.js <command>` (or `node index.js <command>`):

### 1. Initialize Repository (`init`)
Initializes a new Groot repository in the current directory or specified path.
```bash
node server.js init
node server.js init ./my-project
```

### 2. Stage Changes (`add`)
Stages files or directories for the next commit. Preserves relative subdirectory structure.
```bash
# Stage a single file
node server.js add index.js

# Stage multiple files
node server.js add src/app.js package.json

# Stage an entire directory
node server.js add src/

# Stage all files in the current repository
node server.js add .
```

### 3. Check Repository Status (`status`)
Inspects the staging area, unstaged file modifications, and untracked files.
```bash
node server.js status
```

### 4. Commit Staged Files (`commit`)
Records the staged snapshot into the repository history with a unique UUID.
```bash
node server.js commit "Initial project release"

# Optionally specify an author
node server.js commit "Fix user authentication" --author "Abhiraj"
```

### 5. Inspect Commit History (`log`)
Displays chronological commit history with author, date, message, commit ID, and parent commit.
```bash
# Show full commit history
node server.js log

# Limit to the last N commits
node server.js log --limit 5
```

### 6. Compare File Changes (`diff`)
Computes line-by-line unified diffs.
```bash
# Compare modified working tree files against staging / HEAD
node server.js diff

# Compare a specific file
node server.js diff src/server.js

# Compare two specific commits
node server.js diff --commitA <commitUUID1> --commitB <commitUUID2>
```

### 7. Revert to Past Commit (`revert`)
Restores the workspace to the exact snapshot of a specified commit ID (supports full UUID or short prefix).
```bash
node server.js revert 8f2a1b9c
node server.js revert 8f2a1b9c-4e89-4d3a-b8e1-512c198f2441
```

### 8. Push to Cloud Storage (`push`)

Choose a shared remote name and use the same S3 bucket and name in each workspace. Groot stores each repository under its own S3 prefix. A commit manifest becomes visible after its file objects have been uploaded, and another push cannot overwrite that manifest.

```bash
node server.js push --remote team-project
```

Set `GROOT_S3_REMOTE` or `remote` in `.groot/config.json` to use a default name. Staging skips environment files such as `.env` and `.env.production`. Template files such as `.env.example` can still be staged. Push rejects any older snapshot containing an environment file before uploading it.

### 9. Pull from Cloud Storage (`pull`)

```bash
node server.js pull --remote team-project
```

Pull verifies file checksums and updates stored history inside `.groot`. It fast-forwards the local HEAD when the remote has a single descendant tip. If the histories have diverged, it keeps the local HEAD and reports the remote tips. Use `groot log` to inspect both histories and reconcile the working files before committing. Pull does not apply files to the working tree.

For older bucket-root data, use `node server.js pull --legacy` from a workspace with the old bucket selected and no remote configured. Then push those snapshots to a named remote. Legacy keys stay readable for migration.

### 10. Start Server Daemon (`start`)
Starts the Express REST API and Socket.io server.
```bash
node server.js start
node server.js start -p 4000
```

---

## 🌐 REST API Specification

The Groot backend exposes endpoints at `/` and `/api`:

### Authentication & Users

| Method | Endpoint | Description | Auth Required |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/signup` | Register a new user | No |
| `POST` | `/api/login` | Authenticate and obtain JWT token | No |
| `GET` | `/api/allUsers` | Fetch all registered users (passwords omitted) | No |
| `GET` | `/api/userProfile/:id` | Fetch user profile with populated repositories | No |
| `PUT` | `/api/updateProfile/:id` | Update email or password | Yes (`Bearer <token>`) |
| `DELETE` | `/api/deleteProfile/:id` | Delete user account and profile | Yes (`Bearer <token>`) |

#### Example: User Signup
```bash
curl -X POST http://localhost:3000/api/signup \
  -H "Content-Type: application/json" \
  -d '{"username":"groot_user","email":"user@groot.vcs","password":"password123"}'
```

---

### Repositories

| Method | Endpoint | Description | Auth Required |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/repo/create` | Create a new remote repository entry | Optional |
| `GET` | `/api/repo/all` | List all repositories with owner & issues | No |
| `GET` | `/api/repo/:id` | Fetch repository by ObjectId | No |
| `GET` | `/api/repo/name/:name` | Fetch repository by name | No |
| `GET` | `/api/repo/user/:userID` | Fetch all repositories owned by a user | No |
| `PUT` | `/api/repo/update/:id` | Update description or content files | Optional |
| `PATCH` | `/api/repo/toggle/:id` | Toggle public/private visibility | Optional |
| `DELETE` | `/api/repo/delete/:id` | Delete repository and associated issues | Optional |

---

### Issues

| Method | Endpoint | Description | Auth Required |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/issue/create` | Create an issue linked to a repository | No |
| `GET` | `/api/issue/repo/:id` | Fetch all issues for a repository | No |
| `GET` | `/api/issue/:id` | Fetch issue by ObjectId | No |
| `PUT` | `/api/issue/update/:id` | Update issue title, description, or status (`open`/`closed`) | No |
| `DELETE` | `/api/issue/delete/:id` | Delete an issue | No |

---

### Version Control System (HTTP API)

Groot enables web interfaces and external tools to execute version control operations over HTTP:

| Method | Endpoint | Description | Request Body |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/vcs/status` | Retrieve current repository status | None |
| `GET` | `/api/vcs/log` | Retrieve commit history (optional `?limit=10`) | None |
| `GET` | `/api/vcs/commit/:commitID` | Retrieve commit metadata & file list | None |
| `POST` | `/api/vcs/init` | Initialize repository | `{"directory": "."}` |
| `POST` | `/api/vcs/add` | Stage files | `{"files": ["index.js"]}` or `{"files": "."}` |
| `POST` | `/api/vcs/commit` | Create a commit snapshot | `{"message": "Commit message", "author": "Name"}` |
| `POST` | `/api/vcs/revert/:commitID` | Revert workspace to commit snapshot | None |

---

## ⚡ Real-time Collaboration (Socket.io)

Groot includes WebSocket support via Socket.io. Clients can subscribe to repository rooms for live change notifications:

```javascript
const io = require("socket.io-client");
const socket = io("http://localhost:3000");

socket.on("connect", () => {
  // Join a repository or user room
  socket.emit("joinRoom", "repository_or_user_id");
});
```

---

## 🔒 Security & Engineering Highlights

1. **Dynamic Repository Discovery**:
   Commands dynamically search parent directories to identify the nearest `.groot` boundary. No hardcoded paths are required.
2. **Path Traversal Protection**:
   All filesystem controllers validate requested paths against the discovered repository root, preventing directory traversal attacks.
3. **Hierarchical Directory Staging**:
   Preserves nested folder structures (e.g., `src/utils/math.js`) inside `.groot/staging/` and commit directories, avoiding flat file collisions.
4. **Dual-Layer Password Hashing**:
   `authUtils.js` leverages `bcryptjs` when installed, with an automatic fallback to Node's built-in `crypto.scryptSync`. This prevents runtime failures even if native modules are unavailable.
5. **Relational Data Integrity**:
   Implemented using Mongoose schemas with ObjectId references. Deleting a user or repository automatically cleans up associated foreign keys and issue records.
6. **Isolated Staging Cleanup**:
   The staging area is cleared and reset after every successful commit, ensuring subsequent commits remain atomic and clean.

---

## 🧪 Testing & Verification

Groot includes an automated test runner located in `Groot/backend/test/`:

- **`vcs.test.js`**: Runs an end-to-end version control lifecycle in an isolated sandbox directory:
  - Repository initialization (`groot init`)
  - Staging nested files (`groot add`)
  - Status validation (`groot status`)
  - Commit creation and metadata verification (`groot commit`)
  - Commit log verification (`groot log`)
  - Diff generation (`groot diff`)
  - Workspace restoration (`groot revert`)
- **`api.test.js`**: Validates password hashing, JWT token generation/decoding, Mongoose schema paths, and Express route setup.
- **`test.js`**: Orchestrates both test suites and outputs execution duration.

To execute tests:
```bash
cd Groot/backend
npm test
```