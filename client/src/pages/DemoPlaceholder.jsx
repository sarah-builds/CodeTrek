// client/src/pages/DemoPlaceholder.jsx
import React from 'react';
import { Link, useParams } from 'react-router-dom';
import PublicNavbar from '../components/PublicNavbar';
import { DEMO_REPOS } from '../data/demoRepos';

const DemoPlaceholder = () => {
  const { id } = useParams();
  const demo = DEMO_REPOS.find((item) => item.id === id);

  return (
    <div className="ct-public-shell">
      <PublicNavbar />
      <main className="flex-grow-1 d-flex align-items-center justify-content-center py-5 px-3">
        <div className="ct-auth-card p-4 text-center">
          <span className="badge bg-info bg-opacity-25 text-info mb-3">Coming soon</span>
          <h1 className="h4 fw-bold mb-2">{demo ? demo.name : `Demo: ${id}`}</h1>
          <p className="small ct-text-muted mb-4">
            {demo
              ? `${demo.description} Public read-only demo workspace is coming soon.`
              : 'This interactive public demo workspace is coming soon.'}
          </p>
          <div className="d-flex flex-column gap-2">
            <Link to="/register" className="btn ct-btn-accent">
              Get started with your own repo
            </Link>
            <Link to="/" className="btn ct-btn-outline">
              ← Back to home
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
};

export default DemoPlaceholder;
