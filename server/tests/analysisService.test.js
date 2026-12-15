// server/tests/analysisService.test.js
/**
 * Tests for the pure analysis service (Phase 1).
 * Updated to verify the exact data contract without test‑harness mapping.
 */

const path = require('path');
const { analyseFile } = require('../services/analysisService');

/** Helper to create a POSIX style set of known repository paths */
function makeKnownPaths(...paths) {
  const set = new Set();
  paths.forEach(p => {
    // Ensure POSIX separators regardless of OS
    const posix = p.replace(/\\\\/g, '/');
    set.add(posix);
  });
  return set;
}

describe('analyseFile', () => {
  test('extracts function declarations and arrow functions', () => {
    const src = `function foo(a) { return a; }\n    const bar = (x) => x * 2;`;
    const result = analyseFile(src, 'src/file.js', makeKnownPaths('src/file.js'));
    expect(result.parseError).toBeNull();
    const fnNames = result.symbols.map(s => s.name);
    expect(fnNames).toEqual(expect.arrayContaining(['foo', 'bar']));
    const fnKinds = result.symbols.map(s => s.kind);
    expect(fnKinds).toEqual(expect.arrayContaining(['function', 'arrowFunction']));
  });

  test('extracts class declarations', () => {
    const src = `class MyClass { method() { return 1; } static staticMethod() {} }`;
    const result = analyseFile(src, 'src/cls.ts', makeKnownPaths('src/cls.ts'));
    expect(result.parseError).toBeNull();
    const classSym = result.symbols.find(s => s.kind === 'class');
    expect(classSym).toBeDefined();
    expect(classSym.name).toBe('MyClass');
  });

  test('detects React component via heuristic', () => {
    const src = `function MyComponent() { return <div>Hello</div>; }\n    const NotAComponent = () => 42;`;
    const result = analyseFile(src, 'src/Comp.jsx', makeKnownPaths('src/Comp.jsx'));
    const reactSyms = result.symbols.filter(s => s.kind === 'reactComponent');
    expect(reactSyms).toHaveLength(1);
    expect(reactSyms[0].name).toBe('MyComponent');
  });

  test('parses JSX inside .js files', () => {
  const src = `
    import React from 'react';

    function LoginPage() {
      return (
        <div className="login">
          <h1>Welcome</h1>
          <button>Login</button>
        </div>
      );
    }

    export default LoginPage;
  `;

  const result = analyseFile(
    src,
    'src/component/Login.js',
    makeKnownPaths('src/component/Login.js')
  );

  expect(result.parseError).toBeNull();

  const component = result.symbols.find(
    s => s.name === 'LoginPage' && s.kind === 'reactComponent'
  );

  expect(component).toBeDefined();
  expect(result.imports.some(i => i.source === 'react')).toBe(true);
});

  test('handles ESM imports and resolves relative paths', () => {
    const src = `import foo from './utils/foo.js';\n    import { bar as baz } from '../lib/bar';`;
    const known = makeKnownPaths('src/utils/foo.js', 'lib/bar.js');
    const result = analyseFile(src, 'src/main.js', known);
    expect(result.imports).toHaveLength(2);
    const relImport = result.imports.find(i => i.source === './utils/foo.js');
    expect(relImport.resolvedPath).toBe('src/utils/foo.js');
    const parentImport = result.imports.find(i => i.source === '../lib/bar');
    expect(parentImport.resolvedPath).toBe('lib/bar.js');
  });

  test('handles CommonJS require and exports', () => {
    const src = `const mod = require('./mod');\n    module.exports = { mod };\n    exports.helper = function() {};`;
    const known = makeKnownPaths('src/mod.js');
    const result = analyseFile(src, 'src/file.js', known);
    expect(result.imports.some(i => i.kind === 'require')).toBeTruthy();
    const commonExports = result.exports.filter(e => e.kind === 'moduleExports' || e.kind === 'exportsProperty');
    expect(commonExports.map(e => e.exportedName)).toEqual(expect.arrayContaining(['module.exports', 'helper']));
  });

  test('captures call and new expressions', () => {
    const src = `foo(); obj.bar(); new MyClass(1,2);`;
    const result = analyseFile(src, 'src/usage.js', makeKnownPaths('src/usage.js'));
    const callNames = result.calls.map(c => c.callee);
    expect(callNames).toEqual(expect.arrayContaining(['foo', 'obj.bar', 'MyClass']));
    const callTypes = result.calls.map(c => c.callType);
    expect(callTypes).toEqual(expect.arrayContaining(['direct', 'method', 'new']));
  });

  test('enforces extraction limits', () => {
    const manyFuncs = Array.from({ length: 600 }, (_, i) => `function f${i}() {}`).join('\n');
    const result = analyseFile(manyFuncs, 'src/many.js', makeKnownPaths('src/many.js'));
    expect(result.symbols.length).toBeLessThanOrEqual(500);
    expect(result.symbolsTruncated).toBe(true);
  });

  test('handles malformed syntax gracefully', () => {
    const src = `function broken( { return;`;
    const result = analyseFile(src, 'src/bad.js', makeKnownPaths('src/bad.js'));
    expect(result.parseError).not.toBeNull();
    expect(typeof result.parseError).toBe('string');
    expect(result.symbols).toHaveLength(0);
  });

  test('ignores non‑relative imports for resolution', () => {
    const src = `import react from 'react';`;
    const result = analyseFile(src, 'src/app.jsx', makeKnownPaths());
    const imp = result.imports[0];
    expect(imp.source).toBe('react');
    expect(imp.resolvedPath).toBeNull();
  });

  test('empty and comment‑only files produce no symbols', () => {
    const src = `// just a comment\n/* multi line */`;
    const result = analyseFile(src, 'src/empty.js', makeKnownPaths('src/empty.js'));
    expect(result.symbols).toHaveLength(0);
    expect(result.imports).toHaveLength(0);
    expect(result.exports).toHaveLength(0);
    expect(result.calls).toHaveLength(0);
    expect(result.parseError).toBeNull();
  });
});
