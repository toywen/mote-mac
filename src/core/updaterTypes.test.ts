import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { isNewerVersion, pickBestAsset, type ReleaseAsset } from './updaterTypes.js'

describe('updaterTypes - isNewerVersion', () => {
  it('is true only when the release tag is a higher version than the running app', () => {
    expect(isNewerVersion('v1.0.1', '1.0.0')).toBe(true)
    expect(isNewerVersion('1.1.0', '1.0.9')).toBe(true)
    expect(isNewerVersion('2.0.0', '1.99.99')).toBe(true)
    expect(isNewerVersion('V2.10.5', '2.9.9')).toBe(true)
    expect(isNewerVersion('1.0.0', '1.0.0')).toBe(false)
    expect(isNewerVersion('v1.0.0', '1.0.0')).toBe(false)
    expect(isNewerVersion('1.0.0-beta.1', '1.0.0')).toBe(false)
    expect(isNewerVersion('0.9.9', '1.0.0')).toBe(false)
    expect(isNewerVersion('1.0.0', '1.0.1')).toBe(false)
  })
})

describe('updaterTypes - pickBestAsset', () => {
  const assets: ReleaseAsset[] = [
    {
      name: 'mote-1.0.1-arm64.dmg',
      browserDownloadUrl: 'https://example.com/arm64.dmg',
      size: 100,
      contentType: 'application/octet-stream'
    },
    {
      name: 'mote-1.0.1-arm64-mac.zip',
      browserDownloadUrl: 'https://example.com/arm64.zip',
      size: 100,
      contentType: 'application/zip'
    },
    {
      name: 'mote-1.0.1-x64.dmg',
      browserDownloadUrl: 'https://example.com/x64.dmg',
      size: 100,
      contentType: 'application/octet-stream'
    },
    {
      name: 'mote-1.0.1-x64-mac.zip',
      browserDownloadUrl: 'https://example.com/x64.zip',
      size: 100,
      contentType: 'application/zip'
    }
  ]

  it('picks arm64 zip when target arch is arm64', () => {
    const picked = pickBestAsset(assets, 'arm64')
    expect(picked?.name).toBe('mote-1.0.1-arm64-mac.zip')
  })

  it('picks x64 zip when target arch is x64', () => {
    const picked = pickBestAsset(assets, 'x64')
    expect(picked?.name).toBe('mote-1.0.1-x64-mac.zip')
  })

  it('falls back to dmg if zip is not available', () => {
    const dmgOnly: ReleaseAsset[] = [
      {
        name: 'mote-1.0.1-arm64.dmg',
        browserDownloadUrl: 'https://example.com/arm64.dmg',
        size: 100,
        contentType: 'application/octet-stream'
      }
    ]
    const picked = pickBestAsset(dmgOnly, 'arm64')
    expect(picked?.name).toBe('mote-1.0.1-arm64.dmg')
  })

  it('returns null if no macOS assets match', () => {
    const winAssets: ReleaseAsset[] = [
      {
        name: 'mote-1.0.1-setup.exe',
        browserDownloadUrl: 'https://example.com/setup.exe',
        size: 100,
        contentType: 'application/octet-stream'
      }
    ]
    expect(pickBestAsset(winAssets, 'arm64')).toBeNull()
  })

  it('rejects arm64 assets when target is x64 and returns null if only arm64 assets exist', () => {
    const armOnly: ReleaseAsset[] = [
      {
        name: 'mote-1.0.0-arm64.dmg',
        browserDownloadUrl: 'https://example.com/arm64.dmg',
        size: 100,
        contentType: 'application/octet-stream'
      },
      {
        name: 'mote-1.0.0-arm64-mac.zip',
        browserDownloadUrl: 'https://example.com/arm64-mac.zip',
        size: 100,
        contentType: 'application/zip'
      }
    ]
    expect(pickBestAsset(armOnly, 'x64')).toBeNull()
  })

  it('picks universal asset when target is x64 or arm64 and universal is provided', () => {
    const universalAssets: ReleaseAsset[] = [
      {
        name: 'mote-1.0.1-universal.dmg',
        browserDownloadUrl: 'https://example.com/universal.dmg',
        size: 200,
        contentType: 'application/octet-stream'
      },
      {
        name: 'mote-1.0.1-universal-mac.zip',
        browserDownloadUrl: 'https://example.com/universal.zip',
        size: 200,
        contentType: 'application/zip'
      }
    ]
    expect(pickBestAsset(universalAssets, 'x64')?.name).toBe('mote-1.0.1-universal-mac.zip')
    expect(pickBestAsset(universalAssets, 'arm64')?.name).toBe('mote-1.0.1-universal-mac.zip')
  })
})

describe('updaterTypes - pickBestAsset on any release', () => {
  type Part = {
    arch: 'arm64' | 'aarch64' | 'x64' | 'universal' | ''
    platform: 'mac' | 'darwin' | ''
    ext: 'zip' | 'dmg' | 'exe' | 'zip.blockmap' | 'yml'
    archFirst: boolean
    upper: boolean
  }
  const part = fc.record({
    arch: fc.constantFrom('arm64', 'aarch64', 'x64', 'universal', '') as fc.Arbitrary<Part['arch']>,
    platform: fc.constantFrom('mac', 'darwin', '') as fc.Arbitrary<Part['platform']>,
    ext: fc.constantFrom('zip', 'dmg', 'exe', 'zip.blockmap', 'yml') as fc.Arbitrary<Part['ext']>,
    archFirst: fc.boolean(),
    upper: fc.boolean()
  })
  const nameOf = (p: Part): string => {
    const tags = p.archFirst ? [p.arch, p.platform] : [p.platform, p.arch]
    const name = ['mote', '1.0.1', ...tags].filter(Boolean).join('-') + '.' + p.ext
    return p.upper ? name.toUpperCase() : name
  }

  // Lower is better; null means never offer it. An Intel Mac runs no arm64 build; an Apple
  // silicon Mac runs any Mac build, x64 ones through Rosetta. Only a zip or a dmg installs.
  // Within that: the Mac's own arch, then universal, then a Mac build tagged with no other arch,
  // and on Apple silicon last of all any other build. A zip beats a dmg of the same rank.
  const rank = (p: Part, target: 'arm64' | 'x64'): number | null => {
    if (p.ext !== 'zip' && p.ext !== 'dmg') return null
    const arm = p.arch === 'arm64' || p.arch === 'aarch64'
    if (target === 'x64' && arm) return null
    const zip = p.ext === 'zip' ? 0 : 1
    if (p.arch === target) return zip
    if (p.arch === 'universal') return 2 + zip
    const other = target === 'arm64' ? p.arch === 'x64' : arm
    if (!other && p.platform) return 4 + zip
    return target === 'arm64' ? 6 + zip : null
  }

  it('0981906: offers only a build the Mac can run, the best ranked one there is', () => {
    fc.assert(
      fc.property(
        fc.array(part, { maxLength: 6 }),
        fc.constantFrom('x64', 'arm64'),
        (parts, target) => {
          const assets: ReleaseAsset[] = parts.map((p, i) => ({
            name: nameOf(p),
            browserDownloadUrl: `https://example.com/${i}`,
            size: 100,
            contentType: 'application/octet-stream'
          }))
          const ranks = parts.map((p) => rank(p, target))
          const best = Math.min(...ranks.map((r) => r ?? Infinity))
          const expected = best === Infinity ? null : assets[ranks.indexOf(best)]
          expect(pickBestAsset(assets, target)).toBe(expected)
        }
      )
    )
  })
})
