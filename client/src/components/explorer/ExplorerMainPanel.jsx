// client/src/components/explorer/ExplorerMainPanel.jsx
import React, { Suspense, lazy } from 'react';
import SourceCodeViewer from './SourceCodeViewer';
import AskAiPanel from './AskAiPanel';

const DependencyGraphView = lazy(() => import('./DependencyGraphView'));

const SYMBOL_KINDS = ['', 'function', 'arrowFunction', 'class', 'method', 'reactComponent'];
const CALL_TYPES = ['', 'direct', 'method', 'new'];

function PaginationControls({ page, totalPages, total, onPageChange }) {
  if (!totalPages || totalPages <= 1) {
    return (
      <div className="small ct-muted mt-2">
        Total: {total}
      </div>
    );
  }
  return (
    <div className="d-flex justify-content-between align-items-center mt-3 small">
      <span className="ct-muted">
        Page {page} of {totalPages} ({total} total)
      </span>
      <div className="btn-group btn-group-sm">
        <button
          type="button"
          className="btn btn-outline-secondary"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
        >
          Prev
        </button>
        <button
          type="button"
          className="btn btn-outline-secondary"
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
        >
          Next
        </button>
      </div>
    </div>
  );
}

const REASON_LABELS = {
  external_dependency: 'External package import',
  unresolved_import_path: 'Import path not resolved in repo',
  ambiguous_import: 'Multiple imports share local name',
  ambiguous_target_symbol: 'Multiple matching symbols in target',
  ambiguous_local_symbol: 'Multiple local symbols match',
  ambiguous_commonjs_target: 'Multiple CommonJS targets match',
  target_symbol_not_found: 'Target symbol not found',
  target_named_export_not_found: 'Named export not found in target',
  target_default_export_not_found: 'Default export not found in target',
  target_commonjs_export_not_found: 'CommonJS export not found in target',
  target_file_not_analysed: 'Target file not analysed',
  reexported_symbol_not_followed: 'Multi-hop re-export not followed',
  unsupported_member_call: 'Dynamic or object member call',
  no_matching_import_or_local_symbol: 'No matching import or local declaration',
};

function formatUnresolvedReason(reason) {
  if (!reason) return 'Syntactic call site (unresolved)';
  return REASON_LABELS[reason] || reason.replace(/_/g, ' ');
}

const ExplorerMainPanel = ({
  repoId,
  repoName,
  demoMode = false,
  initialQuestion = '',
  suggestedQuestions = null,
  ragStatus,
  ragStage,
  ragErrorCode,
  ragRetryAfter,
  activeRagVersionId,
  pendingRagVersionId,
  ragIndexedAt,
  onReindexRag,
  ragReindexing,
  activeAnalysisVersionId,
  activeTab,
  onTabChange,
  hasPublishedAnalysis,
  selectedPath,
  onSelectFile,
  onNavigateToSymbol,
  onNavigateToCall,
  onNavigateToCallTarget,
  onNavigateToCitation,
  selectedLocation,
  sourceData,
  sourceLoading,
  sourceError,
  sourceErrorCode,
  fileAnalysis,
  fileLoading,
  fileError,
  symbolsState,
  symbolKind,
  onSymbolKindChange,
  onSymbolsPageChange,
  depsState,
  depResolved,
  onDepResolvedChange,
  onDepsPageChange,
  callsState,
  calleeFilter,
  callTypeFilter,
  callResolvedFilter,
  onCalleeFilterChange,
  onCallTypeFilterChange,
  onCallResolvedFilterChange,
  onCallsPageChange,
}) => {
  return (
    <div className="ct-panel h-100 d-flex flex-column">
      <ul className="nav ct-nav-tabs px-2 pt-1">
        <li className="nav-item">
          <button
            type="button"
            className={`nav-link ${activeTab === 'file' ? 'active' : ''}`}
            onClick={() => onTabChange('file')}
          >
            File View
          </button>
        </li>
        <li className="nav-item">
          <button
            type="button"
            className={`nav-link ${activeTab === 'symbols' ? 'active' : ''}`}
            onClick={() => onTabChange('symbols')}
          >
            Symbols
          </button>
        </li>
        <li className="nav-item">
          <button
            type="button"
            className={`nav-link ${activeTab === 'dependencies' ? 'active' : ''}`}
            onClick={() => onTabChange('dependencies')}
          >
            Dependencies
          </button>
        </li>
        <li className="nav-item">
          <button
            type="button"
            className={`nav-link ${activeTab === 'calls' ? 'active' : ''}`}
            onClick={() => onTabChange('calls')}
          >
            Calls
          </button>
        </li>
        <li className="nav-item">
          <button
            type="button"
            className={`nav-link ${activeTab === 'graph' ? 'active' : ''}`}
            onClick={() => onTabChange('graph')}
          >
            Dependency Graph
          </button>
        </li>
        <li className="nav-item">
          <button
            type="button"
            className={`nav-link ${activeTab === 'ask' ? 'active' : ''}`}
            onClick={() => onTabChange('ask')}
          >
            Ask AI
          </button>
        </li>
      </ul>

      <div className="p-3 ct-main-scroll flex-grow-1">
        {activeTab === 'ask' ? (
          <AskAiPanel
            repoId={repoId}
            repoName={repoName}
            demoMode={demoMode}
            initialQuestion={initialQuestion}
            suggestedQuestions={suggestedQuestions}
            ragStatus={ragStatus}
            ragStage={ragStage}
            ragErrorCode={ragErrorCode}
            ragRetryAfter={ragRetryAfter}
            activeRagVersionId={activeRagVersionId}
            pendingRagVersionId={pendingRagVersionId}
            ragIndexedAt={ragIndexedAt}
            hasPublishedAnalysis={hasPublishedAnalysis}
            onReindexRag={onReindexRag}
            ragReindexing={ragReindexing}
            onNavigateToCitation={onNavigateToCitation}
          />
        ) : !hasPublishedAnalysis ? (
          <div className="ct-surface p-4 text-center ct-muted">
            <h6 className="text-light mb-2">Analysis Results Unavailable</h6>
            <p className="mb-0 small">
              No published analysis version is available yet. Once analysis completes, you can inspect
              file symbols, dependencies, and call sites here.
            </p>
          </div>
        ) : (
          <>
            {activeTab === 'file' && (
              <div>
                {!selectedPath && (
                  <div className="ct-surface p-4 text-center ct-muted">
                    <h6 className="text-light mb-2">Select a File</h6>
                    <p className="mb-0 small">
                      Choose any file from the left navigation tree, or switch to the Symbols,
                      Dependencies, or Calls tabs to explore repository-wide analysis.
                    </p>
                  </div>
                )}

                {selectedPath && fileLoading && (
                  <div className="d-flex align-items-center gap-2 ct-muted">
                    <div className="spinner-border spinner-border-sm" role="status" />
                    <span>Loading analysis for {selectedPath}...</span>
                  </div>
                )}

                {selectedPath && !fileLoading && fileError && (
                  <div className="ct-surface p-3">
                    <div className="fw-semibold ct-mono mb-1">{selectedPath}</div>
                    <div className="small ct-muted">{fileError}</div>
                  </div>
                )}

                {selectedPath && !fileLoading && !fileError && fileAnalysis && (
                  <div className="d-flex flex-column gap-3">
                    <div className="d-flex flex-wrap justify-content-between align-items-center gap-2">
                      <h6 className="mb-0 ct-mono text-info">{fileAnalysis.filePath}</h6>
                      <span className="badge bg-secondary">{fileAnalysis.language}</span>
                    </div>

                    {fileAnalysis.parseError && (
                      <div className="alert alert-warning py-2 px-3 small mb-0">
                        Parse error:{' '}
                        {typeof fileAnalysis.parseError === 'object'
                          ? fileAnalysis.parseError.message || JSON.stringify(fileAnalysis.parseError)
                          : fileAnalysis.parseError}
                      </div>
                    )}

                    {(fileAnalysis.symbolsTruncated ||
                      fileAnalysis.importsTruncated ||
                      fileAnalysis.exportsTruncated ||
                      fileAnalysis.callsTruncated) && (
                      <div className="alert alert-info py-2 px-3 small mb-0">
                        Some large extraction arrays were truncated at storage limits.
                      </div>
                    )}

                    <SourceCodeViewer
                      filePath={selectedPath}
                      sourceData={sourceData}
                      loading={sourceLoading}
                      error={sourceError}
                      errorCode={sourceErrorCode}
                      highlightStartLine={
                        selectedLocation?.filePath === selectedPath ? selectedLocation.startLine : null
                      }
                      highlightEndLine={
                        selectedLocation?.filePath === selectedPath ? selectedLocation.endLine : null
                      }
                      highlightLabel={
                        selectedLocation?.filePath === selectedPath ? selectedLocation.label : null
                      }
                    />

                    <div>
                      <div className="small fw-semibold mb-2">
                        Symbols ({fileAnalysis.symbols?.length ?? 0})
                      </div>
                      {fileAnalysis.symbols?.length > 0 ? (
                        <div className="table-responsive">
                          <table className="table table-sm table-hover ct-table-dark mb-0">
                            <thead>
                              <tr>
                                <th>Name</th>
                                <th>Kind</th>
                                <th>Lines</th>
                                <th>Exported</th>
                              </tr>
                            </thead>
                            <tbody>
                              {fileAnalysis.symbols.map((sym, idx) => (
                                <tr key={idx}>
                                  <td>
                                    <button
                                      type="button"
                                      className="btn btn-link btn-sm p-0 text-info ct-mono text-decoration-none"
                                      onClick={() => onNavigateToSymbol({ ...sym, filePath: fileAnalysis.filePath })}
                                    >
                                      {sym.name}
                                    </button>
                                  </td>
                                  <td><span className="badge bg-secondary bg-opacity-50">{sym.kind}</span></td>
                                  <td className="ct-mono">{sym.startLine}–{sym.endLine}</td>
                                  <td>{sym.isExported ? 'Yes' : 'No'}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : (
                        <div className="small ct-muted">No symbols extracted in this file.</div>
                      )}
                    </div>

                    <div>
                      <div className="small fw-semibold mb-2">
                        Call Sites ({fileAnalysis.calls?.length ?? 0})
                      </div>
                      {fileAnalysis.calls?.length > 0 ? (
                        <div className="table-responsive">
                          <table className="table table-sm table-hover ct-table-dark mb-0">
                            <thead>
                              <tr>
                                <th>Callee</th>
                                <th>Type</th>
                                <th>Line</th>
                                <th>Target</th>
                              </tr>
                            </thead>
                            <tbody>
                              {fileAnalysis.calls.map((call, idx) => (
                                <tr key={idx}>
                                  <td>
                                    <button
                                      type="button"
                                      className="btn btn-link btn-sm p-0 text-info ct-mono text-decoration-none"
                                      onClick={() => onNavigateToCall({ ...call, filePath: fileAnalysis.filePath })}
                                    >
                                      {call.callee}
                                    </button>
                                  </td>
                                  <td>{call.callType}</td>
                                  <td className="ct-mono">L{call.startLine}</td>
                                  <td>
                                    {call.resolved ? (
                                      <button
                                        type="button"
                                        className="btn btn-link btn-sm p-0 text-success ct-mono text-decoration-none"
                                        onClick={() => onNavigateToCallTarget(call)}
                                      >
                                        {call.targetFilePath}:L{call.targetStartLine}
                                      </button>
                                    ) : (
                                      <span className="ct-muted small">{formatUnresolvedReason(call.resolutionReason)}</span>
                                    )}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : (
                        <div className="small ct-muted">No call sites extracted in this file.</div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'symbols' && (
              <div>
                <div className="d-flex flex-wrap align-items-center gap-2 mb-3">
                  <label className="small ct-muted mb-0" htmlFor="symbolKindSelect">Kind:</label>
                  <select
                    id="symbolKindSelect"
                    className="form-select form-select-sm ct-dark-input"
                    style={{ width: 'auto' }}
                    value={symbolKind}
                    onChange={(e) => onSymbolKindChange(e.target.value)}
                  >
                    {SYMBOL_KINDS.map((k) => (
                      <option key={k || 'all'} value={k}>
                        {k || 'All kinds'}
                      </option>
                    ))}
                  </select>
                </div>

                {symbolsState.loading && (
                  <div className="d-flex align-items-center gap-2 ct-muted small">
                    <div className="spinner-border spinner-border-sm" role="status" />
                    <span>Loading symbols...</span>
                  </div>
                )}
                {!symbolsState.loading && symbolsState.error && (
                  <div className="alert alert-danger py-2 px-3 small">{symbolsState.error}</div>
                )}
                {!symbolsState.loading && !symbolsState.error && (
                  <>
                    <div className="table-responsive">
                      <table className="table table-sm table-hover ct-table-dark mb-0">
                        <thead>
                          <tr>
                            <th>Name</th>
                            <th>Kind</th>
                            <th>File</th>
                            <th>Lines</th>
                          </tr>
                        </thead>
                        <tbody>
                          {symbolsState.items.length === 0 ? (
                            <tr>
                              <td colSpan="4" className="ct-muted text-center py-3">
                                No symbols found.
                              </td>
                            </tr>
                          ) : (
                            symbolsState.items.map((sym, idx) => (
                              <tr key={`${sym.filePath}-${sym.name}-${idx}`}>
                                <td>
                                  <button
                                    type="button"
                                    className="btn btn-link btn-sm p-0 text-info ct-mono text-decoration-none"
                                    onClick={() => onNavigateToSymbol(sym)}
                                  >
                                    {sym.name}
                                  </button>
                                </td>
                                <td><span className="badge bg-secondary bg-opacity-50">{sym.kind}</span></td>
                                <td>
                                  <button
                                    type="button"
                                    className="btn btn-link btn-sm p-0 text-info ct-mono text-decoration-none"
                                    onClick={() => onNavigateToSymbol(sym)}
                                  >
                                    {sym.filePath}
                                  </button>
                                </td>
                                <td className="ct-mono">
                                  L{sym.startLine}–{sym.endLine}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                    <PaginationControls
                      page={symbolsState.page}
                      totalPages={symbolsState.totalPages}
                      total={symbolsState.total}
                      onPageChange={onSymbolsPageChange}
                    />
                  </>
                )}
              </div>
            )}

            {activeTab === 'dependencies' && (
              <div>
                <div className="d-flex flex-wrap align-items-center gap-2 mb-3">
                  <label className="small ct-muted mb-0" htmlFor="depResolvedSelect">Resolution:</label>
                  <select
                    id="depResolvedSelect"
                    className="form-select form-select-sm ct-dark-input"
                    style={{ width: 'auto' }}
                    value={depResolved}
                    onChange={(e) => onDepResolvedChange(e.target.value)}
                  >
                    <option value="">All</option>
                    <option value="true">Resolved (internal)</option>
                    <option value="false">Unresolved (external)</option>
                  </select>
                </div>

                {depsState.loading && (
                  <div className="d-flex align-items-center gap-2 ct-muted small">
                    <div className="spinner-border spinner-border-sm" role="status" />
                    <span>Loading dependencies...</span>
                  </div>
                )}
                {!depsState.loading && depsState.error && (
                  <div className="alert alert-danger py-2 px-3 small">{depsState.error}</div>
                )}
                {!depsState.loading && !depsState.error && (
                  <>
                    <div className="table-responsive">
                      <table className="table table-sm table-hover ct-table-dark mb-0">
                        <thead>
                          <tr>
                            <th>Source</th>
                            <th>Module</th>
                            <th>Resolved Path</th>
                            <th>File</th>
                          </tr>
                        </thead>
                        <tbody>
                          {depsState.items.length === 0 ? (
                            <tr>
                              <td colSpan="4" className="ct-muted text-center py-3">
                                No dependencies found.
                              </td>
                            </tr>
                          ) : (
                            depsState.items.map((dep, idx) => (
                              <tr key={`${dep.filePath}-${dep.source}-${idx}`}>
                                <td className="ct-mono">{dep.source}</td>
                                <td>{dep.moduleType || '—'}</td>
                                <td className="ct-mono">{dep.resolvedPath || 'external'}</td>
                                <td>
                                  <button
                                    type="button"
                                    className="btn btn-link btn-sm p-0 text-info ct-mono text-decoration-none"
                                    onClick={() => {
                                      onSelectFile(dep.filePath);
                                      onTabChange('file');
                                    }}
                                  >
                                    {dep.filePath}
                                  </button>
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                    <PaginationControls
                      page={depsState.page}
                      totalPages={depsState.totalPages}
                      total={depsState.total}
                      onPageChange={onDepsPageChange}
                    />
                  </>
                )}
              </div>
            )}

            {activeTab === 'calls' && (
              <div>
                <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3">
                  <div className="d-flex flex-wrap align-items-center gap-2">
                    <input
                      type="text"
                      className="form-control form-control-sm ct-dark-input"
                      style={{ maxWidth: '220px' }}
                      placeholder="Exact callee name..."
                      value={calleeFilter}
                      onChange={(e) => onCalleeFilterChange(e.target.value)}
                      aria-label="Filter by callee name"
                    />
                    <select
                      className="form-select form-select-sm ct-dark-input"
                      style={{ width: 'auto' }}
                      value={callTypeFilter}
                      onChange={(e) => onCallTypeFilterChange(e.target.value)}
                      aria-label="Filter by call type"
                    >
                      {CALL_TYPES.map((t) => (
                        <option key={t || 'all'} value={t}>
                          {t || 'All call types'}
                        </option>
                      ))}
                    </select>
                    <select
                      className="form-select form-select-sm ct-dark-input"
                      style={{ width: 'auto' }}
                      value={callResolvedFilter}
                      onChange={(e) => onCallResolvedFilterChange(e.target.value)}
                      aria-label="Filter by call resolution"
                    >
                      <option value="">All calls</option>
                      <option value="true">Resolved only</option>
                      <option value="false">Unresolved only</option>
                    </select>
                  </div>
                  <span className="badge bg-secondary bg-opacity-50 text-light">
                    Conservative AST resolution (unresolved = raw syntactic call)
                  </span>
                </div>

                {callsState.loading && (
                  <div className="d-flex align-items-center gap-2 ct-muted small">
                    <div className="spinner-border spinner-border-sm" role="status" />
                    <span>Loading calls...</span>
                  </div>
                )}
                {!callsState.loading && callsState.error && (
                  <div className="alert alert-danger py-2 px-3 small">{callsState.error}</div>
                )}
                {!callsState.loading && !callsState.error && (
                  <>
                    <div className="table-responsive">
                      <table className="table table-sm table-hover ct-table-dark mb-0">
                        <thead>
                          <tr>
                            <th>Callee</th>
                            <th>Type</th>
                            <th>Caller Site</th>
                            <th>Resolution / Target</th>
                          </tr>
                        </thead>
                        <tbody>
                          {callsState.items.length === 0 ? (
                            <tr>
                              <td colSpan="4" className="ct-muted text-center py-3">
                                No call sites found.
                              </td>
                            </tr>
                          ) : (
                            callsState.items.map((call, idx) => (
                              <tr key={`${call.filePath}-${call.callee}-${call.startLine}-${idx}`}>
                                <td>
                                  <button
                                    type="button"
                                    className="btn btn-link btn-sm p-0 text-info ct-mono text-decoration-none"
                                    onClick={() => onNavigateToCall(call)}
                                    title="Jump to caller site"
                                  >
                                    {call.callee}
                                  </button>
                                </td>
                                <td>{call.callType}</td>
                                <td>
                                  <button
                                    type="button"
                                    className="btn btn-link btn-sm p-0 text-info ct-mono text-decoration-none"
                                    onClick={() => onNavigateToCall(call)}
                                    title="Open caller file at call site"
                                  >
                                    {call.filePath}:L{call.startLine}
                                    {call.startColumn !== undefined ? `:${call.startColumn}` : ''}
                                  </button>
                                </td>
                                <td>
                                  {call.resolved ? (
                                    <div className="d-flex flex-wrap align-items-center gap-1">
                                      <span className="badge bg-success bg-opacity-75" style={{ fontSize: '0.68rem' }}>
                                        {call.resolutionType}
                                      </span>
                                      <button
                                        type="button"
                                        className="btn btn-link btn-sm p-0 text-success ct-mono text-decoration-none"
                                        onClick={() => onNavigateToCallTarget(call)}
                                        title={`Open target symbol ${call.targetSymbolName}`}
                                      >
                                        {call.targetFilePath}:L{call.targetStartLine}
                                      </button>
                                    </div>
                                  ) : (
                                    <div className="d-flex flex-wrap align-items-center gap-1">
                                      <span className="badge bg-secondary bg-opacity-50" style={{ fontSize: '0.68rem' }}>
                                        unresolved
                                      </span>
                                      <span className="ct-muted small">
                                        {formatUnresolvedReason(call.resolutionReason)}
                                      </span>
                                    </div>
                                  )}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                    <PaginationControls
                      page={callsState.page}
                      totalPages={callsState.totalPages}
                      total={callsState.total}
                      onPageChange={onCallsPageChange}
                    />
                  </>
                )}
              </div>
            )}

            {activeTab === 'graph' && (
              <Suspense
                fallback={
                  <div className="ct-surface p-4 d-flex align-items-center justify-content-center gap-2 ct-muted small">
                    <div className="spinner-border spinner-border-sm" role="status" />
                    <span>Loading dependency graph module...</span>
                  </div>
                }
              >
                <DependencyGraphView
                  repoId={repoId}
                  demoMode={demoMode}
                  hasPublishedAnalysis={hasPublishedAnalysis}
                  activeAnalysisVersionId={activeAnalysisVersionId}
                  selectedPath={selectedPath}
                  onSelectFile={onSelectFile}
                  onOpenFileView={(path) => {
                    onSelectFile(path);
                    onTabChange('file');
                  }}
                />
              </Suspense>
            )}
          </>
        )}
      </div>
    </div>
  );
};

export default ExplorerMainPanel;
