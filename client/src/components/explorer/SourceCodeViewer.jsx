// client/src/components/explorer/SourceCodeViewer.jsx
import React, { useEffect, useMemo, useRef } from 'react';

const JS_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
  'debugger', 'default', 'delete', 'do', 'else', 'enum', 'export', 'extends',
  'false', 'finally', 'for', 'from', 'function', 'if', 'implements', 'import',
  'in', 'instanceof', 'interface', 'let', 'new', 'null', 'of', 'package',
  'private', 'protected', 'public', 'return', 'static', 'super', 'switch',
  'this', 'throw', 'true', 'try', 'type', 'typeof', 'undefined', 'var',
  'void', 'while', 'with', 'yield', 'as',
]);

const TOKEN_REGEX =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|`(?:\\[\s\S]|[^`])*`|'(?:\\[\s\S]|[^'\n])*'|"(?:\\[\s\S]|[^"\n])*"|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b)/g;

const SUPPORTED_EXT_RE = /\.(js|jsx|ts|tsx|mjs|cjs|json|css|md|html|yml|yaml)$/i;
const JS_LIKE_EXT_RE = /\.(js|jsx|ts|tsx|mjs|cjs)$/i;

function highlightJsLine(line) {
  const parts = [];
  let lastIndex = 0;
  TOKEN_REGEX.lastIndex = 0;
  let match;

  while ((match = TOKEN_REGEX.exec(line)) !== null) {
    if (match.index > lastIndex) {
      parts.push(line.slice(lastIndex, match.index));
    }
    const token = match[0];
    let cls = null;
    if (token.startsWith('//') || token.startsWith('/*')) {
      cls = 'ct-tok-comment';
    } else if (token.startsWith("'") || token.startsWith('"') || token.startsWith('`')) {
      cls = 'ct-tok-string';
    } else if (/^\d/.test(token)) {
      cls = 'ct-tok-number';
    } else if (JS_KEYWORDS.has(token)) {
      cls = 'ct-tok-keyword';
    }

    if (cls) {
      parts.push(
        <span key={match.index} className={cls}>
          {token}
        </span>
      );
    } else {
      parts.push(token);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < line.length) {
    parts.push(line.slice(lastIndex));
  }
  return parts.length > 0 ? parts : ' ';
}

const SourceCodeViewer = ({
  filePath,
  sourceData,
  loading,
  error,
  errorCode,
  highlightStartLine,
  highlightEndLine,
  highlightLabel,
}) => {
  const targetRowRef = useRef(null);

  const isJsLike = JS_LIKE_EXT_RE.test(filePath || '');
  const isSupportedText = SUPPORTED_EXT_RE.test(filePath || '');

  const lines = useMemo(() => {
    if (!sourceData?.content && sourceData?.content !== '') return [];
    return sourceData.content.split(/\r?\n/);
  }, [sourceData?.content]);

  useEffect(() => {
    if (highlightStartLine && targetRowRef.current) {
      targetRowRef.current.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, [highlightStartLine, filePath, sourceData?.content]);

  if (!filePath) return null;

  if (loading) {
    return (
      <div className="ct-surface p-3 d-flex align-items-center gap-2 ct-muted small">
        <div className="spinner-border spinner-border-sm" role="status" />
        <span>Loading source code for {filePath}...</span>
      </div>
    );
  }

  if (error) {
    const isSkipped = errorCode === 'FILE_SKIPPED';
    const isUnsupported = errorCode === 'BinaryContent' || errorCode === 'BlobTooLarge' || errorCode === 'InvalidUtf8';
    return (
      <div className="ct-surface p-3 small">
        <div className="fw-semibold mb-1 text-warning">
          {isSkipped
            ? 'Skipped File'
            : isUnsupported
            ? 'Unsupported File Content'
            : 'Source Unavailable'}
        </div>
        <div className="ct-muted">{error}</div>
      </div>
    );
  }

  if (!sourceData) {
    if (!isSupportedText) {
      return (
        <div className="ct-surface p-3 small ct-muted">
          Source preview is not available for this file type.
        </div>
      );
    }
    return null;
  }

  const start = highlightStartLine || null;
  const end = highlightEndLine || start;

  return (
    <div className="ct-code-container">
      <div className="ct-code-header d-flex flex-wrap justify-content-between align-items-center gap-2">
        <div className="d-flex align-items-center gap-2 small">
          <span className="ct-mono text-info">{sourceData.filePath}</span>
          {sourceData.blobSha && (
            <span className="badge bg-secondary bg-opacity-50 ct-mono" style={{ fontSize: '0.68rem' }}>
              blob {sourceData.blobSha.slice(0, 7)}
            </span>
          )}
        </div>
        <div className="d-flex align-items-center gap-2 small ct-muted">
          {highlightLabel && start && (
            <span className="badge bg-primary bg-opacity-25 text-info">
              {highlightLabel} · L{start}{end && end !== start ? `–${end}` : ''}
            </span>
          )}
          <span>{lines.length} lines</span>
        </div>
      </div>

      <div className="ct-code-scroll">
        <table className="ct-code-table">
          <tbody>
            {lines.map((lineText, idx) => {
              const lineNum = idx + 1;
              const isHighlighted = Boolean(start && lineNum >= start && lineNum <= end);
              const isFirstTarget = Boolean(start && lineNum === start);
              return (
                <tr
                  key={lineNum}
                  ref={isFirstTarget ? targetRowRef : undefined}
                  className={isHighlighted ? 'ct-code-line-highlight' : undefined}
                >
                  <td className="ct-code-gutter">{lineNum}</td>
                  <td className="ct-code-line">
                    {isJsLike ? highlightJsLine(lineText) : lineText || ' '}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export default SourceCodeViewer;
