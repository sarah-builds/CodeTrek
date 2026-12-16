// client/src/components/explorer/AnalysisStatusBanner.jsx
import React from 'react';

const STATUS_BADGES = {
  completed: 'ct-status-badge ct-status-completed',
  running: 'ct-status-badge ct-status-running',
  queued: 'ct-status-badge ct-status-queued',
  failed: 'ct-status-badge ct-status-failed',
  none: 'ct-status-badge ct-status-none',
};

const AnalysisStatusBanner = ({ statusData, loading, error }) => {
  if (loading && !statusData) {
    return (
      <div className="ct-panel p-2 px-3 mb-3 d-flex align-items-center gap-2 small ct-muted">
        <div className="spinner-border spinner-border-sm" role="status" />
        <span>Checking analysis status...</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="alert alert-danger py-2 px-3 mb-3 small">
        Failed to load analysis status: {error}
      </div>
    );
  }

  if (!statusData) return null;

  const {
    analysisStatus = 'none',
    activeAnalysisVersionId,
    filesTotal = 0,
    filesAnalysed = 0,
    filesSkipped = 0,
    errorMessage,
    staleResults,
  } = statusData;

  const badgeClass = STATUS_BADGES[analysisStatus] || 'ct-status-badge';

  return (
    <div className="ct-panel p-2 px-3 mb-3">
      <div className="d-flex flex-wrap align-items-center justify-content-between gap-2">
        <div className="d-flex flex-wrap align-items-center gap-2">
          <span className="small fw-semibold">Analysis</span>
          <span className={`badge ${badgeClass}`}>{analysisStatus}</span>
          {staleResults && (
            <span className="badge ct-neutral-badge">
              Showing previous published version
            </span>
          )}
          {filesTotal > 0 && (
            <span className="small ct-muted">
              {filesAnalysed}/{filesTotal} files analysed
              {filesSkipped > 0 ? ` (${filesSkipped} skipped)` : ''}
            </span>
          )}
        </div>
        {activeAnalysisVersionId && (
          <span className="small ct-muted ct-mono">
            version: {activeAnalysisVersionId.slice(0, 8)}
          </span>
        )}
      </div>

      {analysisStatus === 'none' && !activeAnalysisVersionId && (
        <div className="small ct-muted mt-2">
          Analysis has not started yet. It will begin automatically once repository indexing completes.
        </div>
      )}

      {(analysisStatus === 'queued' || analysisStatus === 'running') && !activeAnalysisVersionId && (
        <div className="small ct-status-running-text mt-2">
          Analysis is currently {analysisStatus}. Results will appear here once the job completes.
        </div>
      )}

      {analysisStatus === 'failed' && (
        <div className="small ct-muted mt-2">
          Latest analysis failed{errorMessage ? `: ${errorMessage}` : '.'}
          {activeAnalysisVersionId ? ' Previous published results remain available.' : ''}
        </div>
      )}

      {analysisStatus === 'cancelled' && !activeAnalysisVersionId && (
        <div className="small ct-muted mt-2">
          Analysis was cancelled before completion. No published results are available.
        </div>
      )}
    </div>
  );
};

export default AnalysisStatusBanner;
