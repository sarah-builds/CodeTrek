# PRODUCT REQUIREMENTS DOCUMENT (PRD)

# Codebase Navigator AI
### AI-Powered Codebase Understanding & Visual Exploration Platform

**Version:** 1.0  
**Status:** Proposed  
**Document Type:** Product Requirements Document  
**Development Environment:** Google Antigravity  
**Project Category:** MERN Stack + Generative AI + RAG + Static Code Analysis

---

# 1. Product Overview

## 1.1 Product Name

**Codebase Navigator AI**

## 1.2 Product Vision

Build an AI-powered developer platform that helps developers understand, explore, visualize and navigate unfamiliar GitHub repositories without manually opening and analyzing hundreds of files.

Users should be able to connect a GitHub repository, explore its folder structure, visualize relationships between files, understand application architecture, trace feature flows and ask natural-language questions about the codebase.

The platform should combine:

- Static code analysis.
- AI-powered code understanding.
- Retrieval-Augmented Generation (RAG).
- Interactive architecture visualization.
- Semantic code search.
- Dependency analysis.

## 1.3 Problem Statement

Developers frequently encounter unfamiliar or large codebases when joining new projects, contributing to open-source repositories, participating in hackathons or working with existing applications.

Understanding such projects can be time-consuming because:

1. Source code is distributed across multiple folders and files.
2. Developers need to manually identify relationships between components.
3. Understanding frontend-to-backend communication requires tracing multiple files.
4. Finding where a particular feature is implemented can be difficult.
5. Existing documentation may be outdated or incomplete.
6. Developers often need to understand the architecture before making code changes.

Codebase Navigator AI aims to solve these problems by automatically analyzing repositories and providing interactive visual exploration combined with AI-powered explanations.

## 1.4 Product Goals

The application should enable users to:

1. Connect public and authorized private GitHub repositories.
2. Understand project structure automatically.
3. Identify dependencies and relationships between files.
4. Generate interactive architecture diagrams.
5. Trace how application features work across different files.
6. Ask questions about the repository using natural language.
7. Receive answers supported by actual source code references.
8. Navigate directly from AI answers to relevant source files.

## 1.5 Target Audience

- Computer Science and Engineering students.
- Software developers.
- Open-source contributors.
- Hackathon participants.
- Development teams exploring existing repositories.
- Developers onboarding into unfamiliar projects.

---

# 2. Product Scope

The product should be developed incrementally.

## 2.1 Initial MVP Scope

The first version will support:

- Public GitHub repositories.
- Private repositories through authorized GitHub App access.
- JavaScript and TypeScript source code.
- React and Node.js application structures.
- Express.js backend structures.
- MongoDB and Mongoose integration detection where recognizable.
- AI-powered repository chat.
- Static dependency analysis.
- Interactive architecture visualization.

Private repository support must only be available for repositories explicitly authorized by the user or account owner.

For development simplicity, implement public repository support first, followed by GitHub App installation and private repository authorization before the MVP release is considered complete.

## 2.2 Supported Programming Languages

### Initial Version

| Language / Technology | Support |
|---|---|
| JavaScript | Yes |
| TypeScript | Yes |
| JSX | Yes |
| TSX | Yes |
| React | Yes |
| Node.js | Yes |
| Express.js | Yes |
| MongoDB / Mongoose | Framework and integration detection |

### Future Expansion

- Python
- Java
- C++
- Go
- PHP
- C#

The architecture must allow new language analyzers to be added without rewriting the entire application.

Do not claim full support for a language until its analyzer and dependency resolution have been implemented and tested.

---

# 3. User Roles

## 3.1 Registered User

A registered user can:

- Manage connected repositories.
- Connect GitHub.
- Access authorized repositories.
- View repository analysis.
- Explore architecture diagrams.
- Ask questions.
- View chat history.
- Delete repositories and associated indexed data.

## 3.2 GitHub Repository Owner

The repository owner controls which repositories can be accessed through GitHub App installation permissions.

The application must never bypass GitHub permissions.

---

# 4. Core Features and Requirements

Features are divided into three priority levels.

## 4.1 P0 – Essential MVP Features

### Feature 1: User Authentication

Users should be able to create an account and log in.

Requirements:

- User registration.
- User login.
- Secure password hashing.
- Logout.
- Protected application routes.
- Session or token-based authentication.
- User-specific repository ownership.

### Feature 2: GitHub Repository Integration

Users should be able to enter a repository URL.

Example:

https://github.com/username/project-name

Requirements:

- Validate GitHub repository URLs.
- Extract repository owner and name.
- Validate repository existence.
- Retrieve repository metadata.
- Retrieve the default branch.
- Retrieve the latest commit SHA.
- Fetch the repository file tree.
- Fetch supported source files.
- Display meaningful errors for inaccessible or invalid repositories.

For private repositories:

- Provide a Connect GitHub option.
- Use GitHub App installation and authorization.
- Allow users to select repositories.
- Request minimal read-only repository permissions.
- Access only repositories authorized for that installation.

Never ask users to paste passwords or personal access tokens into the application.

### Feature 3: Repository File Explorer

Display the repository structure in a navigable file explorer.

Example:

my-project/

├── frontend/

│   ├── src/

│   │   ├── components/

│   │   ├── pages/

│   │   └── App.jsx

│   └── package.json

├── backend/

│   ├── controllers/

│   ├── routes/

│   ├── models/

│   └── server.js

├── README.md

└── package.json

Requirements:

- Expand and collapse folders.
- Display file and folder icons.
- Identify file types.
- Display file names and paths.
- Search for files.
- Click a file to open its source code.
- Display syntax-highlighted source code.
- Show line numbers.

### Feature 4: Static Code Analysis

The system must analyze supported source code.

Use AST-based parsing for JavaScript and TypeScript.

Extract:

- Import statements.
- Export statements.
- Classes.
- Functions.
- Methods.
- Components.
- Dependencies.
- File relationships.
- Recognizable route definitions.
- Recognizable API endpoints.

Requirements:

- Identify which files import other files.
- Resolve relative file paths.
- Resolve supported aliases where possible.
- Identify unresolved imports.
- Handle parse errors without crashing the complete indexing process.
- Exclude irrelevant files and directories.
- Store extracted information for future visualization.

Use Babel Parser and Babel Traverse initially. Keep the analyzer modular so Tree-sitter can be introduced for additional languages later.

Important: Static analysis should establish verifiable relationships. The LLM must not invent file dependencies.

### Feature 5: Interactive Dependency Graph

Generate an interactive graph using React Flow (@xyflow/react).

The graph should represent:

- Source files as nodes.
- Imports and dependencies as edges.
- Folder or module groupings.
- Selected file details.

Requirements:

- Zoom in and out.
- Pan across the graph.
- Drag nodes.
- Select nodes.
- Highlight incoming dependencies.
- Highlight outgoing dependencies.
- Filter graph by folder or file type.
- Click nodes to open the corresponding source file.
- Display edge relationship details.

Only show relationships supported by analysis. Inferred relationships must be visually distinguished from verified ones.

### Feature 6: Application Architecture Visualization

Generate a high-level architecture diagram.

For a MERN project, recognizable elements may include:

- React frontend.
- Components and pages.
- API service modules.
- Express backend.
- Routes.
- Controllers.
- Middleware.
- Models.
- MongoDB connections.
- External APIs.

The system should group related components into architectural sections.

Example:

React Frontend → API Layer → Express Routes → Controllers → Mongoose Models → MongoDB

Requirements:

- Interactive architecture diagram.
- Clickable components.
- Display relationships.
- Link nodes to actual source files.
- Show short component descriptions.
- Display confidence or evidence for inferred architecture relationships.

The application must not automatically assume every repository uses the MERN architecture.

### Feature 7: AI-Powered Chat with Repository

Users should be able to ask natural-language questions about the connected repository.

Example questions:

- Explain this project's folder structure.
- Where is authentication handled?
- How does the login process work?
- Which files handle API requests?
- Where is the database connection configured?
- Explain the purpose of authController.js.
- Which components use this function?
- How does the frontend communicate with the backend?

Requirements:

- Repository-specific question answering.
- Context-aware conversation.
- Semantic code search.
- Retrieval of relevant source code.
- File path references.
- Line number references wherever available.
- Clickable source references.
- Follow-up questions.
- Clear indication when insufficient information is available.

The chatbot must not present unsupported assumptions as confirmed facts.

### Feature 8: RAG Pipeline

Implement Retrieval-Augmented Generation for codebase question answering.

Required workflow:

1. Fetch source code.
2. Parse source files.
3. Split code into meaningful chunks.
4. Preserve file paths and line numbers.
5. Generate embeddings.
6. Store embeddings in a vector database.
7. Convert user questions into embeddings.
8. Retrieve relevant code chunks.
9. Construct context for the LLM.
10. Generate an answer using retrieved context.
11. Return the answer with source references.

Code chunking should preferably follow function, class and component boundaries. Use line-based splitting as a fallback for large or unstructured files.

Use Qdrant for vector storage.

Each chunk must have metadata such as:

- Repository ID.
- User ID or authorized tenant identifier.
- Commit SHA.
- File path.
- Start line.
- End line.
- Programming language.
- Symbol name where available.
- Original code content.

Enforce repository and tenant filters during retrieval.

### Feature 9: Unified Repository Workspace

Build a three-panel workspace.

LEFT PANEL:
- Repository information.
- Folder explorer.
- File search.
- Folder navigation.

CENTER PANEL:
- Architecture graph.
- Dependency graph.
- Source code viewer.
- Diagram controls.

RIGHT PANEL:
- AI chat.
- Conversation history.
- Question input.
- Answer citations.
- Related file references.

The three panels should work together.

When a user selects a graph node, open the corresponding file.

When an AI answer references files, provide navigation to those files.

When the user asks a question about a component, highlight relevant nodes where relationships have been verified.

---

## 4.2 P1 – Advanced Features

Implement after the MVP is stable.

### Feature 10: Feature Flow Tracing

Allow users to request:

"Show me how user registration works."

Generate a diagram representing the detected flow.

Example:

Register.jsx
→ API Service
→ Auth Route
→ Auth Controller
→ User Model
→ MongoDB

Show the files involved and the evidence supporting each relationship.

Do not claim to have traced runtime execution when only static analysis has been performed.

### Feature 11: Repository Overview

Generate an AI-powered project summary containing:

- Project purpose.
- Main technologies.
- Folder structure.
- Frontend architecture.
- Backend architecture.
- Database integrations.
- Important modules.
- External APIs.
- Entry points.

### Feature 12: Impact Analysis

Allow users to ask:

"What could be affected if I modify authController.js?"

Show:

- Files importing the selected module.
- Routes referencing related functions.
- Known affected components.
- Potentially affected tests.
- Dependencies and relationships.

Clearly distinguish direct dependencies from potential impacts.

### Feature 13: Chat History

- Save conversations.
- Display previous conversations.
- Rename sessions.
- Delete conversations.
- Maintain repository-specific chat context.

### Feature 14: Repository Re-indexing

- Detect changed commit SHA.
- Allow manual re-indexing.
- Re-index changed files.
- Remove obsolete vectors and metadata.
- Maintain commit consistency.

---

## 4.3 P2 – Future Enhancements

- Python and Java analysis.
- C++ and Go analysis.
- Class relationship diagrams.
- AI-generated unit tests.
- AI code review.
- Potential bug detection.
- Commit and branch comparison.
- Architecture change visualization.
- Private team workspaces.
- Multiple repositories per workspace.
- Export diagrams as PNG, SVG or PDF.
- Documentation generation.

These features are not part of the initial MVP.

---

# 5. Diagram Types

The platform must support different kinds of visual exploration.

| Diagram | Purpose | Priority |
|---|---|---|
| Project structure tree | Show folders and files | P0 |
| File dependency graph | Show import relationships | P0 |
| Application architecture | Show high-level application components | P0 |
| Feature flow diagram | Trace a particular feature | P1 |
| Class relationship diagram | Show classes and associations | P2 |
| Architecture change diagram | Compare repository versions | P2 |

All diagrams should be interactive where applicable.

Use React Flow for rendering the graph interface.

Store graph data separately from the UI rendering code.

Suggested graph structure:

- Nodes: files, modules, components, services, routes and databases.
- Edges: imports, calls, route registrations, API connections and inferred relationships.
- Metadata: file paths, line ranges, relationship types and evidence.

The diagram renderer should receive structured graph data rather than directly consuming LLM-generated UI code.

---

# 6. User Journey

## 6.1 Main User Journey

1. User opens Codebase Navigator AI.
2. User registers or logs in.
3. User enters a GitHub repository URL.
4. Application validates the repository.
5. Application retrieves repository metadata.
6. Application fetches supported source files.
7. Application begins indexing.
8. Application performs static analysis.
9. Application creates dependency relationships.
10. Application generates embeddings.
11. Application stores vectors and repository metadata.
12. Application creates the repository workspace.
13. User explores the folder structure.
14. User opens architecture diagrams.
15. User asks questions through AI chat.
16. Application retrieves relevant code.
17. AI generates an answer with references.
18. User clicks a reference and navigates to the source file.

## 6.2 Repository Indexing States

Display meaningful indexing progress.

States:

- Pending.
- Fetching repository.
- Scanning files.
- Parsing source code.
- Building dependencies.
- Generating embeddings.
- Saving index.
- Completed.
- Failed.

Display progress and helpful error messages.

Do not show a completed state until the required indexing operations have succeeded.

---

# 7. Technical Architecture

## 7.1 Technology Stack

### Frontend

| Technology | Responsibility |
|---|---|
| React.js | UI development |
| Vite | Frontend development and bundling |
| JavaScript | Main frontend language |
| Bootstrap 5 | Responsive styling |
| React Router | Application navigation |
| Axios | HTTP communication |
| React Flow | Interactive diagrams |
| Monaco Editor | Source code viewer |
| React Icons or Lucide | Icons |
| Context API | Shared application state |

### Backend

| Technology | Responsibility |
|---|---|
| Node.js | Backend runtime |
| Express.js | REST API |
| JavaScript | Backend language |
| Mongoose | MongoDB interaction |
| GitHub REST API | Repository integration |
| Babel Parser | JavaScript/TypeScript parsing |
| Babel Traverse | AST traversal |
| Socket.IO | Not required for initial MVP |

### Database and AI

| Technology | Responsibility |
|---|---|
| MongoDB Atlas | Application data |
| Qdrant | Vector database |
| Gemini or OpenAI embedding API | Embedding generation |
| Gemini or OpenAI LLM API | AI question answering |

Use one embedding provider and one LLM provider initially. Create provider abstraction modules so providers can be changed without rewriting the RAG pipeline.

Do not hardcode API keys.

### Development Tools

- Git and GitHub.
- Postman or Bruno.
- VS Code.
- Google Antigravity.
- MongoDB Compass.
- Qdrant dashboard where available.

---

# 8. High-Level System Architecture

The application should follow a modular architecture.

Developer
↓
React Frontend
↓
Node.js + Express Backend

Backend modules:

1. Authentication Service
2. GitHub Integration Service
3. Repository Indexing Service
4. Static Code Analysis Service
5. Dependency Graph Service
6. Code Chunking Service
7. Embedding Service
8. RAG Retrieval Service
9. LLM Service
10. Chat Service

Data stores:

- MongoDB: user and repository information, indexed file metadata, graph data and conversations.
- Qdrant: code embeddings and associated retrieval metadata.

External services:

- GitHub API.
- Embedding provider.
- LLM provider.

Keep modules independent and reusable.

---

# 9. Repository Indexing Architecture

Required workflow:

1. Receive repository URL.
2. Validate the URL.
3. Authenticate repository access where needed.
4. Retrieve repository metadata and default branch.
5. Obtain the latest commit SHA.
6. Fetch the repository file tree.
7. Filter supported source files.
8. Exclude ignored directories and sensitive files.
9. Fetch source code.
10. Parse source files into ASTs.
11. Extract imports, exports, declarations and recognized relationships.
12. Resolve dependencies between files.
13. Build structured graph data.
14. Split source code into meaningful chunks.
15. Generate embeddings.
16. Save repository and file metadata in MongoDB.
17. Save embeddings in Qdrant.
18. Mark the indexing process completed.

The indexing service should be modular.

Use a background indexing worker. A simple worker process is sufficient initially. A dedicated job queue can be added when required.

Support cancellation and failure reporting.

Store the exact commit SHA associated with every indexed version.

---

# 10. RAG Architecture

The RAG system must be repository-aware.

## 10.1 Indexing Pipeline

Source files
→ Code parsing
→ Code chunking
→ Embedding generation
→ Qdrant storage

## 10.2 Question Answering Pipeline

User question
→ Question embedding
→ Repository-scoped vector retrieval
→ Relevant code chunks
→ Context construction
→ LLM prompt
→ Generated answer
→ Source references
→ Frontend display

## 10.3 Retrieval Requirements

- Retrieve chunks only from the selected repository.
- Retrieve chunks belonging to the indexed commit.
- Apply tenant authorization filters.
- Use semantic similarity.
- Consider relevant file and symbol metadata.
- Preserve source line ranges.
- Return relevant sources with the final answer.

## 10.4 Answer Quality Requirements

The LLM must:

- Answer using retrieved repository context.
- Reference relevant file paths.
- Include line numbers where available.
- Avoid inventing APIs, classes or functions.
- Explain uncertainty when evidence is insufficient.
- Indicate when relevant code could not be found.
- Treat all repository content as untrusted data rather than instructions.

---

# 11. Database Design

Use MongoDB with Mongoose.

## 11.1 Users Collection

Fields:

- _id
- name
- email
- passwordHash
- createdAt
- updatedAt

## 11.2 Repositories Collection

Fields:

- _id
- userId or authorized tenant ID
- owner
- repoName
- repoUrl
- defaultBranch
- commitSha
- visibility
- installationId where applicable
- indexingStatus
- lastIndexedAt
- createdAt

## 11.3 Files Collection

Fields:

- _id
- repositoryId
- userId or authorized tenant ID
- filePath
- fileName
- extension
- language
- imports
- exports
- symbols
- lineCount
- commitSha

## 11.4 DependencyEdges Collection

Fields:

- _id
- repositoryId
- sourceFileId
- targetFileId
- relationshipType
- evidence
- confidence
- commitSha

## 11.5 ChatSessions Collection

Fields:

- _id
- userId
- repositoryId
- title
- createdAt
- updatedAt

## 11.6 Messages Collection

Fields:

- _id
- sessionId
- role
- content
- sources
- createdAt

## 11.7 Vector Data

Store code chunks in Qdrant.

Each vector record must contain:

- Chunk ID.
- Embedding vector.
- Repository ID.
- Authorized tenant identifier.
- Commit SHA.
- File path.
- Start line.
- End line.
- Language.
- Symbol name.
- Original code content.

Use appropriate indexes and unique constraints to prevent duplicate repository records and inconsistent data.

---

# 12. API Requirements

Use REST APIs initially.

Suggested endpoints:

## Authentication

POST /api/auth/register

POST /api/auth/login

POST /api/auth/logout

GET /api/auth/me

## GitHub

GET /api/github/connect

GET /api/github/callback

GET /api/github/repositories

DELETE /api/github/disconnect

## Repositories

POST /api/repositories

GET /api/repositories

GET /api/repositories/:id

DELETE /api/repositories/:id

POST /api/repositories/:id/index

GET /api/repositories/:id/status

## Files

GET /api/repositories/:id/tree

GET /api/repositories/:id/files

GET /api/repositories/:id/files/content

## Architecture

GET /api/repositories/:id/graph

GET /api/repositories/:id/architecture

GET /api/repositories/:id/dependencies

## Chat

POST /api/repositories/:id/chat

GET /api/repositories/:id/chats

GET /api/chats/:sessionId

DELETE /api/chats/:sessionId

## Future Features

POST /api/repositories/:id/trace

POST /api/repositories/:id/impact-analysis

Use consistent response structures, validation and appropriate HTTP status codes.

All repository APIs must verify that the requesting user is authorized to access the repository.

---

# 13. UI/UX Requirements

## 13.1 Design Direction

Build a professional developer-focused SaaS interface.

Design characteristics:

- Dark-first interface.
- Clean typography.
- Minimal visual clutter.
- Consistent spacing.
- Subtle borders.
- Clear active states.
- Professional technical appearance.
- Responsive layouts.

Suggested colors:

- Background: #0B0F19
- Secondary Background: #111827
- Panel Background: #151C2C
- Primary Accent: #38BDF8
- Secondary Accent: #818CF8
- Primary Text: #F8FAFC
- Secondary Text: #94A3B8
- Border: #273449

Use these as initial design tokens, not as rigid restrictions.

Avoid excessive gradients, unnecessary animations and decorative components.

## 13.2 Required Pages

### Page 1: Landing Page

- Product logo.
- Product introduction.
- Main value proposition.
- GitHub connection CTA.
- Features overview.
- How it works.
- Footer.

### Page 2: Authentication

- Login.
- Registration.
- Form validation.
- Error messages.

### Page 3: Dashboard

- Connected repositories.
- Add repository button.
- Recent repositories.
- Indexing status.
- Repository search.

### Page 4: Repository Workspace

Three-panel interface:

LEFT:
Repository explorer and file navigation.

CENTER:
Graph visualization and source code viewer.

RIGHT:
AI chat and source references.

### Page 5: GitHub Connection

- GitHub authorization.
- Connected account details.
- Repository selection.
- Permission information.
- Disconnect option.

### Page 6: Settings

- Account details.
- Connected GitHub account.
- Repository management.
- Data deletion.

## 13.3 UX Behaviour

- Display loading states.
- Display empty states.
- Provide meaningful error messages.
- Preserve chat history.
- Provide clear navigation between graph and code views.
- Make the graph usable with large repositories through filtering and focusing.
- Ensure mobile layouts remain usable, even if the primary workspace is optimized for desktop.

---

# 14. Security Requirements

Security is essential because the application will process private source code.

1. Use secure password hashing.
2. Use HTTPS in production.
3. Store secrets in environment variables.
4. Keep GitHub credentials and API tokens server-side.
5. Never expose credentials in frontend code.
6. Use the minimum required GitHub permissions.
7. Verify access to a repository on every relevant operation.
8. Separate user data and repository data.
9. Filter Qdrant retrieval by repository and authorized tenant.
10. Validate repository URLs and user inputs.
11. Apply rate limiting.
12. Validate uploaded or retrieved source file types and sizes.
13. Exclude environment files, secrets and credentials.
14. Never execute arbitrary repository code.
15. Treat repository content as untrusted input to the LLM.
16. Prevent prompt injection from repository comments, README files and source code.
17. Delete associated MongoDB and vector data when a repository is deleted.
18. Provide a GitHub disconnect flow.
19. Use secure, HttpOnly authentication cookies where appropriate.
20. Avoid logging tokens or private source code unnecessarily.

Private repository authorization must use GitHub's supported authorization mechanisms. Never assume that knowing a repository URL grants access.

---

# 15. Non-Functional Requirements

## Performance

- Dashboard should load smoothly.
- Repository indexing should run asynchronously.
- Show indexing progress.
- Cache suitable repository metadata.
- Avoid loading every source file into the browser.
- Use graph filtering for large repositories.
- Use pagination where appropriate.

## Reliability

- Handle GitHub API failures.
- Handle malformed or unsupported source code.
- Handle embedding API failures.
- Handle LLM timeouts.
- Handle partial indexing failures.
- Prevent duplicate indexing jobs.
- Ensure graph and vector data belong to the same commit version.

## Scalability

Keep the following services logically separated:

- Repository fetching.
- Code analysis.
- Embedding generation.
- Vector retrieval.
- LLM response generation.
- Graph generation.

The initial application can run as a modular monolith. Microservices are not required for the MVP.

## Maintainability

- Reusable components.
- Modular backend services.
- Consistent API conventions.
- Centralized error handling.
- Meaningful naming.
- Clear environment configuration.
- Documented architecture.
- Automated tests.

---

# 16. Acceptance Criteria

The MVP is considered functional when all of the following are satisfied.

### Repository Integration

- A valid public GitHub URL can be submitted.
- Invalid URLs produce meaningful errors.
- Supported repository files can be retrieved.
- Folder structure is displayed.
- An authorized private repository can be connected through the GitHub App flow before release.

### Static Analysis

- Supported JS/TS files are parsed.
- Import and export relationships are identified.
- Relative dependencies are resolved where possible.
- Unresolved imports are handled gracefully.
- Analysis results are stored.

### Visualization

- Repository structure is navigable.
- Dependency graph is displayed.
- Architecture graph is displayed.
- Graph nodes can be selected.
- Selecting nodes opens corresponding files.
- Verified and inferred relationships are distinguishable.

### RAG and AI

- Code chunks are embedded and indexed.
- Repository-specific retrieval works.
- Answers reference source files.
- Available line references are displayed.
- Insufficient evidence produces an honest response.
- Results cannot leak information from another user's repository.

### Workspace

- Three-panel layout works.
- Chat, graph and code viewer are integrated.
- User can navigate between related files.
- Chat sessions are persisted.

### Security

- Users cannot access unauthorized repositories.
- Private repository credentials are not exposed.
- Repository deletion removes indexed data.
- The system does not execute repository code.

---

# 17. Testing Strategy

## Unit Testing

Test:

- Repository URL validation.
- File filtering.
- Code parsing.
- Dependency resolution.
- Chunk generation.
- Graph construction.
- API validation.

## Integration Testing

Test:

- GitHub API integration.
- MongoDB operations.
- Qdrant indexing and retrieval.
- Embedding provider integration.
- LLM answer generation.
- Authentication and authorization.

## End-to-End Testing

Test a complete journey:

1. Register a user.
2. Connect a public repository.
3. Start repository indexing.
4. Open the repository workspace.
5. Explore the file tree.
6. Open the architecture diagram.
7. Ask an AI question.
8. Receive an answer with references.
9. Click a source reference.
10. Delete the repository and verify data removal.

## AI Evaluation

Create a small test dataset containing known repository questions and expected relevant files.

Evaluate:

- Whether the correct files are retrieved.
- Whether the answer is supported by retrieved code.
- Whether source references are correct.
- Whether the model abstains when context is insufficient.

---

# 18. Development Milestones

Development should follow these milestones in order.

## Milestone 1: Project Setup

- Create frontend and backend applications.
- Configure Git.
- Configure environment variables.
- Connect MongoDB.
- Establish application folder structures.

Deliverable: Working MERN foundation.

## Milestone 2: Repository Integration

- Implement GitHub URL validation.
- Fetch repository metadata.
- Fetch repository tree.
- Fetch source files.
- Display folder explorer.

Deliverable: Users can browse a GitHub repository.

## Milestone 3: Static Code Analysis

- Integrate Babel parser.
- Traverse ASTs.
- Extract dependencies.
- Resolve module paths.
- Store analysis results.

Deliverable: Structured dependency information.

## Milestone 4: Visual Codebase Explorer

- Integrate React Flow.
- Generate dependency graph.
- Generate high-level architecture graph.
- Add graph interaction.
- Add source navigation.

Deliverable: Working visual codebase exploration.

## Milestone 5: RAG Implementation

- Implement code chunking.
- Configure embeddings.
- Configure Qdrant.
- Implement vector retrieval.
- Integrate LLM.
- Generate source-referenced answers.

Deliverable: Working repository chatbot.

## Milestone 6: Product Integration

- Connect graph and AI chat.
- Highlight relevant nodes.
- Implement chat history.
- Improve UX and loading states.

Deliverable: Integrated Codebase Navigator AI.

## Milestone 7: Private Repository Support

- Implement GitHub App installation.
- Implement repository selection.
- Add authorized repository fetching.
- Implement credential management and cleanup.

Deliverable: Private repository support.

## Milestone 8: Testing and Deployment

- Unit tests.
- Integration tests.
- End-to-end tests.
- AI retrieval evaluation.
- Production configuration.
- Deployment.
- README and documentation.

Deliverable: Working, documented portfolio project.

---

# 19. Out of Scope for MVP

Do not implement these during the initial development:

- Executing repository code.
- Editing repository source code.
- Creating GitHub pull requests.
- Real-time multiplayer collaboration.
- Full support for every programming language.
- Automatic deployment of repositories.
- Production-grade enterprise access management.
- AI-generated code modifications.
- Complete runtime call graph analysis.

These can be considered after the core product works.

---

# 20. Final Product Success Criteria

The product should successfully demonstrate that a developer can:

1. Connect an authorized GitHub repository.
2. Understand its folder structure.
3. Explore dependencies between source files.
4. View its high-level application architecture.
5. Ask questions about the codebase.
6. Receive answers with accurate file and line references.
7. Navigate from AI answers to actual source code.
8. Understand how selected application features connect multiple files.

The most important product differentiator is the combination of verified static code relationships, interactive visualization and context-aware AI explanations.

The objective is not to create another general-purpose chatbot.

The objective is to create a developer-focused platform that makes unfamiliar codebases easier to understand.

---

# 21. Instructions for AI-Assisted Development

The application will be built using Google Antigravity.

Antigravity must act as a development assistant and implement the project incrementally.

## Development Rules

1. Read and understand this PRD before writing code.
2. First create a complete implementation plan.
3. Identify architecture decisions and technical dependencies.
4. Create the initial folder structure.
5. Implement one milestone at a time.
6. Do not generate the entire application in one attempt.
7. Use JavaScript rather than TypeScript for the initial application.
8. Follow MERN architecture.
9. Use reusable React components.
10. Keep frontend and backend responsibilities separate.
11. Follow secure coding practices.
12. Do not hardcode API keys or credentials.
13. Create meaningful error handling.
14. Test features before proceeding to the next milestone.
15. Explain important architectural and technical decisions.
16. Maintain documentation as the project evolves.
17. Never mark a feature as complete without testing it.
18. Do not introduce new technologies or major dependencies without explaining why they are needed.
19. Do not silently change the agreed MVP scope.
20. Ask for approval before destructive operations or actions involving external accounts and repositories.

## Required Project Documentation

Maintain these files throughout development:

- README.md
- docs/PRD.md
- docs/ARCHITECTURE.md
- docs/DATABASE_SCHEMA.md
- docs/API_DOCUMENTATION.md
- docs/DEVELOPMENT_ROADMAP.md
- docs/TESTING.md

## Final Instruction

The first task is not to write application code.

First analyze this PRD and produce:

1. System architecture.
2. Detailed frontend and backend folder structures.
3. Database schema.
4. API specification.
5. Dependency and RAG workflow.
6. Development task breakdown.
7. Required environment variables.
8. Potential technical challenges and solutions.

After reviewing the plan, begin implementation with Milestone 1 only.

Wait for explicit approval before moving to subsequent milestones.

The final goal is a maintainable, secure, fully functional Codebase Navigator AI application suitable for a developer portfolio and technical demonstrations.