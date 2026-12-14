// client/tests/dependencyGraph.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDependencyGraph,
  filterNonSourceNodes,
  filterGraphByNeighborhood,
  findInitialFocusNode,
  getZoomTier,
  parseGraphSearchParams,
  buildGraphSearchParams,
  isNoiseFilePath,
} from '../src/utils/dependencyGraph.js';

test('isNoiseFilePath matches test, example, and doc paths', () => {
  assert.equal(isNoiseFilePath('test/app.js'), true);
  assert.equal(isNoiseFilePath('tests/unit/auth.test.js'), true);
  assert.equal(isNoiseFilePath('examples/hello-world/index.js'), true);
  assert.equal(isNoiseFilePath('docs/guide.md'), true);
  assert.equal(isNoiseFilePath('lib/express.js'), false);
  assert.equal(isNoiseFilePath('index.js'), false);
});

test('filterNonSourceNodes hides test/example/doc nodes and reports before/after counts', () => {
  const deps = [
    { filePath: 'index.js', source: './lib/express', resolvedPath: 'lib/express.js' },
    { filePath: 'lib/express.js', source: './router', resolvedPath: 'lib/router/index.js' },
    { filePath: 'test/acceptance/auth.js', source: '../../index', resolvedPath: 'index.js' },
    { filePath: 'examples/params/index.js', source: 'express', resolvedPath: null },
    { filePath: 'docs/readme.md', source: 'something', resolvedPath: null },
  ];

  const built = buildDependencyGraph(deps);
  assert.equal(built.nodes.length, 8);

  const filtered = filterNonSourceNodes(built.nodes, built.edges, true);
  // Kept: index.js, lib/express.js, lib/router/index.js (3 nodes, 2 edges)
  assert.equal(filtered.nodes.length, 3);
  assert.equal(filtered.edges.length, 2);

  const unfiltered = filterNonSourceNodes(built.nodes, built.edges, false);
  assert.equal(unfiltered.nodes.length, 8);
});

test('filterGraphByNeighborhood supports 1-hop and 2-hop depth', () => {
  const deps = [
    { filePath: 'a.js', source: './b', resolvedPath: 'b.js' },
    { filePath: 'b.js', source: './c', resolvedPath: 'c.js' },
    { filePath: 'c.js', source: './d', resolvedPath: 'd.js' },
  ];
  const built = buildDependencyGraph(deps);

  const hop1 = filterGraphByNeighborhood(built.nodes, built.edges, 'a.js', 1);
  assert.deepEqual(
    hop1.nodes.map((n) => n.data.filePath).sort(),
    ['a.js', 'b.js']
  );

  const hop2 = filterGraphByNeighborhood(built.nodes, built.edges, 'a.js', 2);
  assert.deepEqual(
    hop2.nodes.map((n) => n.data.filePath).sort(),
    ['a.js', 'b.js', 'c.js']
  );
});

test('findInitialFocusNode prefers entry file or highest-degree node', () => {
  const deps = [
    { filePath: 'lib/a.js', source: './b', resolvedPath: 'lib/b.js' },
    { filePath: 'lib/c.js', source: './b', resolvedPath: 'lib/b.js' },
    { filePath: 'index.js', source: './lib/a', resolvedPath: 'lib/a.js' },
  ];
  const built = buildDependencyGraph(deps);
  const focus = findInitialFocusNode(built.nodes);
  assert.equal(focus.data.filePath, 'index.js');
});

test('getZoomTier maps zoom thresholds cleanly', () => {
  assert.equal(getZoomTier(0.25), 'dot');
  assert.equal(getZoomTier(0.5), 'short');
  assert.equal(getZoomTier(0.85), 'full');
});

test('URL search params round-trip graph state', () => {
  const qs = buildGraphSearchParams({
    node: 'lib/express.js',
    q: 'router',
    resolution: 'resolved',
    hideNoise: false,
    neighborsOnly: true,
    depth: 2,
  }).toString();

  const parsed = parseGraphSearchParams(qs);
  assert.deepEqual(parsed, {
    node: 'lib/express.js',
    q: 'router',
    resolution: 'resolved',
    hideNoise: false,
    neighborsOnly: true,
    depth: 2,
  });
});
