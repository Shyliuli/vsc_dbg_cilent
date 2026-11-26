// AGENT SAFETY: 个人自用软件
import type { StackFrame } from '../dap/protocol.ts';
import type { DebugTarget } from '../../shared/types.ts';
import { basename } from './format.ts';
import { nextId, type GetState, type SetState } from './runtime.ts';
import type { ConsoleLineKind, StackFrameInfo } from './types.ts';

export const MAX_CONSOLE_LINES = 5000;
export const MAX_OUTPUT_LINES = 2000;

const STORAGE_KEY = 'gdb-client.debug-target.v1';

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createDebugHelpers(set: SetState, get: GetState) {
  function appendConsole(kind: ConsoleLineKind, text: string): void {
    if (text.length === 0) {
      return;
    }
    set((state) => ({
      consoleLines: [
        ...state.consoleLines,
        { id: nextId('line'), kind, text, time: Date.now() },
      ].slice(-MAX_CONSOLE_LINES),
    }));
  }

  function appendOutput(text: string, kind: 'info' | 'error' | 'console' = 'info'): void {
    set((state) => ({
      outputLines: [
        ...state.outputLines,
        { id: nextId('out'), kind, text, time: Date.now() },
      ].slice(-MAX_OUTPUT_LINES),
    }));
  }

  function notifyError(message: string, detail?: string): void {
    get().notify({ severity: 'error', message, detail });
  }

  function selectedFrame(): StackFrameInfo | undefined {
    const state = get();
    return state.frames.find((frame) => frame.id === state.selectedFrameId);
  }

  function promptInput(options: {
    title: string;
    placeholder?: string;
    prompt?: string;
    value?: string;
    allowEmpty?: boolean;
    onConfirm: (value: string) => void | Promise<void>;
  }): void {
    get().setQuickInput({
      title: options.title,
      placeholder: options.placeholder,
      prompt: options.prompt,
      value: options.value ?? '',
      onSubmit: (value) => {
        if (!options.allowEmpty && !value.trim()) {
          return;
        }
        get().setQuickInput(null);
        void options.onConfirm(value);
      },
    });
  }

  return { appendConsole, appendOutput, notifyError, selectedFrame, promptInput };
}

export type DebugHelpers = ReturnType<typeof createDebugHelpers>;

export function toStackFrameInfo(frame: StackFrame): StackFrameInfo {
  return {
    id: frame.id,
    name: frame.name,
    line: frame.line ?? 0,
    column: frame.column ?? 0,
    sourcePath: frame.source?.path,
    sourceName: frame.source?.name,
    instructionPointerReference: frame.instructionPointerReference,
    moduleId: frame.moduleId,
  };
}

export function targetLabel(target: DebugTarget): string {
  if (target.mode === 'remote') {
    const sym = target.program ? ` (${basename(target.program)})` : '';
    return `remote ${target.target}${sym}`;
  }
  return basename(target.program) || target.program;
}

/** Split an args string honoring single/double quotes and backslashes. */
export function splitArgs(input: string): string[] {
  const result: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let hasContent = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else current += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === '\\' && (input[i + 1] === '"' || input[i + 1] === '\\')) current += input[++i];
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasContent = true;
      continue;
    }
    if (ch === '\\' && i + 1 < input.length) {
      current += input[++i];
      hasContent = true;
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      if (hasContent) {
        result.push(current);
        current = '';
        hasContent = false;
      }
      continue;
    }
    current += ch;
    hasContent = true;
  }
  if (hasContent) {
    result.push(current);
  }
  return result;
}

export interface SavedTargetDraft {
  mode: 'local' | 'remote';
  program: string;
  argsText: string;
  cwd: string;
  stopAtEntry: boolean;
  useTerminal: boolean;
  remoteTarget: string;
  remoteProgram: string;
  gdbPath: string;
  setupCommandsText: string;
}

export const DEFAULT_TARGET_DRAFT: SavedTargetDraft = {
  mode: 'local',
  program: '',
  argsText: '',
  cwd: '',
  stopAtEntry: true,
  useTerminal: false,
  remoteTarget: '127.0.0.1:1234',
  remoteProgram: '',
  gdbPath: 'gdb',
  setupCommandsText: '',
};

export function loadSavedDraft(): SavedTargetDraft {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_TARGET_DRAFT };
    }
    const parsed = JSON.parse(raw) as Partial<SavedTargetDraft>;
    return { ...DEFAULT_TARGET_DRAFT, ...parsed };
  } catch {
    return { ...DEFAULT_TARGET_DRAFT };
  }
}

export function saveDraft(draft: SavedTargetDraft): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // Ignore storage quota / private mode errors.
  }
}

export function draftToDebugTarget(draft: SavedTargetDraft): DebugTarget {
  const gdbPath = draft.gdbPath.trim() || undefined;
  if (draft.mode === 'remote') {
    const target = draft.remoteTarget.trim();
    if (!target) {
      throw new Error('Remote target (e.g. 127.0.0.1:1234) is required.');
    }
    const setupCommands = draft.setupCommandsText
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    return {
      mode: 'remote',
      target,
      program: draft.remoteProgram.trim() || undefined,
      gdbPath,
      setupCommands: setupCommands.length > 0 ? setupCommands : undefined,
    };
  }
  const program = draft.program.trim();
  if (!program) {
    throw new Error('Program binary path is required.');
  }
  return {
    mode: 'local',
    program,
    args: splitArgs(draft.argsText),
    cwd: draft.cwd.trim() || undefined,
    stopAtEntry: draft.stopAtEntry,
    useTerminal: draft.useTerminal,
    gdbPath,
  };
}
