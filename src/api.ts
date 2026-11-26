// AGENT SAFETY: 个人自用软件
import type {
  EnvironmentInfo,
  FileContent,
  FileEntry,
  FsListResult,
  WorkspaceInfo,
} from '../shared/types.ts';

class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let payload: any = null;
  if (text.length > 0) {
    try {
      payload = JSON.parse(text);
    } catch {
      throw new ApiError(response.status, `${method} ${url} returned non-JSON content`);
    }
  }
  if (!response.ok) {
    throw new ApiError(response.status, payload?.error ?? `${method} ${url} failed`);
  }
  return payload as T;
}

export const api = {
  workspace: () => request<WorkspaceInfo>('GET', '/api/workspace'),
  setWorkspace: (root: string | null) => request<WorkspaceInfo>('PUT', '/api/workspace', { root }),
  environment: () => request<EnvironmentInfo>('GET', '/api/environment'),
  tree: (path: string) =>
    request<{ entries: FileEntry[] }>('GET', `/api/tree?path=${encodeURIComponent(path)}`),
  files: () => request<{ files: string[] }>('GET', '/api/files'),
  file: (path: string) =>
    request<FileContent>('GET', `/api/file?path=${encodeURIComponent(path)}`),
  saveFile: (path: string, content: string) =>
    request<FileContent>('PUT', '/api/file', { path, content }),
  fs: (dir?: string, showHidden = false) => {
    const params = new URLSearchParams();
    if (dir) params.set('dir', dir);
    if (showHidden) params.set('showHidden', '1');
    const query = params.toString();
    return request<FsListResult>('GET', `/api/fs${query ? `?${query}` : ''}`);
  },
};

export function dapSocketUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws/dap`;
}

export { ApiError };
