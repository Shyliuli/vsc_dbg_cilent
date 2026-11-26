// AGENT SAFETY: 个人自用软件
import type {
  Capabilities,
  DisassembledInstruction,
  Scope,
  StackFrame,
  Thread,
  Variable,
} from '../dap/protocol.ts';
import type { DebugTarget, FileEntry, TraceEntry, WorkspaceInfo } from '../../shared/types.ts';
import type { WatchpointAccess } from '../../shared/watchpoints.ts';
import type { DebugController } from './controller.ts';
import type { SavedTargetDraft } from './helpers.ts';

export type SessionStatus =
  | 'inactive'
  | 'initializing'
  | 'running'
  | 'stopped'
  | 'terminated'
  | 'error';

export type StopKind =
  | 'entry'
  | 'breakpoint'
  | 'data breakpoint'
  | 'step'
  | 'pause'
  | 'exception'
  | 'signal'
  | 'other';

export interface SourceBreakpoint {
  id: string;
  path: string;
  line: number;
  enabled: boolean;
  verified: boolean;
  message?: string;
  condition?: string;
  hitCondition?: string;
  logMessage?: string;
  adapterId?: number;
  instructionReference?: string;
  temporary?: boolean;
}

export interface FunctionBreakpoint {
  id: string;
  name: string;
  enabled: boolean;
  verified: boolean;
  message?: string;
  condition?: string;
  hitCondition?: string;
  adapterId?: number;
}

export interface InstructionBreakpoint {
  id: string;
  instructionReference: string;
  offset?: number;
  enabled: boolean;
  verified: boolean;
  message?: string;
  condition?: string;
  hitCondition?: string;
  adapterId?: number;
  sourcePath?: string;
  line?: number;
}

export interface DataBreakpoint {
  id: string;
  expression: string;
  access: WatchpointAccess;
  enabled: boolean;
  verified: boolean;
  message?: string;
  adapterId?: number;
  sourcePath?: string;
  line?: number;
}

export interface ExceptionFilterState {
  filter: string;
  label: string;
  enabled: boolean;
  supportsCondition: boolean;
  condition?: string;
  adapterId?: number;
}

export interface ThreadInfo {
  id: number;
  name: string;
}

export interface StackFrameInfo {
  id: number;
  name: string;
  line: number;
  column: number;
  sourcePath?: string;
  sourceName?: string;
  instructionPointerReference?: string;
  moduleId?: number | string;
}

export interface ScopeInfo {
  name: string;
  hint?: string;
  variablesReference: number;
  namedVariables?: number;
  indexedVariables?: number;
  expensive: boolean;
}

export interface VariableNode {
  key: string;
  name: string;
  value: string;
  type?: string;
  variablesReference: number;
  namedVariables?: number;
  indexedVariables?: number;
  memoryReference?: string;
  parentRef: number;
  expression: string;
}

export interface VariablesPage {
  nodes: VariableNode[];
  start: number;
  hasMore: boolean;
  loading: boolean;
  error?: string;
}

export interface WatchItem {
  id: string;
  expression: string;
  value?: string;
  type?: string;
  variablesReference?: number;
  error?: string;
  evaluating: boolean;
}

export interface InlineValue {
  path: string;
  name: string;
  value: string;
  type?: string;
  line: number;
  startColumn: number;
  endColumn: number;
}

export type ConsoleLineKind = 'input' | 'stdout' | 'stderr' | 'console' | 'info' | 'error' | 'result';

export interface ConsoleLine {
  id: string;
  kind: ConsoleLineKind;
  text: string;
  time: number;
}

export interface NotificationAction {
  label: string;
  action: () => void;
}

export interface Notification {
  id: string;
  severity: 'info' | 'warning' | 'error';
  message: string;
  detail?: string;
  actions?: NotificationAction[];
}

export interface ContextMenuItem {
  label?: string;
  keybinding?: string;
  disabled?: boolean;
  separator?: boolean;
  action?: () => void;
}

export interface ContextMenuState {
  x: number;
  y: number;
  items: ContextMenuItem[];
}

export interface QuickPickItem {
  label: string;
  description?: string;
  detail?: string;
  icon?: string;
  action: () => void;
}

export interface QuickInputState {
  title: string;
  prompt?: string;
  placeholder?: string;
  value: string;
  items?: QuickPickItem[];
  validate?: (value: string) => string | null;
  onSubmit: (value: string) => void;
}

export interface FileBrowserState {
  mode: 'file' | 'directory';
  title: string;
  initialPath?: string;
  onSelect: (path: string) => void;
}

export interface InstructionInfo {
  address: string;
  instruction: string;
  instructionBytes?: string;
  symbol?: string;
  sourcePath?: string;
  sourceName?: string;
  line?: number;
}

export interface DisassemblyState {
  base?: string;
  pc?: string;
  instructions: InstructionInfo[];
  nextAddress?: string;
  hasMore: boolean;
  loading: boolean;
  error?: string;
  follow: boolean;
}

export interface MemoryState {
  address: string;
  bytes: string;
  loading: boolean;
  error?: string;
  label?: string;
}

export type EditorTabKind = 'source' | 'disassembly' | 'memory' | 'welcome';

export interface EditorTab {
  id: string;
  kind: EditorTabKind;
  title: string;
  path?: string;
  pinned: boolean;
  dirty: boolean;
  disassembly?: DisassemblyState;
  memory?: MemoryState;
}

export interface TerminalState {
  available: boolean;
  slavePath: string | null;
  chunks: string[];
  epoch: number;
  exited: boolean;
  error: string | null;
  enabled: boolean;
}

export interface RevealRequest {
  path: string;
  line: number;
  column?: number;
  token: number;
}

export type PanelTab = 'output' | 'debugConsole' | 'terminal';

export interface DebugState {
  bootstrapped: boolean;
  workspace: WorkspaceInfo | null;
  environment: { gdbPath: string; version: string | null; available: boolean } | null;

  // session
  status: SessionStatus;
  activeTarget: DebugTarget | null;
  targetDraft: SavedTargetDraft;
  capabilities: Capabilities | null;
  sessionError: string | null;
  exitCode: number | null;
  processId: number | null;
  statusMessage: string | null;

  // execution state
  stopKind: StopKind | null;
  stopReason: string | null;
  stopDescription: string | null;
  threads: ThreadInfo[];
  currentThreadId: number | null;
  frames: StackFrameInfo[];
  framesHasMore: boolean;
  selectedFrameId: number | null;
  scopes: ScopeInfo[];
  variables: Record<string, VariablesPage>;
  expandedRefs: Record<string, boolean>;
  watches: WatchItem[];
  inlineValues: InlineValue[];

  // breakpoints
  breakpoints: Record<string, SourceBreakpoint[]>;
  functionBreakpoints: FunctionBreakpoint[];
  instructionBreakpoints: InstructionBreakpoint[];
  dataBreakpoints: DataBreakpoint[];
  exceptionFilters: ExceptionFilterState[];
  hitDataBreakpointId: string | null;

  // console, output, notifications, terminal
  consoleLines: ConsoleLine[];
  outputLines: ConsoleLine[];
  notifications: Notification[];
  terminal: TerminalState;

  // workbench layout
  sidebarView: 'explorer' | 'debug';
  sidebarVisible: boolean;
  sidebarWidth: number;
  panelVisible: boolean;
  panelTab: PanelTab;
  panelHeight: number;
  editorTabs: EditorTab[];
  activeTabId: string | null;
  editorCursor: { line: number; column: number };
  focusedFile: string | null;
  revealLine: RevealRequest | null;
  inlineValuesEnabled: boolean;
  quickInput: QuickInputState | null;
  fileBrowser: FileBrowserState | null;
  contextMenu: ContextMenuState | null;

  // explorer (workspace folder + DWARF fallback)
  explorerEntries: Record<string, FileEntry[]>;
  explorerExpanded: Record<string, boolean>;
  explorerLoading: Record<string, boolean>;
  dwarfSources: string[];
  dwarfShowSystem: boolean;

  // editor text buffers
  sourceContents: Record<string, string>;
  dirtyFiles: Record<string, boolean>;
  dapTrace: TraceEntry[];
}

export interface StoreActions {
  bootstrap(): Promise<void>;
  notify(notification: Omit<Notification, 'id'>): void;
  dismissNotification(id: string): void;
  setContextMenu(menu: ContextMenuState | null): void;
  setQuickInput(input: QuickInputState | null): void;
  openFileBrowser(options: FileBrowserState): void;
  closeFileBrowser(): void;

  setSidebarView(view: 'explorer' | 'debug'): void;
  toggleSidebar(): void;
  togglePanel(tab?: PanelTab): void;
  setPanelTab(tab: PanelTab): void;
  setSidebarWidth(width: number): void;
  setPanelHeight(height: number): void;
  setEditorCursor(line: number, column: number): void;
  setInlineValuesEnabled(enabled: boolean): void;

  updateTargetDraft(patch: Partial<SavedTargetDraft>): void;
  setWorkspaceRoot(root: string | null): Promise<void>;
  setDwarfShowSystem(show: boolean): void;

  loadDirectory(path: string): Promise<void>;
  toggleDirectory(path: string): Promise<void>;
  refreshExplorer(): Promise<void>;
  collapseExplorer(): void;

  openSource(path: string, line?: number, options?: { pinned?: boolean }): Promise<void>;
  activateTab(id: string): void;
  closeTab(id: string): void;
  closeOtherTabs(id: string): void;
  closeAllTabs(): void;
  setTabDirty(id: string, dirty: boolean): void;
  saveTab(id: string): Promise<void>;
  saveActiveTab(): Promise<void>;
  updateSourceContent(path: string, content: string, dirty: boolean): void;
}

export type DebugStore = DebugState & StoreActions & DebugController;

export type { Capabilities, Thread, StackFrame, Scope, Variable, DisassembledInstruction };
