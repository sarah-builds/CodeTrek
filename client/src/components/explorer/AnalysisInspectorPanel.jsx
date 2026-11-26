// client/src/components/explorer/AnalysisInspectorPanel.jsx
import React from 'react';

const AnalysisInspectorPanel = ({
  repo,
  statusData,
  selectedPath,
  fileAnalysis,
  fileLoading,
  fileError,
  selectedLocation,
}) => {
  return (
    <div className="ct-panel h-100 d-flex flex-column">
      <div className="ct-panel-header d-flex justify-content-between align-items-center">
        <span>Inspector</span>
        {fileAnalysis?.language && (
          <span className="badge bg-primary bg-opacity-25 text-info ct-mono">
            {fileAnalysis.language}
          </span>
        )}
      </div>

      <div className="p-3 ct-main-scroll flex-grow-1 small">
        {!selectedPath && (
          <div>
            <div className="fw-semibold mb-2">Repository Metadata</div>
            <dl className="row mb-0 gy-1">
              <dt className="col-5 ct-muted">Branch</dt>
              <dd className="col-7 ct-mono mb-1">{repo?.defaultBranch || '—'}</dd>

              <dt className="col-5 ct-muted">Indexing</dt>
              <dd className="col-7 mb-1">{repo?.indexingStatus || '—'}</dd>

              <dt className="col-5 ct-muted">Analysis</dt>
              <dd className="col-7 mb-1">{statusData?.analysisStatus || 'none'}</dd>

              <dt className="col-5 ct-muted">Commit</dt>
              <dd className="col-7 ct-mono mb-1 text-truncate" title={repo?.activeCommitSha || ''}>
                {repo?.activeCommitSha ? repo.activeCommitSha.slice(0, 10) : '—'}
              </dd>

              <dt className="col-5 ct-muted">Files</dt>
              <dd className="col-7 mb-1">
                {statusData ? `${statusData.filesAnalysed}/${statusData.filesTotal}` : '—'}
              </dd>
            </dl>
            <hr style={{ borderColor: '#30363d' }} />
            <p className="ct-muted mb-0">
              Select a source file from the left sidebar to inspect its symbols, imports, exports, and call sites.
            </p>
          </div>
        )}

        {selectedPath && fileLoading && (
          <div className="d-flex align-items-center gap-2 ct-muted">
            <div className="spinner-border spinner-border-sm" role="status" />
            <span>Loading file analysis...</span>
          </div>
        )}

        {selectedPath && !fileLoading && fileError && (
          <div className="ct-muted">{fileError}</div>
        )}

        {selectedPath && !fileLoading && !fileError && fileAnalysis && (
          <div className="d-flex flex-column gap-3">
            {selectedLocation?.symbol && (
              <div className="ct-surface p-2">
                <div className="d-flex justify-content-between align-items-center mb-1">
                  <span className="fw-semibold text-info ct-mono">{selectedLocation.symbol.name}</span>
                  <span className="badge bg-primary bg-opacity-25 text-info">
                    {selectedLocation.symbol.kind}
                  </span>
                </div>
                <div className="ct-muted ct-mono" style={{ fontSize: '0.75rem' }}>
                  {selectedLocation.filePath}:{selectedLocation.startLine}–{selectedLocation.endLine}
                  {selectedLocation.startColumn !== undefined ? ` (col ${selectedLocation.startColumn})` : ''}
                </div>
                {selectedLocation.symbol.className && (
                  <div className="ct-muted mt-1" style={{ fontSize: '0.75rem' }}>
                    Class: <span className="ct-mono">{selectedLocation.symbol.className}</span>
                  </div>
                )}
              </div>
            )}

            {selectedLocation?.call && (
              <div className="ct-surface p-2">
                <div className="d-flex justify-content-between align-items-center mb-1">
                  <span className="fw-semibold text-info ct-mono">{selectedLocation.call.callee}</span>
                  <span className="badge bg-secondary bg-opacity-50">
                    {selectedLocation.call.callType} call
                  </span>
                </div>
                <div className="ct-muted ct-mono" style={{ fontSize: '0.75rem' }}>
                  Caller: {selectedLocation.call.filePath || selectedLocation.filePath}:
                  {selectedLocation.call.startLine}
                  {selectedLocation.call.startColumn !== undefined
                    ? `:${selectedLocation.call.startColumn}`
                    : ''}
                </div>
                {selectedLocation.call.resolved ? (
                  <div className="mt-1" style={{ fontSize: '0.75rem' }}>
                    <span className="badge bg-success bg-opacity-75 me-1">
                      {selectedLocation.call.resolutionType || 'resolved'}
                    </span>
                    <span className="ct-mono text-info">
                      {selectedLocation.call.targetFilePath}:{selectedLocation.call.targetStartLine}
                    </span>
                  </div>
                ) : (
                  <div className="ct-muted mt-1" style={{ fontSize: '0.72rem' }}>
                    Unresolved syntactic call site
                    {selectedLocation.call.resolutionReason
                      ? ` (${selectedLocation.call.resolutionReason.replace(/_/g, ' ')})`
                      : ''}
                  </div>
                )}
              </div>
            )}

            <div>
              <div className="ct-muted mb-1">File</div>
              <div className="ct-mono text-break">{fileAnalysis.filePath}</div>
            </div>

            <div className="row g-2 text-center">
              <div className="col-6">
                <div className="ct-surface p-2">
                  <div className="fs-6 fw-bold">{fileAnalysis.symbols?.length ?? 0}</div>
                  <div className="ct-muted" style={{ fontSize: '0.75rem' }}>Symbols</div>
                </div>
              </div>
              <div className="col-6">
                <div className="ct-surface p-2">
                  <div className="fs-6 fw-bold">{fileAnalysis.imports?.length ?? 0}</div>
                  <div className="ct-muted" style={{ fontSize: '0.75rem' }}>Imports</div>
                </div>
              </div>
              <div className="col-6">
                <div className="ct-surface p-2">
                  <div className="fs-6 fw-bold">{fileAnalysis.exports?.length ?? 0}</div>
                  <div className="ct-muted" style={{ fontSize: '0.75rem' }}>Exports</div>
                </div>
              </div>
              <div className="col-6">
                <div className="ct-surface p-2">
                  <div className="fs-6 fw-bold">{fileAnalysis.calls?.length ?? 0}</div>
                  <div className="ct-muted" style={{ fontSize: '0.75rem' }}>Calls</div>
                </div>
              </div>
            </div>

            <div>
              <div className="fw-semibold mb-1">Exports</div>
              {fileAnalysis.exports?.length > 0 ? (
                <ul className="list-unstyled mb-0 ct-mono" style={{ fontSize: '0.78rem' }}>
                  {fileAnalysis.exports.slice(0, 15).map((exp, idx) => (
                    <li key={idx} className="py-1 border-bottom" style={{ borderColor: '#21262d' }}>
                      <span className="text-info">{exp.exportedName}</span>
                      {exp.kind && <span className="ct-muted ms-2">({exp.kind})</span>}
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="ct-muted">No exports detected.</div>
              )}
            </div>

            <div>
              <div className="fw-semibold mb-1">Top Imports</div>
              {fileAnalysis.imports?.length > 0 ? (
                <ul className="list-unstyled mb-0 ct-mono" style={{ fontSize: '0.78rem' }}>
                  {fileAnalysis.imports.slice(0, 15).map((imp, idx) => (
                    <li key={idx} className="py-1 border-bottom text-truncate" style={{ borderColor: '#21262d' }} title={imp.source}>
                      <span>{imp.source}</span>
                      {imp.resolvedPath && (
                        <span className="ct-muted ms-1">→ {imp.resolvedPath}</span>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="ct-muted">No imports detected.</div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default AnalysisInspectorPanel;
