// client/src/pages/Dashboard.jsx
import React, { useCallback, useContext, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
import { listRepositories, createRepository, deleteRepository } from '../api/repositories';
import ThemeToggle from '../components/ThemeToggle';

const Dashboard = () => {
  const { user, logout, loading } = useContext(AuthContext);
  const [repos, setRepos] = useState([]);
  const [reposLoading, setReposLoading] = useState(true);
  const [repoError, setRepoError] = useState('');
  const [repoUrl, setRepoUrl] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const fetchRepos = useCallback(async () => {
    setReposLoading(true);
    setRepoError('');
    try {
      const data = await listRepositories();
      setRepos(Array.isArray(data) ? data : []);
    } catch (err) {
      setRepoError(err.response?.data?.message || 'Failed to load repositories');
    } finally {
      setReposLoading(false);
    }
  }, []);

  useEffect(() => {
    if (user) {
      fetchRepos();
    }
  }, [user, fetchRepos]);

  const handleAddRepository = async (e) => {
    e.preventDefault();
    if (!repoUrl.trim()) return;
    setSubmitting(true);
    setRepoError('');
    try {
      await createRepository(repoUrl.trim());
      setRepoUrl('');
      await fetchRepos();
    } catch (err) {
      setRepoError(err.response?.data?.message || 'Failed to add repository');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteRepository = async (repoId) => {
    setRepoError('');
    try {
      await deleteRepository(repoId);
      setRepos((prev) => prev.filter((r) => r.id !== repoId));
    } catch (err) {
      setRepoError(err.response?.data?.message || 'Failed to delete repository');
    }
  };

  if (loading) {
    return (
      <div className="d-flex justify-content-center align-items-center vh-100">
        <div className="spinner-border" role="status">
          <span className="visually-hidden">Loading...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="container py-5 ct-dashboard">
      <div className="d-flex flex-wrap justify-content-between align-items-center mb-4 gap-2">
        <div>
          <h2 className="mb-1">Dashboard</h2>
          <p className="mb-0 text-muted">
            Welcome, <strong>{user?.name}</strong> ({user?.email})
          </p>
        </div>
        <div className="d-flex align-items-center gap-2">
          <ThemeToggle />
          <button className="btn btn-outline-secondary" onClick={logout}>Log out</button>
        </div>
      </div>

      <div className="card mb-4">
        <div className="card-body">
          <h5 className="card-title mb-3">Add Public GitHub Repository</h5>
          <form className="row g-2" onSubmit={handleAddRepository}>
            <div className="col-sm-9">
              <input
                type="url"
                className="form-control"
                placeholder="https://github.com/owner/repo"
                value={repoUrl}
                onChange={(e) => setRepoUrl(e.target.value)}
                required
              />
            </div>
            <div className="col-sm-3 d-grid">
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting ? 'Adding...' : 'Add Repository'}
              </button>
            </div>
          </form>
        </div>
      </div>

      {repoError && <div className="alert alert-danger py-2">{repoError}</div>}

      <div className="card">
        <div className="card-header d-flex justify-content-between align-items-center">
          <span className="fw-semibold">Your Repositories</span>
          <button className="btn btn-sm btn-outline-secondary" onClick={fetchRepos}>
            Refresh
          </button>
        </div>
        <div className="card-body">
          {reposLoading ? (
            <div className="d-flex align-items-center gap-2 text-muted">
              <div className="spinner-border spinner-border-sm" role="status" />
              <span>Loading repositories...</span>
            </div>
          ) : repos.length === 0 ? (
            <p className="text-muted mb-0">No repositories added yet.</p>
          ) : (
            <div className="list-group">
              {repos.map((repo) => (
                <div
                  key={repo.id}
                  className="list-group-item d-flex flex-wrap justify-content-between align-items-center gap-2"
                >
                  <div>
                    <div className="fw-semibold">{repo.name}</div>
                    <div className="small text-muted d-flex flex-wrap align-items-center gap-2 mt-1">
                      <span>Branch: <span className="ct-mono">{repo.defaultBranch}</span></span>
                      <span className={`ct-status-badge ct-status-${repo.indexingStatus || 'none'}`} aria-label={`Indexing status: ${repo.indexingStatus}`}>{repo.indexingStatus}</span>
                    </div>
                  </div>
                  <div className="d-flex flex-wrap gap-2">
                    <Link
                      to={`/repositories/${repo.id}/explorer`}
                      className="btn btn-sm btn-primary"
                    >
                      Codebase Explorer
                    </Link>
                    <Link
                      to={`/repositories/${repo.id}/files`}
                      className="btn btn-sm btn-outline-secondary"
                    >
                      File Explorer
                    </Link>
                    <button
                      type="button"
                      className="btn btn-sm btn-outline-secondary"
                      onClick={() => handleDeleteRepository(repo.id)}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default Dashboard;
