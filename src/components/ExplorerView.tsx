// AGENT SAFETY: 个人自用软件
import { Fragment, useMemo, useState, type FormEvent, type ReactNode } from 'react';

import { buildDwarfTree, type DwarfTreeNode } from '../debug/dwarfTree.ts';
import { basename } from '../debug/format.ts';
import { useDebugStore } from '../debug/store.ts';
import { Codicon, FileIcon, TabIcon } from './Icons.tsx';

export function ExplorerView(): ReactNode {
  const workspace = useDebugStore((state) => state.workspace);
  const setWorkspaceRoot = useDebugStore((state) => state.setWorkspaceRoot);
  const entries = useDebugStore((state) => state.explorerEntries);
  const expanded = useDebugStore((state) => state.explorerExpanded);
  const loading = useDebugStore((state) => state.explorerLoading);
  const dwarfSources = useDebugStore((state) => state.dwarfSources);
  const dwarfShowSystem = useDebugStore((state) => state.dwarfShowSystem);
  const setDwarfShowSystem = useDebugStore((state) => state.setDwarfShowSystem);
  const tabs = useDebugStore((state) => state.editorTabs);
  const activeTabId = useDebugStore((state) => state.activeTabId);
  const activateTab = useDebugStore((state) => state.activateTab);
  const closeTab = useDebugStore((state) => state.closeTab);
  const openSource = useDebugStore((state) => state.openSource);
  const toggleDirectory = useDebugStore((state) => state.toggleDirectory);
  const openFileBrowser = useDebugStore((state) => state.openFileBrowser);

  const [folderInput, setFolderInput] = useState('');
  const [dwarfExpanded, setDwarfExpanded] = useState<Record<string, boolean>>({});

  const root = workspace?.root ?? null;
  const absoluteOf = (relative: string) => (root ? `${root}/${relative}` : relative);

  const dwarfTree = useMemo(
    () => buildDwarfTree(dwarfSources, dwarfShowSystem),
    [dwarfSources, dwarfShowSystem],
  );

  const openFolder = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = folderInput.trim();
    if (!trimmed) {
      return;
    }
    void setWorkspaceRoot(trimmed).then(() => setFolderInput(''));
  };

  const renderDirectory = (directory: string, depth: number): ReactNode => {
    const list = entries[directory] ?? [];
    if (loading[directory] && list.length === 0) {
      return (
        <div className="tree-loading" style={{ paddingLeft: 16 + depth * 12 }}>
          <Codicon name="loading" spin /> Loading…
        </div>
      );
    }
    return list.map((entry) => {
      const isDirectory = entry.type === 'directory';
      const isExpanded = expanded[entry.path] === true;
      return (
        <Fragment key={entry.path}>
          <div
            className="tree-row explorer-row"
            style={{ paddingLeft: 8 + depth * 12 }}
            onClick={() => {
              if (isDirectory) {
                void toggleDirectory(entry.path);
              } else {
                void openSource(absoluteOf(entry.path));
              }
            }}
            title={entry.path}
          >
            {isDirectory ? (
              <Codicon name={isExpanded ? 'chevron-down' : 'chevron-right'} className="tree-twisty-icon" />
            ) : (
              <span className="tree-twisty-placeholder" />
            )}
            {isDirectory ? (
              <Codicon name={isExpanded ? 'folder-opened' : 'folder'} className="folder-icon" />
            ) : (
              <FileIcon path={entry.path} />
            )}
            <span className="explorer-name">{entry.name}</span>
          </div>
          {isDirectory && isExpanded ? renderDirectory(entry.path, depth + 1) : null}
        </Fragment>
      );
    });
  };

  const renderDwarfNodes = (nodes: DwarfTreeNode[], depth: number): ReactNode =>
    nodes.map((node) => {
      const isDir = node.type === 'directory';
      const isOpen = dwarfExpanded[node.path] !== false;
      return (
        <Fragment key={node.path}>
          <div
            className="tree-row explorer-row"
            style={{ paddingLeft: 8 + depth * 12 }}
            onClick={() => {
              if (isDir) {
                setDwarfExpanded((prev) => ({ ...prev, [node.path]: !isOpen }));
              } else {
                void openSource(node.path);
              }
            }}
            title={node.path}
          >
            {isDir ? (
              <Codicon name={isOpen ? 'chevron-down' : 'chevron-right'} className="tree-twisty-icon" />
            ) : (
              <span className="tree-twisty-placeholder" />
            )}
            {isDir ? (
              <Codicon name={isOpen ? 'folder-opened' : 'folder'} className="folder-icon" />
            ) : (
              <FileIcon path={node.path} />
            )}
            <span className="explorer-name">{node.name}</span>
          </div>
          {isDir && isOpen && node.children ? renderDwarfNodes(node.children, depth + 1) : null}
        </Fragment>
      );
    });

  return (
    <div className="explorer">
      <div className="explorer-group">
        <div className="explorer-group-header">
          <span>Open Editors</span>
        </div>
        {tabs.length === 0 ? (
          <div className="tree-empty small">No opened editors.</div>
        ) : (
          tabs.map((tab) => (
            <div
              key={tab.id}
              className={`tree-row editor-row${tab.id === activeTabId ? ' selected' : ''}`}
              onClick={() => activateTab(tab.id)}
              title={tab.path ?? tab.title}
            >
              <TabIcon kind={tab.kind} path={tab.path} />
              <span className="explorer-name">{tab.title}</span>
              {tab.dirty ? <span className="dirty-dot">●</span> : null}
              <span className="row-actions">
                <button
                  title="Close"
                  onClick={(event) => {
                    event.stopPropagation();
                    closeTab(tab.id);
                  }}
                >
                  <Codicon name="close" />
                </button>
              </span>
            </div>
          ))
        )}
      </div>

      {root ? (
        <div className="explorer-group">
          <div
            className={`tree-row explorer-root${expanded[''] === false ? '' : ' expanded'}`}
            onClick={() => void toggleDirectory('')}
            title={root}
          >
            <Codicon name={expanded[''] === false ? 'chevron-right' : 'chevron-down'} className="tree-twisty-icon" />
            <Codicon name={expanded[''] === false ? 'folder' : 'folder-opened'} className="folder-icon" />
            <span className="explorer-name">{workspace?.name ?? basename(root)}</span>
            <span className="row-actions">
              <button
                title="Close folder (use DWARF sources)"
                onClick={(event) => {
                  event.stopPropagation();
                  void setWorkspaceRoot(null);
                }}
              >
                <Codicon name="close" />
              </button>
            </span>
          </div>
          {expanded[''] === false ? null : renderDirectory('', 1)}
        </div>
      ) : (
        <div className="explorer-group">
          <div className="explorer-group-header">
            <span>DWARF Sources</span>
            {dwarfTree.hiddenSystemCount > 0 || dwarfShowSystem ? (
              <button
                className="link explorer-inline-action"
                onClick={() => setDwarfShowSystem(!dwarfShowSystem)}
                title="Toggle system headers (/usr, /lib)"
              >
                {dwarfShowSystem ? 'Hide sys' : `+${dwarfTree.hiddenSystemCount} sys`}
              </button>
            ) : null}
          </div>
          <form className="explorer-folder-form" onSubmit={openFolder}>
            <input
              type="text"
              value={folderInput}
              onChange={(event) => setFolderInput(event.target.value)}
              placeholder="Optional project folder…"
              spellCheck={false}
            />
            <button
              type="button"
              title="Browse project folder…"
              onClick={() =>
                openFileBrowser({
                  mode: 'directory',
                  title: 'Open Project Folder',
                  initialPath: folderInput.trim() || undefined,
                  onSelect: (chosen) => void setWorkspaceRoot(chosen),
                })
              }
            >
              <Codicon name="folder-opened" />
            </button>
          </form>
          {dwarfTree.nodes.length > 0 ? (
            <>
              <div className="tree-empty small" title={dwarfTree.rootLabel}>
                {dwarfTree.rootLabel}
              </div>
              {renderDwarfNodes(dwarfTree.nodes, 0)}
            </>
          ) : (
            <div className="tree-empty small">
              Start a debug session to populate sources from DWARF, or open a project folder above.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
