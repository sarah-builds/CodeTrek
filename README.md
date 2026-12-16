<div align="center">

<h1>
  <img src="docs/images/codetrek-logo.svg" alt="CodeTrek logo" width="40" height="40" />
  CodeTrek
</h1>

<h3>Understand any codebase. Trace how it fits together.</h3>

</div>

CodeTrek is an AI-powered codebase explorer that turns a public GitHub repository into a navigable view of its structure, dependencies, symbols, and call relationships. It also lets developers ask natural-language questions about the code and receive answers grounded in retrieved source files, with file and line citations.

<p align="center">
  <a href="https://codetrek.onrender.com/"><strong>Live Demo</strong></a>
  &nbsp; · &nbsp;
  <a href="https://github.com/sarah-builds/CodeTrek"><strong>Source Code</strong></a>
</p>

---

## The problem

Joining an unfamiliar codebase often means spending hours jumping between folders, tracing imports, searching for function definitions, and trying to understand how the pieces connect.

CodeTrek brings these discovery workflows into one workspace. Instead of only searching for text, developers can inspect the repository structure, explore relationships extracted from source code, and ask questions with evidence they can open and verify.

## What you can do with CodeTrek

- **Explore a GitHub repository** — add a public repository and let CodeTrek fetch and index its contents.
- **Navigate the file structure** — browse the repository through a searchable file explorer and inspect source files.
- **Inspect symbols** — discover functions, arrow functions, classes, methods, and React components extracted from supported source files.
- **Trace dependencies** — inspect imports and dependency relationships between files.
- **Explore call sites** — inspect direct and method calls found during static analysis.
- **Visualize the codebase** — explore relationships through an interactive dependency graph.
- **Ask AI about the code** — ask questions in natural language and receive answers grounded in retrieved repository context, with clickable file and line citations.
- **Try curated demos** — explore prepared public repositories, including Express, Axios, and Shopie, without first importing your own repository.

## How it works

1. **Connect a repository** — provide a public GitHub repository URL.
2. **Index and analyse** — CodeTrek fetches the repository tree and source files, then runs background indexing and static analysis.
3. **Explore relationships** — Babel-based analysis extracts code symbols, imports, exports, and calls for the explorer views and graph.
4. **Build the AI search index** — source code is chunked, embedded, and stored in Qdrant for semantic retrieval.
5. **Ask and verify** — a question is embedded and matched against the active repository index. Gemini generates a grounded response, and returned citations are checked against the retrieved code chunks before being shown.

## Architecture

```mermaid
flowchart TD
    A["Public GitHub Repository"] --> B["Repository Fetching and Indexing"]
    B --> C["MongoDB"]
    B --> D["Static Code Analysis"]
    D --> E["Symbols, Imports, Exports, Calls"]
    E --> F["Dependency Graph"]
    D --> G["Code Chunking"]
    G --> H["Jina Embeddings"]
    H --> I[("Qdrant Vector Store")]

    U["Developer Question"] --> Q["Query Embedding"]
    Q --> I
    I --> R["Relevant Code Chunks"]
    R --> L["Gemini Answer Generation"]
    L --> V["Citation Validation"]
    V --> O["Answer with File and Line References"]
```

### Retrieval and answer grounding

CodeTrek uses a Retrieval-Augmented Generation (RAG) workflow:

- **Embeddings:** Jina `jina-embeddings-v3` with 768-dimensional vectors in the current configured setup.
- **Vector search:** Qdrant stores code chunks and retrieves relevant passages for a question.
- **Answer generation:** Google Gemini generates the natural-language response using retrieved code context.
- **Repository isolation:** retrieval is scoped to the requesting user, selected repository, and its active RAG version.
- **Citation checks:** file paths and line ranges returned by the model are validated against retrieved chunks. Invalid or unsupported citations are discarded.

Repository source code is treated as untrusted context. CodeTrek uses it to answer questions; it does not execute repository code as part of the Q&A flow.

## Demo repositories

Try CodeTrek with the curated examples available in the live application:

| Repository | Explore |
|---|---|
| **Express** | Routing, middleware, and server setup |
| **Axios** | Instances, interceptors, cancellation, and errors |
| **Shopie** | Application architecture, authentication, cart, and checkout flows |

In demo mode, an approved pre-generated answer can be served as **Instant**. Questions without an approved answer use the **Live** RAG pipeline. Custom questions remain available through the live Q&A experience.

## Technology stack

| Layer | Technologies |
|---|---|
| Frontend | React 18, Vite 5, Bootstrap 5, React Router, Axios |
| Graph visualization | `@xyflow/react`, ELK.js |
| Backend | Node.js, Express 4 |
| Static analysis | `@babel/parser`, `@babel/traverse` |
| Data and persistence | MongoDB, Mongoose |
| Semantic retrieval | Jina Embeddings v3, Qdrant |
| Answer generation | Google Gemini API |
| GitHub integration | GitHub REST API, Octokit |
| Background processing | `p-queue` |
| Validation and observability | Joi, Pino |
| Backend testing | Jest, Supertest, MongoDB Memory Server |

## Run locally

### Prerequisites

- Node.js and npm
- A MongoDB database (MongoDB Atlas or a local MongoDB instance)
- A Qdrant instance (Qdrant Cloud or local)
- A Jina API key for embeddings when using the Jina provider
- A Google Gemini API key for AI answer generation
- GitHub access to the public repositories you want to index; a GitHub token is optional but can help with API rate limits

### 1. Clone the repository

```bash
git clone https://github.com/sarah-builds/CodeTrek.git
cd CodeTrek
```

### 2. Install dependencies

```bash
npm install --prefix server
npm install --prefix client
```

### 3. Configure the backend

Create `server/.env` and add your own credentials. The following is a template for the current Jina-based RAG configuration:

```dotenv
PORT=5000
CLIENT_ORIGIN=http://localhost:5173
LOG_LEVEL=info

# MongoDB
MONGODB_URI=mongodb://127.0.0.1:27017/codetrek
MONGODB_URI_TEST=mongodb://127.0.0.1:27017/codetrek_test

# Authentication: use a strong random value of at least 32 characters
JWT_SECRET=replace-with-a-strong-random-secret-of-at-least-32-characters

# Embeddings
EMBEDDING_PROVIDER=jina
EMBEDDING_MODEL=jina-embeddings-v3
EMBEDDING_DIMENSIONS=768
JINA_API_KEY=your-jina-api-key

# Grounded answer generation
GEMINI_API_KEY=your-gemini-api-key

# Qdrant
QDRANT_URL=https://your-qdrant-cluster-url
QDRANT_API_KEY=your-qdrant-api-key
QDRANT_COLLECTION=code_chunks_jina

# Optional: improves GitHub API rate limits
GITHUB_TOKEN=your-github-token
```

**Configuration notes**

- `MONGODB_URI_TEST` is part of the server's validated configuration and should point to a separate test database.
- `JINA_API_KEY` is required when `EMBEDDING_PROVIDER=jina`.
- `GEMINI_API_KEY` is used for grounded answer generation.
- The Qdrant collection must use the same vector dimensions as the configured embedding provider. The example above uses 768 dimensions.
- Never commit `.env` files or API keys. Keep real credentials in local environment files or your deployment platform's secret settings.

### 4. Start the application

Run the backend and frontend in separate terminals from the project root.

**Terminal 1 — backend**

```bash
npm run dev:server
```

**Terminal 2 — frontend**

```bash
npm run dev:frontend
```

Open the Vite development URL:

```text
http://localhost:5173
```

### Production build

The root package scripts can build the frontend and start the combined Express application:

```bash
npm run build:frontend
npm run start:prod
```

Set `NODE_ENV=production` and configure production environment variables in the deployment environment before starting the server.

## Testing

Run the backend Jest test suite from the project root:

```bash
npm test
```

The server package also defines a separate integration-test command:

```bash
npm run test:integration --prefix server
```

Integration tests may require external services or network access depending on the test being run. Use dedicated test credentials and databases; never point tests at production data.

## Project structure

```text
CodeTrek/
├── client/                 # React + Vite frontend
│   └── src/
│       ├── components/     # Explorer, graph, and UI components
│       ├── pages/          # Landing, dashboard, and explorer pages
│       └── ...
├── server/                 # Express backend
│   ├── config/             # Validated application configuration
│   ├── controllers/        # API request handlers
│   ├── jobs/               # Background indexing and RAG jobs
│   ├── models/             # Mongoose models
│   ├── routes/             # API routes
│   ├── services/           # GitHub, analysis, embeddings, RAG, Qdrant
│   └── tests/              # Backend tests
├── docs/                   # Project documentation
├── scripts/                # Repository and maintenance scripts
└── package.json            # Root development and production scripts
```

## Security and reliability

- JWT-based authentication uses an HttpOnly cookie.
- Repository APIs enforce repository ownership checks.
- Semantic retrieval is filtered to the current user, repository, and active RAG version.
- AI citations are validated against retrieved source chunks before being returned.
- External AI and vector-store calls include bounded retry and timeout handling.
- Indexing and analysis work is tracked through persisted job records and versioned repository state.

## Current scope

CodeTrek's current repository-analysis workflow focuses on JavaScript, JSX, TypeScript, and TSX source files. The live demo is designed around public GitHub repositories. Results depend on the repository contents that can be fetched and successfully indexed; unsupported syntax, unavailable files, or insufficient retrieved context can limit analysis or AI answers.

---

<p align="center">
  <strong>CodeTrek</strong><br />
  Explore the structure. Follow the connections. Ask better questions.
</p>
