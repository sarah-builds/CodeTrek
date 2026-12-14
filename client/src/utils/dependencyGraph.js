// client/src/utils/dependencyGraph.js
import ELK from 'elkjs/lib/elk.bundled.js';

export const MAX_GRAPH_NODES = 120;
export const MAX_GRAPH_EDGES = 250;
export const MAX_FETCH_PAGES = 3;
export const DEPENDENCIES_PAGE_LIMIT = 500;

const NODE_WIDTH = 220;
const NODE_HEIGHT = 64;

const elk = new ELK();

function splitFilePath(filePath) {
  const parts = String(filePath || '').split('/');
  const fileName = parts.pop() || filePath;
  const dirPath = parts.join('/');
  return { fileName, dirPath };
}

/**
 * Transform paginated /dependencies API records into React Flow nodes and edges.
 * Groups multiple import specifiers between the same source and target into a single
 * directed edge while preserving all import details for inspection.
 */
export function buildDependencyGraph(
  dependencies,
  { resolutionFilter = 'all', maxNodes = MAX_GRAPH_NODES, maxEdges = MAX_GRAPH_EDGES } = {}
) {
  const nodeMap = new Map();
  const edgeMap = new Map();
  let truncated = false;

  for (const dep of dependencies || []) {
    if (!dep?.filePath || !dep?.source) continue;

    const isResolved = Boolean(dep.resolvedPath);
    if (resolutionFilter === 'resolved' && !isResolved) continue;
    if (resolutionFilter === 'unresolved' && isResolved) continue;

    const sourceId = `file:${dep.filePath}`;
    const targetId = isResolved ? `file:${dep.resolvedPath}` : `ext:${dep.source}`;
    const edgeKey = `${sourceId}->${targetId}`;

    // Ensure source node exists (respecting node cap)
    if (!nodeMap.has(sourceId)) {
      if (nodeMap.size >= maxNodes) {
        truncated = true;
        continue;
      }
      const { fileName, dirPath } = splitFilePath(dep.filePath);
      nodeMap.set(sourceId, {
        id: sourceId,
        type: 'fileNode',
        position: { x: 0, y: 0 },
        data: {
          nodeType: 'file',
          filePath: dep.filePath,
          label: fileName,
          sublabel: dirPath || '(root)',
          inDegree: 0,
          outDegree: 0,
        },
      });
    }

    // Ensure target node exists (respecting node cap)
    if (!nodeMap.has(targetId)) {
      if (nodeMap.size >= maxNodes) {
        truncated = true;
        continue;
      }
      if (isResolved) {
        const { fileName, dirPath } = splitFilePath(dep.resolvedPath);
        nodeMap.set(targetId, {
          id: targetId,
          type: 'fileNode',
          position: { x: 0, y: 0 },
          data: {
            nodeType: 'file',
            filePath: dep.resolvedPath,
            label: fileName,
            sublabel: dirPath || '(root)',
            inDegree: 0,
            outDegree: 0,
          },
        });
      } else {
        nodeMap.set(targetId, {
          id: targetId,
          type: 'fileNode',
          position: { x: 0, y: 0 },
          data: {
            nodeType: 'external',
            filePath: null,
            label: dep.source,
            sublabel: 'unresolved / external',
            inDegree: 0,
            outDegree: 0,
          },
        });
      }
    }

    const importDetail = {
      source: dep.source,
      importedName: dep.importedName || null,
      localName: dep.localName || null,
      kind: dep.kind || 'unknown',
      moduleType: dep.moduleType || 'unknown',
      isRelative: Boolean(dep.isRelative),
      resolvedPath: dep.resolvedPath || null,
      line: dep.line ?? null,
    };

    if (!edgeMap.has(edgeKey)) {
      if (edgeMap.size >= maxEdges) {
        truncated = true;
        continue;
      }
      edgeMap.set(edgeKey, {
        id: edgeKey,
        source: sourceId,
        target: targetId,
        type: 'smoothstep',
        animated: false,
        data: {
          resolved: isResolved,
          sourceFilePath: dep.filePath,
          targetFilePath: dep.resolvedPath || null,
          targetLabel: dep.resolvedPath || dep.source,
          imports: [importDetail],
        },
      });
      nodeMap.get(sourceId).data.outDegree += 1;
      nodeMap.get(targetId).data.inDegree += 1;
    } else {
      edgeMap.get(edgeKey).data.imports.push(importDetail);
    }
  }

  return {
    nodes: Array.from(nodeMap.values()),
    edges: Array.from(edgeMap.values()),
    truncated,
  };
}

const NOISE_DIR_REGEX =
  /(^|\/)(test|tests|__tests__|spec|specs|example|examples|doc|docs|benchmark|benchmarks|fixtures?)\//i;
const NOISE_FILE_REGEX = /(\.(test|spec)\.[jt]sx?$|\.(md|txt|rst)$)/i;
const ENTRY_FILE_CANDIDATES = [
  'index.js',
  'src/index.js',
  'lib/index.js',
  'main.js',
  'src/main.js',
  'app.js',
  'src/app.js',
  'server/index.js',
  'lib/express.js',
];

export function isNoiseFilePath(filePath) {
  if (!filePath) return false;
  const normalized = String(filePath).replace(/\\/g, '/');
  return NOISE_DIR_REGEX.test(normalized) || NOISE_FILE_REGEX.test(normalized);
}

/**
 * Optionally hide test, example, and documentation files (and orphaned external targets).
 */
export function filterNonSourceNodes(nodes, edges, hideNonSource = true) {
  if (!hideNonSource) {
    return { nodes, edges };
  }

  const keptInternalIds = new Set();
  for (const node of nodes) {
    if (node.data?.nodeType === 'file' && !isNoiseFilePath(node.data?.filePath)) {
      keptInternalIds.add(node.id);
    }
  }

  const visibleEdges = [];
  const connectedIds = new Set(keptInternalIds);

  for (const edge of edges) {
    const sourceOk = keptInternalIds.has(edge.source);
    const targetOk = keptInternalIds.has(edge.target) || edge.target.startsWith('ext:');
    if (sourceOk && targetOk) {
      visibleEdges.push(edge);
      connectedIds.add(edge.source);
      connectedIds.add(edge.target);
    }
  }

  const visibleNodes = nodes.filter((n) => connectedIds.has(n.id));
  return { nodes: visibleNodes, edges: visibleEdges };
}

/**
 * Filter graph to nodes within `depth` (1 or 2) hops of `centerFilePath`.
 */
export function filterGraphByNeighborhood(nodes, edges, centerFilePath, depth = 1) {
  if (!centerFilePath) {
    return { nodes, edges, isNeighborhood: false };
  }
  const centerNode = nodes.find((n) => n.data?.filePath === centerFilePath);
  if (!centerNode) {
    return { nodes: [], edges: [], isNeighborhood: true };
  }

  const maxDepth = depth === 2 ? 2 : 1;
  const adjacency = new Map();
  for (const edge of edges) {
    if (!adjacency.has(edge.source)) adjacency.set(edge.source, []);
    if (!adjacency.has(edge.target)) adjacency.set(edge.target, []);
    adjacency.get(edge.source).push(edge.target);
    adjacency.get(edge.target).push(edge.source);
  }

  const visited = new Set([centerNode.id]);
  let frontier = [centerNode.id];
  for (let hop = 0; hop < maxDepth; hop += 1) {
    const nextFrontier = [];
    for (const id of frontier) {
      for (const neighbor of adjacency.get(id) || []) {
        if (!visited.has(neighbor)) {
          visited.add(neighbor);
          nextFrontier.push(neighbor);
        }
      }
    }
    frontier = nextFrontier;
    if (frontier.length === 0) break;
  }

  const visibleNodes = nodes.filter((n) => visited.has(n.id));
  const visibleEdges = edges.filter((e) => visited.has(e.source) && visited.has(e.target));
  return { nodes: visibleNodes, edges: visibleEdges, isNeighborhood: true };
}

/**
 * Pick an entry file or highest-degree internal node for readable initial centering.
 */
export function findInitialFocusNode(nodes) {
  const internalNodes = (nodes || []).filter((n) => n.data?.nodeType === 'file' && n.data?.filePath);
  if (internalNodes.length === 0) return null;

  for (const candidate of ENTRY_FILE_CANDIDATES) {
    const match = internalNodes.find(
      (n) => n.data.filePath.toLowerCase() === candidate
    );
    if (match) return match;
  }

  let best = internalNodes[0];
  let bestDegree = (best.data?.inDegree || 0) + (best.data?.outDegree || 0);
  for (const node of internalNodes) {
    const deg = (node.data?.inDegree || 0) + (node.data?.outDegree || 0);
    if (deg > bestDegree) {
      best = node;
      bestDegree = deg;
    }
  }
  return best;
}

export function getZoomTier(zoom) {
  if (zoom < 0.38) return 'dot';
  if (zoom < 0.65) return 'short';
  return 'full';
}

export function parseGraphSearchParams(searchString) {
  const params = new URLSearchParams(searchString || '');
  const hideNoiseParam = params.get('hideNoise');
  const depthParam = Number(params.get('depth'));
  return {
    node: params.get('node') || '',
    q: params.get('q') || '',
    resolution: ['all', 'resolved', 'unresolved'].includes(params.get('resolution'))
      ? params.get('resolution')
      : 'all',
    hideNoise: hideNoiseParam === null ? true : hideNoiseParam !== 'false',
    neighborsOnly: params.get('neighbors') === 'true',
    depth: depthParam === 2 ? 2 : 1,
  };
}

export function buildGraphSearchParams({
  node = '',
  q = '',
  resolution = 'all',
  hideNoise = true,
  neighborsOnly = false,
  depth = 1,
} = {}) {
  const params = new URLSearchParams();
  if (node) params.set('node', node);
  if (q) params.set('q', q);
  if (resolution && resolution !== 'all') params.set('resolution', resolution);
  if (!hideNoise) params.set('hideNoise', 'false');
  if (neighborsOnly) {
    params.set('neighbors', 'true');
    params.set('depth', String(depth === 2 ? 2 : 1));
  }
  return params;
}

/**
 * Filter graph to matching nodes and their immediate 1-hop neighbors.
 */
export function filterGraphByQuery(nodes, edges, query) {
  const trimmed = String(query || '').trim().toLowerCase();
  if (!trimmed) {
    return { nodes, edges, isFiltered: false };
  }

  const matchedIds = new Set();
  for (const node of nodes) {
    const label = (node.data?.label || '').toLowerCase();
    const filePath = (node.data?.filePath || '').toLowerCase();
    if (label.includes(trimmed) || filePath.includes(trimmed)) {
      matchedIds.add(node.id);
    }
  }

  const visibleIds = new Set(matchedIds);
  const visibleEdges = [];
  for (const edge of edges) {
    if (matchedIds.has(edge.source) || matchedIds.has(edge.target)) {
      visibleIds.add(edge.source);
      visibleIds.add(edge.target);
      visibleEdges.push(edge);
    }
  }

  const visibleNodes = nodes.filter((n) => visibleIds.has(n.id));
  return { nodes: visibleNodes, edges: visibleEdges, isFiltered: true };
}

/**
 * Compute automatic layered layout using ELK.js.
 */
export async function layoutDependencyGraph(nodes, edges) {
  if (!nodes.length) return { nodes: [], edges: [] };

  const elkGraph = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.spacing.nodeNode': '36',
      'elk.layered.spacing.nodeNodeBetweenLayers': '72',
      'elk.edgeRouting': 'ORTHOGONAL',
    },
    children: nodes.map((node) => ({
      id: node.id,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
    })),
    edges: edges.map((edge) => ({
      id: edge.id,
      sources: [edge.source],
      targets: [edge.target],
    })),
  };

  const laidOut = await elk.layout(elkGraph);
  const posById = new Map(
    (laidOut.children || []).map((child) => [child.id, { x: child.x || 0, y: child.y || 0 }])
  );

  const positionedNodes = nodes.map((node) => ({
    ...node,
    position: posById.get(node.id) || { x: 0, y: 0 },
  }));

  return { nodes: positionedNodes, edges };
}
