// AGENT SAFETY: 个人自用软件
import type { DapClient } from '../dap/client.ts';
import {
  WATCHPOINT_ACCESS,
  parseWatchpointList,
  parseWatchpointNumber,
  watchpointAccessLabel,
  watchpointCommand,
  type WatchpointAccess,
} from '../../shared/watchpoints.ts';
import { errorText, type DebugHelpers } from './helpers.ts';
import { getActiveClient, nextId, type GetState, type SetState } from './runtime.ts';
import type { DataBreakpoint } from './types.ts';

export function createWatchpointActions(set: SetState, get: GetState, helpers: DebugHelpers) {
  function requirePaused(action: string): boolean {
    if (get().status !== 'stopped') {
      get().notify({
        severity: 'warning',
        message: `Pause the program to ${action} data breakpoints.`,
      });
      return false;
    }
    return true;
  }

  async function createWatchpointNumber(
    dap: DapClient,
    expression: string,
    access: WatchpointAccess,
  ): Promise<number> {
    const response = await dap.request<{ result: string }>(
      'evaluate',
      { expression: watchpointCommand(access, expression), context: 'repl' },
      15000,
    );
    const output = String(response.result ?? '');
    let number = parseWatchpointNumber(output);
    if (number === null) {
      const info = await dap.request<{ result: string }>(
        'evaluate',
        { expression: 'info watchpoints', context: 'repl' },
        15000,
      );
      number = parseWatchpointList(String(info.result ?? ''), expression);
    }
    if (number === null) {
      throw new Error(output.trim() || `gdb did not report a watchpoint number for "${expression}"`);
    }
    if (output.trim().length > 0) {
      helpers.appendConsole('console', output.trim());
    }
    return number;
  }

  async function addDataBreakpoint(expression: string, access: WatchpointAccess): Promise<void> {
    const target = expression.trim();
    if (!target || !requirePaused('create')) {
      return;
    }
    const dap = getActiveClient();
    if (!dap) {
      return;
    }
    const existing = get().dataBreakpoints.find(
      (bp) => bp.expression === target && bp.access === access,
    );
    if (existing?.enabled && existing.verified) {
      get().notify({ severity: 'info', message: `A data breakpoint for "${target}" already exists.` });
      return;
    }
    try {
      const number = await createWatchpointNumber(dap, target, access);
      const frame = helpers.selectedFrame();
      const item: DataBreakpoint = {
        id: existing?.id ?? nextId('data'),
        expression: target,
        access,
        enabled: true,
        verified: true,
        adapterId: number,
        sourcePath: frame?.sourcePath,
        line: frame?.line,
      };
      set((state) => ({
        dataBreakpoints: existing
          ? state.dataBreakpoints.map((bp) => (bp.id === existing.id ? item : bp))
          : [...state.dataBreakpoints, item],
      }));
      helpers.appendConsole('console', `${watchpointAccessLabel(access)} watchpoint: ${target} (#${number})`);
    } catch (error) {
      helpers.notifyError(`Could not set data breakpoint on "${target}"`, errorText(error));
    }
  }

  async function promptAddDataBreakpoint(expression?: string): Promise<void> {
    if (!requirePaused('add')) {
      return;
    }
    const chooseAccess = (target: string): void => {
      get().setQuickInput({
        title: `Data Breakpoint: ${target}`,
        placeholder: 'Choose when to stop',
        value: '',
        items: (['write', 'read', 'readWrite'] as WatchpointAccess[]).map((access) => ({
          label: WATCHPOINT_ACCESS[access].label,
          description: WATCHPOINT_ACCESS[access].description,
          icon: 'debug-breakpoint-data',
          action: () => {
            get().setQuickInput(null);
            void addDataBreakpoint(target, access);
          },
        })),
        onSubmit: () => undefined,
      });
    };

    const trimmed = expression?.trim();
    if (trimmed) {
      chooseAccess(trimmed);
      return;
    }
    helpers.promptInput({
      title: 'Add Data Breakpoint',
      prompt: 'The program must be paused so gdb can resolve the expression.',
      placeholder: 'Expression, e.g. counter',
      onConfirm: (value) => chooseAccess(value.trim()),
    });
  }

  async function removeDataBreakpoint(id: string): Promise<void> {
    const bp = get().dataBreakpoints.find((entry) => entry.id === id);
    if (!bp) {
      return;
    }
    const dap = getActiveClient();
    if (bp.adapterId !== undefined) {
      if (!requirePaused('remove')) {
        return;
      }
      if (dap) {
        try {
          await dap.request('evaluate', { expression: `delete ${bp.adapterId}`, context: 'repl' }, 10000);
        } catch (error) {
          helpers.notifyError('Could not remove data breakpoint', errorText(error));
          return;
        }
      }
    }
    set((state) => ({
      dataBreakpoints: state.dataBreakpoints.filter((entry) => entry.id !== id),
      hitDataBreakpointId: state.hitDataBreakpointId === id ? null : state.hitDataBreakpointId,
    }));
    helpers.appendConsole('console', `Removed data breakpoint: ${bp.expression}`);
  }

  async function setDataBreakpointEnabled(id: string, enabled: boolean): Promise<void> {
    const bp = get().dataBreakpoints.find((entry) => entry.id === id);
    if (!bp || bp.enabled === enabled || !requirePaused(enabled ? 'enable' : 'disable')) {
      return;
    }
    const dap = getActiveClient();
    if (enabled) {
      if (!dap) {
        return;
      }
      try {
        const number = await createWatchpointNumber(dap, bp.expression, bp.access);
        set((state) => ({
          dataBreakpoints: state.dataBreakpoints.map((entry) =>
            entry.id === id
              ? { ...entry, enabled: true, verified: true, adapterId: number, message: undefined }
              : entry,
          ),
        }));
      } catch (error) {
        helpers.notifyError('Could not enable data breakpoint', errorText(error));
      }
      return;
    }
    if (bp.adapterId !== undefined && dap) {
      try {
        await dap.request('evaluate', { expression: `delete ${bp.adapterId}`, context: 'repl' }, 10000);
      } catch (error) {
        helpers.notifyError('Could not disable data breakpoint', errorText(error));
        return;
      }
    }
    set((state) => ({
      dataBreakpoints: state.dataBreakpoints.map((entry) =>
        entry.id === id ? { ...entry, enabled: false, verified: false, adapterId: undefined } : entry,
      ),
    }));
  }

  async function removeAllDataBreakpoints(): Promise<void> {
    const breakpoints = get().dataBreakpoints;
    if (breakpoints.length === 0 || !requirePaused('remove')) {
      return;
    }
    const dap = getActiveClient();
    const ids = breakpoints
      .map((bp) => bp.adapterId)
      .filter((id): id is number => typeof id === 'number');
    if (dap && ids.length > 0) {
      try {
        await dap.request('evaluate', { expression: `delete ${ids.join(' ')}`, context: 'repl' }, 15000);
      } catch (error) {
        helpers.notifyError('Could not remove data breakpoints', errorText(error));
        return;
      }
    }
    set({ dataBreakpoints: [], hitDataBreakpointId: null });
    helpers.appendConsole(
      'console',
      `Removed ${breakpoints.length} data breakpoint${breakpoints.length === 1 ? '' : 's'}.`,
    );
  }

  return {
    addDataBreakpoint,
    promptAddDataBreakpoint,
    removeDataBreakpoint,
    setDataBreakpointEnabled,
    removeAllDataBreakpoints,
  };
}
