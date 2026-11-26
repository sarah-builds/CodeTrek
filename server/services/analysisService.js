// server/services/analysisService.js
/**
 * Pure analysis service for static code analysis.
 * Does not perform any I/O, DB access or network requests.
 */

const parser = require('@babel/parser');
const traverse = require('@babel/traverse').default;
const path = require('path').posix; // use POSIX semantics

// Extraction limits per Milestone 3 spec
const MAX_SYMBOLS = 500;
const MAX_CALLS = 1000;
const MAX_IMPORTS = 500;
const MAX_EXPORTS = 500;

/** Resolve a relative import/require path against the containing file.
 * Returns a normalized POSIX path if it resolves inside the repository and
 * exists in `knownPaths`; otherwise null.
 */
function resolveImport(importPath, filePath, knownPaths) {
  // Only handle relative imports (starting with '.')
  if (!importPath.startsWith('.')) return null;
  const baseDir = path.dirname(filePath);
  let resolved = path.normalize(path.join(baseDir, importPath));

  // Disallow paths that escape the repository root
  if (resolved.startsWith('..')) return null;

  // Direct match
  if (knownPaths.has(resolved)) return resolved;

  // Try adding supported extensions
  const EXTENSIONS = ['.js', '.jsx', '.ts', '.tsx'];
  const INDEX_FILES = ['index.js', 'index.jsx', 'index.ts', 'index.tsx'];
  if (!path.extname(resolved)) {
    for (const ext of EXTENSIONS) {
      const withExt = resolved + ext;
      if (knownPaths.has(withExt)) return withExt;
    }
    // Try index file inside a directory
    for (const idx of INDEX_FILES) {
      const idxPath = path.join(resolved, idx);
      if (knownPaths.has(idxPath)) return idxPath;
    }
  }
  return null;
}

/** Heuristic to detect a React component function.
 * Returns true if the function name starts with an uppercase letter and the
 * body contains a JSX element.
 */
function isReactComponent(node) {
  const name = node.id ? node.id.name : null;
  if (!name || !/^[A-Z]/.test(name)) return false;
  // Simple depth‑first search for JSXElement within the function body
  let containsJSX = false;
  function search(n) {
    if (!n || containsJSX) return;
    if (n.type === 'JSXElement') { containsJSX = true; return; }
    for (const key in n) {
      const child = n[key];
      if (Array.isArray(child)) child.forEach(search);
      else if (child && typeof child.type === 'string') search(child);
    }
  }
  search(node.body);
  return containsJSX;
}

/** Helper to turn a callee node into a dot‑separated string for simple calls. */
function calleeToString(callee) {
  if (!callee) return null;
  if (callee.type === 'Identifier') return callee.name;
  if (callee.type === 'MemberExpression' && !callee.computed) {
    const obj = calleeToString(callee.object);
    const prop = calleeToString(callee.property);
    return obj && prop ? `${obj}.${prop}` : null;
  }
  return null; // ignore computed or complex callee forms
}

/** Classify a CallExpression node for call‑type reporting. */
function classifyCall(node) {
  if (node.type !== 'CallExpression') return null;
  const callee = calleeToString(node.callee);
  if (!callee) return null;
  const isMethod = node.callee.type === 'MemberExpression' && !node.callee.computed;
  return { callee, callType: isMethod ? 'method' : 'direct' };
}

/** Main analysis entry point.
 * @param {string} source – source code of the file.
 * @param {string} filePath – repository POSIX path of the file (e.g. "src/index.js").
 * @param {Set<string>} knownPaths – set of repository POSIX file paths for import resolution.
 * @returns {object} analysis result.
 */
function analyseFile(source, filePath, knownPaths = new Set()) {
  const result = {
    symbols: [],
    imports: [],
    exports: [],
    calls: [],
    symbolsTruncated: false,
    importsTruncated: false,
    exportsTruncated: false,
    callsTruncated: false,
    parseError: null,
  };

  const ext = path.extname(filePath).toLowerCase();
  const plugins = [];
  if (ext === '.jsx' || ext === '.tsx') plugins.push('jsx');
  if (ext === '.ts' || ext === '.tsx') plugins.push('typescript');

  let ast;
  try {
    ast = parser.parse(source, { sourceType: 'unambiguous', plugins, ranges: true });
  } catch (err) {
    result.parseError = { message: err.message, loc: err.loc || null };
    return result;
  }

  const addSymbol = (node, name, kind) => {
    if (result.symbols.length >= MAX_SYMBOLS) { result.symbolsTruncated = true; return; }
    result.symbols.push({
      name,
      kind,
      startLine: node.loc.start.line,
      startColumn: node.loc.start.column,
      endLine: node.loc.end.line,
      endColumn: node.loc.end.column,
      startOffset: node.start,
      endOffset: node.end,
    });
  };

  const addImport = (imp) => {
    if (result.imports.length >= MAX_IMPORTS) { result.importsTruncated = true; return; }
    result.imports.push(imp);
  };

  const addExport = (exp) => {
    if (result.exports.length >= MAX_EXPORTS) { result.exportsTruncated = true; return; }
    result.exports.push(exp);
  };

  const addCall = (node, callee, callType) => {
    if (result.calls.length >= MAX_CALLS) { result.callsTruncated = true; return; }
    result.calls.push({
      callee,
      callType,
      startLine: node.loc.start.line,
      startColumn: node.loc.start.column,
      endLine: node.loc.end.line,
      endColumn: node.loc.end.column,
      startOffset: node.start,
      endOffset: node.end,
    });
  };

  traverse(ast, {
    // Symbols
    FunctionDeclaration(path) {
      const { node } = path;
      if (node.id && node.id.name) {
        const kind = isReactComponent(node) ? 'reactComponent' : 'function';
        addSymbol(node, node.id.name, kind);
      }
    },
    VariableDeclarator(path) {
      const { node } = path;
      if (node.id.type !== 'Identifier' || !node.init) return;
      const name = node.id.name;
      if (node.init.type === 'FunctionExpression') {
        const kind = isReactComponent(node.init) ? 'reactComponent' : 'function';
        addSymbol(node, name, kind);
      } else if (node.init.type === 'ArrowFunctionExpression') {
        const kind = isReactComponent(node.init) ? 'reactComponent' : 'arrowFunction';
        addSymbol(node, name, kind);
      } else if (node.init.type === 'ClassExpression') {
        addSymbol(node, name, 'class');
      }
    },
    ClassDeclaration(path) {
      const { node } = path;
      if (node.id && node.id.name) addSymbol(node, node.id.name, 'class');
    },
    ClassMethod(path) {
      const { node } = path;
      const key = node.key;
      if (key && (key.type === 'Identifier' || key.type === 'StringLiteral')) {
        const name = key.name || key.value;
        addSymbol(node, name, 'method');
      }
    },

    // ESM Imports
    ImportDeclaration(path) {
      const { node } = path;
      const sourceVal = node.source.value;
      const resolved = resolveImport(sourceVal, filePath, knownPaths);
      const isRelative = sourceVal.startsWith('.');
      if (node.specifiers.length === 0) {
        // side‑effect import
        addImport({
          kind: 'sideEffect',
          importedName: null,
          localName: null,
          source: sourceVal,
          isRelative,
          resolvedPath: resolved,
          moduleType: 'esm',
          startLine: node.loc.start.line,
          startColumn: node.loc.start.column,
          endLine: node.loc.end.line,
          endColumn: node.loc.end.column,
          startOffset: node.start,
          endOffset: node.end,
        });
      } else {
        node.specifiers.forEach(s => {
          let kind;
          let importedName = null;
          if (s.type === 'ImportDefaultSpecifier') {
            kind = 'default';
            importedName = 'default';
          } else if (s.type === 'ImportNamespaceSpecifier') {
            kind = 'namespace';
            importedName = '*';
          } else {
            kind = 'named';
            importedName = s.imported.name;
          }
          addImport({
            kind,
            importedName,
            localName: s.local.name,
            source: sourceVal,
            isRelative,
            resolvedPath: resolved,
            moduleType: 'esm',
            startLine: node.loc.start.line,
            startColumn: node.loc.start.column,
            endLine: node.loc.end.line,
            endColumn: node.loc.end.column,
            startOffset: node.start,
            endOffset: node.end,
          });
        });
      }
    },

    // CommonJS require imports
    CallExpression(path) {
      const { node } = path;
      if (node.callee.type === 'Identifier' && node.callee.name === 'require' && node.arguments.length === 1 && node.arguments[0].type === 'StringLiteral') {
        const importPath = node.arguments[0].value;
        const resolved = resolveImport(importPath, filePath, knownPaths);
        const isRelative = importPath.startsWith('.');
        addImport({
          kind: 'require',
          importedName: null,
          localName: null,
          source: importPath,
          isRelative,
          resolvedPath: resolved,
          moduleType: 'commonjs',
          startLine: node.loc.start.line,
          startColumn: node.loc.start.column,
          endLine: node.loc.end.line,
          endColumn: node.loc.end.column,
          startOffset: node.start,
          endOffset: node.end,
        });
        return;
      }
      // regular call handling
      const classified = classifyCall(node);
      if (classified) addCall(node, classified.callee, classified.callType);
    },

    // New expressions
    NewExpression(path) {
      const { node } = path;
      const callee = calleeToString(node.callee);
      if (!callee) return;
      addCall(node, callee, 'new');
    },

    // ESM Exports
    ExportNamedDeclaration(path) {
      const { node } = path;
      const sourceVal = node.source ? node.source.value : null;
      const resolved = sourceVal ? resolveImport(sourceVal, filePath, knownPaths) : null;
      const isRelative = sourceVal ? sourceVal.startsWith('.') : false;
      if (node.declaration) {
        const decl = node.declaration;
        let name = null;
        if (decl.id && decl.id.name) name = decl.id.name;
        else if (decl.declarations && decl.declarations[0] && decl.declarations[0].id && decl.declarations[0].id.name) name = decl.declarations[0].id.name;
        if (name) {
          addExport({
            kind: 'named',
            exportedName: name,
            localName: name,
            source: null,
            isRelative: false,
            resolvedPath: null,
            moduleType: 'esm',
            startLine: node.loc.start.line,
            startColumn: node.loc.start.column,
            endLine: node.loc.end.line,
            endColumn: node.loc.end.column,
            startOffset: node.start,
            endOffset: node.end,
          });
        }
      } else {
        node.specifiers.forEach(spec => {
          addExport({
            kind: 'named',
            exportedName: spec.exported.name,
            localName: spec.local.name,
            source: sourceVal,
            isRelative,
            resolvedPath: resolved,
            moduleType: 'esm',
            startLine: spec.loc.start.line,
            startColumn: spec.loc.start.column,
            endLine: spec.loc.end.line,
            endColumn: spec.loc.end.column,
            startOffset: spec.start,
            endOffset: spec.end,
          });
        });
      }
    },
    ExportDefaultDeclaration(path) {
      const { node } = path;
      addExport({
        kind: 'default',
        exportedName: 'default',
        localName: null,
        source: null,
        isRelative: false,
        resolvedPath: null,
        moduleType: 'esm',
        startLine: node.loc.start.line,
        startColumn: node.loc.start.column,
        endLine: node.loc.end.line,
        endColumn: node.loc.end.column,
        startOffset: node.start,
        endOffset: node.end,
      });
    },
    ExportAllDeclaration(path) {
      const { node } = path;
      const sourceVal = node.source.value;
      const resolved = resolveImport(sourceVal, filePath, knownPaths);
      const isRelative = sourceVal.startsWith('.');
      addExport({
        kind: 'reExport',
        exportedName: null,
        localName: null,
        source: sourceVal,
        isRelative,
        resolvedPath: resolved,
        moduleType: 'esm',
        startLine: node.loc.start.line,
        startColumn: node.loc.start.column,
        endLine: node.loc.end.line,
        endColumn: node.loc.end.column,
        startOffset: node.start,
        endOffset: node.end,
      });
    },

    // CommonJS Exports
    AssignmentExpression(path) {
      const { node } = path;
      // module.exports = ...
      if (node.left.type === 'MemberExpression' && !node.left.computed && node.left.object.type === 'Identifier' && node.left.object.name === 'module' && node.left.property.type === 'Identifier' && node.left.property.name === 'exports') {
        addExport({
          kind: 'moduleExports',
          exportedName: 'module.exports',
          localName: null,
          source: null,
          isRelative: false,
          resolvedPath: null,
          moduleType: 'commonjs',
          startLine: node.loc.start.line,
          startColumn: node.loc.start.column,
          endLine: node.loc.end.line,
          endColumn: node.loc.end.column,
          startOffset: node.start,
          endOffset: node.end,
        });
      }
      // exports.prop = ...
      if (node.left.type === 'MemberExpression' && !node.left.computed && node.left.object.type === 'Identifier' && node.left.object.name === 'exports' && node.left.property.type === 'Identifier') {
        addExport({
          kind: 'exportsProperty',
          exportedName: node.left.property.name,
          localName: null,
          source: null,
          isRelative: false,
          resolvedPath: null,
          moduleType: 'commonjs',
          startLine: node.loc.start.line,
          startColumn: node.loc.start.column,
          endLine: node.loc.end.line,
          endColumn: node.loc.end.column,
          startOffset: node.start,
          endOffset: node.end,
        });
      }
    },
  });

  return result;
}

module.exports = { analyseFile };
