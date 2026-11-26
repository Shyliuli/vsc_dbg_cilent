// AGENT SAFETY: 个人自用软件
import type { Scope, Variable } from '../dap/protocol.ts';
import { errorText, type DebugHelpers } from './helpers.ts';
import {
  beginEval,
  endEval,
  getActiveClient,
  getFileText,
  nextId,
  type GetState,
  type SetState,
} from './runtime.ts';
import type { InlineValue, ScopeInfo, VariableNode, WatchItem } from './types.ts';

const PAGE_SIZE = 100;
const AUTO_EXPANDED_SCOPES = new Set(['locals', 'arguments', 'returnValue']);

const KEYWORDS = new Set([
  'alignas', 'alignof', 'and', 'asm', 'auto', 'bool', 'break', 'case', 'catch', 'char', 'class',
  'const', 'constexpr', 'continue', 'decltype', 'default', 'delete', 'do', 'double', 'else',
  'enum', 'explicit', 'export', 'extern', 'false', 'float', 'for', 'friend', 'goto', 'if',
  'inline', 'int', 'long', 'mutable', 'namespace', 'new', 'noexcept', 'not', 'nullptr',
  'operator', 'or', 'private', 'protected', 'public', 'register', 'return', 'short', 'signed',
  'sizeof', 'static', 'static_cast', 'struct', 'switch', 'template', 'this', 'throw', 'true',
  'try', 'typedef', 'typeid', 'typename', 'union', 'unsigned', 'using', 'virtual', 'void',
  'volatile', 'while', 'std', 'printf', 'size_t', 'NULL', 'and_eq', 'bitand', 'bitor',
  'compl', 'not_eq', 'or_eq', 'xor', 'xor_eq',
]);

function childExpression(base: string, name: string): string {
  if (!base) return name;
  if (base === '$' || name.startsWith('$')) return name.startsWith('$') ? name : `${base}${name}`;
  if (name.startsWith('[')) return `${base}${name}`;
  return `${base}.${name}`;
}

function extractExpressions(
  line: string,
  names: Set<string>,
): Array<{ expression: string; start: number; length: number }> {
  const masked = line
    .replace(/\/\/.*$/, (match) => ' '.repeat(match.length))
    .replace(/\/\*.*?\*\//g, (match) => ' '.repeat(match.length))
    .replace(/"(?:\\.|[^"\\])*"/g, (match) => ' '.repeat(match.length))
    .replace(/'(?:\\.|[^'\\])*'/g, (match) => ' '.repeat(match.length));
  const pattern = /\b([A-Za-z_]\w*(?:(?:\.|->)[A-Za-z_]\w*|\[[^\]]+\])*)/g;
  const result: Array<{ expression: string; start: number; length: number }> = [];
  const seen = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(masked)) !== null) {
    const expression = match[1];
    const root = expression.split(/[.\-[>(]/)[0];
    if (KEYWORDS.has(root) || !names.has(root) || seen.has(expression)) {
      continue;
    }
    seen.add(expression);
    result.push({ expression, start: match.index, length: expression.length });
    if (result.length >= 12) {
      break;
    }
  }
  return result;
}

export function createVariableActions(
  set: SetState,
  get: GetState,
  helpers: DebugHelpers,
  refExpressions: Map<number, string>,
) {
  function toVariableNode(variable: Variable, parentRef: number, baseExpression: string): VariableNode {
    return {
      key: `${parentRef}:${variable.name}`,
      name: variable.name,
      value: String(variable.value ?? ''),
      type: variable.type,
      variablesReference: variable.variablesReference ?? 0,
      namedVariables: variable.namedVariables,
      indexedVariables: variable.indexedVariables,
      memoryReference: variable.memoryReference,
      parentRef,
      expression: childExpression(baseExpression, variable.name),
    };
  }

  async function fetchVariables(ref: number, append: boolean): Promise<void> {
    const dap = getActiveClient();
    if (!dap) {
      return;
    }
    const key = String(ref);
    const existing = get().variables[key];
    if (existing?.loading) {
      return;
    }
    set((state) => ({
      variables: {
        ...state.variables,
        [key]: {
          nodes: existing?.nodes ?? [],
          start: existing?.start ?? 0,
          hasMore: existing?.hasMore ?? true,
          loading: true,
          error: undefined,
        },
      },
    }));
    try {
      const start = append ? (existing?.start ?? 0) : 0;
      const response = await dap.request<{ variables: Variable[] }>(
        'variables',
        { variablesReference: ref, start, count: PAGE_SIZE },
        20000,
      );
      const baseExpression = refExpressions.get(ref) ?? '';
      const nodes = response.variables.map((variable) => toVariableNode(variable, ref, baseExpression));
      set((state) => ({
        variables: {
          ...state.variables,
          [key]: {
            nodes: append ? [...(state.variables[key]?.nodes ?? []), ...nodes] : nodes,
            start: (append ? (state.variables[key]?.start ?? 0) : 0) + nodes.length,
            hasMore: nodes.length === PAGE_SIZE,
            loading: false,
            error: undefined,
          },
        },
      }));
    } catch (error) {
      set((state) => ({
        variables: {
          ...state.variables,
          [key]: {
            nodes: existing?.nodes ?? [],
            start: existing?.start ?? 0,
            hasMore: false,
            loading: false,
            error: errorText(error),
          },
        },
      }));
    }
  }

  async function refreshScopes(): Promise<void> {
    const dap = getActiveClient();
    const frameId = get().selectedFrameId;
    if (!dap || frameId === null || get().status !== 'stopped') {
      set({ scopes: [], variables: {}, expandedRefs: {} });
      return;
    }
    try {
      const response = await dap.request<{ scopes: Scope[] }>('scopes', { frameId });
      const scopes: ScopeInfo[] = response.scopes.map((scope) => ({
        name: scope.name,
        hint: scope.presentationHint,
        variablesReference: scope.variablesReference,
        namedVariables: scope.namedVariables,
        indexedVariables: scope.indexedVariables,
        expensive: scope.expensive ?? false,
      }));
      set({ scopes, variables: {}, expandedRefs: {} });
      refExpressions.clear();
      for (const scope of scopes) {
        if (AUTO_EXPANDED_SCOPES.has(scope.hint ?? '')) {
          refExpressions.set(scope.variablesReference, scope.hint === 'registers' ? '$' : '');
          set((state) => ({
            expandedRefs: { ...state.expandedRefs, [String(scope.variablesReference)]: true },
          }));
          await fetchVariables(scope.variablesReference, false);
        }
      }
    } catch (error) {
      helpers.appendConsole('error', `could not read variables: ${errorText(error)}`);
      set({ scopes: [], variables: {} });
    }
  }

  async function toggleVariableExpanded(ref: number): Promise<void> {
    const key = String(ref);
    const expanded = get().expandedRefs[key] === true;
    set((state) => {
      const next = { ...state.expandedRefs };
      if (expanded) delete next[key];
      else next[key] = true;
      return { expandedRefs: next };
    });
    if (!expanded && !get().variables[key]) {
      await fetchVariables(ref, false);
    }
  }

  async function loadMoreVariables(ref: number): Promise<void> {
    const page = get().variables[String(ref)];
    if (!page || !page.hasMore || page.loading) {
      return;
    }
    await fetchVariables(ref, true);
  }

  async function refreshWatches(): Promise<void> {
    const watches = get().watches;
    if (watches.length === 0) {
      return;
    }
    const dap = getActiveClient();
    if (!dap || get().status !== 'stopped') {
      set({
        watches: watches.map((watch) => ({
          ...watch,
          value: undefined,
          type: undefined,
          variablesReference: undefined,
          error: undefined,
          evaluating: false,
        })),
      });
      return;
    }
    set({ watches: watches.map((watch) => ({ ...watch, evaluating: true })) });
    const frameId = get().selectedFrameId ?? undefined;
    const updated: WatchItem[] = [];
    beginEval();
    try {
      // Evaluate sequentially so inferior function calls do not collide with each other.
      for (const watch of watches) {
        try {
          const response = await dap.request<{
            result: string;
            type?: string;
            variablesReference: number;
          }>('evaluate', { expression: watch.expression, frameId, context: 'watch' }, 15000);
          const variablesReference = response.variablesReference ?? 0;
          if (variablesReference > 0) {
            refExpressions.set(variablesReference, watch.expression);
          }
          updated.push({
            ...watch,
            value: String(response.result),
            type: response.type,
            variablesReference,
            error: undefined,
            evaluating: false,
          });
        } catch (error) {
          updated.push({
            ...watch,
            value: undefined,
            type: undefined,
            variablesReference: undefined,
            error: errorText(error),
            evaluating: false,
          });
        }
      }
    } finally {
      endEval();
    }
    set({ watches: updated });
  }

  async function setVariableValue(node: VariableNode, value: string): Promise<void> {
    const dap = getActiveClient();
    if (!dap || get().status !== 'stopped') {
      return;
    }
    try {
      const response = await dap.request<Variable>('setVariable', {
        variablesReference: node.parentRef,
        name: node.name,
        value,
      });
      helpers.appendConsole('console', `${node.expression} = ${response.value ?? value}`);
      await fetchVariables(node.parentRef, false);
      await refreshWatches();
    } catch (error) {
      helpers.notifyError(`Could not set "${node.expression}"`, errorText(error));
    }
  }

  async function addWatchExpression(expression: string): Promise<void> {
    const item: WatchItem = { id: nextId('watch'), expression, evaluating: false };
    set((state) => ({ watches: [...state.watches, item] }));
    await refreshWatches();
  }

  async function addWatch(expression?: string): Promise<void> {
    if (expression !== undefined) {
      await addWatchExpression(expression);
      return;
    }
    helpers.promptInput({
      title: 'Add Watch Expression',
      placeholder: 'Expression to watch',
      onConfirm: (value) => addWatchExpression(value.trim()),
    });
  }

  function removeWatch(id: string): void {
    set((state) => ({ watches: state.watches.filter((watch) => watch.id !== id) }));
  }

  async function editWatch(id: string): Promise<void> {
    const watch = get().watches.find((entry) => entry.id === id);
    if (!watch) {
      return;
    }
    helpers.promptInput({
      title: 'Edit Watch Expression',
      value: watch.expression,
      onConfirm: async (value) => {
        set((state) => ({
          watches: state.watches.map((entry) =>
            entry.id === id ? { ...entry, expression: value.trim() } : entry,
          ),
        }));
        await refreshWatches();
      },
    });
  }

  async function refreshInlineValues(): Promise<void> {
    const state = get();
    if (!state.inlineValuesEnabled || state.status !== 'stopped') {
      if (state.inlineValues.length > 0) {
        set({ inlineValues: [] });
      }
      return;
    }
    const frame = helpers.selectedFrame();
    if (!frame?.sourcePath || frame.line <= 0) {
      set({ inlineValues: [] });
      return;
    }
    const text = await getFileText(frame.sourcePath);
    if (text === null) {
      set({ inlineValues: [] });
      return;
    }
    const lineText = text.split('\n')[frame.line - 1] ?? '';
    const names = new Set<string>();
    for (const scope of get().scopes) {
      if (scope.hint === 'registers') continue;
      for (const node of get().variables[String(scope.variablesReference)]?.nodes ?? []) {
        names.add(node.name);
      }
    }
    if (!lineText || names.size === 0) {
      set({ inlineValues: [] });
      return;
    }
    const matches = extractExpressions(lineText, names);
    const dap = getActiveClient();
    if (matches.length === 0 || !dap) {
      set({ inlineValues: [] });
      return;
    }
    const values = await Promise.all(
      matches.map(async (match): Promise<InlineValue | null> => {
        try {
          const response = await dap.request<{
            result?: string;
            type?: string;
            variablesReference?: number;
          }>(
            'evaluate',
            { expression: match.expression, frameId: frame.id, context: 'hover' },
            5000,
          );
          const raw = String(response.result ?? '').trim();
          const value = raw.length > 0 ? raw : response.variablesReference ? '{…}' : '';
          if (!value) {
            return null;
          }
          return {
            path: frame.sourcePath as string,
            name: match.expression,
            value,
            type: response.type,
            line: frame.line,
            startColumn: match.start + 1,
            endColumn: match.start + match.length + 1,
          };
        } catch {
          return null;
        }
      }),
    );
    if (get().selectedFrameId !== frame.id || get().status !== 'stopped') {
      return;
    }
    set({ inlineValues: values.filter((value): value is InlineValue => value !== null) });
  }

  async function evaluateForHover(
    expression: string,
    frameId: number,
  ): Promise<{ value: string; type?: string } | null> {
    const dap = getActiveClient();
    if (!dap || get().status !== 'stopped') {
      return null;
    }
    try {
      const response = await dap.request<{ result: string; type?: string }>(
        'evaluate',
        { expression, frameId, context: 'hover' },
        5000,
      );
      return { value: String(response.result), type: response.type };
    } catch {
      return null;
    }
  }

  return {
    refreshScopes,
    toggleVariableExpanded,
    loadMoreVariables,
    setVariableValue,
    addWatchForVariable: (node: VariableNode) => void addWatchExpression(node.expression),
    refreshWatches,
    addWatch,
    removeWatch,
    editWatch,
    refreshInlineValues,
    evaluateForHover,
  };
}
