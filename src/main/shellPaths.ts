import { shell } from 'electron'
import type { InVault } from './vaultFs'

// Shell operations on vault paths take an InVault, so the path came from locate() and no folder
// on the way is a symlink. Call these instead of shell.trashItem, shell.showItemInFolder or
// shell.openPath; eslint enforces it.
export function trashPath(full: InVault): Promise<void> {
  return shell.trashItem(full)
}

export function showInFolder(full: InVault): void {
  shell.showItemInFolder(full)
}

export function openPath(full: InVault): Promise<string> {
  return shell.openPath(full)
}
