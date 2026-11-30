import { useCallback, useEffect, useState } from 'react'
import type { RecentVault } from '../../core/ipc'

export function useRecentVaults(): {
  recentVaults: RecentVault[]
  removeRecent: (dir: string) => Promise<void>
} {
  const [recentVaults, setRecentVaults] = useState<RecentVault[]>([])

  useEffect(() => {
    let live = true
    void window.mote?.getRecentVaults?.().then((list) => {
      if (live && Array.isArray(list)) setRecentVaults(list)
    })
    return () => {
      live = false
    }
  }, [])

  const removeRecent = useCallback(async (dir: string): Promise<void> => {
    const next = await window.mote?.removeRecentVault?.(dir)
    if (next) setRecentVaults(next)
  }, [])

  return { recentVaults, removeRecent }
}
