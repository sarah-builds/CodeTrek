// client/src/pages/LandingPage.jsx
import React, { useContext, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import PublicNavbar from '../components/PublicNavbar';
import { AuthContext } from '../context/AuthContext';
import { listDemoRepositories } from '../api/demo';
import { getSuggestedQuestionsForRepo } from '../data/demoQuestions';

const STEPS = [
  {
    num: '1',
    title: 'Paste URL',
    desc: 'Add any public GitHub repository URL from your dashboard.',
  },
  {
    num: '2',
    title: 'Analyse code',
    desc: 'Background workers parse JS/JSX/TS/TSX files into symbols, imports, and call sites.',
  },
  {
    num: '3',
    title: 'Build graph',
    desc: 'Explore interactive file dependencies, neighborhoods, and cross-file call links.',
  },
  {
    num: '4',
    title: 'Ask AI',
    desc: 'Ask natural-language questions answered with grounded citations to exact files and lines.',
  },
];

const FEATURES = [
  {
    title: 'Verified static analysis',
    desc: 'AST-backed symbol extraction for functions, classes, methods, and React components with exact line ranges.',
  },
  {
    title: 'Interactive dependency graph',
    desc: 'Inspect internal imports, unresolved packages, 1–2 hop neighborhoods, and full-page graph navigation.',
  },
  {
    title: 'RAG chat with citations',
    desc: 'Semantic search over code chunks paired with clickable source citations that jump straight to File View.',
  },
  {
    title: 'File explorer & source viewer',
    desc: 'Browse repository trees and jump directly to highlighted symbol definitions and call sites.',
  },
];

const LandingPage = () => {
  const { user } = useContext(AuthContext);
  const [demoRepos, setDemoRepos] = useState([]);
  const [demosLoading, setDemosLoading] = useState(true);
  const [demosError, setDemosError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    async function loadDemos() {
      setDemosLoading(true);
      setDemosError('');
      try {
        const data = await listDemoRepositories(controller.signal);
        setDemoRepos(Array.isArray(data?.repositories) ? data.repositories : []);
      } catch (err) {
        if (err.name !== 'CanceledError' && err.name !== 'AbortError') {
          setDemosError('Live demos are temporarily unavailable while the server wakes up. Please refresh in a moment.');
        }
      } finally {
        setDemosLoading(false);
      }
    }
    loadDemos();
    return () => controller.abort();
  }, []);

  return (
    <div className="ct-public-shell">
      <PublicNavbar />

      <main className="flex-grow-1">
        {/* Hero */}
        <section className="py-5 py-lg-6">
          <div className="container py-4 text-center" style={{ maxWidth: '820px' }}>
            <span
              className="badge rounded-pill mb-3 px-3 py-2"
              style={{
                backgroundColor: 'rgba(129, 140, 248, 0.14)',
                color: 'var(--ct-accent-secondary)',
                border: '1px solid rgba(129, 140, 248, 0.35)',
              }}
            >
              Static Analysis · Dependency Graph · Grounded AI Q&amp;A
            </span>
            <h1 className="display-5 fw-bold mb-3" style={{ letterSpacing: '-0.02em' }}>
              Understand unfamiliar codebases in minutes
            </h1>
            <p className="lead ct-text-muted mb-4">
              Explore any public GitHub repo with an interactive dependency graph and AI chat that cites exact files and lines.
            </p>
            <div className="d-flex flex-wrap justify-content-center gap-3">
              <a href="#demos" className="btn btn-lg ct-btn-accent px-4">
                Try a live demo
              </a>
              <Link
                to={user ? '/dashboard' : '/register'}
                className="btn btn-lg ct-btn-outline px-4"
              >
                {user ? 'Open Dashboard' : 'Get started'}
              </Link>
            </div>
          </div>
        </section>

        {/* How it works */}
        <section id="how-it-works" className="ct-section-alt py-5">
          <div className="container">
            <div className="text-center mb-4">
              <h2 className="h3 fw-bold mb-2">How it works</h2>
              <p className="ct-text-muted mb-0">From a GitHub URL to navigable architecture and cited answers.</p>
            </div>
            <div className="row g-3">
              {STEPS.map((step) => (
                <div key={step.num} className="col-12 col-sm-6 col-lg-3">
                  <div className="ct-card p-3 h-100">
                    <div className="d-flex align-items-center gap-2 mb-2">
                      <span className="ct-step-badge">{step.num}</span>
                      <h3 className="h6 fw-semibold mb-0">{step.title}</h3>
                    </div>
                    <p className="small ct-text-muted mb-0">{step.desc}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Features */}
        <section id="features" className="py-5">
          <div className="container">
            <div className="text-center mb-4">
              <h2 className="h3 fw-bold mb-2">Built for reading real repositories</h2>
              <p className="ct-text-muted mb-0">Focused tools for tracing imports, symbols, and behavior.</p>
            </div>
            <div className="row g-3">
              {FEATURES.map((feat) => (
                <div key={feat.title} className="col-12 col-md-6">
                  <div className="ct-card p-4 h-100">
                    <h3 className="h5 fw-semibold mb-2 ct-text-accent">{feat.title}</h3>
                    <p className="small ct-text-muted mb-0">{feat.desc}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Live demos */}
        <section id="demos" className="ct-section-alt py-5">
          <div className="container">
            <div className="text-center mb-4">
              <h2 className="h3 fw-bold mb-2">Live demos</h2>
              <p className="ct-text-muted mb-0">
                Preview pre-indexed open-source repositories without creating an account.
              </p>
            </div>
            {demosLoading ? (
              <div className="ct-card p-4 text-center mb-4">
                <span className="spinner-border spinner-border-sm text-info me-2" role="status" />
                <span className="small ct-text-muted">Loading live demo repositories...</span>
              </div>
            ) : demosError ? (
              <div className="ct-card p-4 text-center mb-4">
                <p className="small ct-text-muted mb-0">{demosError}</p>
              </div>
            ) : demoRepos.length === 0 ? (
              <div className="ct-card p-4 text-center mb-4">
                <p className="small ct-text-muted mb-0">
                  No pre-indexed demo repositories are published right now. Sign up to analyse any public GitHub repository.
                </p>
              </div>
            ) : (
              <div className="row g-3 mb-4">
                {demoRepos.map((demo) => {
                  const displayName = demo.demoTitle || `${demo.owner}/${demo.name}`;
                  const questions = getSuggestedQuestionsForRepo(demo.owner, demo.name);
                  return (
                    <div key={demo.id} className="col-12 col-md-4">
                      <div className="ct-card p-4 h-100 d-flex flex-column justify-content-between">
                        <div>
                          <div className="d-flex justify-content-between align-items-start gap-2 mb-2">
                            <h3 className="h6 fw-bold ct-mono mb-0">{displayName}</h3>
                            <span className="badge bg-secondary bg-opacity-50 ct-mono" style={{ fontSize: '0.68rem' }}>
                              {demo.defaultBranch || 'main'}
                            </span>
                          </div>
                          <p className="small ct-text-muted mb-3">
                            {demo.demoDescription || demo.description || 'Pre-indexed open-source repository.'}
                          </p>
                          <div className="d-flex flex-wrap gap-1 mb-3">
                            {questions.slice(0, 4).map((q) => (
                              <Link
                                key={q}
                                to={`/demo/${demo.id}?tab=ask&q=${encodeURIComponent(q)}`}
                                className="badge text-decoration-none text-start fw-normal text-wrap"
                                style={{
                                  backgroundColor: 'rgba(56, 189, 248, 0.1)',
                                  color: '#38BDF8',
                                  border: '1px solid rgba(56, 189, 248, 0.25)',
                                  fontSize: '0.7rem',
                                  lineHeight: 1.3,
                                  padding: '0.35rem 0.5rem',
                                }}
                                title="Ask this question in demo mode"
                              >
                                {q}
                              </Link>
                            ))}
                          </div>
                        </div>
                        <div>
                          <div className="small ct-text-muted ct-mono mb-3">
                            {demo.fileCount ?? 0} files · {demo.nodeCount ?? 0} nodes · {demo.edgeCount ?? 0} edges
                          </div>
                          <Link to={`/demo/${demo.id}`} className="btn btn-sm ct-btn-outline w-100">
                            Open demo
                          </Link>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            <p className="small ct-text-muted text-center mb-0">
              Note: Codetrek runs on free-tier infrastructure; indexing a new repository can take several minutes.
            </p>
          </div>
        </section>
      </main>

      <footer className="ct-footer py-4">
        <div className="container d-flex flex-wrap justify-content-between align-items-center gap-2 small">
          <span>Codetrek · Open-source codebase exploration</span>
          <a
            href="https://github.com/sarah-builds/CodeTrek"
            target="_blank"
            rel="noreferrer"
            className="ct-text-muted text-decoration-none"
          >
            GitHub Repository
          </a>
        </div>
      </footer>
    </div>
  );
};

export default LandingPage;
