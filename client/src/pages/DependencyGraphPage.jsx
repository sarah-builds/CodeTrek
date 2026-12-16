// client/src/pages/DependencyGraphPage.jsx
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { getRepository } from '../api/repositories';
import { getAnalysisStatus } from '../api/analysis';
import { getDemoRepository, getDemoAnalysisStatus } from '../api/demo';
import DependencyGraphView from '../components/explorer/DependencyGraphView';
import { buildGraphSearchParams, parseGraphSearchParams } from '../utils/dependencyGraph';
import ThemeToggle from '../components/ThemeToggle';

const DependencyGraphPage = ({ demoMode = false }) => {
  const { id } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const initialState = useMemo(
    () => parseGraphSearchParams(searchParams.toString()),
    // Only parse initial URL params once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [id]
  );

  const [repo, setRepo] = useState(null);
  const [statusData, setStatusData] = useState(null);
  const [selectedPath, setSelectedPath] = useState(initialState.node || '');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      setError('');
      try {
        const fetchRepo = demoMode ? getDemoRepository : getRepository;
        const fetchStatus = demoMode ? getDemoAnalysisStatus : getAnalysisStatus;
        const [repoRes, statusRes] = await Promise.all([
          fetchRepo(id, controller.signal),
          fetchStatus(id, controller.signal),
        ]);
        setRepo(repoRes);
        setStatusData(statusRes);
      } catch (err) {
        if (err.name !== 'CanceledError') {
          setError(err.response?.data?.message || 'Failed to load repository graph');
        }
      } finally {
        setLoading(false);
      }
    }
    load();
    return () => controller.abort();
  }, [id, demoMode]);

  const handleStateChange = useCallback(
    (nextState) => {
      const nextParams = buildGraphSearchParams({
        ...nextState,
        node: selectedPath,
      });
      setSearchParams(nextParams, { replace: true });
    },
    [selectedPath, setSearchParams]
  );

  const handleOpenFileView = useCallback(
    (path) => {
      const basePath = demoMode ? `/demo/${id}` : `/repositories/${id}/explorer`;
      navigate(`${basePath}?file=${encodeURIComponent(path)}`);
    },
    [id, demoMode, navigate]
  );

  const hasPublishedAnalysis = Boolean(statusData?.activeAnalysisVersionId);

  return (
    <div className="ct-workspace-shell d-flex flex-column" style={{ minHeight: '100vh' }}>
      <header className="ct-topbar px-3 py-2 d-flex flex-wrap align-items-center justify-content-between gap-2">
        <div className="d-flex align-items-center gap-3">
          <Link to={demoMode ? `/demo/${id}` : `/repositories/${id}/explorer`} className="btn btn-sm btn-outline-secondary">
            ← Explorer
          </Link>
          {demoMode ? (
            <Link to="/register" className="btn btn-sm btn-info fw-semibold">
              Sign up free
            </Link>
          ) : (
            <Link to="/dashboard" className="btn btn-sm btn-outline-secondary">
              Dashboard
            </Link>
          )}
          <div>
            <div className="fw-semibold d-flex align-items-center gap-2">
              <span>{repo?.demoTitle || repo?.name || 'Dependency Graph'}</span>
              {repo?.defaultBranch && (
                <span className="badge bg-secondary bg-opacity-50 ct-mono" style={{ fontSize: '0.7rem' }}>
                  {repo.defaultBranch}
                </span>
              )}
            </div>
            {selectedPath && (
              <div className="small ct-muted ct-mono">Selected: {selectedPath}</div>
            )}
          </div>
        </div>
        <ThemeToggle />
      </header>

      <main className="container-fluid py-2 flex-grow-1 d-flex flex-column">
        {error && <div className="alert alert-danger py-2 small">{error}</div>}
        {loading ? (
          <div className="ct-surface p-4 d-flex align-items-center justify-content-center gap-2 ct-muted small">
            <div className="spinner-border spinner-border-sm" role="status" />
            <span>Loading repository...</span>
          </div>
        ) : !hasPublishedAnalysis ? (
          <div className="ct-surface p-4 text-center ct-muted small">
            Analysis results are not published yet for this repository.
          </div>
        ) : (
          <DependencyGraphView
            repoId={id}
            demoMode={demoMode}
            hasPublishedAnalysis={hasPublishedAnalysis}
            activeAnalysisVersionId={statusData?.activeAnalysisVersionId}
            selectedPath={selectedPath}
            onSelectFile={setSelectedPath}
            onOpenFileView={handleOpenFileView}
            fullPage
            initialState={initialState}
            onStateChange={handleStateChange}
          />
        )}
      </main>
    </div>
  );
};

export default DependencyGraphPage;
