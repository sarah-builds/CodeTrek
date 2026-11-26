# Codebase Navigator AI — Database Schema

> **Version:** 1.0
> **Last Updated:** 2026-11-21
> **Databases:** MongoDB Atlas (application data) + Qdrant (vector storage)

---

## MongoDB Collections

### 1. users

Stores registered application users.

```
Field                  Type              Notes
--------------------   ---------------   ------------------------------------------
_id                    ObjectId          Primary key
name                   String            required, trimmed
email                  String            required, unique, lowercase
passwordHash           String            bcrypt hash — NEVER returned to client
githubInstallationId   Number | null     Set after GitHub App installation (M7)
githubAccountLogin     String | null     GitHub username linked to installation
createdAt              Date              Auto-managed by timestamps: true
updatedAt              Date              Auto-managed by timestamps: true
```

**Indexes:**
- Unique index on `email`

**Security notes:**
- `passwordHash` is excluded from all API responses via `select: false` or `toJSON` transform
- `githubInstallationId` is managed server-side only

---

### 2. repositories

One document per connected repository per user.

```
Field                        Type       Notes
--------------------------   --------   ------------------------------------------
_id                          ObjectId   Primary key
userId                       ObjectId   ref: users — the owner of this record
owner                        String     GitHub organization or user login
repoName                     String     Repository name
repoUrl                      String     Canonical https://github.com/owner/name
defaultBranch                String     e.g. "main" or "master"
activeCommitSha              String     SHA of the currently live indexed commit
pendingCommitSha             String     SHA being indexed during blue-green re-index
visibility                   String     "public" or "private"
installationId               Number     GitHub App installation (private repos only)
indexingStatus.state         String     See states below
indexingStatus.progress      Number     0-100
indexingStatus.errorMessage  String     null if no error
indexingStatus.startedAt     Date       null until indexing begins
indexingStatus.completedAt   Date       null until indexing completes
fileCount                    Number     Count of Tier 2+3 files indexed
totalChunks                  Number     Count of Qdrant points for activeCommitSha
lastIndexedAt                Date       null until first successful index
createdAt                    Date
```

**Indexing states:** pending | fetching | scanning | parsing | building_graph | embedding | saving | completed | failed

**Indexes:**
- Unique compound index on `(userId, repoUrl)` — prevents duplicate repo per user
- Index on `userId`
- Index on `indexingStatus.state` — for worker startup recovery query

---

### 3. indexingjobs

Persisted job records for the indexing worker. Enables restart recovery and duplicate prevention.

```
Field          Type       Notes
-----------    --------   ------------------------------------------
_id            ObjectId   Primary key
repositoryId   ObjectId   ref: repositories
userId         ObjectId   ref: users (denormalized for fast queries)
commitSha      String     The commit SHA being indexed in this job
state          String     queued | running | completed | failed | cancelled
currentStep    String     Human-readable step name shown in UI
progress       Number     0-100
errorMessage   String     null if no error
attemptCount   Number     Incremented on restart-recovery re-queue
enqueuedAt     Date
startedAt      Date       null until worker picks up job
completedAt    Date       null until terminal state reached
```

**Indexes:**
- Index on `repositoryId`
- Index on `state`
- Partial unique index: unique on `(repositoryId, commitSha)` where `state IN ["queued","running"]`
  Prevents two active jobs for the same repo+commit combination

**Usage:**
On server startup, `indexingWorker.js` queries:
```js
IndexingJob.find({ state: { $in: ["queued", "running"] } })
```
Each found job has `attemptCount` incremented, `state` reset to "queued", and is re-added to the p-queue.

---

### 4. files

One document per source file per commit per repository. Contains static analysis results.

```
Field                     Type        Notes
-----------------------   ---------   ------------------------------------------
_id                       ObjectId    Primary key
repositoryId              ObjectId    ref: repositories
userId                    ObjectId    Denormalized for auth checks
commitSha                 String      Commit this file belongs to
filePath                  String      Relative path from repo root e.g. src/App.jsx
fileName                  String      Filename only e.g. App.jsx
extension                 String      .js .ts .jsx .tsx .json .md
language                  String      javascript | typescript | json | markdown
lineCount                 Number
fileSize                  Number      Bytes
filterTier                String      "tree" | "ast" | "rag" — highest qualifying tier
parseError                String      null if parsed successfully

imports[]                 Array
imports[].source          String      Raw import path e.g. "./auth/authController"
imports[].resolvedFileId  ObjectId    null if external or unresolved
imports[].isExternal      Boolean     true if node_modules import
imports[].isUnresolved    Boolean     true if path could not be resolved to a known file

exports[]                 Array
exports[].name            String      Exported name ("default" for default exports)
exports[].type            String      "default" | "named" | "re-export"

symbols[]                 Array
symbols[].name            String      Function/class/component name
symbols[].type            String      function | class | component | variable | hook
symbols[].startLine       Number
symbols[].endLine         Number
```

**Indexes:**
- Compound index on `(repositoryId, commitSha)` — primary query pattern
- Unique compound index on `(repositoryId, filePath, commitSha)` — prevents duplicates; enables upsert

**Lifecycle:**
- Created/updated during indexing step "parsing"
- Deleted during blue-green cleanup when `commitSha` becomes old

---

### 5. dependencyedges

One document per import relationship between files. Represents the dependency graph edges.

```
Field              Type       Notes
---------------    --------   ------------------------------------------
_id                ObjectId   Primary key
repositoryId       ObjectId   ref: repositories
commitSha          String     Commit this edge belongs to
sourceFileId       ObjectId   ref: files — the file that contains the import
targetFileId       ObjectId   ref: files — the file being imported (null if unresolved)
sourceFilePath     String     Denormalized — faster graph queries without join
targetFilePath     String     Denormalized — null if unresolved
relationshipType   String     import | re-export | dynamic-import | inferred
evidence           String     Raw import statement e.g. "import { login } from './auth'"
confidence         String     "verified" | "inferred"
```

**Indexes:**
- Compound index on `(repositoryId, commitSha)`
- Index on `sourceFileId`
- Index on `targetFileId`

**Lifecycle:** Same as `files` collection — deleted during blue-green cleanup.

---

### 6. chatsessions

One document per conversation between a user and a repository.

```
Field          Type       Notes
-----------    --------   ------------------------------------------
_id            ObjectId   Primary key
userId         ObjectId   ref: users
repositoryId   ObjectId   ref: repositories
title          String     Auto-generated from first question (truncated to 60 chars)
createdAt      Date
updatedAt      Date       Updated when new message added
```

**Indexes:**
- Compound index on `(userId, repositoryId)` — list sessions for a repo

---

### 7. messages

One document per message in a chat session.

```
Field              Type       Notes
---------------    --------   ------------------------------------------
_id                ObjectId   Primary key
sessionId          ObjectId   ref: chatsessions
role               String     "user" | "assistant"
content            String     Message text

sources[]                     Validated on backend — not from LLM output
sources[].filePath String      Must match a path from retrieved Qdrant chunks
sources[].startLine Number     null if not applicable
sources[].endLine   Number     null if not applicable
sources[].snippet   String     Short code preview (first 200 chars of chunk)
sources[].score     Number     Cosine similarity score from Qdrant

createdAt          Date
```

**Indexes:**
- Index on `sessionId`
- Compound index on `(sessionId, createdAt)` — ordered message retrieval

**Important:** `sources[]` is populated from verified Qdrant retrieval payloads only. The LLM response text is used as-is for `content`, but `sources[]` is built by `citationValidator.js` cross-referencing file paths mentioned in the LLM response against the actual retrieved chunks. Invented paths are discarded.

---

## Qdrant Vector Collection

### Collection: code_chunks

**Configuration:**
```
vector_size: 768                    (gemini-embedding-2 output dimension)
distance: Cosine
on_disk: false                      (in-memory for MVP)
```

**Payload indexes (created at startup via config/qdrant.js):**
```
repositoryId   keyword    Required for mandatory filter
userId         keyword    Required for mandatory filter
commitSha      keyword    Required for mandatory filter + cleanup
```

### Point Schema

Each point represents one code chunk.

```json
{
  "id": "UUID (SHA256 of repositoryId:filePath:commitSha:chunkIndex)",
  "vector": [0.023, -0.145, ...],
  "payload": {
    "repositoryId": "MongoDB ObjectId as string",
    "userId":       "MongoDB ObjectId as string",
    "commitSha":    "git commit SHA string",
    "filePath":     "src/auth/authController.js",
    "fileName":     "authController.js",
    "language":     "javascript",
    "symbolName":   "login",
    "symbolType":   "function",
    "startLine":    12,
    "endLine":      45,
    "content":      "FILE: src/auth/authController.js\nSYMBOL: login\nLANG: javascript\n\nexport const login = async (req, res) => { ... }",
    "chunkIndex":   0
  }
}
```

### Mandatory Filter

Applied to ALL Qdrant operations (search, upsert scope awareness, delete):

```json
{
  "must": [
    { "key": "repositoryId", "match": { "value": "<repositoryId>" } },
    { "key": "userId",       "match": { "value": "<userId>" } },
    { "key": "commitSha",    "match": { "value": "<commitSha>" } }
  ]
}
```

### Chunk Sizing Guidelines

```
Preferred chunk boundaries:
  - Single function body
  - Single class definition
  - Single React component (function + JSX return)

Fallback (large or unstructured files):
  - Sliding window: 200 lines per chunk, 50 lines overlap

Maximum chunk size: ~500 tokens (enforced by truncation before embedding)
Minimum chunk size: 5 lines (smaller chunks are merged with adjacent)
Maximum chunks per repository: 15,000
```

### Lifecycle Operations

**On initial index:**
Upsert all chunks for `commitSha=newSha`. Point IDs are deterministic — safe to retry.

**On re-index (blue-green):**
1. Upsert chunks for `commitSha=newSha` (old SHA chunks untouched)
2. After verification: delete points matching `{ repositoryId, userId, commitSha: oldSha }`

**On repository deletion:**
Delete all points matching `{ repositoryId, userId }` (all commits for this repo).

**On failed re-index:**
Delete partial chunks matching `{ repositoryId, userId, commitSha: failedNewSha }` to prevent orphaned data.

---

## Data Consistency Rules

| Rule | Enforcement |
|---|---|
| A repository can only have one active indexing job | Partial unique index on IndexingJob |
| Files and edges belong to a specific commit | `commitSha` field on all file/edge documents |
| Qdrant points are always associated with the same commit as MongoDB records | Blue-green swap updates both atomically (best-effort; Qdrant delete is last step) |
| Repository deletion cascades to all child data | Controller explicitly deletes Files, DependencyEdges, ChatSessions, Messages, IndexingJobs, and Qdrant points |
| File paths are unique per (repository, commit) | Unique compound index on files |

---

## Indexes Summary

| Collection | Index | Type |
|---|---|---|
| users | email | unique |
| repositories | (userId, repoUrl) | unique |
| repositories | userId | index |
| repositories | indexingStatus.state | index |
| indexingjobs | repositoryId | index |
| indexingjobs | state | index |
| indexingjobs | (repositoryId, commitSha) where state in [queued,running] | partial unique |
| files | (repositoryId, commitSha) | index |
| files | (repositoryId, filePath, commitSha) | unique |
| dependencyedges | (repositoryId, commitSha) | index |
| dependencyedges | sourceFileId | index |
| dependencyedges | targetFileId | index |
| chatsessions | (userId, repositoryId) | index |
| messages | sessionId | index |
| messages | (sessionId, createdAt) | compound index |
| Qdrant: code_chunks | repositoryId | payload keyword index |
| Qdrant: code_chunks | userId | payload keyword index |
| Qdrant: code_chunks | commitSha | payload keyword index |
