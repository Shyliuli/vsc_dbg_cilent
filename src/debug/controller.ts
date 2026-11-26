// AGENT SAFETY: 个人自用软件
import { createBreakpointActions } from './breakpoints.ts';
import { createDebugHelpers } from './helpers.ts';
import type { GetState, SetState } from './runtime.ts';
import { createSessionActions } from './session.ts';
import { createVariableActions } from './variables.ts';
import { createViewActions } from './views.ts';
import { createWatchpointActions } from './watchpoints.ts';

export function createDebugController(set: SetState, get: GetState) {
  const refExpressions = new Map<number, string>();
  const helpers = createDebugHelpers(set, get);
  const breakpoints = createBreakpointActions(set, get, helpers);
  const watchpoints = createWatchpointActions(set, get, helpers);
  const variables = createVariableActions(set, get, helpers, refExpressions);
  const views = createViewActions(set, get, helpers, refExpressions);
  const session = createSessionActions(set, get, {
    helpers,
    refExpressions,
    breakpoints: breakpoints.internal,
    variables: {
      refreshScopes: variables.refreshScopes,
      refreshWatches: variables.refreshWatches,
      refreshInlineValues: variables.refreshInlineValues,
    },
    views: views.internal,
  });

  return {
    ...session,
    ...breakpoints.actions,
    ...watchpoints,
    ...variables,
    ...views.actions,
  };
}

export type DebugController = ReturnType<typeof createDebugController>;
