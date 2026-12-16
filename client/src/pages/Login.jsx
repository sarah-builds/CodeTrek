// client/src/pages/Login.jsx
import React, { useState, useContext } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
import PublicNavbar, { BrandLogo } from '../components/PublicNavbar';

const Login = () => {
  const { login } = useContext(AuthContext);
  const navigate = useNavigate();
  const [form, setForm] = useState({ email: '', password: '' });
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);

  const handleChange = (e) => {
    const { name, value } = e.target;
    setForm((prev) => ({ ...prev, [name]: value }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      await login(form);
      navigate('/dashboard');
    } catch (err) {
      const msg = err.response?.data?.message || 'Login failed';
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="ct-public-shell ct-auth-page">
      <PublicNavbar />
      <main className="flex-grow-1 d-flex align-items-center justify-content-center py-5 px-3">
        <div className="ct-auth-card p-4 p-sm-5 shadow-sm">
          <div className="text-center mb-4">
            <div className="mb-2">
              <BrandLogo size={28} />
            </div>
            <h1 className="h4 fw-bold mb-1">Sign in to Codetrek</h1>
            <p className="small ct-text-muted mb-0">Access your indexed repositories and graphs</p>
          </div>

          {error && (
            <div className="alert alert-danger py-2 px-3 small" role="alert">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate={false}>
            <div className="mb-3">
              <label htmlFor="email" className="form-label small fw-semibold">
                Email address
              </label>
              <input
                type="email"
                className="form-control ct-input"
                id="email"
                name="email"
                placeholder="you@example.com"
                value={form.email}
                onChange={handleChange}
                autoComplete="email"
                required
              />
            </div>
            <div className="mb-4">
              <label htmlFor="password" className="form-label small fw-semibold">
                Password
              </label>
              <input
                type="password"
                className="form-control ct-input"
                id="password"
                name="password"
                placeholder="Enter your password"
                value={form.password}
                onChange={handleChange}
                autoComplete="current-password"
                required
              />
            </div>
            <button
              type="submit"
              className="btn ct-btn-accent w-100 py-2"
              disabled={loading}
            >
              {loading ? (
                <span className="d-inline-flex align-items-center gap-2">
                  <span className="spinner-border spinner-border-sm" role="status" aria-hidden="true" />
                  Logging in…
                </span>
              ) : (
                'Login'
              )}
            </button>
          </form>

          <p className="mt-4 mb-2 text-center small ct-text-muted">
            Don't have an account?{' '}
            <Link to="/register" className="ct-text-accent text-decoration-none">
              Register
            </Link>
          </p>
          <p className="mb-0 text-center small">
            <Link to="/" className="ct-text-muted text-decoration-none">
              ← Back to home
            </Link>
          </p>
        </div>
      </main>
    </div>
  );
};

export default Login;
