// client/src/components/PublicNavbar.jsx
import React, { useContext } from 'react';
import { Link } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
import ThemeToggle from './ThemeToggle';

export const BrandLogo = ({ size = 24 }) => (
  <span className="d-inline-flex align-items-center gap-2 fw-bold" style={{ color: 'var(--ct-text)' }}>
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="var(--logo-bg)" />
      <path d="M11 10L6 16L11 22" stroke="var(--logo-fg)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M21 10L26 16L21 22" stroke="var(--logo-fg)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M18 8L14 24" stroke="var(--logo-detail)" strokeWidth="2" strokeLinecap="round" />
    </svg>
    <span>Codetrek</span>
  </span>
);

const PublicNavbar = () => {
  const { user, loading } = useContext(AuthContext);

  return (
    <nav className="navbar navbar-expand-md sticky-top ct-navbar py-2" aria-label="Primary navigation">
      <div className="container">
        <Link className="navbar-brand" to="/">
          <BrandLogo />
        </Link>

        <button
          className="navbar-toggler border-secondary"
          type="button"
          data-bs-toggle="collapse"
          data-bs-target="#ctPublicNav"
          aria-controls="ctPublicNav"
          aria-expanded="false"
          aria-label="Toggle navigation"
        >
          <span className="navbar-toggler-icon" />
        </button>

        <div className="collapse navbar-collapse" id="ctPublicNav">
          <ul className="navbar-nav me-auto mb-2 mb-md-0 gap-md-2">
            <li className="nav-item">
              <a className="nav-link" href="/#how-it-works">
                How it works
              </a>
            </li>
            <li className="nav-item">
              <a className="nav-link" href="/#features">
                Features
              </a>
            </li>
            <li className="nav-item">
              <a className="nav-link" href="/#demos">
                Live demos
              </a>
            </li>
          </ul>

          <div className="d-flex align-items-center gap-2">
            <ThemeToggle />
            {!loading && user ? (
              <Link to="/dashboard" className="btn btn-sm ct-btn-accent px-3">
                Open Dashboard
              </Link>
            ) : (
              <>
                <Link to="/login" className="btn btn-sm ct-btn-outline px-3">
                  Log in
                </Link>
                <Link to="/register" className="btn btn-sm ct-btn-accent px-3">
                  Get started
                </Link>
              </>
            )}
          </div>
        </div>
      </div>
    </nav>
  );
};

export default PublicNavbar;
