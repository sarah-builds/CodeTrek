// client/src/components/explorer/FileTreeSidebar.jsx
import React, { useMemo, useState } from 'react';

function sortEntries(entries) {
  return [...entries].sort(([nameA, nodeA], [nameB, nodeB]) => {
    const aIsDir = Object.keys(nodeA.__children || {}).length > 0 && nodeA.__meta?.type !== 'blob';
    const bIsDir = Object.keys(nodeB.__children || {}).length > 0 && nodeB.__meta?.type !== 'blob';
    if (aIsDir !== bIsDir) return aIsDir ? -1 : 1;
    return nameA.localeCompare(nameB);
  });
}

function filterTree(node, query) {
  if (!query) return node;
  const lower = query.toLowerCase();
  const result = {};
  for (const [name, entry] of Object.entries(node || {})) {
    const children = entry.__children || {};
    const hasChildren = Object.keys(children).length > 0;
    const filteredChildren = hasChildren ? filterTree(children, query) : {};
    const nameMatch = name.toLowerCase().includes(lower);
    if (nameMatch || Object.keys(filteredChildren).length > 0) {
      result[name] = {
        __meta: entry.__meta,
        __children: nameMatch && Object.keys(filteredChildren).length === 0 ? children : filteredChildren,
      };
    }
  }
  return result;
}

function TreeNode({ name, node, pathPrefix, selectedPath, onSelectFile, depth, forceExpand }) {
  const fullPath = pathPrefix ? `${pathPrefix}/${name}` : name;
  const children = node.__children || {};
  const childEntries = useMemo(() => sortEntries(Object.entries(children)), [children]);
  const isFolder = childEntries.length > 0 && node.__meta?.type !== 'blob';
  const [expanded, setExpanded] = useState(depth < 1);
  const isOpen = forceExpand || expanded;

  if (isFolder) {
    return (
      <div>
        <button
          type="button"
          className="ct-tree-item"
          style={{ paddingLeft: `${depth * 14 + 8}px` }}
          onClick={() => setExpanded((prev) => !prev)}
        >
          <span className="ct-muted" style={{ width: '12px', display: 'inline-block' }}>
            {isOpen ? '▾' : '▸'}
          </span>
          <span className="text-truncate">{name}</span>
        </button>
        {isOpen && (
          <div>
            {childEntries.map(([childName, childNode]) => (
              <TreeNode
                key={`${fullPath}/${childName}`}
                name={childName}
                node={childNode}
                pathPrefix={fullPath}
                selectedPath={selectedPath}
                onSelectFile={onSelectFile}
                depth={depth + 1}
                forceExpand={forceExpand}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  const isSelected = selectedPath === fullPath;
  const skipped = Boolean(node.__meta?.skippedReason);

  return (
    <button
      type="button"
      className={`ct-tree-item ${isSelected ? 'active' : ''}`}
      style={{ paddingLeft: `${depth * 14 + 24}px` }}
      onClick={() => onSelectFile(fullPath, node.__meta)}
      title={fullPath}
    >
      <span className="text-truncate flex-grow-1">{name}</span>
      {skipped && (
        <span className="badge bg-secondary bg-opacity-50 text-light" style={{ fontSize: '0.65rem' }}>
          skip
        </span>
      )}
    </button>
  );
}

const FileTreeSidebar = ({ tree, loading, error, selectedPath, onSelectFile }) => {
  const [filter, setFilter] = useState('');

  const filteredTree = useMemo(() => filterTree(tree, filter.trim()), [tree, filter]);
  const rootEntries = useMemo(() => sortEntries(Object.entries(filteredTree || {})), [filteredTree]);

  return (
    <div className="ct-panel h-100 d-flex flex-column">
      <div className="ct-panel-header d-flex justify-content-between align-items-center">
        <span>Files</span>
      </div>
      <div className="p-2 border-bottom" style={{ borderColor: '#30363d' }}>
        <input
          type="text"
          className="form-control form-control-sm ct-dark-input"
          placeholder="Filter files..."
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          aria-label="Filter files"
        />
      </div>
      <div className="p-2 ct-tree-scroll flex-grow-1">
        {loading && (
          <div className="d-flex align-items-center gap-2 ct-muted small p-2">
            <div className="spinner-border spinner-border-sm" role="status" />
            <span>Loading file tree...</span>
          </div>
        )}
        {!loading && error && (
          <div className="alert alert-danger py-2 px-2 small mb-0">{error}</div>
        )}
        {!loading && !error && rootEntries.length === 0 && (
          <div className="ct-muted small p-2">
            {filter ? 'No matching files.' : 'No indexed files available yet.'}
          </div>
        )}
        {!loading && !error && rootEntries.map(([name, node]) => (
          <TreeNode
            key={name}
            name={name}
            node={node}
            pathPrefix=""
            selectedPath={selectedPath}
            onSelectFile={onSelectFile}
            depth={0}
            forceExpand={Boolean(filter.trim())}
          />
        ))}
      </div>
    </div>
  );
};

export default FileTreeSidebar;
