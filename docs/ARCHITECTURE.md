# Codebase Navigator AI — Architecture Document

> **Version:** 1.0
> **Last Updated:** 2026-11-21

---

## 1. System Overview

Codebase Navigator AI is a MERN-stack application that combines static code analysis, interactive graph visualization, and Retrieval-Augmented Generation (RAG) to help developers understand unfamiliar GitHub repositories.

The application runs as a **modular monolith** in the MVP. All backend services are logically isolated modules within a single Express process. Microservices extraction is possible without changing service interfaces.

---

## 2. High-Level Architecture

```
Developer Browser
        |
        | HTTPS + HttpOnly JWT Cookie
        v
React Frontend (Vite)
        |
        | REST API
        v
Node.js + Express Backend
        |
        +--- Auth Service
        |
        +--- GitHub Service
        |         |
        |         v
        |    GitHub REST API v3
        |
        +--- Repository Service
        |
        +--- Indexing Worker (p-queue)
        |         |
        |         +-- AST Analysis Service (Babel)
        |         |
        |         +-- Graph Builder Service
        |         |
        |         +-- Code Chunker Service
        |         |
        |         +-- Embedding Service -----> Gemini Embedding API
        |
        +--- RAG Retrieval Service
        |
        +--- LLM Service -----------------> Gemini Chat API
        |
        +--- Chat Service
        |
        +--+-- MongoDB Atlas
        |  |     users, repositories, files
        |  |     dependencyedges, chatsessions
        |  |     messages, indexingjobs
        |  |
        +--+-- Qdrant
                 collection: code_chunks
                 payload indexes: repositoryId, userId, commitSha
```

---

## 3. Frontend Architecture

### Pages and Routing (React Router v6)

```
/                   LandingPage
/login              LoginPage
/register           RegisterPage
/dashboard          DashboardPage          [protected]
/workspace/:repoId  WorkspacePage          [protected]
/github/connect     GitHubConnectPage      [protected]
/settings           SettingsPage           [protected]
```

### Three-Panel Workspace Layout

```
+------------------+---------------------------+------------------+
|   LEFT PANEL     |      CENTER PANEL         |   RIGHT PANEL    |
|                  |                           |                  |
|  Repository info | Tab: Dependency Graph     |  AI Chat         |
|  Folder tree     | Tab: Architecture Graph   |  Message history |
|  File search     | Tab: Source Code Viewer   |  Question input  |
|                  |                           |  Source citations|
+------------------+---------------------------+------------------+
```

### State Management

Three React Contexts handle shared state:

| Context | Responsibility |
|---|---|
| `AuthContext` | Current user, login/logout actions |
| `RepoContext` | Active repository, indexing status, polling |
| `WorkspaceContext` | Active file, active graph tab, highlighted nodes, chat state |

### Panel Integration Events

- User selects graph node -> WorkspaceContext sets `activeFile` -> CodeViewer loads file
- AI answer cites a file -> `SourceCitation` click sets `activeFile` + scroll line -> CodeViewer navigates
- AI answer cites a file -> `WorkspaceContext` sets `highlightedNodes` -> Graph highlights matching node

---

## 4. Backend Architecture

### Service Layer Design

Each service is a module in `server/src/services/`. Services export pure functions. No circular dependencies between services. Controllers import services; services do not import controllers.

```
Controller Layer
      |
      | calls
      v
Service Layer
      |
      | uses
      v
Data Access Layer (Mongoose models + Qdrant vectorStore.js)
```

### Provider Abstraction

The embedding and LLM providers are hidden behind abstract interfaces. The active provider is selected at startup based on `EMBEDDING_PROVIDER` and `LLM_PROVIDER` environment variables.

```
embedder.js                llmClient.js
    |                           |
    | selects at startup        | selects at startup
    v                           v
gemini.embed.js            gemini.llm.js
openai.embed.js            openai.llm.js
```

**Embedding adapter interface:**
```
embed(texts: string[], taskType: string): Promise<number[][]>
```

**LLM adapter interface:**
```
complete(systemPrompt: string, userPrompt: string): Promise<string>
```

Switching providers: change `EMBEDDING_PROVIDER` and `EMBEDDING_MODEL` env vars; adapter file handles the API call difference. The pipeline does not change.

### Indexing Worker

```
IndexingWorker (p-queue, concurrency = 2)
    |
    | executes
    v
IndexingPipeline.runJob(job)
    |
    +-- Step 1: GitHub fetch    (githubClient.js, repoFetcher.js)
    +-- Step 2: File filtering  (fileFilter.js — three tiers)
    +-- Step 3: AST parsing     (astParser.js, astTraverser.js)
    +-- Step 4: Path resolution (pathResolver.js)
    +-- Step 5: Graph building  (depGraphBuilder.js, archGraphBuilder.js)
    +-- Step 6: Chunking        (chunker.js)
    +-- Step 7: Embedding       (embedder.js -> Gemini)
    +-- Step 8: Qdrant upsert   (vectorStore.js)
    +-- Step 9: Verification    (vectorStore.js count query)
    +-- Step 10: Blue-green swap (Repository.activeCommitSha update)
    +-- Step 11: Old data cleanup
```

Each step updates `IndexingJob.currentStep` and `IndexingJob.progress` in MongoDB so the UI can poll `GET /api/repositories/:id/status`.

### RAG Pipeline

```
POST /chat
    |
    +-- 1. Embed question (task_type=RETRIEVAL_QUERY)
    +-- 2. Qdrant search (mandatory triple filter, top_k=8)
    +-- 3. Build XML-delimited prompt
    +-- 4. LLM completion (no tools, temperature=0.1)
    +-- 5. Citation validation (citationValidator.js)
    +-- 6. Persist messages
    +-- 7. Return answer + verified sources
```

---

## 5. Data Flow Diagrams

### Repository Indexing Flow

```
User submits GitHub URL
         |
         v
POST /api/repositories
         |
         v
Validate URL -> Fetch GitHub metadata -> Create Repository + IndexingJob
         |
         v (async worker picks up job)
Fetch file tree -> Filter files (3 tiers) -> Fetch file content
         |
         v
Babel parse -> Extract imports/exports/symbols -> Resolve paths
         |
         v
Save File docs -> Save DependencyEdge docs -> Build architecture heuristics
         |
         v
Chunk code -> Generate embeddings -> Upsert to Qdrant
         |
         v
Verify chunk count -> Swap activeCommitSha -> Delete old data
         |
         v
IndexingJob.state = "completed" -> User polling sees "completed"
```

### Blue-Green Re-indexing Flow

```
Active state: activeCommitSha = "sha_A"
Qdrant: points tagged commitSha="sha_A"
Files: documents tagged commitSha="sha_A"

POST /api/repositories/:id/index triggered
         |
         v
pendingCommitSha = "sha_B" set
IndexingJob created for sha_B
         |
         v (async worker)
New files, edges, Qdrant points written with commitSha="sha_B"
Old sha_A data untouched
         |
         v (on success + verification)
activeCommitSha = "sha_B"
pendingCommitSha = null
         |
         v
DELETE old: Files(sha_A), DependencyEdges(sha_A), Qdrant(sha_A)
         |
         v
Active state: activeCommitSha = "sha_B"
```

### Chat and RAG Flow

```
User types question in ChatPanel
         |
         v
POST /api/repositories/:id/chat { question, sessionId }
         |
         v
Embed question (RETRIEVAL_QUERY task type, 768-dim vector)
         |
         v
Qdrant search with filter:
  must: repositoryId=X AND userId=Y AND commitSha=Z
  top_k=8, with_payload=true
         |
         v
Build prompt:
  SYSTEM: [server-controlled instructions, never from repo]
  USER: question + <code_excerpt> XML blocks (up to 8)
         |
         v
Gemini gemini-2.0-flash completion (temperature=0.1, no tools)
         |
         v
citationValidator: cross-reference mentioned paths vs retrieved payloads
Discard invented file paths and line numbers
         |
         v
sources[] = verified Qdrant payloads only
         |
         v
Persist Message docs -> Return { answer, sources, sessionId }
         |
         v
Frontend renders answer + SourceCitation components
User clicks citation -> CodeViewer opens file at line
```

---

## 6. Security Architecture

### Authentication

```
Client                          Server
  |                               |
  | POST /api/auth/login          |
  | { email, password }           |
  |------------------------------>|
  |                               | bcrypt.compare(password, hash)
  |                               | jwt.sign(userId, JWT_SECRET)
  |<------------------------------|
  | Set-Cookie: token=<jwt>;      |
  |   HttpOnly; Secure;           |
  |   SameSite=Strict;            |
  |   Path=/; MaxAge=7d           |
  |                               |
  | GET /api/auth/me              |
  | Cookie: token=<jwt>           |
  |------------------------------>|
  |                               | authenticate middleware:
  |                               |   jwt.verify(cookie.token)
  |                               |   attach req.user
  |<------------------------------|
  | { user }                      |
```

### Repository Authorization

Every `/api/repositories/:id/*` route runs:
1. `authenticate` — verifies JWT cookie, attaches `req.user`
2. `authorizeRepo` — loads Repository by `_id`, checks `repository.userId === req.user.id` ? 403 if not matching

### Qdrant Query Isolation

Every Qdrant operation (search, upsert, delete) includes:
```js
filter: {
  must: [
    { key: "repositoryId", match: { value: repositoryId } },
    { key: "userId",       match: { value: userId } },
    { key: "commitSha",    match: { value: commitSha } }
  ]
}
```
Payload indexes on all three fields ensure this filter is efficient and cannot be bypassed.

### GitHub App Authorization (Milestone 7)

```
Client                          Server                    GitHub
  |                               |                          |
  | GET /api/github/install       |                          |
  |------------------------------>|                          |
  |                               | Generate state (random)  |
  |                               | Store state in DB (10min TTL, userId) |
  |<------------------------------|                          |
  | Redirect to GitHub            |                          |
  | App install URL + state       |                          |
  |------------------------------------------------->|       |
  |                        User installs App on repos|       |
  |<-------------------------------------------------|       |
  | Redirect to /install/callback?state=X&installation_id=Y   |
  |------------------------------>|                          |
  |                               | Validate state matches DB record |
  |                               | Delete state record (single-use) |
  |                               | Call GitHub API: verify installation_id Y |
  |                               | belongs to authenticated user    |
  |                               |------------------------->|       |
  |                               |<-------------------------|       |
  |                               | Save installationId to user doc  |
  |<------------------------------|                          |
  | Redirect to dashboard         |                          |
```

---

## 7. Graph Data Model

### Node Types

| Type | Source | Confidence |
|---|---|---|
| `file` | Static — from Files collection | verified |
| `component` | Heuristic — .jsx/.tsx in components/ or pages/ | inferred |
| `route` | Heuristic — router.get/post calls found | verified |
| `controller` | Heuristic — controllers/ directory | inferred |
| `model` | Heuristic — mongoose.model() call found | verified |
| `database` | Heuristic — mongoose.connect() call | verified |
| `external` | Heuristic — axios to non-local URL | inferred |

### Edge Types

| Type | Rendering | Source |
|---|---|---|
| `import` | Solid line | Verified static analysis — Babel-resolved import |
| `re-export` | Solid line | Verified static analysis |
| `dynamic-import` | Dashed line | Verified but runtime-dependent |
| `inferred` | Dashed line with label | Architecture heuristic only |

### React Flow Integration

Backend returns:
```json
{
  "nodes": [
    {
      "id": "fileId",
      "type": "file",
      "label": "authController.js",
      "data": { "filePath": "...", "language": "...", "confidence": "verified" }
    }
  ],
  "edges": [
    {
      "id": "edgeId",
      "source": "fileId1",
      "target": "fileId2",
      "type": "import",
      "data": { "evidence": "import { login } from ...", "confidence": "verified" }
    }
  ]
}
```

`graphTransform.js` maps this to React Flow's `nodes` and `edges` props, applying custom node components based on `type`.

---

## 8. Embedding Strategy

### Task Types (Google Gemini)

| Use | task_type | Model |
|---|---|---|
| Indexing code chunks | `RETRIEVAL_DOCUMENT` | gemini-embedding-2 |
| Embedding user questions | `RETRIEVAL_QUERY` | gemini-embedding-2 |

### Chunk Metadata Header

Each chunk is prepended with metadata before embedding:
```
FILE: src/auth/authController.js
SYMBOL: login
LANG: javascript

[chunk content]
```

This allows the model to associate vector location with file identity even when the content is otherwise ambiguous.

### Deterministic Point IDs

Qdrant point IDs are derived as:
```
SHA256(repositoryId + ":" + filePath + ":" + commitSha + ":" + chunkIndex)
```
truncated to fit Qdrant's UUID format. This makes upsert operations idempotent — re-indexing the same commit does not create duplicates.

---

## 9. Performance Considerations

| Area | Approach |
|---|---|
| Large repository graphs | Default node limit 200; ELK auto-layout; filter by folder/ext |
| File content loading | On-demand from GitHub; LRU cache (100 entries, 10-min TTL) |
| Indexing throughput | Batch embedding (20 chunks per API call); parallel file fetch (3 concurrent) |
| Dashboard load | Repository list paginated; indexing status polled only for active repos |
| Chat response time | top_k=8 Qdrant search + single LLM call; no streaming in MVP |
| MongoDB query performance | Indexes on (userId, repoUrl), (repositoryId, commitSha), (sessionId) |

---

## 10. Deployment Architecture (Production)

```
Vercel / Netlify                Railway / Render
+------------------+            +------------------+
|  React Frontend  |            |  Express Backend  |
|  (Static assets) |            |  (Node.js)        |
|                  |            |                   |
|  VITE_API_BASE_URL|           |  PORT, JWT_SECRET |
|  = backend URL   |            |  MONGODB_URI      |
+------------------+            |  QDRANT_URL       |
                                |  GEMINI_API_KEY   |
                                +------------------+
                                        |
                                +-------+--------+
                                |                |
                           MongoDB Atlas    Qdrant Cloud
                           (or Atlas free) (or local Docker)
```

Environment differences:
- `NODE_ENV=production` enables `secure: true` on cookies
- `sameSite: "strict"` enforced in production
- `ALLOWED_ORIGINS` set to exact frontend domain
- HTTPS required in production (handled by hosting platform)
