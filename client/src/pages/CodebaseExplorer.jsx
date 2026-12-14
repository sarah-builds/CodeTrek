// client/src/pages/CodebaseExplorer.jsx
import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { getRepository, getRepositoryTree, getFileContent, reindexRepositoryRag } from '../api/repositories';
import {
  getAnalysisStatus,
  getFileAnalysis,
  getSymbols,
  getDependencies,
  getCalls,
} from '../api/analysis';
import {
  getDemoRepository,
  getDemoRepositoryTree,
  getDemoFileContent,
  getDemoAnalysisStatus,
  getDemoFileAnalysis,
  getDemoSymbols,
  getDemoDependencies,
  getDemoCalls,
} from '../api/demo';
import { getSuggestedQuestionsForRepo } from '../data/demoQuestions';
import FileTreeSidebar from '../components/explorer/FileTreeSidebar';
import AnalysisStatusBanner from '../components/explorer/AnalysisStatusBanner';
import ExplorerMainPanel from '../components/explorer/ExplorerMainPanel';
import AnalysisInspectorPanel from '../components/explorer/AnalysisInspectorPanel';

const EMPTY_LIST_STATE = {
  items: [],
  page: 1,
  totalPages: 0,
  total: 0,
  loading: false,
  error: '',
};

const CodebaseExplorer = ({ demoMode = false }) => {
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const initialFile = searchParams.get('file') || '';
  const initialTab = searchParams.get('tab') || 'file';
  const initialQuestion = searchParams.get('q') || '';

  const fetchRepo = demoMode ? getDemoRepository : getRepository;
  const fetchTree = demoMode ? getDemoRepositoryTree : getRepositoryTree;
  const fetchContent = demoMode ? getDemoFileContent : getFileContent;
  const fetchStatus = demoMode ? getDemoAnalysisStatus : getAnalysisStatus;
  const fetchFileAst = demoMode ? getDemoFileAnalysis : getFileAnalysis;
  const fetchSymbols = demoMode ? getDemoSymbols : getSymbols;
  const fetchDeps = demoMode ? getDemoDependencies : getDependencies;
  const fetchCalls = demoMode ? getDemoCalls : getCalls;

  const [repo, setRepo] = useState(null);
  const [repoError, setRepoError] = useState('');
  const [notFound, setNotFound] = useState(false);
  const [treeData, setTreeData] = useState(null);
  const [treeLoading, setTreeLoading] = useState(true);
  const [treeError, setTreeError] = useState('');

  const [statusData, setStatusData] = useState(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState('');
  const [ragReindexing, setRagReindexing] = useState(false);

  const [activeTab, setActiveTab] = useState(
    ['file', 'symbols', 'dependencies', 'calls', 'graph', 'ask'].includes(initialTab) ? initialTab : 'file'
  );
  const [selectedPath, setSelectedPath] = useState(initialFile);

  const [fileAnalysis, setFileAnalysis] = useState(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [fileError, setFileError] = useState('');

  const [sourceData, setSourceData] = useState(null);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourceError, setSourceError] = useState('');
  const [sourceErrorCode, setSourceErrorCode] = useState('');
  const [selectedLocation, setSelectedLocation] = useState(null);

  const [symbolKind, setSymbolKind] = useState('');
  const [symbolsPage, setSymbolsPage] = useState(1);
  const [symbolsState, setSymbolsState] = useState(EMPTY_LIST_STATE);

  const [depResolved, setDepResolved] = useState('');
  const [depsPage, setDepsPage] = useState(1);
  const [depsState, setDepsState] = useState(EMPTY_LIST_STATE);

  const [calleeFilter, setCalleeFilter] = useState('');
  const [callTypeFilter, setCallTypeFilter] = useState('');
  const [callResolvedFilter, setCallResolvedFilter] = useState('');
  const [callsPage, setCallsPage] = useState(1);
  const [callsState, setCallsState] = useState(EMPTY_LIST_STATE);

  const hasPublishedAnalysis = Boolean(statusData?.activeAnalysisVersionId);

  const loadWorkspace = useCallback(async (signal) => {
    setRepoError('');
    setNotFound(false);
    setTreeLoading(true);
    setTreeError('');
    setStatusLoading(true);
    setStatusError('');

    try {
      const [repoRes, statusRes] = await Promise.all([
        fetchRepo(id, signal),
        fetchStatus(id, signal),
      ]);
      setRepo(repoRes);
      setStatusData(statusRes);
    } catch (err) {
      if (err.name !== 'CanceledError') {
        if (demoMode && err.response?.status === 404) {
          setNotFound(true);
          setRepoError(err.response?.data?.message || 'Demo repository not found.');
          setTreeLoading(false);
          setStatusLoading(false);
          return;
        }
        const msg = err.response?.data?.message || 'Failed to load repository workspace';
        setRepoError(msg);
        setStatusError(msg);
      }
    } finally {
      setStatusLoading(false);
    }

    try {
      const treeRes = await fetchTree(id, signal);
      setTreeData(treeRes);
    } catch (err) {
      if (err.name !== 'CanceledError') {
        if (err.response?.status === 404) {
          setTreeData(null);
        } else {
          setTreeError(err.response?.data?.message || 'Failed to load file tree');
        }
      }
    } finally {
      setTreeLoading(false);
    }
  }, [id, fetchRepo, fetchStatus, fetchTree]);

  useEffect(() => {
    const controller = new AbortController();
    loadWorkspace(controller.signal);
    return () => controller.abort();
  }, [loadWorkspace]);

  // Poll analysis & RAG status while queued or running (authenticated workspace only)
  useEffect(() => {
    if (demoMode) return undefined;
    const st = statusData?.analysisStatus;
    const ragSt = repo?.ragStatus;
    const analysisActive = st === 'queued' || st === 'running';
    const ragActive = ragSt === 'queued' || ragSt === 'running';
    if (!analysisActive && !ragActive) return undefined;

    const timer = setInterval(async () => {
      try {
        const [updated, updatedRepo] = await Promise.all([
          getAnalysisStatus(id),
          getRepository(id),
        ]);
        setStatusData(updated);
        setRepo(updatedRepo);
      } catch (_) {
        // Ignore transient polling errors
      }
    }, 3000);

    return () => clearInterval(timer);
  }, [id, demoMode, statusData?.analysisStatus, repo?.ragStatus]);

  // Fetch selected file analysis
  useEffect(() => {
    if (!selectedPath || !hasPublishedAnalysis) {
      setFileAnalysis(null);
      setFileError('');
      return undefined;
    }

    const controller = new AbortController();
    async function loadFile() {
      setFileLoading(true);
      setFileError('');
      try {
        const data = await fetchFileAst(id, selectedPath, controller.signal);
        setFileAnalysis(data);
      } catch (err) {
        if (err.name !== 'CanceledError') {
          setFileAnalysis(null);
          if (err.response?.status === 404) {
            setFileError('No AST analysis available for this file (it may be non-JS/TS or skipped).');
          } else {
            setFileError(err.response?.data?.message || 'Failed to load file analysis');
          }
        }
      } finally {
        setFileLoading(false);
      }
    }
    loadFile();
    return () => controller.abort();
  }, [id, selectedPath, hasPublishedAnalysis, statusData?.activeAnalysisVersionId, fetchFileAst]);

  // Fetch selected file source content from active indexed version
  useEffect(() => {
    if (!selectedPath || (!demoMode && (!repo?.indexingStatus || repo.indexingStatus !== 'completed'))) {
      setSourceData(null);
      setSourceError('');
      setSourceErrorCode('');
      return undefined;
    }

    const controller = new AbortController();
    async function loadSource() {
      setSourceLoading(true);
      setSourceError('');
      setSourceErrorCode('');
      try {
        const data = await fetchContent(id, selectedPath, controller.signal);
        setSourceData(data);
      } catch (err) {
        if (err.name !== 'CanceledError') {
          setSourceData(null);
          setSourceErrorCode(err.response?.data?.code || '');
          setSourceError(err.response?.data?.message || 'Failed to load file source');
        }
      } finally {
        setSourceLoading(false);
      }
    }
    loadSource();
    return () => controller.abort();
  }, [id, selectedPath, demoMode, repo?.indexingStatus, repo?.activeCommitSha, fetchContent]);

  const handleSelectFile = useCallback((path) => {
    setSelectedPath(path);
    setSelectedLocation((prev) => (prev?.filePath === path ? prev : null));
  }, []);

  const handleNavigateToSymbol = useCallback((sym) => {
    const targetPath = sym.filePath || selectedPath;
    if (!targetPath) return;
    setSelectedPath(targetPath);
    setSelectedLocation({
      filePath: targetPath,
      startLine: sym.startLine,
      endLine: sym.endLine || sym.startLine,
      startColumn: sym.startColumn,
      label: sym.name,
      symbol: sym,
      call: null,
    });
    setActiveTab('file');
  }, [selectedPath]);

  const handleNavigateToCall = useCallback((call) => {
    const targetPath = call.filePath || selectedPath;
    if (!targetPath) return;
    setSelectedPath(targetPath);
    setSelectedLocation({
      filePath: targetPath,
      startLine: call.startLine,
      endLine: call.endLine || call.startLine,
      startColumn: call.startColumn,
      label: `${call.callee}()`,
      symbol: null,
      call,
    });
    setActiveTab('file');
  }, [selectedPath]);

  const handleNavigateToCallTarget = useCallback((call) => {
    if (!call?.resolved || !call.targetFilePath) return;
    setSelectedPath(call.targetFilePath);
    setSelectedLocation({
      filePath: call.targetFilePath,
      startLine: call.targetStartLine,
      endLine: call.targetEndLine || call.targetStartLine,
      startColumn: call.targetStartColumn,
      label: call.targetSymbolName || call.callee,
      symbol: {
        name: call.targetSymbolName,
        kind: call.targetKind,
        startLine: call.targetStartLine,
        endLine: call.targetEndLine,
        startColumn: call.targetStartColumn,
      },
      call,
    });
    setActiveTab('file');
  }, []);

  const handleNavigateToCitation = useCallback((citation) => {
    if (!citation?.filePath) return;
    setSelectedPath(citation.filePath);
    setSelectedLocation({
      filePath: citation.filePath,
      startLine: citation.startLine,
      endLine: citation.endLine || citation.startLine,
      label: citation.symbolName || `${citation.filePath}:L${citation.startLine}`,
      symbol: null,
      call: null,
    });
    setActiveTab('file');
  }, []);

  const handleReindexRag = useCallback(async () => {
    if (demoMode) return;
    setRagReindexing(true);
    try {
      await reindexRepositoryRag(id);
      const repoRes = await getRepository(id);
      setRepo(repoRes);
    } catch (err) {
      setRepoError(err.response?.data?.message || 'Failed to schedule RAG indexing');
    } finally {
      setRagReindexing(false);
    }
  }, [id, demoMode]);

  // Fetch symbols when Symbols tab is active
  useEffect(() => {
    if (activeTab !== 'symbols' || !hasPublishedAnalysis) return undefined;
    const controller = new AbortController();
    async function loadSymbols() {
      setSymbolsState((prev) => ({ ...prev, loading: true, error: '' }));
      try {
        const res = await fetchSymbols(id, { kind: symbolKind, page: symbolsPage, limit: 50 }, controller.signal);
        setSymbolsState({
          items: res.symbols || [],
          page: res.page || 1,
          totalPages: res.totalPages || 0,
          total: res.total || 0,
          loading: false,
          error: '',
        });
      } catch (err) {
        if (err.name !== 'CanceledError') {
          setSymbolsState((prev) => ({
            ...prev,
            loading: false,
            error: err.response?.data?.message || 'Failed to load symbols',
          }));
        }
      }
    }
    loadSymbols();
    return () => controller.abort();
  }, [id, activeTab, hasPublishedAnalysis, symbolKind, symbolsPage, statusData?.activeAnalysisVersionId, fetchSymbols]);

  // Fetch dependencies when Dependencies tab is active
  useEffect(() => {
    if (activeTab !== 'dependencies' || !hasPublishedAnalysis) return undefined;
    const controller = new AbortController();
    async function loadDeps() {
      setDepsState((prev) => ({ ...prev, loading: true, error: '' }));
      try {
        const res = await fetchDeps(id, { resolved: depResolved, page: depsPage, limit: 100 }, controller.signal);
        setDepsState({
          items: res.dependencies || [],
          page: res.page || 1,
          totalPages: res.totalPages || 0,
          total: res.total || 0,
          loading: false,
          error: '',
        });
      } catch (err) {
        if (err.name !== 'CanceledError') {
          setDepsState((prev) => ({
            ...prev,
            loading: false,
            error: err.response?.data?.message || 'Failed to load dependencies',
          }));
        }
      }
    }
    loadDeps();
    return () => controller.abort();
  }, [id, activeTab, hasPublishedAnalysis, depResolved, depsPage, statusData?.activeAnalysisVersionId, fetchDeps]);

  // Fetch calls when Calls tab is active
  useEffect(() => {
    if (activeTab !== 'calls' || !hasPublishedAnalysis) return undefined;
    const controller = new AbortController();
    async function loadCalls() {
      setCallsState((prev) => ({ ...prev, loading: true, error: '' }));
      try {
        const res = await fetchCalls(
          id,
          {
            callee: calleeFilter,
            callType: callTypeFilter,
            resolved: callResolvedFilter,
            page: callsPage,
            limit: 50,
          },
          controller.signal
        );
        setCallsState({
          items: res.calls || [],
          page: res.page || 1,
          totalPages: res.totalPages || 0,
          total: res.total || 0,
          loading: false,
          error: '',
        });
      } catch (err) {
        if (err.name !== 'CanceledError') {
          setCallsState((prev) => ({
            ...prev,
            loading: false,
            error: err.response?.data?.message || 'Failed to load calls',
          }));
        }
      }
    }
    loadCalls();
    return () => controller.abort();
  }, [id, activeTab, hasPublishedAnalysis, calleeFilter, callTypeFilter, callResolvedFilter, callsPage, statusData?.activeAnalysisVersionId, fetchCalls]);

  return (
    <div className="ct-dark-shell d-flex flex-column">
      <header className="ct-topbar px-3 py-2 d-flex flex-wrap align-items-center justify-content-between gap-2">
        <div className="d-flex align-items-center gap-3">
          <Link to={demoMode ? '/' : '/dashboard'} className="btn btn-sm btn-outline-secondary">
            {demoMode ? '← Home' : '← Dashboard'}
          </Link>
          <div>
            <div className="fw-semibold d-flex align-items-center gap-2">
              <span>{repo?.demoTitle || repo?.name || 'Codebase Explorer'}</span>
              {repo?.defaultBranch && (
                <span className="badge bg-secondary bg-opacity-50 ct-mono" style={{ fontSize: '0.7rem' }}>
                  {repo.defaultBranch}
                </span>
              )}
              {demoMode && (
                <span className="badge bg-info text-dark" style={{ fontSize: '0.68rem' }}>
                  Demo
                </span>
              )}
            </div>
            {repo?.activeCommitSha && (
              <div className="small ct-muted ct-mono">
                commit {repo.activeCommitSha.slice(0, 8)}
                {!demoMode && repo?.indexingStatus ? ` · indexing: ${repo.indexingStatus}` : ''}
              </div>
            )}
          </div>
        </div>

        <div className="d-flex align-items-center gap-2">
          {!demoMode && (
            <Link to={`/repositories/${id}/files`} className="btn btn-sm btn-outline-light">
              File Explorer
            </Link>
          )}
          <button
            type="button"
            className="btn btn-sm btn-outline-info"
            onClick={() => loadWorkspace()}
          >
            Refresh
          </button>
        </div>
      </header>

      {demoMode && (
        <div
          className="px-3 py-2 d-flex flex-wrap align-items-center justify-content-between gap-2 border-bottom"
          style={{
            backgroundColor: 'rgba(56, 189, 248, 0.08)',
            borderColor: 'rgba(56, 189, 248, 0.25)',
          }}
        >
          <span className="small text-light">
            Demo repository (read-only). Sign up to analyse your own repo
          </span>
          <Link to="/register" className="btn btn-sm btn-info fw-semibold">
            Sign up free
          </Link>
        </div>
      )}

      <main className="container-fluid py-3 flex-grow-1">
        {notFound ? (
          <div className="ct-surface p-4 text-center my-4 mx-auto" style={{ maxWidth: '520px' }}>
            <h5 className="text-light mb-2">Demo repository not found</h5>
            <p className="small ct-muted mb-3">
              {repoError || 'This demo repository is unavailable or does not exist.'}
            </p>
            <div className="d-flex justify-content-center gap-2">
              <Link to="/" className="btn btn-sm btn-outline-info">
                Back to live demos
              </Link>
              <Link to="/register" className="btn btn-sm btn-info fw-semibold">
                Sign up free
              </Link>
            </div>
          </div>
        ) : (
          <>
            {repoError && <div className="alert alert-danger py-2 small">{repoError}</div>}

            <AnalysisStatusBanner
              statusData={statusData}
              loading={statusLoading}
              error={statusError}
            />

            <div className="row g-3">
          <div className="col-12 col-lg-3">
            <FileTreeSidebar
              tree={treeData?.tree}
              loading={treeLoading}
              error={treeError}
              selectedPath={selectedPath}
              onSelectFile={(path) => {
                handleSelectFile(path);
                setActiveTab('file');
              }}
            />
          </div>

          <div className="col-12 col-lg-6">
            <ExplorerMainPanel
              repoId={id}
              repoName={repo?.demoTitle || repo?.name}
              demoMode={demoMode}
              initialQuestion={initialQuestion}
              suggestedQuestions={
                demoMode ? getSuggestedQuestionsForRepo(repo?.owner, repo?.name) : null
              }
              ragStatus={repo?.ragStatus}
              ragStage={repo?.ragStage}
              ragErrorCode={repo?.ragErrorCode}
              ragRetryAfter={repo?.ragRetryAfter}
              activeRagVersionId={repo?.activeRagVersionId}
              pendingRagVersionId={repo?.pendingRagVersionId}
              ragIndexedAt={repo?.ragIndexedAt}
              onReindexRag={demoMode ? undefined : handleReindexRag}
              ragReindexing={ragReindexing}
              activeAnalysisVersionId={statusData?.activeAnalysisVersionId}
              activeTab={activeTab}
              onTabChange={setActiveTab}
              hasPublishedAnalysis={hasPublishedAnalysis}
              selectedPath={selectedPath}
              onSelectFile={handleSelectFile}
              onNavigateToSymbol={handleNavigateToSymbol}
              onNavigateToCall={handleNavigateToCall}
              onNavigateToCallTarget={handleNavigateToCallTarget}
              onNavigateToCitation={handleNavigateToCitation}
              selectedLocation={selectedLocation}
              sourceData={sourceData}
              sourceLoading={sourceLoading}
              sourceError={sourceError}
              sourceErrorCode={sourceErrorCode}
              fileAnalysis={fileAnalysis}
              fileLoading={fileLoading}
              fileError={fileError}
              symbolsState={symbolsState}
              symbolKind={symbolKind}
              onSymbolKindChange={(k) => {
                setSymbolKind(k);
                setSymbolsPage(1);
              }}
              onSymbolsPageChange={setSymbolsPage}
              depsState={depsState}
              depResolved={depResolved}
              onDepResolvedChange={(val) => {
                setDepResolved(val);
                setDepsPage(1);
              }}
              onDepsPageChange={setDepsPage}
              callsState={callsState}
              calleeFilter={calleeFilter}
              callTypeFilter={callTypeFilter}
              callResolvedFilter={callResolvedFilter}
              onCalleeFilterChange={(val) => {
                setCalleeFilter(val);
                setCallsPage(1);
              }}
              onCallTypeFilterChange={(val) => {
                setCallTypeFilter(val);
                setCallsPage(1);
              }}
              onCallResolvedFilterChange={(val) => {
                setCallResolvedFilter(val);
                setCallsPage(1);
              }}
              onCallsPageChange={setCallsPage}
            />
          </div>

          <div className="col-12 col-lg-3">
            <AnalysisInspectorPanel
              repo={repo}
              statusData={statusData}
              selectedPath={selectedPath}
              fileAnalysis={fileAnalysis}
              fileLoading={fileLoading}
              fileError={fileError}
              selectedLocation={selectedLocation}
            />
          </div>
        </div>
          </>
        )}
      </main>
    </div>
  );
};

export default CodebaseExplorer;
