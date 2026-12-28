import { app, safeStorage } from 'electron'
import { basename, join } from 'node:path'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import type { AiKeySource, FontMode, ThemeSource, WeReadBookDetail, WeReadData } from '../core/ipc'
import type { JournalHandler, RenameJournal } from './vault'

const settingsFile = (): string => join(app.getPath('userData'), 'settings.json')

/** The signed-in session. The server address is not part of it; see `syncServerUrl`. */
export type SyncSettings = {
  /** The device token, encrypted by the system keychain. Never stored in clear. */
  tokenCipher: string
  /** The signed-in account, for the panel to show who is connected. */
  account?: string
  vaultId?: string
}

export type StoredRecentVault = {
  dir: string
  name: string
  lastOpenedAt: number
}

export type AppSettings = {
  lastVault?: string
  recentVaults?: StoredRecentVault[]
  theme?: ThemeSource
  font?: FontMode
  /** The sync service to use instead of the deployed one. Set by hand in settings.json. */
  syncServerUrl?: string
  sync?: SyncSettings
  /** The assistant's API address instead of DeepSeek's. Set by hand in settings.json. */
  aiBaseUrl?: string
  /** The DeepSeek API key, encrypted by the system keychain like the device token. */
  ai?: { keyCipher: string }
  aiKeySource?: AiKeySource
  /** The WeRead key, encrypted by the system keychain. Never leaves the main process. */
  weRead?: { keyCipher: string }
  /** The WeRead gateway to use instead of the deployed one. Set by hand in settings.json. */
  weReadGatewayUrl?: string
}

/** 微信读书的阅读缓存，和 settings.json 同目录。只存展示用的数据，不存密钥。 */
export type WeReadCache = {
  version: 1
  userVid?: string
  updatedAt?: number
  data?: WeReadData
  books: Record<string, WeReadBookDetail>
}

const weReadCacheFile = (): string => join(app.getPath('userData'), 'weread-cache.json')

/** The token is readable by no one but this user's login. */
export function sealToken(token: string): string {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('系统钥匙串不可用，无法安全保存设备令牌')
  }
  return safeStorage.encryptString(token).toString('base64')
}

export function openToken(cipher: string): string | null {
  try {
    return safeStorage.decryptString(Buffer.from(cipher, 'base64'))
  } catch {
    return null
  }
}

export async function readSettings(): Promise<AppSettings> {
  try {
    return JSON.parse(await readFile(settingsFile(), 'utf8')) as AppSettings
  } catch {
    return {}
  }
}

const RECENT_VAULTS_LIMIT = 12
let writeQueue: Promise<void> = Promise.resolve()

export async function writeSettings(update: Partial<AppSettings>): Promise<void> {
  const run = async (): Promise<void> => {
    const current = await readSettings()
    const next = { ...current, ...update }
    await mkdir(app.getPath('userData'), { recursive: true })
    const tmp = settingsFile() + '.tmp'
    await writeFile(tmp, JSON.stringify(next))
    await rename(tmp, settingsFile())
  }
  writeQueue = writeQueue.then(run, run)
  return writeQueue
}

function normalizeRecentVaults(settings: AppSettings): StoredRecentVault[] {
  const list = Array.isArray(settings.recentVaults)
    ? settings.recentVaults.filter(
        (item): item is StoredRecentVault =>
          Boolean(item) && typeof item.dir === 'string' && item.dir.length > 0
      )
    : []
  if (list.length === 0 && typeof settings.lastVault === 'string' && settings.lastVault) {
    return [
      {
        dir: settings.lastVault,
        name: basename(settings.lastVault) || settings.lastVault,
        lastOpenedAt: Date.now()
      }
    ]
  }
  return list
}

export async function readRecentVaults(): Promise<StoredRecentVault[]> {
  return normalizeRecentVaults(await readSettings())
}

export async function recordRecentVault(dir: string): Promise<void> {
  const current = await readSettings()
  const existing = normalizeRecentVaults(current).filter((item) => item.dir !== dir)
  const next: StoredRecentVault[] = [
    { dir, name: basename(dir) || dir, lastOpenedAt: Date.now() },
    ...existing
  ].slice(0, RECENT_VAULTS_LIMIT)
  await writeSettings({ lastVault: dir, recentVaults: next })
}

export async function removeStoredRecentVault(dir: string): Promise<StoredRecentVault[]> {
  const current = await readSettings()
  const next = normalizeRecentVaults(current).filter((item) => item.dir !== dir)
  const update: Partial<AppSettings> = { recentVaults: next }
  if (current.lastVault === dir) {
    update.lastVault = next[0]?.dir
  }
  await writeSettings(update)
  return next
}

export async function clearLastVault(): Promise<void> {
  await writeSettings({ lastVault: undefined })
}

export function getJournalHandler(dir: string): JournalHandler {
  const hash = Buffer.from(dir).toString('hex').slice(0, 16)
  const file = join(app.getPath('userData'), `journal-${hash}.json`)
  return {
    async read() {
      try {
        const raw = await readFile(file, 'utf8')
        return JSON.parse(raw) as RenameJournal
      } catch {
        return null
      }
    },
    async write(journal: RenameJournal) {
      await mkdir(app.getPath('userData'), { recursive: true })
      const tmp = file + '.tmp'
      await writeFile(tmp, JSON.stringify(journal))
      await rename(tmp, file)
    },
    async clear() {
      await rm(file).catch(() => {})
    }
  }
}

export async function readWeReadCache(): Promise<WeReadCache | null> {
  try {
    const parsed = JSON.parse(await readFile(weReadCacheFile(), 'utf8')) as Partial<WeReadCache>
    if (!parsed || typeof parsed !== 'object') return null
    return {
      version: 1,
      userVid: typeof parsed.userVid === 'string' ? parsed.userVid : undefined,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : undefined,
      data: parsed.data && typeof parsed.data === 'object' ? parsed.data : undefined,
      books:
        parsed.books && typeof parsed.books === 'object'
          ? (parsed.books as Record<string, WeReadBookDetail>)
          : {}
    }
  } catch {
    return null
  }
}

export async function writeWeReadCache(cache: WeReadCache): Promise<void> {
  await mkdir(app.getPath('userData'), { recursive: true })
  const file = weReadCacheFile()
  const tmp = file + '.tmp'
  await writeFile(tmp, JSON.stringify(cache))
  await rename(tmp, file)
}

export async function clearWeReadCache(): Promise<void> {
  await rm(weReadCacheFile()).catch(() => {})
}
