// server/services/callResolverService.js
/**
 * Bounded Cross-File Call Resolver – Milestone 4.
 *
 * Resolves syntactic AST call sites using only stored AnalysisResult
 * symbols, imports, exports, and resolved dependency paths for a single
 * published (activeAnalysisVersionId) repository version.
 *
 * Conservative by design:
 * - Never guesses when multiple symbols or imports match.
 * - Leaves dynamic, member-expression (non-namespace), external, or ambiguous calls unresolved.
 * - Never queries across repositories or analysis versions.
 */

'use strict';

const AnalysisResult = require('../models/AnalysisResult');

function unresolvedResult(reason) {
  return {
    resolved: false,
    resolutionStatus: 'unresolved',
    resolutionType: null,
    resolutionReason: reason,
    targetFilePath: null,
    targetSymbolName: null,
    targetKind: null,
    targetStartLine: null,
    targetEndLine: null,
    targetStartColumn: null,
  };
}

function resolvedResult(resolutionType, targetFilePath, symbol) {
  return {
    resolved: true,
    resolutionStatus: 'resolved',
    resolutionType,
    resolutionReason: null,
    targetFilePath,
    targetSymbolName: symbol.name,
    targetKind: symbol.kind || null,
    targetStartLine: symbol.startLine ?? null,
    targetEndLine: symbol.endLine ?? symbol.startLine ?? null,
    targetStartColumn: symbol.startColumn ?? null,
  };
}

function findUnambiguousSymbol(symbols, name, preferredStartLine = null) {
  const nonMethodMatches = (symbols || []).filter(
    (s) => s.name === name && s.kind !== 'method'
  );
  if (nonMethodMatches.length === 1) return { symbol: nonMethodMatches[0], ambiguous: false };
  if (nonMethodMatches.length > 1) return { symbol: null, ambiguous: true };

  if (preferredStartLine !== null) {
    const lineMatches = (symbols || []).filter(
      (s) => s.startLine === preferredStartLine && s.kind !== 'method'
    );
    if (lineMatches.length === 1) return { symbol: lineMatches[0], ambiguous: false };
  }

  return { symbol: null, ambiguous: false };
}

function resolveAgainstTargetFile(targetDoc, imp, fallbackName) {
  if (!targetDoc) {
    return unresolvedResult('target_file_not_analysed');
  }

  const exportsList = targetDoc.exports || [];
  const symbolsList = targetDoc.symbols || [];

  if (imp.kind === 'default') {
    const defaultExp = exportsList.find((e) => e.kind === 'default');
    if (!defaultExp) {
      return unresolvedResult('target_default_export_not_found');
    }

    if (defaultExp.localName) {
      const { symbol, ambiguous } = findUnambiguousSymbol(symbolsList, defaultExp.localName);
      if (ambiguous) return unresolvedResult('ambiguous_target_symbol');
      if (symbol) return resolvedResult('default_import', targetDoc.filePath, symbol);
    }

    // Match symbol starting on the same line as `export default function Foo()`
    const expLine = defaultExp.startLine ?? defaultExp.line;
    if (expLine !== undefined && expLine !== null) {
      const lineMatches = symbolsList.filter(
        (s) => s.startLine === expLine && s.kind !== 'method'
      );
      if (lineMatches.length === 1) {
        return resolvedResult('default_import', targetDoc.filePath, lineMatches[0]);
      }
    }

    // Fallback: if target file has exactly one non-method symbol
    const nonMethod = symbolsList.filter((s) => s.kind !== 'method');
    if (nonMethod.length === 1) {
      return resolvedResult('default_import', targetDoc.filePath, nonMethod[0]);
    }

    return unresolvedResult(
      nonMethod.length > 1 ? 'ambiguous_target_symbol' : 'target_symbol_not_found'
    );
  }

  if (imp.kind === 'named') {
    const targetExportName = imp.importedName;
    const namedExp = exportsList.find(
      (e) => e.kind === 'named' && e.exportedName === targetExportName
    );
    if (!namedExp) {
      return unresolvedResult('target_named_export_not_found');
    }
    if (namedExp.resolvedPath) {
      // Re-export from another file is not followed without explicit hop
      return unresolvedResult('reexported_symbol_not_followed');
    }

    const lookupName = namedExp.localName || targetExportName;
    const { symbol, ambiguous } = findUnambiguousSymbol(symbolsList, lookupName);
    if (ambiguous) return unresolvedResult('ambiguous_target_symbol');
    if (!symbol) return unresolvedResult('target_symbol_not_found');

    const resType =
      imp.importedName && imp.localName && imp.importedName !== imp.localName
        ? 'aliased_import'
        : 'named_import';
    return resolvedResult(resType, targetDoc.filePath, symbol);
  }

  if (imp.kind === 'namespace') {
    const namedExp = exportsList.find(
      (e) => (e.kind === 'named' || e.kind === 'exportsProperty') && e.exportedName === fallbackName
    );
    if (!namedExp) {
      return unresolvedResult('target_named_export_not_found');
    }
    const lookupName = namedExp.localName || fallbackName;
    const { symbol, ambiguous } = findUnambiguousSymbol(symbolsList, lookupName);
    if (ambiguous) return unresolvedResult('ambiguous_target_symbol');
    if (!symbol) return unresolvedResult('target_symbol_not_found');
    return resolvedResult('namespace_import', targetDoc.filePath, symbol);
  }

  if (imp.kind === 'require') {
    const propExp = exportsList.find(
      (e) => (e.kind === 'exportsProperty' || e.kind === 'named') && e.exportedName === fallbackName
    );
    if (propExp) {
      const lookupName = propExp.localName || fallbackName;
      const { symbol, ambiguous } = findUnambiguousSymbol(symbolsList, lookupName);
      if (ambiguous) return unresolvedResult('ambiguous_target_symbol');
      if (symbol) return resolvedResult('commonjs_export', targetDoc.filePath, symbol);
    }

    const modExp = exportsList.find((e) => e.kind === 'moduleExports');
    if (modExp) {
      if (modExp.localName) {
        const { symbol, ambiguous } = findUnambiguousSymbol(symbolsList, modExp.localName);
        if (ambiguous) return unresolvedResult('ambiguous_target_symbol');
        if (symbol) return resolvedResult('commonjs_require', targetDoc.filePath, symbol);
      }
      const { symbol, ambiguous } = findUnambiguousSymbol(symbolsList, fallbackName);
      if (ambiguous) return unresolvedResult('ambiguous_target_symbol');
      if (symbol) return resolvedResult('commonjs_require', targetDoc.filePath, symbol);
    }

    return unresolvedResult('target_commonjs_export_not_found');
  }

  return unresolvedResult('unsupported_import_kind');
}

function resolveSingleCall(call, callerDoc, targetDocsByPath) {
  if (!callerDoc) {
    return { ...call, ...unresolvedResult('caller_analysis_not_found') };
  }

  const callee = call.callee || '';
  const callerImports = callerDoc.imports || [];
  const callerSymbols = callerDoc.symbols || [];

  // Member / method call (e.g., ns.fn() or obj.method())
  if (callee.includes('.')) {
    const parts = callee.split('.');
    if (parts.length !== 2) {
      return { ...call, ...unresolvedResult('unsupported_member_call') };
    }

    const [objName, propName] = parts;
    const matchingImports = callerImports.filter(
      (imp) =>
        (imp.kind === 'namespace' || imp.kind === 'require') && imp.localName === objName
    );

    if (matchingImports.length > 1) {
      return { ...call, ...unresolvedResult('ambiguous_import') };
    }
    if (matchingImports.length === 1) {
      const imp = matchingImports[0];
      if (!imp.resolvedPath) {
        return {
          ...call,
          ...unresolvedResult(imp.isRelative ? 'unresolved_import_path' : 'external_dependency'),
        };
      }
      const targetDoc = targetDocsByPath.get(imp.resolvedPath);
      return { ...call, ...resolveAgainstTargetFile(targetDoc, imp, propName) };
    }

    return { ...call, ...unresolvedResult('unsupported_member_call') };
  }

  // Direct or `new` call: 1) Check matching localName in imports
  const matchingImports = callerImports.filter((imp) => imp.localName === callee);
  if (matchingImports.length > 1) {
    return { ...call, ...unresolvedResult('ambiguous_import') };
  }
  if (matchingImports.length === 1) {
    const imp = matchingImports[0];
    if (!imp.resolvedPath) {
      return {
        ...call,
        ...unresolvedResult(imp.isRelative ? 'unresolved_import_path' : 'external_dependency'),
      };
    }
    const targetDoc = targetDocsByPath.get(imp.resolvedPath);
    return { ...call, ...resolveAgainstTargetFile(targetDoc, imp, callee) };
  }

  // 2) Check locally declared symbols in caller file
  const { symbol: localSym, ambiguous: localAmbiguous } = findUnambiguousSymbol(
    callerSymbols,
    callee
  );
  if (localAmbiguous) {
    return { ...call, ...unresolvedResult('ambiguous_local_symbol') };
  }
  if (localSym) {
    return { ...call, ...resolvedResult('local_symbol', callerDoc.filePath, localSym) };
  }

  // 3) Check CommonJS `require` imports (when parser stored localName: null)
  const requireImports = callerImports.filter(
    (imp) => imp.kind === 'require' && !imp.localName && imp.resolvedPath
  );
  if (requireImports.length > 0) {
    const candidates = [];
    for (const reqImp of requireImports) {
      const targetDoc = targetDocsByPath.get(reqImp.resolvedPath);
      const attempt = resolveAgainstTargetFile(targetDoc, reqImp, callee);
      if (attempt.resolved) {
        candidates.push(attempt);
      }
    }
    if (candidates.length === 1) {
      return { ...call, ...candidates[0] };
    }
    if (candidates.length > 1) {
      return { ...call, ...unresolvedResult('ambiguous_commonjs_target') };
    }
  }

  return { ...call, ...unresolvedResult('no_matching_import_or_local_symbol') };
}

/**
 * Resolve a list of call objects for a specific repository and published indexVersionId.
 * Only queries the caller and resolved-target AnalysisResult documents needed for these calls.
 */
async function resolveCallsForPage({ repositoryId, indexVersionId, calls }) {
  if (!calls || calls.length === 0) return [];

  const callerPaths = Array.from(new Set(calls.map((c) => c.filePath).filter(Boolean)));
  const callerDocs = await AnalysisResult.find(
    { repositoryId, indexVersionId, filePath: { $in: callerPaths } },
    'filePath symbols imports'
  ).lean();

  const callerByPath = new Map(callerDocs.map((doc) => [doc.filePath, doc]));

  const targetPathsSet = new Set();
  for (const doc of callerDocs) {
    for (const imp of doc.imports || []) {
      if (imp.resolvedPath && !callerByPath.has(imp.resolvedPath)) {
        targetPathsSet.add(imp.resolvedPath);
      }
    }
  }

  const targetDocsByPath = new Map();
  // Seed with any callerDocs that are also targets (only after fetching exports for them if needed)
  const allNeededTargetPaths = new Set();
  for (const doc of callerDocs) {
    for (const imp of doc.imports || []) {
      if (imp.resolvedPath) {
        allNeededTargetPaths.add(imp.resolvedPath);
      }
    }
  }

  if (allNeededTargetPaths.size > 0) {
    const targetDocs = await AnalysisResult.find(
      {
        repositoryId,
        indexVersionId,
        filePath: { $in: Array.from(allNeededTargetPaths) },
      },
      'filePath symbols exports'
    ).lean();
    for (const tDoc of targetDocs) {
      targetDocsByPath.set(tDoc.filePath, tDoc);
    }
  }

  return calls.map((call) => resolveSingleCall(call, callerByPath.get(call.filePath), targetDocsByPath));
}

module.exports = {
  resolveCallsForPage,
  _internal: {
    resolveSingleCall,
    resolveAgainstTargetFile,
  },
};
