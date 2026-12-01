import { type VaultEntry, type VaultPath } from '../../core/ipc'

export type TreeNode = VaultEntry & { name: string; children: TreeNode[] }
type FileNode = Extract<TreeNode, { kind: 'note' | 'file' }>

const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
const byName = (a: TreeNode, b: TreeNode): number => collator.compare(a.name, b.name)

// How each order compares two files, as Obsidian's file explorer does. Folders always come first,
// from A to Z, and files that compare equal go by name.
const orders = {
  'name-asc': byName,
  'name-desc': (a: FileNode, b: FileNode) => byName(b, a),
  'mtime-desc': (a: FileNode, b: FileNode) => b.mtime - a.mtime,
  'mtime-asc': (a: FileNode, b: FileNode) => a.mtime - b.mtime,
  'ctime-desc': (a: FileNode, b: FileNode) => b.ctime - a.ctime,
  'ctime-asc': (a: FileNode, b: FileNode) => a.ctime - b.ctime
}

export type SortOrder = keyof typeof orders

// A saved order this version does not know falls back to A to Z, as in Obsidian.
export function parseSortOrder(saved: string | null): SortOrder {
  return saved !== null && Object.hasOwn(orders, saved) ? (saved as SortOrder) : 'name-asc'
}

export function buildTree(entries: VaultEntry[], sortOrder: SortOrder = 'name-asc'): TreeNode[] {
  const roots: TreeNode[] = []
  const nodes = new Map<VaultPath, TreeNode>()
  for (const entry of entries) {
    if (entry.path.startsWith('.')) continue
    const leaf = entry.path.slice(entry.path.lastIndexOf('/') + 1)
    nodes.set(entry.path, {
      ...entry,
      name: entry.kind === 'note' ? leaf.slice(0, -3) : leaf,
      children: []
    })
  }
  for (const node of nodes.values()) {
    const parent = nodes.get(node.path.slice(0, node.path.lastIndexOf('/')) as VaultPath)
    if (node.path.includes('/') && parent) parent.children.push(node)
    else roots.push(node)
  }
  const compare = orders[sortOrder]
  function sort(branch: TreeNode[]): void {
    branch.sort((a, b) => {
      if (a.kind === 'folder' || b.kind === 'folder') {
        return Number(b.kind === 'folder') - Number(a.kind === 'folder') || byName(a, b)
      }
      return compare(a, b) || byName(a, b)
    })
    for (const node of branch) sort(node.children)
  }
  sort(roots)
  return roots
}
