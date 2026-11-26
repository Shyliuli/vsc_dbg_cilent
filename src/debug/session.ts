// AGENT SAFETY: 个人自用软件
import { dapSocketUrl } from '../api.ts';
import { DapClient } from '../dap/client.ts';
import type { Capabilities, StackFrame } from '../dap/protocol.ts';
import type { DebugTarget } from '../../shared/types.ts';
import { stopKindLabel } from './format.ts';
import {
  draftToDebugTarget,
  errorText,
  targetLabel,
  toStackFrameInfo,
  type DebugHelpers,
} from './helpers.ts';
import {
  beginSession,
  currentGeneration,
  endSession,
  getActiveClient,
  isEvaluating,
  nextId,
  setActiveClient,
  type GetState,
  type SetState,
} from './runtime.ts';
import type { SourceBreakpoint, StopKind } from './types.ts';

const FRAME_PAGE = 20;

interface SessionDeps {
  helpers: DebugHelpers;
  refExpressions: Map<number, string>;
  breakpoints: {
    updateSourceBreakpoints: (path: string, updater: (list: SourceBreakpoint[]) => SourceBreakpoint[]) => void;
    syncSourceFile: (path: string) => Promise<void>;
    syncEveryBreakpoint: () => Promise<void>;
    applyExceptionFilterCapabilities: (capabilities: Capabilities) => void;
    handleBreakpointEvent: (body: any) => void;
    reportSyncFailure: (error: unknown, context: string) => void;
  };
  variables: {
    refreshScopes: () => Promise<void>;
    refreshWatches: () => Promise<void>;
    refreshInlineValues: () => Promise<void>;
  };
  views: {
    enqueueTerminalChunk: (base64: string) => void;
    resetTerminalPending: () => void;
    loadDisassembly: (tabId: string, explicitAddress?: string) => Promise<void>;
    reloadMemory: (tabId: string, address?: string) => Promise<void>;
  };
}

function clientCapabilities(): Record<string, unknown> {
  return {
    clientID: 'gdb-client',
    clientName: 'gdb-client',
    adapterID: 'gdb',
    pathFormat: 'path',
    linesStartAt1: true,
    columnsStartAt1: true,
    supportsVariableType: true,
    supportsVariablePaging: true,
    supportsMemoryReferences: true,
    supportsRunInTerminalRequest: false,
    supportsProgressReporting: false,
  };
}

function dapLaunchArgs(target: DebugTarget, fallbackCwd: string | null): Record<string, unknown> {
  if (target.mode === 'remote') {
    const args: Record<string, unknown> = { target: target.target };
    if (target.program) {
      args.program = target.program;
    }
    return args;
  }
  const args: Record<string, unknown> = {
    program: target.program,
    args: target.args,
  };
  const cwd = target.cwd ?? fallbackCwd ?? undefined;
  if (cwd) {
    args.cwd = cwd;
  }
  if (target.stopAtEntry) {
    args.stopAtBeginningOfMainSubprogram = true;
  }
  return args;
}

export function createSessionActions(set: SetState, get: GetState, deps: SessionDeps) {
  const { helpers, refExpressions, breakpoints, variables, views } = deps;
  const unsubscribers: Array<() => void> = [];
  let runToCursorPending = false;
  let lastThreadId: number | null = null;

  function detachSession(): void {
    for (const unsubscribe of unsubscribers.splice(0)) {
      unsubscribe();
    }
    const dap = getActiveClient();
    setActiveClient(null);
    dap?.close();
    endSession();
  }

  async function refreshDwarfSources(): Promise<void> {
    const dap = getActiveClient();
    if (!dap) {
      return;
    }
    try {
      const response = await dap.request<{ sources?: Array<{ path?: string }> }>('loadedSources', {}, 15000);
      const paths = (response.sources ?? [])
        .map((source) => source.path)
        .filter((entry): entry is string => typeof entry === 'string' && entry.length > 0);
      set({ dwarfSources: paths });
    } catch {
      // Older gdb or empty target without debug info.
    }
  }

  async function runSetupCommands(
    dap: DapClient,
    target: DebugTarget,
    ttyPath?: string,
  ): Promise<void> {
    const commands: string[] = ['set confirm off'];
    if (ttyPath) {
      commands.push(`set inferior-tty ${ttyPath}`);
    }
    if (target.mode === 'remote' && target.setupCommands) {
      commands.push(...target.setupCommands);
    }
    for (const text of commands) {
      await dap.request('evaluate', { expression: text, context: 'repl' }, 15000);
    }
  }

  function classifyStop(body: any): StopKind {
    const hit: number[] = Array.isArray(body?.hitBreakpointIds) ? body.hitBreakpointIds : [];
    const exceptionIds = new Set(
      get()
        .exceptionFilters.map((filter) => filter.adapterId)
        .filter((id): id is number => typeof id === 'number'),
    );
    if (hit.some((id) => exceptionIds.has(id))) {
      return 'exception';
    }
    const reason = String(body?.reason ?? '');
    if (reason === 'breakpoint') {
      const known = new Set<number>();
      for (const list of Object.values(get().breakpoints)) {
        for (const bp of list) {
          if (bp.adapterId !== undefined) known.add(bp.adapterId);
        }
      }
      for (const bp of get().functionBreakpoints) {
        if (bp.adapterId !== undefined) known.add(bp.adapterId);
      }
      for (const bp of get().instructionBreakpoints) {
        if (bp.adapterId !== undefined) known.add(bp.adapterId);
      }
      if (hit.length > 0 && !hit.some((id) => known.has(id))) {
        return 'entry';
      }
      return 'breakpoint';
    }
    if (
      reason === 'step' ||
      reason === 'pause' ||
      reason === 'exception' ||
      reason === 'signal' ||
      reason === 'data breakpoint'
    ) {
      return reason as StopKind;
    }
    return 'other';
  }

  async function loadFrames(threadId: number, append: boolean): Promise<void> {
    const dap = getActiveClient();
    if (!dap) {
      return;
    }
    const startFrame = append ? get().frames.length : 0;
    try {
      const response = await dap.request<{ stackFrames: StackFrame[] }>(
        'stackTrace',
        { threadId, startFrame, levels: FRAME_PAGE },
        20000,
      );
      const frames = response.stackFrames.map(toStackFrameInfo);
      set((state) => ({
        frames: append ? [...state.frames, ...frames] : frames,
        framesHasMore: frames.length === FRAME_PAGE,
      }));
      if (!append) {
        set({ selectedFrameId: frames[0]?.id ?? null });
        await variables.refreshScopes();
        await variables.refreshWatches();
        await variables.refreshInlineValues();
      }
    } catch (error) {
      helpers.appendConsole('error', `could not read the call stack: ${errorText(error)}`);
      if (!append) {
        set({ frames: [], framesHasMore: false, selectedFrameId: null, scopes: [], variables: {} });
      }
    }
  }

  async function handleStopped(body: any): Promise<void> {
    // gdb emits `continued` + `stopped(reason: "function call")` whenever an
    // evaluate request invokes an inferior function (e.g. a Watch expression
    // calling `abi_plan_error()`). Ignoring that synthetic stop prevents an
    // infinite refreshWatches -> function call -> stopped feedback loop.
    if (String(body?.reason ?? '') === 'function call') {
      return;
    }
    const hitIds: number[] = Array.isArray(body?.hitBreakpointIds) ? body.hitBreakpointIds : [];
    let hitData = get().dataBreakpoints.find(
      (bp) => bp.adapterId !== undefined && hitIds.includes(bp.adapterId),
    );
    if (
      !hitData &&
      String(body?.reason ?? '') === 'data breakpoint' &&
      get().dataBreakpoints.filter((bp) => bp.enabled).length === 1
    ) {
      hitData = get().dataBreakpoints.find((bp) => bp.enabled);
    }
    const stopKind = hitData ? 'data breakpoint' : classifyStop(body);
    set({
      status: 'stopped',
      stopReason: String(body?.reason ?? ''),
      stopDescription: body?.description ? String(body.description) : null,
      stopKind,
      statusMessage: stopKindLabel(stopKind),
      hitDataBreakpointId: hitData?.id ?? null,
    });
    lastThreadId = typeof body?.threadId === 'number' ? body.threadId : null;

    if (runToCursorPending) {
      runToCursorPending = false;
      const tempPaths = new Set<string>();
      for (const [path, list] of Object.entries(get().breakpoints)) {
        if (list.some((bp) => bp.temporary)) {
          tempPaths.add(path);
          breakpoints.updateSourceBreakpoints(path, (current) => current.filter((bp) => !bp.temporary));
        }
      }
      for (const path of tempPaths) {
        await breakpoints.syncSourceFile(path).catch((error) =>
          breakpoints.reportSyncFailure(error, 'remove run-to-cursor breakpoint'),
        );
      }
    }

    try {
      const dap = getActiveClient();
      if (!dap) {
        return;
      }
      const threads = await dap.request<{ threads: { id: number; name: string }[] }>('threads', {});
      set({
        threads: threads.threads.map((thread) => ({ id: thread.id, name: thread.name })),
        currentThreadId: lastThreadId ?? threads.threads[0]?.id ?? null,
      });
      if (get().currentThreadId !== null) {
        await loadFrames(get().currentThreadId as number, false);
      }
      const frame = helpers.selectedFrame();
      if (frame?.sourcePath && frame.line > 0) {
        await get().openSource(frame.sourcePath, frame.line, { pinned: true });
      }
      if (get().dwarfSources.length === 0) {
        void refreshDwarfSources();
      }
    } catch (error) {
      helpers.appendConsole('error', `failed to read the stopped state: ${errorText(error)}`);
    }

    const disassemblyTab = get().editorTabs.find((tab) => tab.kind === 'disassembly');
    if (disassemblyTab?.disassembly?.follow) {
      await views.loadDisassembly(disassemblyTab.id).catch(() => undefined);
    }
    const memoryTab = get().editorTabs.find((tab) => tab.kind === 'memory');
    if (memoryTab) {
      await views.reloadMemory(memoryTab.id).catch(() => undefined);
    }
  }

  function handleContinued(body: any): void {
    if (isEvaluating()) {
      return;
    }
    lastThreadId = typeof body?.threadId === 'number' ? body.threadId : lastThreadId;
    set({
      status: 'running',
      statusMessage: 'Running',
      stopKind: null,
      stopReason: null,
      stopDescription: null,
      hitDataBreakpointId: null,
      frames: [],
      framesHasMore: false,
      selectedFrameId: null,
      scopes: [],
      variables: {},
      expandedRefs: {},
      inlineValues: [],
      watches: get().watches.map((watch) => ({
        ...watch,
        value: undefined,
        type: undefined,
        variablesReference: undefined,
        error: undefined,
        evaluating: false,
      })),
    });
    refExpressions.clear();
  }

  function resetToInactive(): void {
    set((state) => ({
      status: 'inactive',
      statusMessage: null,
      stopKind: null,
      stopReason: null,
      stopDescription: null,
      threads: [],
      frames: [],
      framesHasMore: false,
      selectedFrameId: null,
      scopes: [],
      variables: {},
      expandedRefs: {},
      inlineValues: [],
      processId: null,
      dataBreakpoints: [],
      hitDataBreakpointId: null,
      terminal: { ...state.terminal, exited: true },
    }));
  }

  function wireSession(dap: DapClient, generation: number): void {
    const guard = <Args extends unknown[]>(fn: (...args: Args) => void) => {
      return (...args: Args) => {
        if (generation === currentGeneration()) {
          fn(...args);
        }
      };
    };
    unsubscribers.push(
      dap.onEvent('stopped', guard((body) => void handleStopped(body))),
      dap.onEvent('continued', guard(handleContinued)),
      dap.onEvent(
        'exited',
        guard((body) => {
          set((state) => ({
            status: 'terminated',
            statusMessage: 'Terminated',
            exitCode: typeof body?.exitCode === 'number' ? body.exitCode : null,
            frames: [],
            framesHasMore: false,
            selectedFrameId: null,
            scopes: [],
            variables: {},
            expandedRefs: {},
            inlineValues: [],
            stopKind: null,
            threads: [],
            dataBreakpoints: [],
            hitDataBreakpointId: null,
            terminal: { ...state.terminal, exited: true },
          }));
          helpers.appendConsole('info', `Process exited with code ${body?.exitCode ?? 'unknown'}.`);
        }),
      ),
      dap.onEvent(
        'terminated',
        guard(() => {
          if (get().status !== 'inactive') {
            set({ status: 'terminated', statusMessage: 'Terminated' });
          }
        }),
      ),
      dap.onEvent(
        'thread',
        guard(async () => {
          if (get().status !== 'stopped') return;
          const client = getActiveClient();
          if (!client) return;
          try {
            const threads = await client.request<{ threads: { id: number; name: string }[] }>('threads', {});
            set({ threads: threads.threads.map((thread) => ({ id: thread.id, name: thread.name })) });
          } catch {
            // Best-effort refresh.
          }
        }),
      ),
      dap.onEvent('breakpoint', guard(breakpoints.handleBreakpointEvent)),
      dap.onEvent(
        'output',
        guard((body) => {
          const category = String(body?.category ?? 'console');
          const text = String(body?.output ?? '');
          if (!text) return;
          if (category === 'stderr') helpers.appendConsole('stderr', text);
          else if (category === 'stdout') helpers.appendConsole('stdout', text);
          else if (category === 'console') helpers.appendConsole('console', text);
          else helpers.appendConsole('info', text);
        }),
      ),
      dap.onEvent(
        'process',
        guard((body) => {
          if (typeof body?.systemProcessId === 'number') {
            set({ processId: body.systemProcessId });
          }
        }),
      ),
      dap.onEvent(
        'capabilities',
        guard((body) => {
          set({ capabilities: { ...(get().capabilities ?? {}), ...(body as Capabilities) } });
        }),
      ),
      dap.onControl(
        'gdbStderr',
        guard((_event, body) => {
          const text = String(body?.text ?? '');
          if (text.trim().length > 0) helpers.appendOutput(text.trimEnd());
        }),
      ),
      dap.onControl(
        'gdbExited',
        guard((_event, body) => {
          helpers.appendConsole('info', `gdb exited (code ${body?.code ?? '?'}).`);
          if (get().status !== 'inactive') {
            const expected = get().status === 'terminated';
            resetToInactive();
            if (!expected && body?.code !== 0) {
              helpers.notifyError(`gdb exited unexpectedly (code ${body?.code ?? '?'})`);
            }
          }
          detachSession();
        }),
      ),
      dap.onControl(
        'terminalData',
        guard((_event, body) => {
          if (typeof body?.data === 'string') views.enqueueTerminalChunk(body.data);
        }),
      ),
      dap.onControl(
        'terminalExit',
        guard(() => set((state) => ({ terminal: { ...state.terminal, exited: true } }))),
      ),
      dap.onControl(
        'terminalError',
        guard((_event, body) => {
          const message = String(body?.message ?? 'integrated terminal error');
          helpers.appendConsole('error', message);
          set((state) => ({ terminal: { ...state.terminal, error: message } }));
        }),
      ),
      dap.onControl(
        'error',
        guard((_event, body) => {
          const message = String(body?.message ?? 'debug adapter error');
          helpers.appendConsole('error', message);
          if (get().status !== 'initializing') {
            helpers.notifyError('Debug adapter error', message);
          }
        }),
      ),
      dap.onClose(
        guard(() => {
          if (get().status !== 'inactive') {
            helpers.appendOutput('The debug session ended.');
            resetToInactive();
          }
          detachSession();
        }),
      ),
    );
  }

  async function startSession(target: DebugTarget): Promise<void> {
    detachSession();
    const generation = beginSession();
    const useTerminal = target.mode === 'local' && target.useTerminal;

    set({
      status: 'initializing',
      activeTarget: target,
      capabilities: null,
      sessionError: null,
      exitCode: null,
      processId: null,
      statusMessage: 'Starting gdb…',
      stopKind: null,
      stopReason: null,
      stopDescription: null,
      hitDataBreakpointId: null,
      dataBreakpoints: [],
      dwarfSources: [],
      threads: [],
      frames: [],
      framesHasMore: false,
      selectedFrameId: null,
      scopes: [],
      variables: {},
      expandedRefs: {},
      inlineValues: [],
      watches: get().watches.map((watch) => ({
        ...watch,
        value: undefined,
        type: undefined,
        variablesReference: undefined,
        error: undefined,
        evaluating: false,
      })),
      consoleLines: [],
      dapTrace: [],
      terminal: {
        available: false,
        slavePath: null,
        chunks: [],
        epoch: get().terminal.epoch + 1,
        exited: false,
        error: null,
        enabled: useTerminal,
      },
    });
    views.resetTerminalPending();
    helpers.appendConsole('info', `Starting debug session: ${targetLabel(target)}`);

    try {
      const dap = await DapClient.connect(dapSocketUrl());
      if (generation !== currentGeneration()) {
        dap.close();
        return;
      }
      setActiveClient(dap);
      wireSession(dap, generation);

      let rejectStartup: ((error: Error) => void) | null = null;
      const startupFailure = new Promise<never>((_resolve, reject) => {
        rejectStartup = reject;
      });
      startupFailure.catch(() => undefined);
      const offStartupError = dap.onControl('error', (_event, body) => {
        rejectStartup?.(new Error(String(body?.message ?? 'could not start gdb')));
      });
      const offStartupExit = dap.onControl('gdbExited', () => {
        rejectStartup?.(new Error('gdb exited while the debug session was starting'));
      });

      dap.control('start', {
        mode: target.mode,
        gdbPath: target.gdbPath,
        program: target.program,
        cwd: target.mode === 'local' ? target.cwd : undefined,
        ...(useTerminal ? { terminal: { cols: 100, rows: 30 } } : {}),
      });
      const started = await Promise.race([dap.waitControl('started', 20000), startupFailure]);
      offStartupError();
      offStartupExit();

      const slavePath =
        typeof (started as { terminal?: { slave?: unknown } } | undefined)?.terminal?.slave === 'string'
          ? (started as { terminal: { slave: string } }).terminal.slave
          : null;
      set({
        processId: typeof started?.pid === 'number' ? started.pid : null,
        statusMessage: 'Initializing…',
        ...(slavePath
          ? {
              terminal: {
                available: true,
                slavePath,
                chunks: [],
                epoch: get().terminal.epoch,
                exited: false,
                error: null,
                enabled: true,
              },
              panelVisible: true,
              panelTab: 'terminal' as const,
            }
          : {}),
      });

      const initializedPromise = dap.waitEvent('initialized', undefined, 15000);
      const capabilities = await dap.request<Capabilities>('initialize', clientCapabilities());
      if (generation !== currentGeneration()) return;
      set({ capabilities, statusMessage: 'Configuring…' });
      breakpoints.applyExceptionFilterCapabilities(capabilities);
      await initializedPromise;

      const launchPromise = dap.request(
        target.mode === 'local' ? 'launch' : 'attach',
        dapLaunchArgs(target, get().workspace?.root ?? null),
        60000,
      );
      await runSetupCommands(dap, target, slavePath ?? undefined);
      await breakpoints.syncEveryBreakpoint();
      await dap.request('configurationDone', {}, 60000);
      await launchPromise;
      if (generation !== currentGeneration()) return;
      set({ status: 'running', statusMessage: 'Running' });
      helpers.appendConsole('info', target.mode === 'remote' ? 'Connected to remote target.' : 'Program started.');
      void refreshDwarfSources();
    } catch (error) {
      if (generation !== currentGeneration()) return;
      const message = errorText(error);
      set({
        status: 'error',
        sessionError: message,
        statusMessage: 'Debug session failed',
        threads: [],
        frames: [],
        scopes: [],
        variables: {},
      });
      helpers.appendConsole('error', message);
      helpers.notifyError('Debug session failed', message);
      detachSession();
    }
  }

  async function startDebugging(explicitTarget?: DebugTarget): Promise<void> {
    const state = get();
    if (state.status === 'initializing' || state.status === 'running' || state.status === 'stopped') {
      get().notify({ severity: 'warning', message: 'A debug session is already running.' });
      return;
    }
    let target: DebugTarget;
    try {
      target = explicitTarget ?? draftToDebugTarget(state.targetDraft);
    } catch (error) {
      helpers.notifyError('Cannot start debugging', errorText(error));
      return;
    }
    await startSession(target);
  }

  async function stopDebugging(): Promise<void> {
    const dap = getActiveClient();
    const terminateDebuggee = get().activeTarget?.mode !== 'remote';
    if (dap && !dap.isClosed) {
      try {
        await dap.request('disconnect', { terminateDebuggee }, 5000);
      } catch {
        // gdb may already be gone.
      }
    }
    detachSession();
    resetToInactive();
    helpers.appendConsole(
      'info',
      terminateDebuggee ? 'Debug session ended.' : 'Disconnected from remote target.',
    );
  }

  async function restartDebugging(): Promise<void> {
    const target = get().activeTarget;
    if (!target) {
      return;
    }
    await stopDebugging();
    await startSession(target);
  }

  function currentThreadIdOrNull(): number | null {
    return get().currentThreadId ?? lastThreadId ?? get().threads[0]?.id ?? null;
  }

  function continueExecution(): void {
    const dap = getActiveClient();
    const threadId = currentThreadIdOrNull();
    if (!dap || get().status !== 'stopped' || threadId === null) return;
    set({ status: 'running', statusMessage: 'Running' });
    dap.request('continue', { threadId }).catch((error) => {
      set({ status: 'stopped', statusMessage: 'Paused' });
      helpers.notifyError('Could not continue', errorText(error));
    });
  }

  function pauseExecution(): void {
    const dap = getActiveClient();
    if (!dap || get().status !== 'running') return;
    try {
      dap.notify('pause');
      set({ statusMessage: 'Pausing…' });
    } catch (error) {
      helpers.notifyError('Could not pause', errorText(error));
    }
  }

  function step(granularity: 'statement' | 'instruction', kind: 'next' | 'stepIn'): void {
    const dap = getActiveClient();
    const threadId = currentThreadIdOrNull();
    if (!dap || get().status !== 'stopped' || threadId === null) return;
    set({ status: 'running', statusMessage: 'Stepping…', frames: [], scopes: [], variables: {} });
    try {
      dap.notify(kind, { threadId, granularity });
    } catch (error) {
      set({ status: 'stopped' });
      helpers.notifyError('Could not step', errorText(error));
    }
  }

  function stepOut(): void {
    const dap = getActiveClient();
    const threadId = currentThreadIdOrNull();
    if (!dap || get().status !== 'stopped' || threadId === null) return;
    set({ status: 'running', statusMessage: 'Stepping…', frames: [], scopes: [], variables: {} });
    dap.request('stepOut', { threadId }, 60000).catch((error) => {
      set({ status: 'stopped' });
      helpers.notifyError('Could not step out', errorText(error));
    });
  }

  async function runToCursor(path: string, line: number): Promise<void> {
    const dap = getActiveClient();
    if (!dap || get().status !== 'stopped') {
      get().notify({ severity: 'warning', message: 'Run to cursor is only available while paused.' });
      return;
    }
    const temporary: SourceBreakpoint = {
      id: nextId('bp'),
      path,
      line,
      enabled: true,
      verified: false,
      temporary: true,
    };
    breakpoints.updateSourceBreakpoints(path, (list) => [...list, temporary]);
    runToCursorPending = true;
    try {
      await breakpoints.syncSourceFile(path);
      const threadId = currentThreadIdOrNull();
      if (threadId === null) throw new Error('no selected thread');
      set({ status: 'running', statusMessage: 'Running to cursor…' });
      await dap.request('continue', { threadId });
    } catch (error) {
      runToCursorPending = false;
      breakpoints.updateSourceBreakpoints(path, (list) => list.filter((bp) => bp.id !== temporary.id));
      await breakpoints.syncSourceFile(path).catch(() => undefined);
      helpers.notifyError('Could not run to cursor', errorText(error));
    }
  }

  async function selectFrame(frameId: number): Promise<void> {
    if (get().selectedFrameId === frameId) return;
    set({ selectedFrameId: frameId });
    await variables.refreshScopes();
    await variables.refreshWatches();
    await variables.refreshInlineValues();
    const frame = helpers.selectedFrame();
    const disassemblyTab = get().editorTabs.find((tab) => tab.kind === 'disassembly');
    if (disassemblyTab?.disassembly && frame?.instructionPointerReference) {
      set((state) => ({
        editorTabs: state.editorTabs.map((tab) =>
          tab.id === disassemblyTab.id && tab.disassembly
            ? { ...tab, disassembly: { ...tab.disassembly, pc: frame.instructionPointerReference } }
            : tab,
        ),
      }));
    }
  }

  async function selectThread(threadId: number): Promise<void> {
    set({ currentThreadId: threadId });
    await loadFrames(threadId, false);
  }

  async function loadMoreFrames(): Promise<void> {
    const threadId = get().currentThreadId;
    if (threadId !== null) {
      await loadFrames(threadId, true);
    }
  }

  return {
    startDebugging,
    stopDebugging,
    restartDebugging,
    continueExecution,
    pauseExecution,
    stepOver: (granularity: 'statement' | 'instruction' = 'statement') => step(granularity, 'next'),
    stepInto: (granularity: 'statement' | 'instruction' = 'statement') => step(granularity, 'stepIn'),
    stepOut,
    runToCursor,
    selectFrame,
    selectThread,
    loadMoreFrames,
    refreshDwarfSources,
  };
}
