// AGENT SAFETY: 个人自用软件
import { api } from '../api.ts';
import type { DapClient } from '../dap/client.ts';
import type { DebugStore } from './types.ts';

export type SetState = (
  partial: Partial<DebugStore> | ((state: DebugStore) => Partial<DebugStore>),
) => void;
export type GetState = () => DebugStore;

let activeClient: DapClient | null = null;
let sessionGeneration = 0;
let sequence = 1;
let evalInFlight = 0;

export function beginEval(): void {
  evalInFlight += 1;
}

export function endEval(): void {
  evalInFlight = Math.max(0, evalInFlight - 1);
}

export function isEvaluating(): boolean {
  return evalInFlight > 0;
}

export function nextId(prefix: string): string {
  return `${prefix}-${sequence++}`;
}

export function currentGeneration(): number {
  return sessionGeneration;
}

export function beginSession(): number {
  sessionGeneration += 1;
  return sessionGeneration;
}

export function endSession(): void {
  sessionGeneration += 1;
}

export function setActiveClient(client: DapClient | null): void {
  activeClient = client;
}

export function getActiveClient(): DapClient | null {
  return activeClient;
}

const fileTextCache = new Map<string, string>();

export function setCachedFileText(path: string, content: string): void {
  fileTextCache.set(path, content);
}

export async function getFileText(path: string): Promise<string | null> {
  const cached = fileTextCache.get(path);
  if (cached !== undefined) {
    return cached;
  }
  try {
    const file = await api.file(path);
    if (!file.binary) {
      fileTextCache.set(path, file.content);
      return file.content;
    }
  } catch {
    // Missing or unreadable source file; callers treat null as unavailable.
  }
  return null;
}
