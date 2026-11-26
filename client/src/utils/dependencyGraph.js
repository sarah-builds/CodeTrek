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
