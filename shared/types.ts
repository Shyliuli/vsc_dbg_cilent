// AGENT SAFETY: 个人自用软件
/**
 * Types shared by the Node backend and the browser front end.
 * Keep this module free of runtime code and Node-only imports.
 */

export interface FileEntry {
  name: string;
  /** Workspace-relative path. */
  path: string;
  type: 'file' | 'directory';
  size: number;
}

export interface FileContent {
  path: string;
  content: string;
  language: string;
  size: number;
  mtimeMs: number;
  binary: boolean;
}

export type DebugTarget =
  | {
      mode: 'local';
      program: string;
      args: string[];
      cwd?: string;
      stopAtEntry: boolean;
      useTerminal: boolean;
      gdbPath?: string;
    }
  | {
      mode: 'remote';
      /** Remote target address, e.g. 127.0.0.1:1234 or :1234 */
      target: string;
      /** Optional local ELF with symbols (e.g. vmlinux or firmware.elf). */
      program?: string;
      gdbPath?: string;
      setupCommands?: string[];
    };

export interface EnvironmentInfo {
  gdbPath: string;
  version: string | null;
  available: boolean;
  error?: string;
  platform: string;
  arch: string;
  node: string;
}

export interface WorkspaceInfo {
  root: string | null;
  name: string | null;
}

export interface FsEntry {
  name: string;
  path: string;
  type: 'file' | 'directory';
}

export interface FsListResult {
  dir: string;
  parent: string | null;
  home: string;
  entries: FsEntry[];
}

/** Transport-level request that spawns gdb for one WebSocket connection. */
export interface StartSessionRequest {
  mode?: 'local' | 'remote';
  gdbPath?: string;
  gdbArgs?: string[];
  program?: string;
  cwd?: string;
  /** Allocate a pty and expose it for `set inferior-tty`. */
  terminal?: TerminalOptions;
}

export interface TerminalOptions {
  cols?: number;
  rows?: number;
}

export type ControlEvent =
  | 'started'
  | 'error'
  | 'gdbStderr'
  | 'gdbExited'
  | 'trace'
  | 'terminalData'
  | 'terminalExit'
  | 'terminalError';

export interface ControlMessage {
  type: 'control';
  event: ControlEvent;
  body?: any;
}

export interface TraceEntry {
  time: string;
  direction: 'client' | 'adapter' | 'stderr';
  message: unknown;
}
