// AGENT SAFETY: 个人自用软件
import { extractAddress } from '../dap/client.ts';
import type { DisassembledInstruction } from '../dap/protocol.ts';
import { errorText, MAX_OUTPUT_LINES, type DebugHelpers } from './helpers.ts';
import {
  beginEval,
  endEval,
  getActiveClient,
  nextId,
  type GetState,
  type SetState,
} from './runtime.ts';
import type { EditorTab, InstructionInfo, StackFrameInfo } from './types.ts';

const DISASSEMBLY_PAGE = 200;
const MEMORY_PAGE_BYTES = 256;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const block = 0x8000;
  for (let index = 0; index < bytes.length; index += block) {
    binary += String.fromCharCode(...bytes.subarray(index, index + block));
  }
  return btoa(binary);
}

function base64ToHex(base64: string): string {
  const binary = atob(base64);
  let hex = '';
  for (let index = 0; index < binary.length; index++) {
    hex += binary.charCodeAt(index).toString(16).padStart(2, '0');
  }
  return hex;
}

function instructionFromDap(instruction: DisassembledInstruction): InstructionInfo {
  return {
    address: instruction.address,
    instruction: instruction.instruction,
    instructionBytes: instruction.instructionBytes,
    symbol: instruction.symbol,
    sourcePath: instruction.location?.path,
    sourceName: instruction.location?.name,
    line: instruction.line,
  };
}

function nextAddressOf(instructions: InstructionInfo[]): string | undefined {
  const last = instructions[instructions.length - 1];
  if (!last) {
    return undefined;
  }
  const bytes = last.instructionBytes ? Math.max(1, Math.floor(last.instructionBytes.length / 2)) : 4;
  try {
    return '0x' + (BigInt(last.address) + BigInt(bytes)).toString(16);
  } catch {
    return undefined;
  }
}

export function createViewActions(
  set: SetState,
  get: GetState,
  helpers: DebugHelpers,
  refExpressions: Map<number, string>,
) {
  let terminalPending: string[] = [];
  let terminalFlushTimer: ReturnType<typeof setTimeout> | null = null;

  function enqueueTerminalChunk(base64: string): void {
    terminalPending.push(base64);
    if (terminalFlushTimer !== null) {
      return;
    }
    terminalFlushTimer = setTimeout(() => {
      terminalFlushTimer = null;
      const pending = terminalPending;
      terminalPending = [];
      if (pending.length === 0) {
        return;
      }
      set((state) => {
        let chunks = state.terminal.chunks.concat(pending);
        let epoch = state.terminal.epoch;
        if (chunks.length > 20000) {
          chunks = [];
          epoch += 1;
        }
        return { terminal: { ...state.terminal, chunks, epoch } };
      });
    }, 16);
  }

  function resetTerminalPending(): void {
    terminalPending = [];
    if (terminalFlushTimer !== null) {
      clearTimeout(terminalFlushTimer);
      terminalFlushTimer = null;
    }
  }

  async function executeConsoleCommand(text: string): Promise<void> {
    const command = text.trim();
    if (!command) {
      return;
    }
    helpers.appendConsole('input', command);
    const dap = getActiveClient();
    const status = get().status;
    if (!dap || status === 'inactive' || status === 'error') {
      helpers.appendConsole('error', 'No active debug session.');
      return;
    }
    if (status === 'running' || status === 'initializing') {
      helpers.appendConsole('error', 'The program is running. Pause it before evaluating expressions.');
      return;
    }
    const frameId = get().selectedFrameId ?? undefined;
    beginEval();
    try {
      try {
        const response = await dap.request<{ result: string; variablesReference: number }>(
          'evaluate',
          { expression: command, frameId, context: 'variables' },
          15000,
        );
        if (response.variablesReference > 0) {
          refExpressions.set(response.variablesReference, command);
        }
        helpers.appendConsole('result', String(response.result));
        return;
      } catch {
        // Fall through to gdb command interpreter.
      }
      try {
        const response = await dap.request<{ result: string }>(
          'evaluate',
          { expression: command, frameId, context: 'repl' },
          15000,
        );
        const output = String(response.result ?? '');
        helpers.appendConsole('result', output.length > 0 ? output : '(no output)');
      } catch (error) {
        helpers.appendConsole('error', errorText(error));
      }
    } finally {
      endEval();
    }
  }

  function sendTerminalInput(data: Uint8Array): void {
    const dap = getActiveClient();
    if (!dap || !get().terminal.available) {
      return;
    }
    dap.control('terminalInput', { data: bytesToBase64(data) });
  }

  function resizeTerminal(cols: number, rows: number): void {
    const dap = getActiveClient();
    if (!dap || !get().terminal.available) {
      return;
    }
    dap.control('terminalResize', { cols, rows });
  }

  function clearTerminal(): void {
    resetTerminalPending();
    set((state) => ({
      terminal: { ...state.terminal, chunks: [], epoch: state.terminal.epoch + 1 },
    }));
  }

  function updateMemoryTab(tabId: string, patch: Partial<NonNullable<EditorTab['memory']>>): void {
    set((state) => ({
      editorTabs: state.editorTabs.map((tab) =>
        tab.id === tabId && tab.memory ? { ...tab, memory: { ...tab.memory, ...patch } } : tab,
      ),
    }));
  }

  async function reloadMemory(tabId: string, address?: string): Promise<void> {
    const tab = get().editorTabs.find((entry) => entry.id === tabId);
    if (!tab?.memory) {
      return;
    }
    const target = address ?? tab.memory.address;
    if (!target) {
      updateMemoryTab(tabId, { error: 'Enter a memory address first.' });
      return;
    }
    const dap = getActiveClient();
    if (!dap) {
      updateMemoryTab(tabId, { error: 'No active debug session.' });
      return;
    }
    updateMemoryTab(tabId, { loading: true, error: undefined, address: target });
    try {
      const response = await dap.request<{ address: string; data: string }>(
        'readMemory',
        { memoryReference: target, count: MEMORY_PAGE_BYTES },
        10000,
      );
      updateMemoryTab(tabId, {
        address: response.address ?? target,
        bytes: base64ToHex(response.data ?? ''),
        loading: false,
        error: undefined,
      });
    } catch (error) {
      updateMemoryTab(tabId, { loading: false, error: errorText(error) });
    }
  }

  async function setMemoryAddress(tabId: string, expression: string): Promise<void> {
    const value = expression.trim();
    if (!value) {
      return;
    }
    if (/^0x[0-9a-fA-F]+$/.test(value) || /^[0-9]+$/.test(value)) {
      await reloadMemory(tabId, value);
      return;
    }
    const dap = getActiveClient();
    if (!dap || get().status !== 'stopped') {
      updateMemoryTab(tabId, { error: 'Pause the program before evaluating an address expression.' });
      return;
    }
    try {
      const response = await dap.request<{ result: string }>(
        'evaluate',
        {
          expression: `(void*)(${value})`,
          frameId: get().selectedFrameId ?? undefined,
          context: 'variables',
        },
        10000,
      );
      const address = extractAddress(String(response.result));
      if (!address) {
        throw new Error(`"${value}" did not evaluate to an address (${response.result})`);
      }
      await reloadMemory(tabId, address);
    } catch (error) {
      updateMemoryTab(tabId, { error: errorText(error) });
    }
  }

  async function resolveFunctionStart(frame: StackFrameInfo): Promise<string | null> {
    const dap = getActiveClient();
    if (!dap) {
      return null;
    }
    try {
      const symbol = frame.name.replace(/'/g, "\\'");
      const response = await dap.request<{ result: string }>(
        'evaluate',
        { expression: `(void*)'${symbol}'`, frameId: frame.id, context: 'variables' },
        5000,
      );
      return extractAddress(String(response.result));
    } catch {
      return null;
    }
  }

  function updateDisassemblyTab(
    tabId: string,
    patch: Partial<NonNullable<EditorTab['disassembly']>>,
  ): void {
    set((state) => ({
      editorTabs: state.editorTabs.map((tab) =>
        tab.id === tabId && tab.disassembly
          ? { ...tab, disassembly: { ...tab.disassembly, ...patch } }
          : tab,
      ),
    }));
  }

  async function loadDisassembly(tabId: string, explicitAddress?: string): Promise<void> {
    const tab = get().editorTabs.find((entry) => entry.id === tabId);
    if (!tab?.disassembly) {
      return;
    }
    const dap = getActiveClient();
    if (!dap || get().status !== 'stopped') {
      updateDisassemblyTab(tabId, {
        loading: false,
        error: 'The disassembly view is available while the program is paused.',
      });
      return;
    }
    updateDisassemblyTab(tabId, { loading: true, error: undefined });
    const frame = helpers.selectedFrame();
    let base = explicitAddress;
    if (!base && frame) {
      base = (await resolveFunctionStart(frame)) ?? frame.instructionPointerReference;
    }
    if (!base) {
      updateDisassemblyTab(tabId, {
        loading: false,
        error: 'No instruction address is available. Select a stack frame first.',
      });
      return;
    }
    try {
      const response = await dap.request<{ instructions: DisassembledInstruction[] }>(
        'disassemble',
        { memoryReference: base, offset: 0, instructionOffset: 0, instructionCount: DISASSEMBLY_PAGE },
        20000,
      );
      const instructions = response.instructions.map(instructionFromDap);
      updateDisassemblyTab(tabId, {
        base,
        pc: frame?.instructionPointerReference,
        instructions,
        nextAddress: nextAddressOf(instructions),
        hasMore: instructions.length === DISASSEMBLY_PAGE,
        loading: false,
        error: undefined,
      });
    } catch (error) {
      updateDisassemblyTab(tabId, { loading: false, error: errorText(error) });
    }
  }

  async function loadMoreDisassembly(tabId: string): Promise<void> {
    const tab = get().editorTabs.find((entry) => entry.id === tabId);
    const dap = getActiveClient();
    if (!tab?.disassembly?.nextAddress || !dap) {
      return;
    }
    updateDisassemblyTab(tabId, { loading: true });
    try {
      const response = await dap.request<{ instructions: DisassembledInstruction[] }>(
        'disassemble',
        {
          memoryReference: tab.disassembly.nextAddress,
          offset: 0,
          instructionOffset: 0,
          instructionCount: DISASSEMBLY_PAGE,
        },
        20000,
      );
      set((state) => ({
        editorTabs: state.editorTabs.map((entry) => {
          if (entry.id !== tabId || !entry.disassembly) {
            return entry;
          }
          const existing = new Set(entry.disassembly.instructions.map((ins) => ins.address));
          const appended = response.instructions
            .map(instructionFromDap)
            .filter((ins) => !existing.has(ins.address));
          return {
            ...entry,
            disassembly: {
              ...entry.disassembly,
              instructions: [...entry.disassembly.instructions, ...appended],
              nextAddress: nextAddressOf(appended),
              hasMore: response.instructions.length === DISASSEMBLY_PAGE,
              loading: false,
            },
          };
        }),
      }));
    } catch (error) {
      updateDisassemblyTab(tabId, { loading: false, error: errorText(error) });
    }
  }

  async function openDisassemblyView(options?: { address?: string }): Promise<void> {
    let tab = get().editorTabs.find((entry) => entry.kind === 'disassembly');
    if (!tab) {
      tab = {
        id: nextId('disassembly'),
        kind: 'disassembly',
        title: 'Disassembly',
        pinned: true,
        dirty: false,
        disassembly: { instructions: [], hasMore: false, loading: true, follow: true },
      };
      set((state) => ({ editorTabs: [...state.editorTabs, tab as EditorTab], activeTabId: tab!.id }));
    } else {
      set({ activeTabId: tab.id });
    }
    await loadDisassembly(tab.id, options?.address);
  }

  async function openMemoryView(options?: { address?: string; label?: string }): Promise<void> {
    let tab = get().editorTabs.find((entry) => entry.kind === 'memory');
    if (!tab) {
      tab = {
        id: nextId('memory'),
        kind: 'memory',
        title: 'Memory',
        pinned: true,
        dirty: false,
        memory: { address: options?.address ?? '', bytes: '', loading: false, label: options?.label },
      };
      set((state) => ({ editorTabs: [...state.editorTabs, tab as EditorTab], activeTabId: tab!.id }));
    } else {
      set({ activeTabId: tab.id });
      if (options?.address) {
        updateMemoryTab(tab.id, {
          address: options.address,
          label: options.label ?? tab.memory?.label,
        });
      }
    }
    if (options?.address) {
      await reloadMemory(tab.id, options.address);
      return;
    }
    const dap = getActiveClient();
    let address: string | null = null;
    if (dap && get().status === 'stopped') {
      for (const expression of ['$sp', '$rsp', '$r1']) {
        try {
          const response = await dap.request<{ result: string }>(
            'evaluate',
            { expression, frameId: get().selectedFrameId ?? undefined, context: 'variables' },
            5000,
          );
          address = extractAddress(String(response.result));
          if (address) break;
        } catch {
          // Try next stack pointer name.
        }
      }
    }
    if (!address) {
      updateMemoryTab(tab.id, {
        loading: false,
        error: 'No address to show. Enter a hex address or pause with a stack frame selected.',
      });
      return;
    }
    await reloadMemory(tab.id, address);
  }

  async function showDapTrace(): Promise<void> {
    const dap = getActiveClient();
    if (!dap) {
      get().notify({ severity: 'info', message: 'Start a debug session to inspect the DAP trace.' });
      return;
    }
    try {
      const entries = (await dap.requestTrace()) as Array<{
        time: string;
        direction: string;
        message: unknown;
      }>;
      const lines = entries.map((entry) => {
        const body =
          typeof entry.message === 'string' ? entry.message.trim() : JSON.stringify(entry.message);
        return `${entry.time} [${entry.direction}] ${body}`;
      });
      set((state) => ({
        panelVisible: true,
        panelTab: 'output',
        outputLines: [
          ...state.outputLines,
          { id: nextId('out'), kind: 'console' as const, text: '', time: Date.now() },
          ...lines.map((text) => ({ id: nextId('out'), kind: 'console' as const, text, time: Date.now() })),
        ].slice(-MAX_OUTPUT_LINES),
      }));
    } catch (error) {
      helpers.notifyError('Could not read the DAP trace', errorText(error));
    }
  }

  return {
    internal: {
      enqueueTerminalChunk,
      resetTerminalPending,
      loadDisassembly,
      reloadMemory,
    },
    actions: {
      executeConsoleCommand,
      clearConsole: () => set({ consoleLines: [] }),
      clearOutput: () => set({ outputLines: [] }),
      sendTerminalInput,
      resizeTerminal,
      clearTerminal,
      openDisassemblyView,
      openMemoryView,
      reloadMemory,
      setMemoryAddress,
      reloadDisassembly: (tabId: string) => loadDisassembly(tabId),
      loadMoreDisassembly,
      setDisassemblyFollow: (tabId: string, follow: boolean) =>
        updateDisassemblyTab(tabId, { follow }),
      showDapTrace,
    },
  };
}
