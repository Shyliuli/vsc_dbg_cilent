// AGENT SAFETY: 个人自用软件
import type { ReactNode } from 'react';

import { runCommand } from '../commands.ts';
import { useDebugStore } from '../debug/store.ts';
import { openCommandPalette } from '../ui/events.ts';
import { Codicon } from './Icons.tsx';

const SHORTCUTS: Array<[string, string]> = [
  ['F5', 'Start / Continue'],
  ['Shift+F5', 'Stop / Disconnect'],
  ['Ctrl+Shift+F5', 'Restart'],
  ['F9', 'Toggle breakpoint'],
  ['F10 / F11', 'Step over / into'],
  ['Shift+F11', 'Step out'],
  ['Ctrl+F10', 'Run to cursor'],
  ['Ctrl+Shift+P', 'Command palette'],
  ['Ctrl+Shift+D', 'Run and Debug view'],
  ['Ctrl+`', 'Toggle panel'],
];

export function WelcomeView(): ReactNode {
  const workspace = useDebugStore((state) => state.workspace);
  const environment = useDebugStore((state) => state.environment);
  const setSidebarView = useDebugStore((state) => state.setSidebarView);
  const startDebugging = useDebugStore((state) => state.startDebugging);
  const openFileBrowser = useDebugStore((state) => state.openFileBrowser);
  const setWorkspaceRoot = useDebugStore((state) => state.setWorkspaceRoot);

  return (
    <div className="welcome">
      <div className="welcome-hero">
        <Codicon name="debug-alt" className="welcome-logo" />
        <div>
          <h1>gdb-client</h1>
          <p className="welcome-subtitle">
            Local binary or remote QEMU/gdbserver debugging over gdb --interpreter=dap.
          </p>
        </div>
      </div>

      <div className="welcome-columns">
        <section className="welcome-section">
          <h2>Start</h2>
          <button className="welcome-primary" onClick={() => void startDebugging()}>
            <Codicon name="play" />
            <span>Start Debugging (F5)</span>
          </button>
          <button className="welcome-link" onClick={() => setSidebarView('debug')}>
            <Codicon name="debug-alt" />
            <span>Configure Local / Remote Target</span>
          </button>
          <button
            className="welcome-link"
            onClick={() =>
              openFileBrowser({
                mode: 'directory',
                title: 'Open Project Folder',
                initialPath: workspace?.root ?? undefined,
                onSelect: (chosen) => {
                  setSidebarView('explorer');
                  void setWorkspaceRoot(chosen);
                },
              })
            }
          >
            <Codicon name="folder-opened" />
            <span>Open Project Folder (Optional)</span>
          </button>
          <button className="welcome-link" onClick={openCommandPalette}>
            <Codicon name="search" />
            <span>Show All Commands</span>
            <span className="welcome-keybinding">Ctrl+Shift+P</span>
          </button>
          <button className="welcome-link" onClick={() => runCommand('debug.openDisassembly')}>
            <Codicon name="debug-line-by-line" />
            <span>Open Disassembly View</span>
          </button>
        </section>

        <section className="welcome-section">
          <h2>Keyboard Shortcuts</h2>
          <div className="welcome-shortcuts">
            {SHORTCUTS.map(([keys, label]) => (
              <div key={keys} className="welcome-shortcut">
                <span className="welcome-keybinding">{keys}</span>
                <span>{label}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="welcome-section">
          <h2>Environment</h2>
          <div className="welcome-info">
            <div>
              <span className="welcome-info-label">Project Folder</span>
              <span className="welcome-info-value">{workspace?.root ?? '(none — DWARF sources)'}</span>
            </div>
            <div>
              <span className="welcome-info-label">Debug adapter</span>
              <span className="welcome-info-value">
                {environment?.available ? environment.version : 'gdb not found on PATH'}
              </span>
            </div>
            <div>
              <span className="welcome-info-label">Protocol</span>
              <span className="welcome-info-value">Debug Adapter Protocol over gdb --interpreter=dap</span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
