// client/src/pages/FileExplorer.jsx
import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { getRepository, getRepositoryTree } from '../api/repositories';
import FileTreeSidebar from '../components/explorer/FileTreeSidebar';
import ThemeToggle from '../components/ThemeToggle';

const FileExplorer = () => {
  const { id } = useParams();
  const [repo, setRepo] = useState(null);
  const [treeData, setTreeData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedFile, setSelectedFile] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      setError('');
      try {
        const [repoRes, treeRes] = await Promise.all([
          getRepository(id, controller.signal),
          getRepositoryTree(id, controller.signal).catch((err) => {
            if (err.response?.status === 404) return null;
            throw err;
          }),
        ]);
        setRepo(repoRes);
        setTreeData(treeRes);
      } catch (err) {
        if (err.name !== 'CanceledError') {
          setError(err.response?.data?.message || 'Failed to load repository files');
        }
      } finally {
        setLoading(false);
      }
    }
    load();
    return () => controller.abort();
  }, [id]);

  return (
    <div className="ct-workspace-shell d-flex flex-column">
      <header className="ct-topbar px-3 py-2 d-flex flex-wrap align-items-center justify-content-between gap-2">
        <div className="d-flex align-items-center gap-3">
          <Link to="/dashboard" className="btn btn-sm btn-outline-secondary">
            ← Dashboard
          </Link>
          <div>
            <div className="fw-semibold">{repo?.name || 'Repository Files'}</div>
            {repo && (
              <div className="small ct-muted ct-mono">
                {repo.defaultBranch} · indexing: {repo.indexingStatus}
              </div>
            )}
          </div>
        </div>
        <div className="d-flex align-items-center gap-2">
          <ThemeToggle />
          <Link to={`/repositories/${id}/explorer`} className="btn btn-sm btn-primary">Open Codebase Explorer</Link>
        </div>
      </header>

      <main className="container-fluid py-3 flex-grow-1">
        {error && <div className="alert alert-danger py-2 small">{error}</div>}
        <div className="row g-3">
          <div className="col-lg-4">
            <FileTreeSidebar
              tree={treeData?.tree}
              loading={loading}
              error={error}
              selectedPath={selectedFile?.path || ''}
              onSelectFile={(path, meta) => setSelectedFile({ path, meta })}
            />
          </div>
          <div className="col-lg-8">
            <div className="ct-panel p-3 h-100">
              <h6 className="mb-3">File Metadata</h6>
              {!selectedFile ? (
                <p className="ct-muted small mb-0">
                  Select a file from the tree to view its indexed metadata, or switch to the
                  Codebase Explorer to inspect AST symbols, dependencies, and call sites.
                </p>
              ) : (
                <dl className="row small mb-0 gy-2">
                  <dt className="col-sm-3 ct-muted">Path</dt>
                  <dd className="col-sm-9 ct-mono text-break">{selectedFile.path}</dd>
                  <dt className="col-sm-3 ct-muted">Type</dt>
                  <dd className="col-sm-9">{selectedFile.meta?.type || 'blob'}</dd>
                  <dt className="col-sm-3 ct-muted">Size</dt>
                  <dd className="col-sm-9">
                    {selectedFile.meta?.size !== undefined ? `${selectedFile.meta.size} bytes` : '—'}
                  </dd>
                  <dt className="col-sm-3 ct-muted">Skipped Reason</dt>
                  <dd className="col-sm-9">{selectedFile.meta?.skippedReason || 'None'}</dd>
                </dl>
              )}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
};

export default FileExplorer;
