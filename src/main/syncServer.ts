/** The deployed sync service. `syncServerUrl` in settings.json replaces it. */
export const DEFAULT_SYNC_SERVER = 'http://8.154.28.245:8443'

/** Reads and checks the configured address without exposing it to the window. */
export function checkServerUrl(
  text: string
): { ok: true; url: string } | { ok: false; error: string } {
  let url: URL
  try {
    url = new URL(text.trim())
  } catch {
    return { ok: false, error: '同步服务配置无效' }
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, error: '同步服务配置无效' }
  }
  if (url.pathname !== '/' || url.search || url.hash) {
    return { ok: false, error: '同步服务配置无效' }
  }
  return { ok: true, url: url.origin }
}

/** The address sync uses: the one settings.json names, or the deployed service. */
export function syncServerOf(
  configured: unknown
): { ok: true; url: string } | { ok: false; error: string } {
  if (configured === undefined) return { ok: true, url: DEFAULT_SYNC_SERVER }
  const checked = checkServerUrl(typeof configured === 'string' ? configured : '')
  if (checked.ok) return checked
  return { ok: false, error: '同步服务配置无效，请检查应用设置' }
}
