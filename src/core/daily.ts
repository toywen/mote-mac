import type { SyntaxNode } from '@lezer/common'
import { parseVaultPath, type VaultConfig, type VaultPath } from './ipc.ts'
import { markdownParser } from './markdown.ts'
import { sourceText } from './text.ts'

export type DailyConfig = VaultConfig['daily']

// Obsidian names a daily note with a moment.js format. This is moment's formattingTokens: a
// [bracketed] literal, or a token or one character, which a backslash turns into a literal.
const tokens =
  /\[([^[]*)\]|(\\)?([Hh]mm(?:ss)?|Mo|MM?M?M?|Do|DDDo|DD?D?D?|ddd?d?|do?|w[o|w]?|W[o|W]?|Qo?|N{1,5}|YYYYYY|YYYYY|YYYY|YY|y{2,4}|yo?|gg(?:ggg?)?|GG(?:GGG?)?|e|E|a|A|hh?|HH?|kk?|mm?|ss?|S{1,9}|x|X|zz?|ZZ?|[\s\S])/g

// The one-character matches that are moment tokens. Every longer match is one.
const singleTokens = new Set('MDdeEwWQYyaAHhkmsSxXzZN')

const pad = (n: number, width: number): string => String(n).padStart(width, '0')

// Monday-based ISO week and its year.
function isoWeek(day: Date): { week: number; year: number } {
  const date = new Date(Date.UTC(day.getFullYear(), day.getMonth(), day.getDate()))
  const weekday = date.getUTCDay() || 7
  date.setUTCDate(date.getUTCDate() + 4 - weekday)
  const year = date.getUTCFullYear()
  const week = Math.ceil(((date.getTime() - Date.UTC(year, 0, 1)) / 86400000 + 1) / 7)
  return { week, year }
}

function dayOfYear(day: Date): number {
  return (
    (Date.UTC(day.getFullYear(), day.getMonth(), day.getDate()) -
      Date.UTC(day.getFullYear(), 0, 1)) /
      86400000 +
    1
  )
}

// Only tokens whose output does not depend on Obsidian's language. Month and weekday names, and
// ordinals, change with it, and mote cannot read which language Obsidian uses.
const numeric: Record<string, (day: Date) => string> = {
  YYYY: (d) => pad(d.getFullYear(), 4),
  Y: (d) => pad(d.getFullYear(), 4),
  YY: (d) => pad(d.getFullYear() % 100, 2),
  Q: (d) => String(Math.floor(d.getMonth() / 3) + 1),
  M: (d) => String(d.getMonth() + 1),
  MM: (d) => pad(d.getMonth() + 1, 2),
  D: (d) => String(d.getDate()),
  DD: (d) => pad(d.getDate(), 2),
  DDD: (d) => String(dayOfYear(d)),
  DDDD: (d) => pad(dayOfYear(d), 3),
  d: (d) => String(d.getDay()),
  E: (d) => String(d.getDay() || 7),
  W: (d) => String(isoWeek(d).week),
  WW: (d) => pad(isoWeek(d).week, 2),
  GG: (d) => pad(isoWeek(d).year % 100, 2),
  GGGG: (d) => pad(isoWeek(d).year, 4)
}

// The format as a function of the day, or null when it uses a token mote does not format.
function compile(format: string): ((day: Date) => string) | null {
  const parts: (string | ((day: Date) => string))[] = []
  for (const [, bracket, escaped, match] of format.matchAll(tokens)) {
    if (bracket !== undefined) parts.push(bracket)
    else if (escaped || (match.length === 1 && !singleTokens.has(match))) parts.push(match)
    else {
      const write = numeric[match]
      if (!write) return null
      parts.push(write)
    }
  }
  return (day) => parts.map((part) => (typeof part === 'string' ? part : part(day))).join('')
}

// A date formatted as moment.js would, or null when the format uses a token mote does not format.
export function formatDate(format: string, day: Date): string | null {
  return compile(format)?.(day) ?? null
}

// Names the daily note of a day as Obsidian's daily notes plugin does. Null when mote cannot
// name it the way Obsidian does, so it never makes a note Obsidian would not find.
function dailyNamer(config: DailyConfig): ((day: Date) => VaultPath) | null {
  const name = compile(config.format || 'YYYY-MM-DD')
  if (!name) return null
  const folder = config.folder.replace(/^\/+|\/+$/g, '')
  const namer = (day: Date): VaultPath =>
    `${folder ? `${folder}/` : ''}${name(day)}.md` as VaultPath
  // Tokens only write digits, so a path that is valid for one day is valid for every day.
  try {
    parseVaultPath(namer(new Date(2000, 0, 1)))
  } catch {
    return null
  }
  return namer
}

// Where Obsidian's daily notes plugin keeps the note for a day, or null as dailyNamer says.
export function dailyNotePath(config: DailyConfig, day: Date): VaultPath | null {
  return dailyNamer(config)?.(day) ?? null
}

// The latest daily note in the days before day, looking back at most `days` days.
export function previousDailyNote(
  notes: Iterable<VaultPath>,
  config: DailyConfig,
  day: Date,
  days = 366
): VaultPath | null {
  const name = dailyNamer(config)
  if (!name) return null
  // A format with tokens names every note with digits, so a vault with no such note has no
  // daily note, and the walk back is skipped.
  const digits = /\d/.test(name(day))
  const known = new Set([...notes].filter((note) => !digits || /\d/.test(note)))
  if (known.size === 0) return null
  for (let back = 1; back <= days; back++) {
    const path = name(new Date(day.getFullYear(), day.getMonth(), day.getDate() - back))
    if (path === null) return null
    if (known.has(path)) return path
  }
  return null
}

// The day's date as YYYY-MM-DD in local time.
export function dayKey(day: Date): string {
  return `${pad(day.getFullYear(), 4)}-${pad(day.getMonth() + 1, 2)}-${pad(day.getDate(), 2)}`
}

type Heading = { line: number; text: string }

// The ATX headings of normalized text, by line number, as the shared parser finds them. A # in
// a code block or in properties is not a heading.
function headings(text: string): Heading[] {
  const starts = [0]
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1)
  const lineAt = (pos: number): number => {
    let lo = 0
    let hi = starts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (starts[mid] <= pos) lo = mid
      else hi = mid - 1
    }
    return lo
  }
  const found: Heading[] = []
  const tree = markdownParser.parse(text)
  for (let node: SyntaxNode | null = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (!/^ATXHeading[1-6]$/.test(node.name)) continue
    const line = lineAt(node.from)
    found.push({ line, text: text.slice(node.from, node.to).trimEnd() })
  }
  return found
}

// The heading lines of a note, as written, for a capture to go under.
export function sectionHeadings(raw: string): string[] {
  return headings(sourceText(raw).text).map((heading) => heading.text)
}

// A new daily note's text: the previous one's headings, a blank line after each.
export function dailySkeleton(previous: string): string {
  return sectionHeadings(previous)
    .map((heading) => `${heading}\n`)
    .join('\n')
}

// Where typing goes on in a note, in its normalized text: after the last line written under the
// first heading, or on the empty line below it. Without headings, at the end.
export function writingPlace(text: string): number {
  const lines = text.split('\n')
  const found = headings(text)
  const offset = (line: number): number =>
    lines.slice(0, line).reduce((sum, l) => sum + l.length + 1, 0)
  if (found.length === 0) return text.length
  const first = found[0].line
  const end = found.length > 1 ? found[1].line : lines.length
  let last = first
  for (let line = first + 1; line < end; line++) if (lines[line].trim()) last = line
  if (last === first && first + 1 < end && !lines[first + 1].trim()) return offset(first + 1)
  return offset(last) + lines[last].length
}

// Adds text as a new paragraph at the end of the section under heading, or at the end of the note
// when heading is null or not in it. Works on the file's text as read: every existing character,
// BOM and line break stays where it was, and new lines use the file's first line break.
export function insertIntoSection(raw: string, heading: string | null, block: string): string {
  const added = block
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
  while (added.length && !added[0].trim()) added.shift()
  while (added.length && !added[added.length - 1].trim()) added.pop()
  if (!added.length) return raw
  const { text, format } = sourceText(raw)
  const lines = text.split('\n')
  const found = headings(text)
  const index = heading === null ? -1 : found.findIndex((h) => h.text === heading.trimEnd())
  const start = index === -1 ? -1 : found[index].line
  const end = index === -1 ? lines.length : (found[index + 1]?.line ?? lines.length)
  let last = start
  for (let line = Math.max(start + 1, 0); line < end; line++) if (lines[line].trim()) last = line
  const sep = format.preferred
  if (last === -1) {
    // An empty note: the paragraph is all of it, after what blank lines there were.
    return raw + added.join(sep)
  }
  const next = lines[last + 1]
  const insert = sep + sep + added.join(sep) + (next !== undefined && next.trim() !== '' ? sep : '')
  // The end of line `last` in the raw text: each earlier line break may be \r\n.
  let at = format.bom.length
  for (let line = 0; line < last; line++) at += lines[line].length + format.breaks[line].length
  at += lines[last].length
  return raw.slice(0, at) + insert + raw.slice(at)
}
