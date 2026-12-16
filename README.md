<div align="center">

# Codetrek

### Stop scrolling through code. Start understanding it.

An AI-powered codebase explorer. Paste a public JavaScript/TypeScript GitHub repository, explore its dependency graph, and ask questions answered with **exact files and line numbers**.

**[Live demo → codetrek.onrender.com](https://codetrek.onrender.com/)**

<!-- Add a hero screenshot or GIF here, e.g. docs/images/hero.png -->
<!-- ![Codetrek screenshot](docs/images/hero.png) -->

</div>

---

## Table of contents

- [Why Codetrek](#why-codetrek)
- [Features](#features)
- [Try it without signing up](#try-it-without-signing-up)
- [How it works](#how-it-works)
- [Architecture](#architecture)
- [Tech stack](#tech-stack)
- [Engineering highlights](#engineering-highlights)
- [Security and privacy](#security-and-privacy)
- [Known limitations](#known-limitations)
- [Getting started](#getting-started)
- [Demo mode operations](#demo-mode-operations)
- [Testing](#testing)
- [Roadmap](#roadmap)
- [Author](#author)

---

## Why Codetrek

Joining a new project, contributing to open source, or entering a hackathon usually means opening dozens of files just to learn where things live. Documentation is often outdated, and a plain chatbot can confidently invent files that do not exist.

Codetrek combines two things to avoid that:

1. **Verified static analysis.** Source code is parsed into an AST. Imports, exports, symbols and call sites are extracted from the code itself, so the dependency graph shows relationships that are actually in the code.
2. **Grounded AI answers (RAG).** Questions are answered from retrieved code chunks, with citations that link to the exact file and line range, so you can check every claim.

## Features

| | |
|---|---|
| **Repository ingestion** | Paste a public GitHub URL. Codetrek fetches the tree and source files at a specific commit. |
| **Static analysis** | AST-based extraction of symbols, imports, exports and call sites for JS, JSX, TS and TSX. |
| **Interactive dependency graph** | Pan, zoom, focus on a file, show neighbors (1 or 2 hops), hide tests/examples/docs, and open a full-page view. Resolved and unresolved/external imports look different. |
| **File explorer and code viewer** | Browse the tree, search files, and read syntax-highlighted source with line numbers. |
| **Ask AI with citations** | Natural-language questions answered with streaming responses and clickable citations that jump to the cited lines. |
| **Public demos** | Pre-indexed repositories you can explore without an account, with reviewed example answers that load instantly. |
| **Light and dark themes** | Black theme by default with a toggle for light. |

## Try it without signing up

Open **[codetrek.onrender.com](https://codetrek.onrender.com/)** and choose a demo from the *Live demos* section. Demo repositories are already indexed, so the file tree, graph and example questions load right away.

> The free hosting instance can go to sleep when idle, so the very first request after a quiet period may take a little while to wake up.

<!-- List your current demo repositories here, for example:
- Express: routing, middleware, server setup
- ...
-->

## How it works

```
GitHub URL
   │
   ▼
Fetch repository metadata, tree and source files (pinned to a commit SHA)
   │
   ▼
Static analysis (AST): symbols, imports, exports, call sites
   │
   ├──► Dependency graph + file explorer
   │
   ▼
Chunk code (function/class boundaries, accurate line ranges)
   │
   ▼
Embed chunks  ──►  Vector store (Qdrant)
   │
   ▼
Question ──► embed ──► retrieve top-K chunks ──► LLM answer ──► citations (file + lines)
```

Indexing a **new** repository is a one-time cost, because results are stored. Opening an already-indexed repository only reads saved data.

## Architecture

```mermaid
flowchart LR
  U["User / Browser"] --> C["React + Vite client"]
  C -->|"REST and SSE"| S["Express API"]
  S --> M[("MongoDB Atlas")]
  S --> Q[("Qdrant Cloud")]
  S --> G["GitHub API"]
  S --> E["Embeddings - Jina"]
  S --> L["LLM - Gemini"]

  subgraph jobs ["Background jobs"]
    A["Analysis worker pool"]
    R["RAG indexing queue"]
  end

  S --> A
  S --> R
  A --> M
  R --> E
  R --> Q
```

- **Modular monolith.** Authentication, GitHub integration, analysis, graph building, chunking, embeddings, retrieval, LLM and chat live in separate services behind one Express API.
- **Background indexing.** Analysis and RAG indexing run as queued jobs with progress stages, cancellation, and startup recovery of interrupted jobs.
- **Two stores.** MongoDB holds users, repositories, file metadata, graph data, jobs, chat sessions and the embedding cache. Qdrant holds code-chunk vectors.

## Tech stack

**Frontend:** React, Vite, JavaScript, Bootstrap 5, React Router, React Flow (`@xyflow/react`), Monaco-style code viewer

**Backend:** Node.js, Express, Mongoose, Octokit (GitHub), Babel parser and traverse (AST), Jest

**Data:** MongoDB Atlas, Qdrant Cloud

**AI:** Jina embeddings (`jina-embeddings-v3`), Gemini for answer generation, retrieval-augmented generation (RAG)

**Hosting:** Render (web service), all on free tiers

## Engineering highlights

Things this project had to solve for real, not just in theory:

- **Verified vs inferred relationships.** The graph is built from parsed imports. The LLM is never asked to invent dependencies.
- **Citation integrity.** Chunks keep their file path, commit SHA and line range. Pre-generated demo answers are validated so every citation points to a real file and valid lines.
- **Provider abstraction and index versioning.** Embedding providers sit behind one interface. Each published index records its provider, model, dimensions and vector collection, so a question is always embedded with the same model as the index. If they cannot match, the API asks for a re-index instead of returning wrong results.
- **Free-tier quota handling.** A shared token and request limiter paces embedding calls, honors `Retry-After`, and **fails fast on daily-quota errors** instead of retrying uselessly. A content-hash **embedding cache** means unchanged chunks are never embedded twice, and filtering of lockfiles, minified and generated files reduces the chunk count.
- **Queue reliability.** A self-deadlock in the job queue was found and fixed, interrupted jobs are recovered on startup, and the UI shows real stages (fetching, embedding, upserting) rather than a vague "running".
- **Safe publishing.** A failed indexing run can never replace the previously active index.
- **Streaming answers.** Server-sent events stream the answer, with a non-streaming fallback.

## Security and privacy

- Passwords are hashed. Authentication uses JWT in HttpOnly cookies.
- Repository APIs verify ownership on every request.
- Codetrek **never executes repository code**. It only reads and parses files.
- Repository content is treated as untrusted input to the LLM, to reduce prompt-injection risk.
- Secrets are kept in environment variables and are never logged or exposed to the client.
- Public demo routes are separate from authenticated routes, are **read-only**, work only for repositories explicitly flagged as demos, and are protected by per-IP rate limits, a daily cap, a question length limit and answer caching.

## Known limitations

Being upfront about these:

- **Public repositories only.** Private repository support (GitHub App) is planned but not implemented.
- **JavaScript and TypeScript only** (JS, JSX, TS, TSX). Other languages are not analyzed yet.
- **Free-tier infrastructure.** Indexing a new repository can take around 10 to 15 minutes, and embedding and answer generation are subject to free-tier rate limits and daily quotas.
- **Cold starts.** The free hosting instance sleeps when idle.
- **Static analysis, not runtime tracing.** The graph shows what is statically visible in the code. Dynamic imports and runtime behavior may not appear.
- Demo repositories are pinned to the commit they were indexed at.

## Getting started

### Prerequisites

- Node.js (current LTS recommended) and npm
- A MongoDB database (MongoDB Atlas free tier works)
- A Qdrant instance (Qdrant Cloud free tier works)
- A [Jina AI](https://jina.ai/) API key for embeddings
- A Google Gemini API key for answer generation

### 1. Clone and install

```bash
git clone https://github.com/sarah-builds/CodeTrek.git
cd CodeTrek

cd server && npm install
cd ../client && npm install
```

### 2. Configure environment variables

Create `server/.env` (never commit this file). Check `server/config/index.js` for the exact variable names and defaults. The list below is a guide:

```env
# Database
MONGODB_URI=<your MongoDB connection string>

# Auth
JWT_SECRET=<a long random secret>

# Vector store
QDRANT_URL=<your Qdrant cluster URL>
QDRANT_API_KEY=<your Qdrant API key>
QDRANT_COLLECTION=code_chunks_jina

# Embeddings
EMBEDDING_PROVIDER=jina
EMBEDDING_MODEL=jina-embeddings-v3
EMBEDDING_DIMENSIONS=768
JINA_API_KEY=<your Jina key>

# Answer generation
GEMINI_API_KEY=<your Gemini key>
```

> The `jina` provider requires `JINA_API_KEY`. The code also still supports `EMBEDDING_PROVIDER=gemini`. Use a separate collection for each embedding model, because vectors from different models cannot be mixed.

### 3. Run locally

```bash
# terminal 1
cd server
npm run dev

# terminal 2
cd client
npm run dev
```

Open the address Vite prints (usually `http://localhost:5173`).

> **Careful:** if your local `.env` points at the same MongoDB, Qdrant and API keys as production, local actions change production data and use real quota. Use separate resources for development when you can.

### 4. Production build

```bash
cd client
npm run build
```

## Demo mode operations

Demo repositories are normal repositories that have been indexed and then flagged. Run these from the `server` folder.

```bash
# Flag (or unflag) a repository as a public demo
node scripts/setDemoRepository.js <repositoryId> true --title "Express.js" --description "Short description" --sort 0

# Generate example answers (saved as pending_review)
node scripts/generateDemoAnswers.js <repositoryId>

# Review, then approve or reject
node scripts/reviewDemoAnswers.js <repositoryId>
node scripts/reviewDemoAnswers.js <repositoryId> --approve all
```

Approved answers are tied to the repository's active index version. If a demo repository is re-indexed, its answers must be regenerated and approved again.

## Testing

```bash
# backend
cd server
npx jest

# frontend unit tests and production build
cd client
npm run build
```

## Roadmap

- [ ] Private repository support through a GitHub App (read-only, least privilege)
- [ ] Webhook-based re-indexing when a repository changes
- [ ] More languages (Python, Java) through additional analyzers
- [ ] Feature-flow tracing ("show me how registration works")
- [ ] Impact analysis ("what could break if I change this file?")
- [ ] Reuse source files already fetched during analysis to speed up indexing

## Author

Built by **Sarah**.

- GitHub: [sarah-builds](https://github.com/sarah-builds)
- Live app: [codetrek.onrender.com](https://codetrek.onrender.com/)

<!-- Add a LICENSE file and mention it here, e.g. "Released under the MIT License." -->
