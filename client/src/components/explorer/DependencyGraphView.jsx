// client/src/components/explorer/DependencyGraphView.jsx
import React, { useCallback, useEffect, useMemo, useState } from 'react';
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
import {
  buildDependencyGraph,
  filterGraphByQuery,
  layoutDependencyGraph,
  MAX_FETCH_PAGES,
  DEPENDENCIES_PAGE_LIMIT,
} from '../../utils/dependencyGraph';

function FileGraphNode({ data }) {
  const isExternal = data.nodeType === 'external';
  const isSelected = Boolean(data.isSelected);

  return (
    <div
      className={`ct-graph-node ${isExternal ? 'ct-graph-node-external' : 'ct-graph-node-file'} ${
        isSelected ? 'ct-graph-node-selected' : ''
      }`}
      title={data.filePath || data.label}
    >
      <Handle type="target" position={Position.Left} className="ct-graph-handle" />
      <div className="d-flex align-items-center justify-content-between gap-1 mb-1">
        <span className="ct-mono fw-semibold text-truncate" style={{ fontSize: '0.78rem' }}>
          {data.label}
        </span>
        <span
          className={`badge ${isExternal ? 'bg-warning text-dark' : 'bg-primary bg-opacity-25 text-info'}`}
          style={{ fontSize: '0.62rem' }}
        >
          {isExternal ? 'ext' : 'file'}
        </span>
      </div>
      <div className="ct-muted ct-mono text-truncate" style={{ fontSize: '0.68rem' }}>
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
}) => {
  const [rawDeps, setRawDeps] = useState([]);
  const [totalDeps, setTotalDeps] = useState(0);
  const [pagesTruncated, setPagesTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [resolutionFilter, setResolutionFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedEdge, setSelectedEdge] = useState(null);

  const [layoutNodes, setLayoutNodes] = useState([]);
  const [layoutEdges, setLayoutEdges] = useState([]);
  const [layoutLoading, setLayoutLoading] = useState(false);
  const [rfInstance, setRfInstance] = useState(null);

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

        const firstPage = await getDependencies(
          repoId,
          { resolved: apiResolved, page: 1, limit: DEPENDENCIES_PAGE_LIMIT },
          controller.signal
        );

        const collected = [...(firstPage.dependencies || [])];
        const totalPages = firstPage.totalPages || 1;
        setTotalDeps(firstPage.total || collected.length);

        const pagesToFetch = Math.min(totalPages, MAX_FETCH_PAGES);
        for (let p = 2; p <= pagesToFetch; p += 1) {
          const nextPage = await getDependencies(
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
  }, [repoId, hasPublishedAnalysis, activeAnalysisVersionId, resolutionFilter]);

  const builtGraph = useMemo(
    () => buildDependencyGraph(rawDeps, { resolutionFilter }),
    [rawDeps, resolutionFilter]
  );

  const filteredGraph = useMemo(
    () => filterGraphByQuery(builtGraph.nodes, builtGraph.edges, searchQuery),
    [builtGraph.nodes, builtGraph.edges, searchQuery]
  );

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

  useEffect(() => {
    if (rfInstance && layoutNodes.length > 0) {
      const timer = setTimeout(() => {
        rfInstance.fitView({ padding: 0.18, duration: 250 });
      }, 40);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [rfInstance, layoutNodes]);

  const styledNodes = useMemo(
    () =>
      layoutNodes.map((node) => ({
        ...node,
        data: {
          ...node.data,
          isSelected: Boolean(selectedPath && node.data?.filePath === selectedPath),
        },
      })),
    [layoutNodes, selectedPath]
  );

  const styledEdges = useMemo(
    () =>
      layoutEdges.map((edge) => {
        const isResolved = Boolean(edge.data?.resolved);
        const isEdgeSelected = selectedEdge?.id === edge.id;
        const stroke = isEdgeSelected
          ? '#f0f6fc'
          : isResolved
          ? '#58a6ff'
          : '#d29922';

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
    [layoutEdges, selectedEdge]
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

  return (
    <div className="d-flex flex-column gap-2">
      {/* Graph toolbar */}
      <div className="d-flex flex-wrap align-items-center justify-content-between gap-2">
        <div className="d-flex flex-wrap align-items-center gap-2">
          <input
            type="text"
            className="form-control form-control-sm ct-dark-input"
            style={{ width: '210px' }}
            placeholder="Filter file or path..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label="Filter dependency graph by file or path"
          />
          <select
            className="form-select form-select-sm ct-dark-input"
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
          {(searchQuery || selectedEdge) && (
            <button
              type="button"
              className="btn btn-sm btn-outline-secondary"
              onClick={() => {
                setSearchQuery('');
                setSelectedEdge(null);
              }}
            >
              Full Graph
            </button>
          )}
          {selectedPath && (
            <button
              type="button"
              className="btn btn-sm btn-outline-info"
              onClick={() => setSearchQuery(selectedPath)}
              title="Focus graph on selected file and its neighbors"
            >
              Focus Selected
            </button>
          )}
        </div>

        <div className="d-flex align-items-center gap-2 small ct-muted">
          <span>
            {styledNodes.length} nodes · {styledEdges.length} edges
          </span>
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
          {searchQuery
            ? 'No matching files found in the dependency graph.'
            : 'No dependency relationships found for the selected filter.'}
        </div>
      )}

      {!loading && !error && styledNodes.length > 0 && (
        <div className="ct-graph-canvas">
          <ReactFlow
            nodes={styledNodes}
            edges={styledEdges}
            nodeTypes={NODE_TYPES}
            onNodeClick={handleNodeClick}
            onEdgeClick={handleEdgeClick}
            onInit={setRfInstance}
            fitView
            minZoom={0.15}
            maxZoom={2}
            proOptions={{ hideAttribution: true }}
          >
            <Background color="#30363d" gap={18} />
            <Controls className="ct-graph-controls" />
            <MiniMap
              nodeColor={(n) => (n.data?.nodeType === 'external' ? '#d29922' : '#58a6ff')}
              maskColor="rgba(13, 17, 23, 0.75)"
              style={{ backgroundColor: '#161b22', border: '1px solid #30363d' }}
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
              className="btn-close btn-close-white btn-sm"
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
