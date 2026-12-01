import { dailyNotePath, dailySkeleton, previousDailyNote, sectionHeadings } from './daily.ts'
import type { CaptureHeading, CaptureTarget, VaultInfo, VaultPath } from './ipc.ts'

// A heading's words without the #s of an ATX heading, opening or closing.
export function headingLabel(line: string): string {
  return line
    .replace(/^ {0,3}#{1,6}(?=\s|$)/, '')
    .replace(/(?:^|\s)#+\s*$/, '')
    .trim()
}

// The day as the panel names it, as in 12月1日.
export function dayLabel(day: Date): string {
  return `${day.getMonth() + 1}月${day.getDate()}日`
}

// Where a capture names its place, as in 12月1日 · 生活.
export function captureWhere(day: Date, heading: string | null): string {
  const label = heading === null ? '' : headingLabel(heading)
  return label ? `${dayLabel(day)} · ${label}` : dayLabel(day)
}

/**
 * Where a capture on `day` goes, read from the index. The headings are those of the day's note
 * when it is there, else those the note will be made with: the previous daily note's.
 */
export async function captureTarget(
  vault: {
    info(): VaultInfo
    noteTexts(paths: readonly VaultPath[]): Promise<{ path: VaultPath; text: string }[]>
  },
  day: Date
): Promise<CaptureTarget> {
  const { entries, config } = vault.info()
  const path = dailyNotePath(config.daily, day)
  if (!path) return { ok: false, error: 'mote 还不会按这个笔记库的日记格式取文件名' }
  const notes = entries.filter((entry) => entry.kind === 'note').map((entry) => entry.path)
  const exists = notes.includes(path)
  const source = exists ? path : previousDailyNote(notes, config.daily, day)
  const text = source ? ((await vault.noteTexts([source]))[0]?.text ?? '') : ''
  const lines = sectionHeadings(exists ? text : dailySkeleton(text))
  const headings: CaptureHeading[] = lines.map((line) => ({ line, label: headingLabel(line) }))
  return { ok: true, day: dayLabel(day), headings }
}
