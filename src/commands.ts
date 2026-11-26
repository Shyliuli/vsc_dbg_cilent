// AGENT SAFETY: 个人自用软件
import { api } from './api.ts';
import { basename, dirname } from './debug/format.ts';
import { nextId } from './debug/runtime.ts';
import { useDebugStore } from './debug/store.ts';
import type { EditorTab } from './debug/types.ts';
import { openCommandPalette } from './ui/events.ts';

export interface AppCommand {
  id: string;
  label: string;
  category: string;
  keybinding?: string;
  run: () => void;
}

function activeSourceLocation(): { path: string; line: number } | null {
  const state = useDebugStore.getState();
  const tab = state.editorTabs.find((entry) => entry.id === state.activeTabId);
  if (!tab || tab.kind !== 'source' || !tab.path) {
    return null;
  }
  return { path: tab.path, line: state.editorCursor.line };
}

async function openFilePicker(): Promise<void> {
  const state = useDebugStore.getState();
  const root = state.workspace?.root ?? null;
  if (root) {
    try {
      const { files } = await api.files();
      state.setQuickInput({
        title: 'Go to File',
        placeholder: 'Search by file name',
        value: '',
        items: files.map((file) => ({
          label: basename(file),
          description: dirname(file),
          icon: 'file',
          action: () => {
            state.setQuickInput(null);
            void state.openSource(`${root}/${file}`, undefined, { pinned: true });
          },
        })),
        onSubmit: () => undefined,
      });
    } catch (error) {
      state.notify({
        severity: 'error',
        message: 'Could not list workspace files',
        detail: error instanceof Error ? error.message : String(error),
      });
    }
    return;
  }

  const dwarfFiles = state.dwarfSources;
  if (dwarfFiles.length === 0) {
    state.notify({
      severity: 'info',
      message: 'No files to search yet',
      detail: 'Open a project folder or start a debug session with DWARF symbols.',
    });
    return;
  }
  state.setQuickInput({
    title: 'Go to DWARF Source',
    placeholder: 'Search loaded source files',
    value: '',
    items: dwarfFiles.map((file) => ({
      label: basename(file),
      description: dirname(file),
      icon: 'file',
      action: () => {
        state.setQuickInput(null);
        void state.openSource(file, undefined, { pinned: true });
      },
    })),
    onSubmit: () => undefined,
  });
}

function promptOpenFolder(): void {
  const state = useDebugStore.getState();
  state.openFileBrowser({
    mode: 'directory',
    title: 'Open Project Folder',
    initialPath: state.workspace?.root ?? undefined,
    onSelect: (chosen) => {
      state.setSidebarView('explorer');
      void state.setWorkspaceRoot(chosen);
    },
  });
}

async function saveAllTabs(): Promise<void> {
  const state = useDebugStore.getState();
  for (const tab of state.editorTabs) {
    if (tab.dirty) {
      await state.saveTab(tab.id);
    }
  }
}

function openWelcomeTab(): void {
  const state = useDebugStore.getState();
  const existing = state.editorTabs.find((tab) => tab.kind === 'welcome');
  if (existing) {
    state.activateTab(existing.id);
    return;
  }
  const tab: EditorTab = {
    id: nextId('tab'),
    kind: 'welcome',
    title: 'Welcome',
    pinned: true,
    dirty: false,
  };
  useDebugStore.setState({ editorTabs: [...state.editorTabs, tab], activeTabId: tab.id });
}

function withActiveSource(
  run: (location: { path: string; line: number }) => void,
  commandLabel: string,
): void {
  const location = activeSourceLocation();
  if (!location) {
    useDebugStore.getState().notify({
      severity: 'info',
      message: `${commandLabel} needs an open source file.`,
    });
    return;
  }
  run(location);
}

export function getCommands(): AppCommand[] {
  const store = () => useDebugStore.getState();
  return [
    {
      id: 'run.startOrContinue',
      label: 'Start Debugging / Continue',
      category: 'Run',
      keybinding: 'F5',
      run: () => {
        const state = store();
        if (state.status === 'stopped') {
          state.continueExecution();
        } else if (state.status === 'inactive' || state.status === 'error' || state.status === 'terminated') {
          void state.startDebugging();
        }
      },
    },
    { id: 'run.stop', label: 'Stop / Disconnect Debugging', category: 'Run', keybinding: 'Shift+F5', run: () => void store().stopDebugging() },
    { id: 'run.restart', label: 'Restart Debugging', category: 'Run', keybinding: 'Ctrl+Shift+F5', run: () => void store().restartDebugging() },
    { id: 'run.pause', label: 'Pause', category: 'Run', keybinding: 'F6', run: () => store().pauseExecution() },
    { id: 'run.stepOver', label: 'Step Over', category: 'Run', keybinding: 'F10', run: () => store().stepOver() },
    { id: 'run.stepInto', label: 'Step Into', category: 'Run', keybinding: 'F11', run: () => store().stepInto() },
    { id: 'run.stepOut', label: 'Step Out', category: 'Run', keybinding: 'Shift+F11', run: () => store().stepOut() },
    {
      id: 'run.runToCursor',
      label: 'Run to Cursor',
      category: 'Run',
      keybinding: 'Ctrl+F10',
      run: () =>
        withActiveSource((loc) => void store().runToCursor(loc.path, loc.line), 'Run to Cursor'),
    },
    {
      id: 'debug.toggleBreakpoint',
      label: 'Toggle Breakpoint',
      category: 'Debug',
      keybinding: 'F9',
      run: () =>
        withActiveSource((loc) => void store().toggleBreakpoint(loc.path, loc.line), 'Toggle Breakpoint'),
    },
    {
      id: 'debug.addConditionalBreakpoint',
      label: 'Add Conditional Breakpoint',
      category: 'Debug',
      run: () =>
        withActiveSource(
          (loc) => void store().addConditionalBreakpoint(loc.path, loc.line),
          'Add Conditional Breakpoint',
        ),
    },
    {
      id: 'debug.addLogpoint',
      label: 'Add Logpoint',
      category: 'Debug',
      run: () =>
        withActiveSource((loc) => void store().addLogpoint(loc.path, loc.line), 'Add Logpoint'),
    },
    { id: 'debug.addFunctionBreakpoint', label: 'Add Function Breakpoint', category: 'Debug', run: () => void store().addFunctionBreakpoint() },
    { id: 'debug.addDataBreakpoint', label: 'Add Data Breakpoint', category: 'Debug', run: () => void store().promptAddDataBreakpoint() },
    { id: 'debug.removeAllDataBreakpoints', label: 'Remove All Data Breakpoints', category: 'Debug', run: () => void store().removeAllDataBreakpoints() },
    { id: 'debug.removeAllBreakpoints', label: 'Remove All Breakpoints', category: 'Debug', run: () => void store().removeAllBreakpoints() },
    { id: 'debug.enableAllBreakpoints', label: 'Enable All Breakpoints', category: 'Debug', run: () => void store().setAllBreakpointsEnabled(true) },
    { id: 'debug.disableAllBreakpoints', label: 'Disable All Breakpoints', category: 'Debug', run: () => void store().setAllBreakpointsEnabled(false) },
    { id: 'debug.openDisassembly', label: 'Open Disassembly View', category: 'Debug', run: () => void store().openDisassemblyView() },
    { id: 'debug.viewMemory', label: 'View Memory', category: 'Debug', run: () => void store().openMemoryView() },
    {
      id: 'debug.clearConsole',
      label: 'Clear Debug Console',
      category: 'Debug',
      run: () => {
        store().clearConsole();
        store().setPanelTab('debugConsole');
      },
    },
    { id: 'debug.showTrace', label: 'Show DAP Trace', category: 'Debug', run: () => void store().showDapTrace() },
    {
      id: 'debug.toggleInlineValues',
      label: 'Toggle Inline Values',
      category: 'Debug',
      run: () => store().setInlineValuesEnabled(!store().inlineValuesEnabled),
    },
    { id: 'file.openFolder', label: 'Open Project Folder…', category: 'File', run: () => promptOpenFolder() },
    { id: 'file.save', label: 'Save', category: 'File', keybinding: 'Ctrl+S', run: () => void store().saveActiveTab() },
    { id: 'file.saveAll', label: 'Save All', category: 'File', run: () => void saveAllTabs() },
    {
      id: 'file.closeEditor',
      label: 'Close Editor',
      category: 'File',
      keybinding: 'Ctrl+W',
      run: () => {
        const state = store();
        if (state.activeTabId) state.closeTab(state.activeTabId);
      },
    },
    { id: 'file.closeAllEditors', label: 'Close All Editors', category: 'File', run: () => store().closeAllTabs() },
    { id: 'view.explorer', label: 'Explorer', category: 'View', keybinding: 'Ctrl+Shift+E', run: () => store().setSidebarView('explorer') },
    { id: 'view.debug', label: 'Run and Debug', category: 'View', keybinding: 'Ctrl+Shift+D', run: () => store().setSidebarView('debug') },
    { id: 'view.debugConsole', label: 'Debug Console', category: 'View', keybinding: 'Ctrl+Shift+Y', run: () => store().setPanelTab('debugConsole') },
    { id: 'view.output', label: 'Output', category: 'View', run: () => store().setPanelTab('output') },
    { id: 'view.terminal', label: 'Terminal', category: 'View', run: () => store().setPanelTab('terminal') },
    { id: 'view.togglePanel', label: 'Toggle Panel', category: 'View', keybinding: 'Ctrl+`', run: () => store().togglePanel() },
    { id: 'view.toggleSidebar', label: 'Toggle Primary Side Bar', category: 'View', keybinding: 'Ctrl+B', run: () => store().toggleSidebar() },
    { id: 'view.commandPalette', label: 'Command Palette', category: 'View', keybinding: 'Ctrl+Shift+P', run: () => openCommandPalette() },
    { id: 'view.welcome', label: 'Welcome', category: 'View', run: () => openWelcomeTab() },
    { id: 'go.file', label: 'Go to File…', category: 'Go', keybinding: 'Ctrl+P', run: () => void openFilePicker() },
    {
      id: 'help.about',
      label: 'About gdb-client',
      category: 'Help',
      run: () => {
        const state = store();
        state.notify({
          severity: 'info',
          message: 'gdb-client 0.1.0',
          detail: [
            state.environment?.version ?? 'gdb not found',
            'Debug Adapter Protocol over gdb --interpreter=dap',
          ].join('\n'),
        });
      },
    },
    {
      id: 'help.shortcuts',
      label: 'Keyboard Shortcuts',
      category: 'Help',
      run: () => {
        const shortcuts = getCommands()
          .filter((command) => command.keybinding)
          .map((command) => ({
            label: command.keybinding as string,
            description: command.label,
            action: () => store().setQuickInput(null),
          }));
        store().setQuickInput({
          title: 'Keyboard Shortcuts',
          placeholder: 'Debugger shortcuts',
          value: '',
          items: shortcuts,
          onSubmit: () => undefined,
        });
      },
    },
  ];
}

export function runCommand(id: string): void {
  const command = getCommands().find((entry) => entry.id === id);
  if (command) {
    command.run();
  }
}

export function commandById(id: string): AppCommand | undefined {
  return getCommands().find((entry) => entry.id === id);
}
