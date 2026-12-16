// client/src/components/explorer/DependencyGraphView.jsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  Handle,
  Position,
  MarkerType,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { getDependencies } from '../../api/analysis';
import { getDemoDependencies } from '../../api/demo';
import { useTheme } from '../../context/ThemeContext';
import {
  buildDependencyGraph,
  buildGraphSearchParams,
  filterGraphByNeighborhood,
  filterGraphByQuery,
  filterNonSourceNodes,
  findInitialFocusNode,
  getZoomTier,
  layoutDependencyGraph,
  MAX_FETCH_PAGES,
  DEPENDENCIES_PAGE_LIMIT,
} from '../../utils/dependencyGraph';

const READABLE_MIN_ZOOM = 0.65;

function FileGraphNode({ data }) {
  const { theme } = useTheme();
  const isExternal = data.nodeType === 'external';
  const isSelected = Boolean(data.isSelected);
  const zoomTier = data.zoomTier || 'full';
  const tooltip = data.filePath || data.label;

  if (zoomTier === 'dot') {
    return (
      <div
        className={`ct-graph-node ct-graph-node-dot ${isExternal ? 'ct-graph-node-external' : 'ct-graph-node-file'} ${data.isNeighbor ? 'ct-graph-node-neighbor' : ''} ${
          isSelected ? 'ct-graph-node-selected' : ''
        }`}
        title={tooltip}
      >
        <Handle type="target" position={Position.Left} className="ct-graph-handle" />
        <span
          className="rounded-circle"
          style={{
            width: '10px',
            height: '10px',
            backgroundColor: isSelected ? (theme === 'dark' ? '#000000' : '#ffffff') : '#777777',
          }}
        />
        <Handle type="source" position={Position.Right} className="ct-graph-handle" />
      </div>
    );
  }

  if (zoomTier === 'short') {
    return (
      <div
        className={`ct-graph-node ct-graph-node-compact ${isExternal ? 'ct-graph-node-external' : 'ct-graph-node-file'} ${data.isNeighbor ? 'ct-graph-node-neighbor' : ''} ${
          isSelected ? 'ct-graph-node-selected' : ''
        }`}
        title={tooltip}
      >
        <Handle type="target" position={Position.Left} className="ct-graph-handle" />
        <div className="d-flex align-items-center justify-content-between gap-1">
          <span className="ct-mono fw-semibold text-truncate" style={{ fontSize: '0.74rem' }}>
            {data.label}
          </span>
        </div>
        <Handle type="source" position={Position.Right} className="ct-graph-handle" />
      </div>
    );
  }

  return (
    <div
      className={`ct-graph-node ${isExternal ? 'ct-graph-node-external' : 'ct-graph-node-file'} ${data.isNeighbor ? 'ct-graph-node-neighbor' : ''} ${
        isSelected ? 'ct-graph-node-selected' : ''
      }`}
      title={tooltip}
    >
      <Handle type="target" position={Position.Left} className="ct-graph-handle" />
      <div className="d-flex align-items-center justify-content-between gap-1 mb-1">
        <span className="ct-mono fw-semibold text-truncate" style={{ fontSize: '0.78rem' }} title={tooltip}>
          {data.label}
        </span>
        <span
          className={`badge ${isExternal ? 'bg-warning text-dark' : 'bg-primary bg-opacity-25 text-info'}`}
          style={{ fontSize: '0.62rem' }}
        >
          {isExternal ? 'ext' : 'file'}
        </span>
      </div>
      <div className="ct-muted ct-mono text-truncate" style={{ fontSize: '0.68rem' }} title={tooltip}>
        {data.sublabel}
      </div>
      <Handle type="source" position={Position.Right} className="ct-graph-handle" />
    </div>
  );
}

const NODE_TYPES = {
  fileNode: FileGraphNode,
};

const DependencyGraphView = ({
  repoId,
  hasPublishedAnalysis,
  activeAnalysisVersionId,
  selectedPath,
  onSelectFile,
  onOpenFileView,
  fullPage = false,
  demoMode = false,
  initialState = null,
  onStateChange,
}) => {
  const { theme } = useTheme();
  const navigate = useNavigate();
  const containerRef = useRef(null);

  const [rawDeps, setRawDeps] = useState([]);
  const [totalDeps, setTotalDeps] = useState(0);
  const [pagesTruncated, setPagesTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [resolutionFilter, setResolutionFilter] = useState(initialState?.resolution || 'all');
  const [searchQuery, setSearchQuery] = useState(initialState?.q || '');
  const [hideNonSource, setHideNonSource] = useState(
    initialState?.hideNoise !== undefined ? initialState.hideNoise : true
  );
  const [neighborsOnly, setNeighborsOnly] = useState(Boolean(initialState?.neighborsOnly));
  const [neighborDepth, setNeighborDepth] = useState(initialState?.depth === 2 ? 2 : 1);
  const [selectedEdge, setSelectedEdge] = useState(null);

  const [layoutNodes, setLayoutNodes] = useState([]);
  const [layoutEdges, setLayoutEdges] = useState([]);
  const [layoutLoading, setLayoutLoading] = useState(false);
  const [rfInstance, setRfInstance] = useState(null);
  const [zoomTier, setZoomTier] = useState('full');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isExpandedFallback, setIsExpandedFallback] = useState(false);

  useEffect(() => {
    if (typeof onStateChange === 'function') {
      onStateChange({
        q: searchQuery,
        resolution: resolutionFilter,
        hideNoise: hideNonSource,
        neighborsOnly,
        depth: neighborDepth,
      });
    }
  }, [searchQuery, resolutionFilter, hideNonSource, neighborsOnly, neighborDepth, onStateChange]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    if (!hasPublishedAnalysis || !repoId) {
      setRawDeps([]);
      setTotalDeps(0);
      setPagesTruncated(false);
      return undefined;
    }

    const controller = new AbortController();
    async function fetchAllGraphDeps() {
      setLoading(true);
      setError('');
      try {
        const apiResolved =
          resolutionFilter === 'resolved'
            ? 'true'
            : resolutionFilter === 'unresolved'
            ? 'false'
            : undefined;

        const fetchDepsFn = demoMode ? getDemoDependencies : getDependencies;
        const firstPage = await fetchDepsFn(
          repoId,
          { resolved: apiResolved, page: 1, limit: DEPENDENCIES_PAGE_LIMIT },
          controller.signal
        );

        const collected = [...(firstPage.dependencies || [])];
        const totalPages = firstPage.totalPages || 1;
        setTotalDeps(firstPage.total || collected.length);

        const pagesToFetch = Math.min(totalPages, MAX_FETCH_PAGES);
        for (let p = 2; p <= pagesToFetch; p += 1) {
          const nextPage = await fetchDepsFn(
            repoId,
            { resolved: apiResolved, page: p, limit: DEPENDENCIES_PAGE_LIMIT },
            controller.signal
          );
          collected.push(...(nextPage.dependencies || []));
        }

        setRawDeps(collected);
        setPagesTruncated(totalPages > MAX_FETCH_PAGES);
      } catch (err) {
        if (err.name !== 'CanceledError') {
          setError(err.response?.data?.message || 'Failed to load dependency graph data');
        }
      } finally {
        setLoading(false);
      }
    }

    fetchAllGraphDeps();
    return () => controller.abort();
  }, [repoId, hasPublishedAnalysis, activeAnalysisVersionId, resolutionFilter, demoMode]);

  const builtGraph = useMemo(
    () => buildDependencyGraph(rawDeps, { resolutionFilter }),
    [rawDeps, resolutionFilter]
  );

  const noiseFilteredGraph = useMemo(
    () => filterNonSourceNodes(builtGraph.nodes, builtGraph.edges, hideNonSource),
    [builtGraph.nodes, builtGraph.edges, hideNonSource]
  );

  const queryFilteredGraph = useMemo(
    () => filterGraphByQuery(noiseFilteredGraph.nodes, noiseFilteredGraph.edges, searchQuery),
    [noiseFilteredGraph.nodes, noiseFilteredGraph.edges, searchQuery]
  );

  const filteredGraph = useMemo(() => {
    if (neighborsOnly && selectedPath) {
      return filterGraphByNeighborhood(
        queryFilteredGraph.nodes,
        queryFilteredGraph.edges,
        selectedPath,
        neighborDepth
      );
    }
    return queryFilteredGraph;
  }, [queryFilteredGraph, neighborsOnly, selectedPath, neighborDepth]);

  useEffect(() => {
    let cancelled = false;
    async function computeLayout() {
      if (!filteredGraph.nodes.length) {
        setLayoutNodes([]);
        setLayoutEdges([]);
        return;
      }
      setLayoutLoading(true);
      try {
        const result = await layoutDependencyGraph(filteredGraph.nodes, filteredGraph.edges);
        if (!cancelled) {
          setLayoutNodes(result.nodes);
          setLayoutEdges(result.edges);
        }
      } catch (err) {
        if (!cancelled) {
          setError(`Graph layout failed: ${err.message}`);
        }
      } finally {
        if (!cancelled) {
          setLayoutLoading(false);
        }
      }
    }
    computeLayout();
    return () => {
      cancelled = true;
    };
  }, [filteredGraph.nodes, filteredGraph.edges]);

  // Readable initial viewport: center on selected/entry/highest-degree node if graph is large
  useEffect(() => {
    if (!rfInstance || layoutNodes.length === 0) return undefined;
    const timer = setTimeout(() => {
      const targetNode =
        (selectedPath && layoutNodes.find((n) => n.data?.filePath === selectedPath)) ||
        findInitialFocusNode(layoutNodes);

      if (layoutNodes.length > 15 && targetNode?.position) {
        rfInstance.setCenter(targetNode.position.x + 110, targetNode.position.y + 32, {
          zoom: 0.85,
          duration: 250,
        });
        setZoomTier(getZoomTier(0.85));
      } else {
        rfInstance.fitView({
          padding: 0.18,
          minZoom: READABLE_MIN_ZOOM,
          maxZoom: 1.2,
          duration: 250,
        });
      }
    }, 40);
    return () => clearTimeout(timer);
  }, [rfInstance, layoutNodes, selectedPath]);

  const handleMoveEnd = useCallback((_, viewport) => {
    if (viewport && typeof viewport.zoom === 'number') {
      const nextTier = getZoomTier(viewport.zoom);
      setZoomTier((prev) => (prev === nextTier ? prev : nextTier));
    }
  }, []);

  const handleFitAll = useCallback(() => {
    if (rfInstance) {
      rfInstance.fitView({ padding: 0.14, duration: 250 });
    }
  }, [rfInstance]);

  const handleToggleFullscreen = useCallback(async () => {
    if (document.fullscreenElement) {
      try {
        await document.exitFullscreen();
        return;
      } catch (_) {
        // fallback below
      }
    }
    if (isExpandedFallback) {
      setIsExpandedFallback(false);
      return;
    }
    if (containerRef.current && typeof containerRef.current.requestFullscreen === 'function') {
      try {
        await containerRef.current.requestFullscreen();
        return;
      } catch (_) {
        // Fallback if Fullscreen API is blocked
      }
    }
    setIsExpandedFallback(true);
  }, [isExpandedFallback]);

  const handleOpenFullPage = useCallback(() => {
    const params = buildGraphSearchParams({
      node: selectedPath || '',
      q: searchQuery,
      resolution: resolutionFilter,
      hideNoise: hideNonSource,
      neighborsOnly,
      depth: neighborDepth,
    });
    const qs = params.toString();
    navigate(`${demoMode ? '/demo' : '/repositories'}/${repoId}/graph${qs ? `?${qs}` : ''}`);
  }, [navigate, repoId, demoMode, selectedPath, searchQuery, resolutionFilter, hideNonSource, neighborsOnly, neighborDepth]);

  const styledNodes = useMemo(
    () => {
      const selectedNodeId = layoutNodes.find((node) => node.data?.filePath === selectedPath)?.id;
      const neighborIds = new Set();
      if (selectedNodeId) {
        layoutEdges.forEach((edge) => {
          if (edge.source === selectedNodeId) neighborIds.add(edge.target);
          if (edge.target === selectedNodeId) neighborIds.add(edge.source);
        });
      }
      return layoutNodes.map((node) => ({
        ...node,
        data: {
          ...node.data,
          isSelected: Boolean(selectedPath && node.data?.filePath === selectedPath),
          isNeighbor: neighborIds.has(node.id),
          zoomTier,
        },
      }));
    },
    [layoutNodes, layoutEdges, selectedPath, zoomTier]
  );

  const styledEdges = useMemo(
    () =>
      layoutEdges.map((edge) => {
        const isResolved = Boolean(edge.data?.resolved);
        const isEdgeSelected = selectedEdge?.id === edge.id;
        const stroke = isEdgeSelected
          ? (theme === 'dark' ? '#ffffff' : '#111111')
          : (theme === 'dark' ? (isResolved ? '#b3b3b3' : '#666666') : '#666666');

        return {
          ...edge,
          animated: isEdgeSelected,
          style: {
            stroke,
            strokeWidth: isEdgeSelected ? 2.5 : 1.5,
            strokeDasharray: isResolved ? undefined : '5 4',
          },
          markerEnd: {
            type: MarkerType.ArrowClosed,
            color: stroke,
          },
        };
      }),
    [layoutEdges, selectedEdge, theme]
  );

  const handleNodeClick = useCallback(
    (_, node) => {
      setSelectedEdge(null);
      if (node?.data?.filePath) {
        onSelectFile(node.data.filePath);
      }
    },
    [onSelectFile]
  );

  const handleEdgeClick = useCallback((_, edge) => {
    setSelectedEdge(edge);
  }, []);

  const isTruncated = pagesTruncated || builtGraph.truncated;
  const activeFullscreen = isFullscreen || isExpandedFallback;

  return (
    <div
      ref={containerRef}
      className={`d-flex flex-column gap-2 ${isExpandedFallback ? 'ct-graph-expanded' : ''}`}
    >
      {/* Graph toolbar */}
      <div className="d-flex flex-wrap align-items-center justify-content-between gap-2">
        <div className="d-flex flex-wrap align-items-center gap-2">
          <input
            type="text"
            className="form-control form-control-sm ct-workspace-input"
            style={{ width: '190px' }}
            placeholder="Filter file or path..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label="Filter dependency graph by file or path"
          />
          <select
            className="form-select form-select-sm ct-workspace-input"
            style={{ width: 'auto' }}
            value={resolutionFilter}
            onChange={(e) => {
              setSelectedEdge(null);
              setResolutionFilter(e.target.value);
            }}
            aria-label="Filter dependency graph by resolution"
          >
            <option value="all">All dependencies</option>
            <option value="resolved">Resolved (internal)</option>
            <option value="unresolved">Unresolved (external)</option>
          </select>

          <div className="form-check form-switch mb-0 ms-1 small">
            <input
              className="form-check-input"
              type="checkbox"
              id={`hide-noise-${fullPage ? 'full' : 'panel'}`}
              checked={hideNonSource}
              onChange={(e) => setHideNonSource(e.target.checked)}
            />
            <label
              className="form-check-label ct-muted"
              htmlFor={`hide-noise-${fullPage ? 'full' : 'panel'}`}
            >
              Hide tests / examples / docs
            </label>
          </div>

          {(searchQuery || selectedEdge || neighborsOnly) && (
            <button
              type="button"
              className="btn btn-sm btn-outline-secondary"
              onClick={() => {
                setSearchQuery('');
                setSelectedEdge(null);
                setNeighborsOnly(false);
              }}
            >
              Full Graph
            </button>
          )}
          {selectedPath && (
            <>
              <button
                type="button"
                className="btn btn-sm btn-outline-info"
                onClick={() => setSearchQuery(selectedPath)}
                title="Focus graph on selected file and its neighbors"
              >
                Focus Selected
              </button>
              <button
                type="button"
                className={`btn btn-sm ${neighborsOnly ? 'btn-dark' : 'btn-outline-secondary'}`}
                onClick={() => setNeighborsOnly((v) => !v)}
                title="Show only 1 or 2 hop neighbors of selected node"
              >
                Show neighbors only
              </button>
              {neighborsOnly && (
                <select
                  className="form-select form-select-sm ct-workspace-input"
                  style={{ width: 'auto' }}
                  value={neighborDepth}
                  onChange={(e) => setNeighborDepth(Number(e.target.value) === 2 ? 2 : 1)}
                  aria-label="Neighborhood hop depth"
                >
                  <option value={1}>1 hop</option>
                  <option value={2}>2 hops</option>
                </select>
              )}
            </>
          )}
        </div>

        <div className="d-flex flex-wrap align-items-center gap-2 small ct-muted">
          <span>
            {styledNodes.length} nodes · {styledEdges.length} edges
          </span>
          <button
            type="button"
            className="btn btn-sm btn-outline-secondary"
            onClick={handleFitAll}
            disabled={!rfInstance || styledNodes.length === 0}
            title="Fit entire graph into view"
          >
            Fit all
          </button>
          <button
            type="button"
            className="btn btn-sm btn-outline-secondary"
            onClick={handleToggleFullscreen}
          >
            {activeFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
          </button>
          {!fullPage && (
            <button
              type="button"
              className="btn btn-sm btn-outline-info"
              onClick={handleOpenFullPage}
            >
              Open full page
            </button>
          )}
          {selectedPath && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => onOpenFileView(selectedPath)}
            >
              Open File View
            </button>
          )}
        </div>
      </div>

      {/* Legend & truncation notice */}
      <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 small ct-muted">
        <div className="d-flex align-items-center gap-3">
          <span>
            <span className="ct-legend-line ct-legend-resolved me-1" /> Resolved internal
          </span>
          <span>
            <span className="ct-legend-line ct-legend-unresolved me-1" /> Unresolved / external
          </span>
        </div>
        {isTruncated && (
          <span className="text-warning">
            Partial graph shown (capped for performance; {totalDeps} total import records).
          </span>
        )}
      </div>

      {/* Error / Loading / Empty / Graph Canvas */}
      {error && <div className="alert alert-danger py-2 px-3 small mb-0">{error}</div>}

      {(loading || layoutLoading) && !error && (
        <div className="ct-surface p-4 d-flex align-items-center justify-content-center gap-2 ct-muted small">
          <div className="spinner-border spinner-border-sm" role="status" />
          <span>{loading ? 'Loading dependencies...' : 'Computing graph layout...'}</span>
        </div>
      )}

      {!loading && !layoutLoading && !error && styledNodes.length === 0 && (
        <div className="ct-surface p-4 text-center ct-muted small">
          {searchQuery || neighborsOnly || hideNonSource
            ? 'No matching files found for the current graph filters.'
            : 'No dependency relationships found for the selected filter.'}
        </div>
      )}

      {!loading && !error && styledNodes.length > 0 && (
        <div className={`ct-graph-canvas ${fullPage ? 'ct-graph-canvas-full' : ''}`}>
          <ReactFlow
            colorMode={theme}
            nodes={styledNodes}
            edges={styledEdges}
            nodeTypes={NODE_TYPES}
            onNodeClick={handleNodeClick}
            onEdgeClick={handleEdgeClick}
            onMoveEnd={handleMoveEnd}
            onInit={setRfInstance}
            minZoom={0.1}
            maxZoom={2}
            proOptions={{ hideAttribution: true }}
          >
            <Background color={theme === 'dark' ? '#333333' : '#e5e5e5'} gap={18} />
            <Controls className="ct-graph-controls" />
            <MiniMap
              pannable
              zoomable
              nodeColor={(n) => (n.data?.isSelected ? (theme === 'dark' ? '#ffffff' : '#0a0a0a') : n.data?.isNeighbor ? (theme === 'dark' ? '#b3b3b3' : '#666666') : (theme === 'dark' ? '#424242' : '#b8b8b8'))}
              maskColor={theme === 'dark' ? 'rgba(0, 0, 0, 0.55)' : 'rgba(92, 92, 92, 0.12)'}
              style={{ backgroundColor: theme === 'dark' ? '#111111' : '#ffffff', border: `1px solid ${theme === 'dark' ? '#3a3a3a' : '#d4d4d4'}` }}
            />
          </ReactFlow>
        </div>
      )}

      {/* Selected edge details */}
      {selectedEdge && (
        <div className="ct-surface p-2 px-3 small">
          <div className="d-flex justify-content-between align-items-center mb-1">
            <div className="ct-mono">
              <span className="text-info">{selectedEdge.data?.sourceFilePath}</span>
              <span className="ct-muted mx-2">→</span>
              <span className={selectedEdge.data?.resolved ? 'text-info' : 'text-warning'}>
                {selectedEdge.data?.targetLabel}
              </span>
            </div>
            <button
              type="button"
              className="btn-close btn-sm"
              aria-label="Close edge details"
              onClick={() => setSelectedEdge(null)}
            />
          </div>
          <div className="ct-muted mb-1">
            Status: {selectedEdge.data?.resolved ? 'Resolved internal file' : 'Unresolved / external'} ·{' '}
            {selectedEdge.data?.imports?.length || 0} import(s)
          </div>
          <ul className="list-unstyled mb-0 ct-mono" style={{ fontSize: '0.75rem' }}>
            {(selectedEdge.data?.imports || []).slice(0, 10).map((imp, idx) => (
              <li key={idx}>
                {imp.kind} ({imp.moduleType}): {imp.importedName || imp.localName || imp.source}
                {imp.line ? ` · line ${imp.line}` : ''}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};

export default DependencyGraphView;
