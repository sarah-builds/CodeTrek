import React, { useContext, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import PublicNavbar from '../components/PublicNavbar';
import { AuthContext } from '../context/AuthContext';
import { listDemoRepositories } from '../api/demo';
import { getSuggestedQuestionsForRepo } from '../data/demoQuestions';

const STEPS = [
  { num: '01', title: 'Paste a repository URL', desc: 'Start with any public JavaScript or TypeScript repository.', icon: <><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></> },
  { num: '02', title: 'Explore graph and files', desc: 'Trace how modules connect, then jump into the source.', icon: <><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><path d="M10 6h4a2 2 0 0 1 2 2v6"/><path d="M7 10v4a2 2 0 0 0 2 2h5"/></> },
  { num: '03', title: 'Ask questions, get cited answers', desc: 'Understand behavior with answers linked to exact files and lines.', icon: <><path d="M21 11.5a8.5 8.5 0 0 1-12.3 7.6L3 21l1.9-5.7A8.5 8.5 0 1 1 21 11.5Z"/><path d="M9.5 9a2.5 2.5 0 1 1 4.6 1.3c-.7 1-1.6 1.2-1.6 2.7M12.5 16h.01"/></> },
];

const FEATURES = [
  { title: 'Verified static analysis', desc: 'AST-backed symbols, imports, and call sites with exact line ranges.' },
  { title: 'Interactive dependency graph', desc: 'See how files depend on each other and explore connected neighborhoods.' },
  { title: 'Grounded AI answers', desc: 'Ask in plain language and follow citations back to source.' },
  { title: 'File explorer', desc: 'Browse repository structure and inspect source with useful context.' },
];

const LineIcon = ({ children }) => <svg className="ct-line-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>;

function ProductMockup() {
  return <div className="ct-mockup-wrap" aria-hidden="true"><div className="ct-mockup">
    <div className="ct-mock-top"><div className="ct-traffic"><i/><i/><i/></div><span>codetrek / express</span><span className="ct-mock-top-mark">↗</span></div>
    <div className="ct-mock-body"><aside className="ct-mock-sidebar"><div className="ct-mock-repo">express <span>⌄</span></div>{['Files', 'Graph', 'Ask AI'].map((x, i) => <div key={x} className={`ct-mock-tab ${i === 1 ? 'active' : ''}`}><span>{['▤', '◉', '✳'][i]}</span>{x}</div>)}<div className="ct-mock-tree"><span>⌄ src</span><span>　⌄ middleware</span><span className="selected">　　● init.js</span><span>　▸ router</span><span>　▸ utils</span><span>⌄ test</span></div></aside>
      <div className="ct-mock-content"><div className="ct-mock-title"><div><small>DEPENDENCY GRAPH</small><strong>express</strong></div><span className="ct-mock-pill">42 files</span></div><div className="ct-graph-area"><svg viewBox="0 0 440 230" role="presentation"><g className="ct-graph-links"><path d="M214 112 125 58M214 112 310 54M214 112 128 169M214 112 307 168M125 58 60 105M310 54 370 104M128 169 64 205M307 168 367 206M125 58 214 112M310 54 214 112"/></g><g className="ct-graph-nodes"><rect x="174" y="88" width="82" height="48" rx="10"/><text x="215" y="117">app.js</text><rect x="88" y="39" width="74" height="38" rx="9"/><text x="125" y="63">router</text><rect x="273" y="34" width="74" height="38" rx="9"/><text x="310" y="58">request</text><rect x="91" y="151" width="74" height="38" rx="9"/><text x="128" y="175">utils</text><rect x="270" y="149" width="74" height="38" rx="9"/><text x="307" y="173">response</text><circle cx="59" cy="105" r="19"/><text x="59" y="109">http</text><circle cx="371" cy="104" r="19"/><text x="371" y="108">view</text><circle cx="63" cy="205" r="18"/><text x="63" y="209">lib</text><circle cx="368" cy="205" r="18"/><text x="368" y="209">test</text></g></svg><div className="ct-mock-ask"><span>✳</span><span>Ask anything about this repository...</span><b>↑</b></div></div></div></div>
  </div></div>;
}

const LandingPage = () => {
  const { user } = useContext(AuthContext);
  const [demoRepos, setDemoRepos] = useState([]);
  const [demosLoading, setDemosLoading] = useState(true);
  const [demosError, setDemosError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    async function loadDemos() {
      setDemosLoading(true); setDemosError('');
      try {
        const data = await listDemoRepositories(controller.signal);
        setDemoRepos(Array.isArray(data?.repositories) ? data.repositories : []);
      } catch (err) {
        if (err.name !== 'CanceledError' && err.name !== 'AbortError') setDemosError('Live demos are temporarily unavailable while the server wakes up. Please refresh in a moment.');
      } finally { setDemosLoading(false); }
    }
    loadDemos(); return () => controller.abort();
  }, []);

  return <div className="ct-public-shell"><PublicNavbar />
    <main className="flex-grow-1">
      <section className="ct-hero"><div className="container ct-hero-grid"><div className="ct-hero-copy">
        <span className="ct-eyebrow"><span className="ct-eyebrow-dot"/> AI codebase explorer</span>
        <h1>Stop scrolling through code. Start <span className="ct-underlined">understanding<svg viewBox="0 0 300 18" preserveAspectRatio="none" aria-hidden="true"><path d="M3 13C75 2 204 2 296 10"/></svg></span> it.</h1>
        <p className="ct-hero-subtitle">Paste a public GitHub repo (JavaScript/TypeScript). Explore its dependency graph and ask questions answered with exact files and lines.</p>
        <div className="ct-hero-actions"><a href="#demos" className="btn ct-btn-accent">Try a live demo <span aria-hidden="true">↗</span></a><Link to={user ? '/dashboard' : '/register'} className="btn ct-btn-outline">{user ? 'Open Dashboard' : 'Get started'}</Link></div>
        <p className="ct-trust">Free to try <span>·</span> No sign-up for demos</p>
      </div><ProductMockup /></div></section>

      <section id="how-it-works" className="ct-section ct-how"><div className="container"><div className="ct-section-heading"><span className="ct-kicker">A clearer way in</span><h2>How it works</h2><p>From a repository URL to a working mental model.</p></div><div className="ct-steps">{STEPS.map((step) => <article className="ct-step" key={step.num}><div className="ct-step-top"><span className="ct-step-number">{step.num}</span><LineIcon>{step.icon}</LineIcon></div><h3>{step.title}</h3><p>{step.desc}</p></article>)}</div></div></section>

      <section id="demos" className="ct-section ct-demos"><div className="container"><div className="ct-section-heading ct-demo-heading"><div><span className="ct-kicker">Explore the real thing</span><h2>Try our curated demos</h2><p>Open a pre-indexed repository and start exploring right away.</p></div><span className="ct-live-pill"><i/> Live demos</span></div>
        {demosLoading ? <div className="ct-state-card"><span className="spinner-border spinner-border-sm me-2" role="status"/><span>Loading live demo repositories...</span></div> : demosError ? <div className="ct-state-card" role="status">{demosError}</div> : demoRepos.length === 0 ? <div className="ct-state-card">No pre-indexed demo repositories are published right now. Sign up to analyse any public GitHub repository.</div> : <div className="ct-demo-grid">{demoRepos.map((demo) => {
          const displayName = demo.demoTitle || `${demo.owner}/${demo.name}`;
          const questions = getSuggestedQuestionsForRepo(demo.owner, demo.name);
          return <article className="ct-demo-card" key={demo.id}><div className="ct-demo-card-head"><span className="ct-monogram" aria-hidden="true">{(demo.demoTitle || demo.name || demo.owner || '?').charAt(0).toUpperCase()}</span><span className="ct-branch">{demo.defaultBranch || 'main'}</span></div><h3>{displayName}</h3><p className="ct-demo-description">{demo.demoDescription || demo.description || 'Pre-indexed open-source repository.'}</p><div className="ct-chips">{questions.slice(0, 3).map((q) => <Link key={q} to={`/demo/${demo.id}?tab=ask&q=${encodeURIComponent(q)}`} title="Ask this question in demo mode">{q.length > 48 ? `${q.slice(0, 45)}…` : q}</Link>)}</div><div className="ct-demo-card-bottom"><span>{demo.fileCount ?? 0} files <i>·</i> {demo.nodeCount ?? 0} nodes</span><Link className="ct-demo-open" to={`/demo/${demo.id}`} aria-label={`Open demo: ${displayName}`}>↗</Link></div></article>;
        })}</div>}
      </div></section>

      <section id="features" className="ct-section ct-features"><div className="container"><div className="ct-section-heading"><span className="ct-kicker">Made for the details</span><h2>Understand how the pieces fit</h2><p>Focused tools that keep you close to the source.</p></div><div className="ct-feature-grid">{FEATURES.map((feat, i) => <article className="ct-feature-card" key={feat.title}><span className="ct-feature-index">0{i + 1}</span><h3>{feat.title}</h3><p>{feat.desc}</p></article>)}</div></div></section>

      <section className="ct-honest"><div className="container"><span className="ct-honest-mark" aria-hidden="true">i</span><p><strong>A note on speed:</strong> Runs on free-tier infrastructure. Indexing a new repository can take 10–15 minutes. Demos are pre-indexed.</p></div></section>
      <section className="ct-final-cta"><div className="container"><span className="ct-kicker">Your next codebase, made clearer</span><h2>Get to the useful parts faster.</h2><p>See how a repository works, one file and connection at a time.</p><div className="d-flex flex-wrap gap-3 justify-content-center"><a href="#demos" className="btn ct-btn-light">Try a live demo ↗</a><Link to={user ? '/dashboard' : '/register'} className="btn ct-btn-dark-outline">{user ? 'Open Dashboard' : 'Get started'}</Link></div></div></section>
    </main>
    <footer className="ct-footer"><div className="container"><Link to="/" className="ct-footer-brand">Codetrek</Link><span>Understand the code behind the product.</span><a href="https://github.com/sarah-builds/CodeTrek" target="_blank" rel="noreferrer">GitHub ↗</a></div></footer>
  </div>;
};

export default LandingPage;
