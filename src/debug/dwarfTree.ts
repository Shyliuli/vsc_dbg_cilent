// AGENT SAFETY: 个人自用软件
export interface DwarfTreeNode {
  name: string;
  /** Full absolute path for files, or virtual directory key for directories. */
  path: string;
  type: 'file' | 'directory';
  children?: DwarfTreeNode[];
}

const SYSTEM_PREFIXES = ['/usr/', '/lib/', '/lib64/', '/opt/'];

export function isSystemSource(filePath: string): boolean {
  return SYSTEM_PREFIXES.some((prefix) => filePath.startsWith(prefix));
}

function commonDirectoryPrefix(paths: string[]): string {
  if (paths.length === 0) {
    return '';
  }
  const splitDirs = paths.map((entry) => {
    const parts = entry.split('/').filter(Boolean);
    parts.pop();
    return parts;
  });
  let common = splitDirs[0] ?? [];
  for (let i = 1; i < splitDirs.length && common.length > 0; i++) {
    const current = splitDirs[i];
    let matched = 0;
    while (matched < common.length && matched < current.length && common[matched] === current[matched]) {
      matched += 1;
    }
    common = common.slice(0, matched);
  }
  return common.length > 0 ? '/' + common.join('/') : '';
}

function sortNodes(nodes: DwarfTreeNode[]): void {
  nodes.sort((a, b) => {
    if (a.type !== b.type) {
      return a.type === 'directory' ? -1 : 1;
    }
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });
  for (const node of nodes) {
    if (node.children) {
      sortNodes(node.children);
    }
  }
}

/**
 * Turn a flat list of absolute paths from gdb's `loadedSources` (DWARF)
 * into a folder hierarchy rooted at their longest common directory.
 */
export function buildDwarfTree(
  allSources: string[],
  includeSystem: boolean,
): { rootLabel: string; nodes: DwarfTreeNode[]; hiddenSystemCount: number } {
  const unique = Array.from(new Set(allSources.filter((entry) => entry.startsWith('/'))));
  let hiddenSystemCount = 0;
  const kept = unique.filter((entry) => {
    if (!includeSystem && isSystemSource(entry)) {
      hiddenSystemCount += 1;
      return false;
    }
    return true;
  });

  const prefix = commonDirectoryPrefix(kept);
  const rootNodes: DwarfTreeNode[] = [];

  for (const fullPath of kept) {
    const relative = prefix && fullPath.startsWith(prefix + '/')
      ? fullPath.slice(prefix.length + 1)
      : fullPath.replace(/^\/+/, '');
    const parts = relative.split('/').filter(Boolean);
    if (parts.length === 0) {
      continue;
    }
    let currentList = rootNodes;
    let accum = prefix;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const isFile = i === parts.length - 1;
      accum = `${accum}/${part}`;
      let existing = currentList.find((node) => node.name === part && node.type === (isFile ? 'file' : 'directory'));
      if (!existing) {
        existing = isFile
          ? { name: part, path: fullPath, type: 'file' }
          : { name: part, path: accum, type: 'directory', children: [] };
        currentList.push(existing);
      }
      if (!isFile) {
        currentList = existing.children as DwarfTreeNode[];
      }
    }
  }

  sortNodes(rootNodes);
  return { rootLabel: prefix || '/', nodes: rootNodes, hiddenSystemCount };
}
