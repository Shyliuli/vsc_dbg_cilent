// AGENT SAFETY: 个人自用软件
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';

import type { FsEntry } from '../../shared/types.ts';
import { api } from '../api.ts';
import { useDebugStore } from '../debug/store.ts';
import { Codicon, FileIcon } from './Icons.tsx';

export function FileBrowserModal(): ReactNode {
  const browser = useDebugStore((state) => state.fileBrowser);
  const close = useDebugStore((state) => state.closeFileBrowser);

  const [dir, setDir] = useState('');
  const [pathInput, setPathInput] = useState('');
  const [parent, setParent] = useState<string | null>(null);
  const [home, setHome] = useState('');
  const [entries, setEntries] = useState<FsEntry[]>([]);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async (targetDir?: string, hidden = showHidden) => {
    setLoading(true);
    setError(null);
    try {
      const result = await api.fs(targetDir, hidden);
      setDir(result.dir);
      setPathInput(result.dir);
      setParent(result.parent);
      setHome(result.home);
      setEntries(result.entries);
      setSelectedFile(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!browser) {
      return;
    }
    setShowHidden(false);
    void load(browser.initialPath, false);
  }, [browser]);

  if (!browser) {
    return null;
  }

  const onPathSubmit = (event: FormEvent) => {
    event.preventDefault();
    void load(pathInput.trim());
  };

  const confirm = (chosen: string) => {
    const callback = browser.onSelect;
    close();
    callback(chosen);
  };

  const toggleHidden = (next: boolean) => {
    setShowHidden(next);
    void load(dir, next);
  };

  const visibleEntries =
    browser.mode === 'directory' ? entries.filter((entry) => entry.type === 'directory') : entries;

  return (
    <div className="file-browser-backdrop" onClick={close}>
      <div className="file-browser-modal" onClick={(event) => event.stopPropagation()}>
        <div className="file-browser-header">
          <span className="file-browser-title">{browser.title}</span>
          <span className="file-browser-host">Server FS</span>
          <button title="Close (Esc)" onClick={close}>
            <Codicon name="close" />
          </button>
        </div>

        <form className="file-browser-bar" onSubmit={onPathSubmit}>
          <button
            type="button"
            title="Up one level"
            disabled={!parent || loading}
            onClick={() => parent && void load(parent)}
          >
            <Codicon name="arrow-up" />
          </button>
          <button
            type="button"
            title="Home directory"
            disabled={!home || loading}
            onClick={() => home && void load(home)}
          >
            <Codicon name="home" />
          </button>
          <input
            type="text"
            value={pathInput}
            onChange={(event) => setPathInput(event.target.value)}
            placeholder="/path/on/server"
            spellCheck={false}
          />
          <label className="file-browser-hidden-toggle" title="Show dotfiles">
            <input
              type="checkbox"
              checked={showHidden}
              onChange={(event) => toggleHidden(event.target.checked)}
            />
            <span>Hidden</span>
          </label>
        </form>

        {error ? <div className="file-browser-error">{error}</div> : null}

        <div className="file-browser-list">
          {loading ? (
            <div className="tree-loading">
              <Codicon name="loading" spin /> Loading…
            </div>
          ) : visibleEntries.length === 0 ? (
            <div className="tree-empty">
              {browser.mode === 'directory' ? 'No subdirectories here.' : 'Directory is empty.'}
            </div>
          ) : (
            visibleEntries.map((entry) => {
              const isDir = entry.type === 'directory';
              const isSelected = !isDir && selectedFile === entry.path;
              return (
                <div
                  key={entry.path}
                  className={`tree-row file-browser-row${isSelected ? ' selected' : ''}`}
                  onClick={() => {
                    if (isDir) {
                      void load(entry.path);
                    } else {
                      setSelectedFile(entry.path);
                    }
                  }}
                  onDoubleClick={() => {
                    if (!isDir && browser.mode === 'file') {
                      confirm(entry.path);
                    }
                  }}
                  title={entry.path}
                >
                  {isDir ? (
                    <Codicon name="folder" className="folder-icon" />
                  ) : (
                    <FileIcon path={entry.path} />
                  )}
                  <span className="explorer-name">{entry.name}</span>
                </div>
              );
            })
          )}
        </div>

        <div className="file-browser-footer">
          <span className="file-browser-selection" title={selectedFile ?? dir}>
            {browser.mode === 'directory' ? dir : (selectedFile ?? 'Select a file…')}
          </span>
          <div className="file-browser-actions">
            <button type="button" className="file-browser-cancel" onClick={close}>
              Cancel
            </button>
            {browser.mode === 'directory' ? (
              <button
                type="button"
                className="file-browser-confirm"
                disabled={!dir}
                onClick={() => confirm(dir)}
              >
                Select Folder
              </button>
            ) : (
              <button
                type="button"
                className="file-browser-confirm"
                disabled={!selectedFile}
                onClick={() => selectedFile && confirm(selectedFile)}
              >
                Select File
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
