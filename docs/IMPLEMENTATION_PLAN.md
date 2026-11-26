# Codetrek — Implementation Plan

> **Version:** 3.0
> **Last Updated:** 2026-11-21
> **Stack:** React + Vite + Bootstrap 5 · Node.js + Express · MongoDB + Mongoose · Qdrant · Google Gemini

For full details see the master plan artifact. This document is the reference copy maintained in the project repository.

---

## 1. Resolved Technical Decisions

| Decision | Choice | Rationale |
|---|---|---|
| Auth mechanism | JWT in HttpOnly + SameSite=Strict cookie | XSS-resistant; cross-site form protection |
| Embedding provider | Google Gemini `gemini-embedding-2` | 768-dim; uses correct document/query formatting |
| Embedding document format | `title: {fileName} \| text: {chunkContent}` | Google recommended code document format |
| Embedding query format | `task: code retrieval \| query: {question}` | Google recommended code retrieval query format |
| Embedding dimension | `output_dimensionality: 768` | Explicit; must match Qdrant collection vector size |
| LLM model | `gemini-3.8-flash` | Fast; supports structured JSON output |
| LLM output | Structured JSON `{ answer, sourceIds }` | Backend constructs sources[] from Qdrant payloads |
| Background jobs | `p-queue` + `IndexingJob` MongoDB collection | Restart-recoverable |
| Re-indexing isolation | `indexVersionId` UUID per job | Handles same-SHA rebuild; cleanup always scoped to old version |
| GitHub auth | Server-side state record for two-callback flow | User recovered without JWT cookie in OAuth callbacks |
| Qdrant isolation | `repositoryId + userId + indexVersionId` triple filter | commitSha retained for display only |
| Graph layout | React Flow + ELK | Auto-layout for large graphs |

---

## 2. Technology Stack

### Frontend
| Technology | Responsibility |
|---|---|
| React.js | UI development |
| Vite | Build tool and dev server |
| JavaScript | Frontend language |
| Bootstrap 5 | Responsive styling |
| React Router v6 | Navigation |
| Axios | HTTP with `withCredentials: true` |
| React Flow (`@xyflow/react`) | Interactive graph diagrams |
| `@xyflow/elkjs` | Auto-layout for graphs |
| Monaco Editor | Syntax-highlighted source code viewer |
| Lucide React | Icons |
| React Context API | Shared state |

### Backend
| Technology | Responsibility |
|---|---|
| Node.js | Runtime |
| Express.js | REST API framework |
| Mongoose | MongoDB ODM |
| `@octokit/rest` | GitHub REST API client |
| `@babel/parser` + `@babel/traverse` | AST parsing |
| `p-queue` | In-process job queue |
| `bcryptjs` | Password hashing |
| `jsonwebtoken` | JWT generation |
| `cookie-parser` | HttpOnly cookie handling |
| `cors` | CORS with credentials |
| `express-rate-limit` | Rate limiting |
| `joi` | Validation |
| `pino` | Structured logging |
| `lru-cache` | In-memory file content cache |

### Data and AI
| Technology | Responsibility |
|---|---|
| MongoDB Atlas | Application data |
| Qdrant | Vector database (768-dim Cosine) |
| Google Gemini `gemini-embedding-2` | Code and question embeddings |
| Google Gemini `gemini-3.8-flash` | LLM for question answering |

---

## 3. Embedding Service

IMPORTANT: `gemini-embedding-2` does NOT support a `task_type` parameter.

### Code chunk indexing (document)
```
Format: title: {fileName} | text: {chunkContent}
API: output_dimensionality: 768
```

### User question retrieval (query)
```
Format: task: code retrieval | query: {userQuestion}
API: output_dimensionality: 768
```

---

## 4. LLM Structured Output

Model: gemini-3.8-flash
Response format: responseMimeType: application/json

Schema:
```json
{ "answer": "string", "sourceIds": ["integer"] }
```

- LLM selects which numbered excerpt IDs support the answer
- Backend maps sourceIds to Qdrant payloads
- sources[] is constructed entirely from Qdrant payload fields
- LLM never generates file paths or line numbers

---

## 5. File Filtering — Three Tiers

TIER 1 — TREE DISPLAY: All files except .git/, node_modules/, vendor/

TIER 2 — AST ANALYSIS
- Extensions: .js .jsx .ts .tsx
- Excludes: minified, generated (dist/, build/)
- Special: package.json (JSON.parse), README.md (plain text)

TIER 3 — RAG INDEXING
- Includes: Tier 2 + README.md + package.json
- Security exclusions: .env .env.* *.pem *.key *secret* *credential*
- Binary exclusions: *.png *.jpg *.gif *.pdf

Aggregate limits:
- Max files: 1,000
- Max file size: 500 KB
- Max total source: 50 MB
- Max chunks: 15,000

---

## 6. GitHub App Authorization Flow (Two-Callback, State-Based)

Step 1: GET /api/github/install [JWT cookie present]
- Server authenticates user, generates stateToken
- Stores OAuthState { stateToken, userId, expiresAt: now+10min }
- Redirects to GitHub App install URL with state parameter

Step 2: GET /api/github/install/callback?installation_id=X&state=Y [NO JWT cookie]
- Server validates stateToken Y against OAuthState record
- installation_id X is NOT trusted or saved to user yet
- Stores pendingInstallationId=X in OAuthState record
- Redirects to GitHub user OAuth URL with same state token

Step 3: GET /api/github/authorize/callback?code=Z&state=Y [NO JWT cookie]
- Server validates stateToken Y; marks record as used (single-use)
- Retrieves userId and pendingInstallationId from OAuthState
- Exchanges code Z for GitHub user access token
- Calls GitHub API to verify this user owns pendingInstallationId
- If verified: saves installationId to User record
- Redirects browser to dashboard (browser still has JWT cookie)

Key rules:
- installation_id from URL is never directly saved to User
- SameSite=Strict cookie is not present in GitHub callbacks — user recovered from state record
- State record is single-use and expires in 10 minutes

---

## 7. Re-indexing Safety (indexVersionId)

Every indexing job generates a new UUID indexVersionId.

Same-SHA short-circuit:
- If latestSha === repo.activeCommitSha and force is not true: return 409 ALREADY_CURRENT
- If force=true: proceed with new indexVersionId (forced rebuild)

Blue-green swap:
- Capture: capturedOldVersionId = repo.activeIndexVersionId
- Swap: repo.activeIndexVersionId = job.indexVersionId
- Cleanup: delete Qdrant points where indexVersionId = capturedOldVersionId
- Cleanup scoped to old version ID ONLY — never to repositoryId alone
- Cleanup failure: logs warning; orphaned data is never served; active index unaffected

---

## 8. IndexingJob Unique Index

```js
IndexingJobSchema.index(
  { repositoryId: 1 },
  {
    unique: true,
    partialFilterExpression: { state: { $in: ["queued", "running"] } },
    name: "unique_active_job_per_repo"
  }
);
```

Enforces: at most one queued or running job per repository.
Completed/failed jobs are excluded from this constraint.

---

## 9. Environment Variables (Key)

```
EMBEDDING_MODEL=gemini-embedding-2
EMBEDDING_DIMENSIONS=768
LLM_MODEL=gemini-3.8-flash
LLM_TEMPERATURE=0.1
MAX_REPO_FILES=1000
MAX_FILE_SIZE_KB=500
MAX_REPO_SOURCE_MB=50
MAX_REPO_CHUNKS=15000
```

Full list in server/.env.example

---

## 10. Development Milestones

| Milestone | Focus | Key Deliverable |
|---|---|---|
| M1 | Project Setup | MERN foundation with JWT auth |
| M2 | Repository Integration | GitHub URL input, file tree, indexing states |
| M3 | Static Code Analysis | Babel AST, imports/exports, dependency edges |
| M4 | Visual Codebase Explorer | React Flow graphs, Monaco viewer, 3-panel layout |
| M5 | RAG Implementation | Chunking, Qdrant, embeddings, LLM, chat UI |
| M6 | Product Integration | Cross-panel linking, chat history, polish |
| M7 | Private Repository Support | GitHub App, state validation, installation tokens |
| M8 | Testing + Deployment | Tests, evaluation, production deployment |

Rule: Each milestone must be tested and confirmed before proceeding to the next.

---

## 11. Known Limitations (MVP)

- Single-instance deployment: p-queue in-process; horizontal scaling requires Redis-backed BullMQ
- Supported languages: JavaScript, TypeScript, JSX, TSX only
- Qdrant vector size fixed at EMBEDDING_DIMENSIONS on collection creation
- File content not stored: fetched from GitHub on demand
- No real-time progress: polling every 3 seconds; Socket.IO deferred post-MVP
