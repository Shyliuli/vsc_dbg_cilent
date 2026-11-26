// AGENT SAFETY: 个人自用软件
import { useState, type FormEvent, type ReactNode } from 'react';

import { targetLabel } from '../../debug/helpers.ts';
import { useDebugStore } from '../../debug/store.ts';
import { Codicon } from '../Icons.tsx';
import { Section } from '../Section.tsx';
import { BreakpointsView } from './BreakpointsView.tsx';
import { CallStackView } from './CallStackView.tsx';
import { VariablesTree } from './VariablesTree.tsx';
import { WatchView } from './WatchView.tsx';

export function DebugView(): ReactNode {
  const status = useDebugStore((state) => state.status);
  const activeTarget = useDebugStore((state) => state.activeTarget);
  const draft = useDebugStore((state) => state.targetDraft);
  const updateDraft = useDebugStore((state) => state.updateTargetDraft);
  const scopes = useDebugStore((state) => state.scopes);
  const watches = useDebugStore((state) => state.watches);
  const breakpoints = useDebugStore((state) => state.breakpoints);
  const functionBreakpoints = useDebugStore((state) => state.functionBreakpoints);
  const instructionBreakpoints = useDebugStore((state) => state.instructionBreakpoints);
  const dataBreakpoints = useDebugStore((state) => state.dataBreakpoints);
  const startDebugging = useDebugStore((state) => state.startDebugging);
  const stopDebugging = useDebugStore((state) => state.stopDebugging);
  const restartDebugging = useDebugStore((state) => state.restartDebugging);
  const pauseExecution = useDebugStore((state) => state.pauseExecution);
  const refreshScopes = useDebugStore((state) => state.refreshScopes);
  const addWatch = useDebugStore((state) => state.addWatch);
  const removeWatch = useDebugStore((state) => state.removeWatch);
  const setContextMenu = useDebugStore((state) => state.setContextMenu);
  const openFileBrowser = useDebugStore((state) => state.openFileBrowser);
  const removeAllBreakpoints = useDebugStore((state) => state.removeAllBreakpoints);
  const setAllBreakpointsEnabled = useDebugStore((state) => state.setAllBreakpointsEnabled);
  const addFunctionBreakpoint = useDebugStore((state) => state.addFunctionBreakpoint);
  const promptAddDataBreakpoint = useDebugStore((state) => state.promptAddDataBreakpoint);
  const removeAllDataBreakpoints = useDebugStore((state) => state.removeAllDataBreakpoints);

  const [showAdvanced, setShowAdvanced] = useState(false);

  const sessionActive = status !== 'inactive' && status !== 'error';
  const breakpointCount =
    Object.values(breakpoints).flat().filter((bp) => !bp.temporary).length +
    functionBreakpoints.length +
    instructionBreakpoints.length +
    dataBreakpoints.length;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void startDebugging();
  };

  const breakpointMenu = (x: number, y: number) => {
    setContextMenu({
      x,
      y,
      items: [
        { label: 'Add Function Breakpoint', action: () => void addFunctionBreakpoint() },
        { label: 'Add Data Breakpoint…', action: () => void promptAddDataBreakpoint() },
        { separator: true },
        { label: 'Enable All Breakpoints', action: () => void setAllBreakpointsEnabled(true) },
        { label: 'Disable All Breakpoints', action: () => void setAllBreakpointsEnabled(false) },
        { label: 'Remove All Breakpoints', action: () => void removeAllBreakpoints() },
        { label: 'Remove All Data Breakpoints', action: () => void removeAllDataBreakpoints() },
      ],
    });
  };

  return (
    <div className="debug-view">
      {sessionActive && activeTarget ? (
        <div className="debug-session-bar">
          <Codicon name={status === 'stopped' ? 'debug-pause' : 'debug-alt'} />
          <span className="debug-session-name" title={targetLabel(activeTarget)}>
            {targetLabel(activeTarget)}
          </span>
          <span className="debug-session-actions">
            <button title="Restart (Ctrl+Shift+F5)" onClick={() => void restartDebugging()}>
              <Codicon name="debug-restart" />
            </button>
            <button title="Stop (Shift+F5)" onClick={() => void stopDebugging()}>
              <Codicon name={activeTarget.mode === 'remote' ? 'debug-disconnect' : 'debug-stop'} />
            </button>
          </span>
        </div>
      ) : (
        <form className="debug-start debug-target-form" onSubmit={onSubmit}>
          <div className="debug-mode-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={draft.mode === 'local'}
              className={`debug-mode-tab${draft.mode === 'local' ? ' active' : ''}`}
              onClick={() => updateDraft({ mode: 'local' })}
            >
              Local Run
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={draft.mode === 'remote'}
              className={`debug-mode-tab${draft.mode === 'remote' ? ' active' : ''}`}
              onClick={() => updateDraft({ mode: 'remote' })}
            >
              Remote Port
            </button>
          </div>

          {draft.mode === 'local' ? (
            <>
              <label className="debug-field">
                <span>Binary</span>
                <div className="debug-field-row">
                  <input
                    type="text"
                    value={draft.program}
                    onChange={(event) => updateDraft({ program: event.target.value })}
                    placeholder="/path/to/binary"
                    spellCheck={false}
                  />
                  <button
                    type="button"
                    className="debug-browse-btn"
                    title="Browse binary…"
                    onClick={() =>
                      openFileBrowser({
                        mode: 'file',
                        title: 'Select Program Binary',
                        initialPath: draft.program || undefined,
                        onSelect: (chosen) => updateDraft({ program: chosen }),
                      })
                    }
                  >
                    <Codicon name="folder-opened" />
                  </button>
                </div>
              </label>
              <label className="debug-field">
                <span>Args</span>
                <input
                  type="text"
                  value={draft.argsText}
                  onChange={(event) => updateDraft({ argsText: event.target.value })}
                  placeholder="optional args"
                  spellCheck={false}
                />
              </label>
              <div className="debug-checks">
                <label>
                  <input
                    type="checkbox"
                    checked={draft.stopAtEntry}
                    onChange={(event) => updateDraft({ stopAtEntry: event.target.checked })}
                  />
                  <span>Stop at main</span>
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={draft.useTerminal}
                    onChange={(event) => updateDraft({ useTerminal: event.target.checked })}
                  />
                  <span>Terminal stdin</span>
                </label>
              </div>
              {showAdvanced ? (
                <>
                  <label className="debug-field">
                    <span>Working dir</span>
                    <div className="debug-field-row">
                      <input
                        type="text"
                        value={draft.cwd}
                        onChange={(event) => updateDraft({ cwd: event.target.value })}
                        placeholder="default: binary dir"
                        spellCheck={false}
                      />
                      <button
                        type="button"
                        className="debug-browse-btn"
                        title="Browse working directory…"
                        onClick={() =>
                          openFileBrowser({
                            mode: 'directory',
                            title: 'Select Working Directory',
                            initialPath: draft.cwd || draft.program || undefined,
                            onSelect: (chosen) => updateDraft({ cwd: chosen }),
                          })
                        }
                      >
                        <Codicon name="folder-opened" />
                      </button>
                    </div>
                  </label>
                  <label className="debug-field">
                    <span>GDB</span>
                    <div className="debug-field-row">
                      <input
                        type="text"
                        value={draft.gdbPath}
                        onChange={(event) => updateDraft({ gdbPath: event.target.value })}
                        placeholder="gdb"
                        spellCheck={false}
                      />
                      <button
                        type="button"
                        className="debug-browse-btn"
                        title="Browse gdb executable…"
                        onClick={() =>
                          openFileBrowser({
                            mode: 'file',
                            title: 'Select GDB Executable',
                            initialPath: draft.gdbPath.includes('/') ? draft.gdbPath : '/usr/bin',
                            onSelect: (chosen) => updateDraft({ gdbPath: chosen }),
                          })
                        }
                      >
                        <Codicon name="folder-opened" />
                      </button>
                    </div>
                  </label>
                </>
              ) : null}
            </>
          ) : (
            <>
              <label className="debug-field">
                <span>Target</span>
                <input
                  type="text"
                  value={draft.remoteTarget}
                  onChange={(event) => updateDraft({ remoteTarget: event.target.value })}
                  placeholder="127.0.0.1:1234"
                  spellCheck={false}
                />
              </label>
              <label className="debug-field">
                <span>Symbols ELF</span>
                <div className="debug-field-row">
                  <input
                    type="text"
                    value={draft.remoteProgram}
                    onChange={(event) => updateDraft({ remoteProgram: event.target.value })}
                    placeholder="optional vmlinux / .elf"
                    spellCheck={false}
                  />
                  <button
                    type="button"
                    className="debug-browse-btn"
                    title="Browse symbol ELF…"
                    onClick={() =>
                      openFileBrowser({
                        mode: 'file',
                        title: 'Select Symbol ELF',
                        initialPath: draft.remoteProgram || undefined,
                        onSelect: (chosen) => updateDraft({ remoteProgram: chosen }),
                      })
                    }
                  >
                    <Codicon name="folder-opened" />
                  </button>
                </div>
              </label>
              {showAdvanced ? (
                <>
                  <label className="debug-field">
                    <span>GDB</span>
                    <div className="debug-field-row">
                      <input
                        type="text"
                        value={draft.gdbPath}
                        onChange={(event) => updateDraft({ gdbPath: event.target.value })}
                        placeholder="gdb or gdb-multiarch"
                        spellCheck={false}
                      />
                      <button
                        type="button"
                        className="debug-browse-btn"
                        title="Browse gdb executable…"
                        onClick={() =>
                          openFileBrowser({
                            mode: 'file',
                            title: 'Select GDB Executable',
                            initialPath: draft.gdbPath.includes('/') ? draft.gdbPath : '/usr/bin',
                            onSelect: (chosen) => updateDraft({ gdbPath: chosen }),
                          })
                        }
                      >
                        <Codicon name="folder-opened" />
                      </button>
                    </div>
                  </label>
                  <label className="debug-field">
                    <span>Setup cmds</span>
                    <textarea
                      rows={2}
                      value={draft.setupCommandsText}
                      onChange={(event) => updateDraft({ setupCommandsText: event.target.value })}
                      placeholder="one gdb command per line"
                      spellCheck={false}
                    />
                  </label>
                </>
              ) : null}
            </>
          )}

          <div className="debug-form-actions">
            <button type="submit" className="debug-start-hero">
              <Codicon name={draft.mode === 'remote' ? 'plug' : 'play'} />
              <span>{draft.mode === 'remote' ? 'Connect' : 'Run'}</span>
            </button>
            <button
              type="button"
              className="link debug-advanced-toggle"
              onClick={() => setShowAdvanced((value) => !value)}
            >
              {showAdvanced ? 'Less' : 'More…'}
            </button>
          </div>
        </form>
      )}

      <Section
        title="VARIABLES"
        actions={
          <button
            title="Refresh variables"
            disabled={status !== 'stopped'}
            onClick={() => void refreshScopes()}
          >
            <Codicon name="refresh" />
          </button>
        }
      >
        <VariablesTree scopes={scopes} />
      </Section>

      <Section
        title="WATCH"
        actions={
          <>
            <button title="Add Expression" onClick={() => void addWatch()}>
              <Codicon name="add" />
            </button>
            <button
              title="Remove All Watches"
              disabled={watches.length === 0}
              onClick={() => {
                for (const watch of watches) {
                  removeWatch(watch.id);
                }
              }}
            >
              <Codicon name="clear-all" />
            </button>
          </>
        }
      >
        <WatchView />
      </Section>

      <Section
        title="CALL STACK"
        actions={
          status === 'running' ? (
            <button title="Pause" onClick={pauseExecution}>
              <Codicon name="debug-pause" />
            </button>
          ) : null
        }
      >
        <CallStackView />
      </Section>

      <Section
        title="BREAKPOINTS"
        count={breakpointCount}
        actions={
          <>
            <button title="Add Function Breakpoint" onClick={() => void addFunctionBreakpoint()}>
              <Codicon name="add" />
            </button>
            <button
              title="More Actions…"
              onClick={(event) => {
                const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
                breakpointMenu(rect.right, rect.bottom + 2);
              }}
            >
              <Codicon name="ellipsis" />
            </button>
          </>
        }
      >
        <BreakpointsView />
      </Section>
    </div>
  );
}
