// client/src/pages/Register.jsx
import React, { useState, useContext } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
import PublicNavbar, { BrandLogo } from '../components/PublicNavbar';

const Register = () => {
  const { register } = useContext(AuthContext);
  const navigate = useNavigate();
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);

  const handleChange = (e) => {
    const { name, value } = e.target;
    setForm((prev) => ({ ...prev, [name]: value }));
  };

  const passwordTooShort = form.password.length > 0 && form.password.length < 8;

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      await register(form);
      navigate('/dashboard');
    } catch (err) {
      const msg = err.response?.data?.message || 'Registration failed';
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
            <h1 className="h4 fw-bold mb-1">Create your account</h1>
            <p className="small ct-text-muted mb-0">Start exploring public GitHub repositories</p>
          </div>

          {error && (
            <div className="alert alert-danger py-2 px-3 small" role="alert">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit}>
            <div className="mb-3">
              <label htmlFor="name" className="form-label small fw-semibold">
                Name
              </label>
              <input
                type="text"
                className="form-control ct-input"
                id="name"
                name="name"
                placeholder="Your name"
                value={form.name}
                onChange={handleChange}
                autoComplete="name"
                required
              />
            </div>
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
                className={`form-control ct-input ${passwordTooShort ? 'is-invalid' : ''}`}
                id="password"
                name="password"
                placeholder="Minimum 8 characters"
                value={form.password}
                onChange={handleChange}
                autoComplete="new-password"
                minLength={8}
                aria-describedby="passwordHelp"
                required
              />
              <div
                id="passwordHelp"
                className={`form-text small ${passwordTooShort ? 'text-danger' : 'ct-text-muted'}`}
              >
                {passwordTooShort
                  ? 'Password must be at least 8 characters.'
                  : 'At least 8 characters.'}
              </div>
            </div>
            <button
              type="submit"
              className="btn ct-btn-accent w-100 py-2"
              disabled={loading}
            >
              {loading ? (
                <span className="d-inline-flex align-items-center gap-2">
                  <span className="spinner-border spinner-border-sm" role="status" aria-hidden="true" />
                  Creating account…
                </span>
              ) : (
                'Register'
              )}
            </button>
          </form>

          <p className="mt-4 mb-2 text-center small ct-text-muted">
            Already have an account?{' '}
            <Link to="/login" className="ct-text-accent text-decoration-none">
              Login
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

export default Register;
