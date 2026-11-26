// AGENT SAFETY: 个人自用软件
import type { Breakpoint, Capabilities } from '../dap/protocol.ts';
import { basename, trimmedOrUndefined } from './format.ts';
import { errorText, type DebugHelpers } from './helpers.ts';
import { getActiveClient, nextId, type GetState, type SetState } from './runtime.ts';
import type {
  ExceptionFilterState,
  FunctionBreakpoint,
  InstructionBreakpoint,
  SourceBreakpoint,
} from './types.ts';

export function createBreakpointActions(set: SetState, get: GetState, helpers: DebugHelpers) {
  const syncQueues = new Map<string, Promise<void>>();

  function reportSyncFailure(error: unknown, context: string): void {
    helpers.notifyError(`Breakpoint update failed: ${context}`, errorText(error));
  }

  function updateSourceBreakpoints(
    path: string,
    updater: (list: SourceBreakpoint[]) => SourceBreakpoint[],
  ): void {
    set((state) => ({
      breakpoints: {
        ...state.breakpoints,
        [path]: updater(state.breakpoints[path] ?? []),
      },
    }));
  }

  function updateFunctionBreakpoints(updater: (list: FunctionBreakpoint[]) => FunctionBreakpoint[]): void {
    set((state) => ({ functionBreakpoints: updater(state.functionBreakpoints) }));
  }

  function updateInstructionBreakpoints(
    updater: (list: InstructionBreakpoint[]) => InstructionBreakpoint[],
  ): void {
    set((state) => ({ instructionBreakpoints: updater(state.instructionBreakpoints) }));
  }

  function findSourceBreakpoint(id: string): { path: string; breakpoint: SourceBreakpoint } | null {
    for (const [path, list] of Object.entries(get().breakpoints)) {
      const breakpoint = list.find((entry) => entry.id === id);
      if (breakpoint) {
        return { path, breakpoint };
      }
    }
    return null;
  }

  async function doSyncSourceFile(path: string): Promise<void> {
    const dap = getActiveClient();
    if (!dap) {
      return;
    }
    const enabled = (get().breakpoints[path] ?? []).filter((bp) => bp.enabled);
    if (enabled.length === 0) {
      await dap.request('setBreakpoints', { source: { path }, breakpoints: [] });
      updateSourceBreakpoints(path, (current) =>
        current.map((bp) => ({ ...bp, adapterId: undefined, verified: false, message: undefined })),
      );
      return;
    }
    const response = await dap.request<{ breakpoints: Breakpoint[] }>('setBreakpoints', {
      source: { path },
      breakpoints: enabled.map((bp) => ({
        line: bp.line,
        ...(bp.condition ? { condition: bp.condition } : {}),
        ...(bp.hitCondition ? { hitCondition: bp.hitCondition } : {}),
        ...(bp.logMessage ? { logMessage: bp.logMessage } : {}),
      })),
    });
    updateSourceBreakpoints(path, (current) =>
      current.map((bp) => {
        if (!bp.enabled) {
          return { ...bp, adapterId: undefined };
        }
        const index = enabled.findIndex((entry) => entry.id === bp.id);
        const adapter = index >= 0 ? response.breakpoints[index] : undefined;
        return {
          ...bp,
          verified: adapter?.verified ?? false,
          message: adapter?.message,
          adapterId: adapter?.id,
          instructionReference: adapter?.instructionReference ?? bp.instructionReference,
        };
      }),
    );
  }

  function syncSourceFile(path: string): Promise<void> {
    const previous = syncQueues.get(path) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(() => doSyncSourceFile(path));
    syncQueues.set(path, next);
    return next;
  }

  async function syncFunctionBreakpoints(): Promise<void> {
    const dap = getActiveClient();
    if (!dap) {
      return;
    }
    const enabled = get().functionBreakpoints.filter((bp) => bp.enabled);
    if (enabled.length === 0) {
      await dap.request('setFunctionBreakpoints', { breakpoints: [] });
      updateFunctionBreakpoints((list) =>
        list.map((bp) => ({ ...bp, adapterId: undefined, verified: false })),
      );
      return;
    }
    const response = await dap.request<{ breakpoints: Breakpoint[] }>('setFunctionBreakpoints', {
      breakpoints: enabled.map((bp) => ({
        name: bp.name,
        ...(bp.condition ? { condition: bp.condition } : {}),
        ...(bp.hitCondition ? { hitCondition: bp.hitCondition } : {}),
      })),
    });
    updateFunctionBreakpoints((list) =>
      list.map((bp) => {
        if (!bp.enabled) {
          return { ...bp, adapterId: undefined };
        }
        const index = enabled.findIndex((entry) => entry.id === bp.id);
        const adapter = response.breakpoints[index];
        return {
          ...bp,
          verified: adapter?.verified ?? false,
          message: adapter?.message,
          adapterId: adapter?.id,
        };
      }),
    );
  }

  async function syncInstructionBreakpoints(): Promise<void> {
    const dap = getActiveClient();
    if (!dap) {
      return;
    }
    const enabled = get().instructionBreakpoints.filter((bp) => bp.enabled);
    if (enabled.length === 0) {
      await dap.request('setInstructionBreakpoints', { breakpoints: [] });
      updateInstructionBreakpoints((list) =>
        list.map((bp) => ({ ...bp, adapterId: undefined, verified: false })),
      );
      return;
    }
    const response = await dap.request<{ breakpoints: Breakpoint[] }>('setInstructionBreakpoints', {
      breakpoints: enabled.map((bp) => ({
        instructionReference: bp.instructionReference,
        ...(bp.offset !== undefined ? { offset: bp.offset } : {}),
        ...(bp.condition ? { condition: bp.condition } : {}),
        ...(bp.hitCondition ? { hitCondition: bp.hitCondition } : {}),
      })),
    });
    updateInstructionBreakpoints((list) =>
      list.map((bp) => {
        if (!bp.enabled) {
          return { ...bp, adapterId: undefined };
        }
        const index = enabled.findIndex((entry) => entry.id === bp.id);
        const adapter = response.breakpoints[index];
        return {
          ...bp,
          verified: adapter?.verified ?? false,
          message: adapter?.message,
          adapterId: adapter?.id,
          sourcePath: adapter?.source?.path ?? bp.sourcePath,
          line: adapter?.line ?? bp.line,
        };
      }),
    );
  }

  async function syncExceptionBreakpoints(): Promise<void> {
    const dap = getActiveClient();
    if (!dap) {
      return;
    }
    const enabled = get().exceptionFilters.filter((filter) => filter.enabled);
    const plain = enabled.filter((filter) => !filter.condition).map((filter) => filter.filter);
    const withCondition = enabled
      .filter((filter) => filter.condition)
      .map((filter) => ({ filterId: filter.filter, condition: filter.condition }));
    const response = await dap.request<{ breakpoints: Breakpoint[] }>('setExceptionBreakpoints', {
      filters: plain,
      filterOptions: withCondition,
    });
    const ordered = [
      ...enabled.filter((filter) => !filter.condition),
      ...enabled.filter((filter) => filter.condition),
    ];
    const ids = new Map<string, number | undefined>();
    ordered.forEach((filter, index) => {
      ids.set(filter.filter, response.breakpoints[index]?.id);
    });
    set((state) => ({
      exceptionFilters: state.exceptionFilters.map((filter) => ({
        ...filter,
        adapterId: filter.enabled ? ids.get(filter.filter) : undefined,
      })),
    }));
  }

  async function syncEveryBreakpoint(): Promise<void> {
    const paths = Object.entries(get().breakpoints)
      .filter(([, list]) => list.some((bp) => bp.enabled))
      .map(([path]) => path);
    for (const path of paths) {
      await syncSourceFile(path);
    }
    await syncFunctionBreakpoints();
    await syncInstructionBreakpoints();
    await syncExceptionBreakpoints();
  }

  function applyExceptionFilterCapabilities(capabilities: Capabilities): void {
    const previous = get().exceptionFilters;
    const available = capabilities.exceptionBreakpointFilters ?? [];
    const filters: ExceptionFilterState[] = available.map((filter) => {
      const existing = previous.find((entry) => entry.filter === filter.filter);
      return {
        filter: filter.filter,
        label: filter.label,
        enabled: existing?.enabled ?? false,
        supportsCondition: filter.supportsCondition ?? false,
        condition: existing?.condition,
      };
    });
    set({ exceptionFilters: filters });
  }

  function handleBreakpointEvent(body: any): void {
    const adapter: Breakpoint | undefined = body?.breakpoint;
    if (!adapter || typeof adapter.id !== 'number') {
      return;
    }
    const adapterId = adapter.id;
    if (body.reason === 'removed') {
      set((state) => {
        const breakpoints: Record<string, SourceBreakpoint[]> = {};
        for (const [path, list] of Object.entries(state.breakpoints)) {
          breakpoints[path] = list.filter((bp) => bp.adapterId !== adapterId);
        }
        return {
          breakpoints,
          functionBreakpoints: state.functionBreakpoints.filter((bp) => bp.adapterId !== adapterId),
          instructionBreakpoints: state.instructionBreakpoints.filter((bp) => bp.adapterId !== adapterId),
        };
      });
      return;
    }
    set((state) => {
      const nextBreakpoints: Record<string, SourceBreakpoint[]> = { ...state.breakpoints };
      for (const [path, list] of Object.entries(nextBreakpoints)) {
        if (list.some((bp) => bp.adapterId === adapterId)) {
          nextBreakpoints[path] = list.map((bp) =>
            bp.adapterId === adapterId
              ? {
                  ...bp,
                  verified: adapter.verified,
                  message: adapter.message,
                  line: adapter.line ?? bp.line,
                  instructionReference: adapter.instructionReference ?? bp.instructionReference,
                }
              : bp,
          );
        }
      }
      return {
        breakpoints: nextBreakpoints,
        functionBreakpoints: state.functionBreakpoints.map((bp) =>
          bp.adapterId === adapterId ? { ...bp, verified: adapter.verified, message: adapter.message } : bp,
        ),
        instructionBreakpoints: state.instructionBreakpoints.map((bp) =>
          bp.adapterId === adapterId
            ? {
                ...bp,
                verified: adapter.verified,
                message: adapter.message,
                sourcePath: adapter.source?.path ?? bp.sourcePath,
                line: adapter.line ?? bp.line,
              }
            : bp,
        ),
      };
    });
  }

  function editSourceField(
    id: string,
    field: 'condition' | 'hitCondition' | 'logMessage',
    titlePrefix: string,
    placeholder: string,
  ): void {
    const found = findSourceBreakpoint(id);
    if (!found) {
      return;
    }
    helpers.promptInput({
      title: `${titlePrefix} (${basename(found.path)}:${found.breakpoint.line})`,
      placeholder,
      value: found.breakpoint[field] ?? '',
      allowEmpty: true,
      onConfirm: async (value) => {
        updateSourceBreakpoints(found.path, (list) =>
          list.map((bp) => (bp.id === id ? { ...bp, [field]: trimmedOrUndefined(value) } : bp)),
        );
        await syncSourceFile(found.path).catch((error) => reportSyncFailure(error, found.path));
      },
    });
  }

  function editFunctionField(
    id: string,
    field: 'condition' | 'hitCondition',
    titlePrefix: string,
    placeholder: string,
  ): void {
    const bp = get().functionBreakpoints.find((entry) => entry.id === id);
    if (!bp) {
      return;
    }
    helpers.promptInput({
      title: `${titlePrefix} (${bp.name})`,
      placeholder,
      value: bp[field] ?? '',
      allowEmpty: true,
      onConfirm: async (value) => {
        updateFunctionBreakpoints((list) =>
          list.map((entry) => (entry.id === id ? { ...entry, [field]: trimmedOrUndefined(value) } : entry)),
        );
        await syncFunctionBreakpoints().catch((error) => reportSyncFailure(error, 'function breakpoints'));
      },
    });
  }

  function upsertSourceLineBreakpoint(
    path: string,
    line: number,
    patch: Partial<SourceBreakpoint>,
  ): Promise<void> {
    const existing = (get().breakpoints[path] ?? []).find((bp) => bp.line === line && !bp.temporary);
    if (existing) {
      updateSourceBreakpoints(path, (list) =>
        list.map((bp) => (bp.id === existing.id ? { ...bp, ...patch, enabled: true } : bp)),
      );
    } else {
      updateSourceBreakpoints(path, (list) => [
        ...list,
        { id: nextId('bp'), path, line, enabled: true, verified: false, ...patch },
      ]);
    }
    return syncSourceFile(path).catch((error) => reportSyncFailure(error, path));
  }

  return {
    // internal helpers used by session.ts
    internal: {
      updateSourceBreakpoints,
      syncSourceFile,
      syncEveryBreakpoint,
      applyExceptionFilterCapabilities,
      handleBreakpointEvent,
      reportSyncFailure,
    },
    // public store actions
    actions: {
      toggleBreakpoint: async (path: string, line: number) => {
        const existing = (get().breakpoints[path] ?? []).find((bp) => bp.line === line && !bp.temporary);
        if (existing) {
          updateSourceBreakpoints(path, (list) => list.filter((bp) => bp.id !== existing.id));
        } else {
          updateSourceBreakpoints(path, (list) => [
            ...list,
            { id: nextId('bp'), path, line, enabled: true, verified: false },
          ]);
        }
        await syncSourceFile(path).catch((error) => reportSyncFailure(error, path));
      },
      addConditionalBreakpoint: async (path: string, line: number) => {
        const existing = (get().breakpoints[path] ?? []).find((bp) => bp.line === line && !bp.temporary);
        helpers.promptInput({
          title: `Add Conditional Breakpoint (${basename(path)}:${line})`,
          placeholder: 'Expression that must evaluate to true',
          value: existing?.condition ?? '',
          onConfirm: (value) =>
            upsertSourceLineBreakpoint(path, line, {
              condition: trimmedOrUndefined(value),
              logMessage: undefined,
            }),
        });
      },
      addLogpoint: async (path: string, line: number) => {
        const existing = (get().breakpoints[path] ?? []).find((bp) => bp.line === line && !bp.temporary);
        helpers.promptInput({
          title: `Add Logpoint (${basename(path)}:${line})`,
          placeholder: 'Message; use {expression} to interpolate',
          value: existing?.logMessage ?? '',
          onConfirm: (value) =>
            upsertSourceLineBreakpoint(path, line, { logMessage: trimmedOrUndefined(value) }),
        });
      },
      editBreakpointCondition: async (id: string) =>
        editSourceField(id, 'condition', 'Edit Condition', 'Condition expression (empty removes the condition)'),
      editBreakpointHitCount: async (id: string) =>
        editSourceField(id, 'hitCondition', 'Edit Hit Count', 'Number of hits gdb should ignore before stopping'),
      editBreakpointLogMessage: async (id: string) =>
        editSourceField(id, 'logMessage', 'Edit Log Message', 'Message; use {expression} to interpolate (empty makes it a breakpoint)'),
      removeBreakpoint: async (id: string) => {
        const found = findSourceBreakpoint(id);
        if (!found) {
          return;
        }
        updateSourceBreakpoints(found.path, (list) => list.filter((bp) => bp.id !== id));
        await syncSourceFile(found.path).catch((error) => reportSyncFailure(error, found.path));
      },
      setBreakpointEnabled: async (id: string, enabled: boolean) => {
        const found = findSourceBreakpoint(id);
        if (!found) {
          return;
        }
        updateSourceBreakpoints(found.path, (list) =>
          list.map((bp) => (bp.id === id ? { ...bp, enabled } : bp)),
        );
        await syncSourceFile(found.path).catch((error) => reportSyncFailure(error, found.path));
      },
      setAllBreakpointsEnabled: async (enabled: boolean) => {
        const paths = Object.keys(get().breakpoints);
        set((state) => ({
          breakpoints: Object.fromEntries(
            Object.entries(state.breakpoints).map(([path, list]) => [
              path,
              list.map((bp) => ({ ...bp, enabled })),
            ]),
          ),
          functionBreakpoints: state.functionBreakpoints.map((bp) => ({ ...bp, enabled })),
          instructionBreakpoints: state.instructionBreakpoints.map((bp) => ({ ...bp, enabled })),
        }));
        for (const path of paths) {
          await syncSourceFile(path).catch((error) => reportSyncFailure(error, path));
        }
        await syncFunctionBreakpoints().catch((error) => reportSyncFailure(error, 'function breakpoints'));
        await syncInstructionBreakpoints().catch((error) => reportSyncFailure(error, 'instruction breakpoints'));
      },
      removeAllBreakpoints: async () => {
        const paths = Object.keys(get().breakpoints);
        set({ breakpoints: {}, functionBreakpoints: [], instructionBreakpoints: [] });
        for (const path of paths) {
          await syncSourceFile(path).catch((error) => reportSyncFailure(error, path));
        }
        await syncFunctionBreakpoints().catch((error) => reportSyncFailure(error, 'function breakpoints'));
        await syncInstructionBreakpoints().catch((error) => reportSyncFailure(error, 'instruction breakpoints'));
      },
      addFunctionBreakpoint: async () => {
        helpers.promptInput({
          title: 'Add Function Breakpoint',
          placeholder: 'Function name, e.g. factorial',
          onConfirm: async (value) => {
            updateFunctionBreakpoints((list) => [
              ...list,
              { id: nextId('fn'), name: value.trim(), enabled: true, verified: false },
            ]);
            await syncFunctionBreakpoints().catch((error) => reportSyncFailure(error, 'function breakpoints'));
          },
        });
      },
      editFunctionBreakpointCondition: async (id: string) =>
        editFunctionField(id, 'condition', 'Edit Function Condition', 'Condition expression (empty removes it)'),
      editFunctionBreakpointHitCount: async (id: string) =>
        editFunctionField(id, 'hitCondition', 'Edit Function Hit Count', 'Hits gdb should ignore before stopping'),
      removeFunctionBreakpoint: async (id: string) => {
        updateFunctionBreakpoints((list) => list.filter((bp) => bp.id !== id));
        await syncFunctionBreakpoints().catch((error) => reportSyncFailure(error, 'function breakpoints'));
      },
      setFunctionBreakpointEnabled: async (id: string, enabled: boolean) => {
        updateFunctionBreakpoints((list) =>
          list.map((bp) => (bp.id === id ? { ...bp, enabled } : bp)),
        );
        await syncFunctionBreakpoints().catch((error) => reportSyncFailure(error, 'function breakpoints'));
      },
      addInstructionBreakpoint: async (address: string) => {
        if (get().instructionBreakpoints.some((bp) => bp.instructionReference === address)) {
          return;
        }
        updateInstructionBreakpoints((list) => [
          ...list,
          { id: nextId('insn'), instructionReference: address, enabled: true, verified: false },
        ]);
        await syncInstructionBreakpoints().catch((error) => reportSyncFailure(error, 'instruction breakpoints'));
      },
      toggleInstructionBreakpoint: async (address: string) => {
        const existing = get().instructionBreakpoints.find((bp) => bp.instructionReference === address);
        if (existing) {
          updateInstructionBreakpoints((list) => list.filter((bp) => bp.id !== existing.id));
        } else {
          updateInstructionBreakpoints((list) => [
            ...list,
            { id: nextId('insn'), instructionReference: address, enabled: true, verified: false },
          ]);
        }
        await syncInstructionBreakpoints().catch((error) => reportSyncFailure(error, 'instruction breakpoints'));
      },
      removeInstructionBreakpoint: async (id: string) => {
        updateInstructionBreakpoints((list) => list.filter((bp) => bp.id !== id));
        await syncInstructionBreakpoints().catch((error) => reportSyncFailure(error, 'instruction breakpoints'));
      },
      removeAllInstructionBreakpoints: async () => {
        set({ instructionBreakpoints: [] });
        await syncInstructionBreakpoints().catch((error) => reportSyncFailure(error, 'instruction breakpoints'));
      },
      setExceptionFilter: async (filter: string, enabled: boolean) => {
        set((state) => ({
          exceptionFilters: state.exceptionFilters.map((entry) =>
            entry.filter === filter ? { ...entry, enabled } : entry,
          ),
        }));
        await syncExceptionBreakpoints().catch((error) => reportSyncFailure(error, 'exception breakpoints'));
      },
      editExceptionCondition: async (filter: string) => {
        const entry = get().exceptionFilters.find((candidate) => candidate.filter === filter);
        if (!entry) {
          return;
        }
        helpers.promptInput({
          title: `Edit Exception Condition (${entry.label})`,
          placeholder: 'Condition expression (empty removes it)',
          value: entry.condition ?? '',
          allowEmpty: true,
          onConfirm: async (value) => {
            set((state) => ({
              exceptionFilters: state.exceptionFilters.map((candidate) =>
                candidate.filter === filter
                  ? { ...candidate, condition: trimmedOrUndefined(value) }
                  : candidate,
              ),
            }));
            await syncExceptionBreakpoints().catch((error) => reportSyncFailure(error, 'exception breakpoints'));
          },
        });
      },
    },
  };
}
