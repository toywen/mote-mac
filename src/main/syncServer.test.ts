import { describe, expect, it } from 'vitest'
import { checkServerUrl, DEFAULT_SYNC_SERVER, syncServerOf } from './syncServer'

describe('checkServerUrl', () => {
  it.each([
    ['http://1.2.3.4:8443', 'http://1.2.3.4:8443'],
    ['  http://127.0.0.1:9000/', 'http://127.0.0.1:9000'],
    ['https://sync.example.com', 'https://sync.example.com']
  ])('accepts %s', (text, url) => {
    expect(checkServerUrl(text)).toEqual({ ok: true, url })
  })

  it.each([
    ['', '同步服务配置无效'],
    ['1.2.3.4:8443', '同步服务配置无效'],
    ['ftp://1.2.3.4', '同步服务配置无效'],
    ['http://1.2.3.4:8443/v1', '同步服务配置无效'],
    ['http://1.2.3.4:8443/?a=1', '同步服务配置无效']
  ])('rejects %j', (text, error) => {
    expect(checkServerUrl(text)).toEqual({ ok: false, error })
  })
})

describe('syncServerOf', () => {
  it('uses the deployed service when settings.json names none', () => {
    expect(syncServerOf(undefined)).toEqual({ ok: true, url: DEFAULT_SYNC_SERVER })
  })

  it('uses the address settings.json names', () => {
    expect(syncServerOf('http://127.0.0.1:9000/')).toEqual({
      ok: true,
      url: 'http://127.0.0.1:9000'
    })
  })

  it('reports invalid settings without exposing an address', () => {
    expect(syncServerOf('nope')).toEqual({
      ok: false,
      error: '同步服务配置无效，请检查应用设置'
    })
    expect(syncServerOf(42).ok).toBe(false)
  })
})
