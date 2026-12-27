import { Decoration, WidgetType, type EditorView } from '@codemirror/view'
import type { Mermaid } from 'mermaid'
import { codeRenderers } from './code'
import type { Renderer } from './preview'
import './mermaid.css'

type Theme = Record<string, string | boolean>
type Drawing = { svg: string } | { error: string }
type Entry = { promise: Promise<Drawing>; done?: Drawing }

// Shown until the first drawing arrives, so the lines below move only once.
const PLACEHOLDER_HEIGHT = 160
const CACHE_LIMIT = 64

const darkScheme = matchMedia('(prefers-color-scheme: dark)')

// Diagrams take their colors and font from the CSS variables of main.css, so they follow the paper
// and ink palette, the color scheme and the body font. Mermaid needs plain values, not var()
// references, so they are read when a drawing is asked for, and a drawing queued behind others
// keeps the theme of the moment it was asked for.
function currentTheme(): Theme {
  const style = getComputedStyle(document.documentElement)
  const css = (name: string): string => style.getPropertyValue(name).trim()
  // The app writes html[data-theme] once it knows the chosen theme. Until then the media query
  // decides, as it does for the CSS variables.
  const set = document.documentElement.dataset.theme
  const ink = css('--text')
  const muted = css('--muted')
  const paper = css('--background')
  const node = css('--diagram-node')
  const nodeBorder = css('--diagram-node-border')
  const cluster = css('--diagram-cluster')
  return {
    darkMode: set === 'dark' || (set !== 'light' && darkScheme.matches),
    background: 'transparent',
    fontFamily: css('--font-text'),
    fontSize: '15px',

    primaryColor: node,
    primaryTextColor: ink,
    primaryBorderColor: nodeBorder,
    secondaryColor: css('--notice'),
    secondaryTextColor: ink,
    secondaryBorderColor: nodeBorder,
    tertiaryColor: paper,
    tertiaryTextColor: ink,
    tertiaryBorderColor: nodeBorder,

    mainBkg: node,
    nodeBorder,
    nodeTextColor: ink,
    clusterBkg: cluster,
    clusterBorder: css('--diagram-cluster-border'),
    clusterTextColor: muted,
    lineColor: muted,
    textColor: ink,
    edgeLabelBackground: paper,
    titleColor: ink,

    noteBkgColor: css('--notice'),
    noteTextColor: css('--notice-text'),
    noteBorderColor: nodeBorder,

    actorBkg: node,
    actorBorder: nodeBorder,
    actorTextColor: ink,
    signalColor: muted,
    signalTextColor: ink,
    labelBoxBkgColor: node,
    labelBoxBorderColor: nodeBorder,
    labelTextColor: ink,
    loopTextColor: ink,
    activationBkgColor: cluster,
    activationBorderColor: nodeBorder,
    sequenceNumberColor: paper
  }
}

// The library loads the first time a diagram is drawn, so a note without one never fetches it.
let library: Promise<Mermaid> | undefined
// mermaid.initialize sets the theme for the whole library, so drawings run one at a time.
let queue: Promise<unknown> = Promise.resolve()
let lastId = 0
const drawings = new Map<string, Entry>()

async function render(code: string, theme: Theme): Promise<Drawing> {
  const id = `mote-mermaid-${++lastId}`
  try {
    library ??= import('mermaid').then((module) => module.default)
    const mermaid = await library
    // Note text may come from a web clipping, so labels stay sanitized and scripts stay off.
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      suppressErrorRendering: true,
      theme: 'base',
      // The default neo look gives nodes a hard-coded grey shadow, a glow on dark paper.
      look: 'classic',
      themeVariables: theme
    })
    return { svg: (await mermaid.render(id, code)).svg }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  } finally {
    // mermaid draws in a scratch element under body and may leave it behind after an error.
    document.getElementById(`d${id}`)?.remove()
  }
}

// One drawing per code text and theme, shared by every widget that shows it.
function drawing(code: string, theme: Theme): Entry {
  const key = `${JSON.stringify(theme)}\n${code}`
  const cached = drawings.get(key)
  if (cached) return cached
  const promise = queue.then(() => render(code, theme))
  queue = promise
  const entry: Entry = { promise }
  void promise.then((done) => (entry.done = done))
  drawings.set(key, entry)
  if (drawings.size > CACHE_LIMIT) drawings.delete(drawings.keys().next().value!)
  return entry
}

function fill(box: HTMLElement, done: Drawing, code: string): void {
  box.classList.remove('mote-mermaid-pending')
  if ('svg' in done) {
    box.classList.remove('mote-mermaid-error')
    box.innerHTML = done.svg
    return
  }
  box.classList.add('mote-mermaid-error')
  const message = document.createElement('div')
  message.className = 'mote-mermaid-message'
  message.textContent = done.error
  const source = document.createElement('pre')
  source.textContent = code
  box.replaceChildren(message, source)
}

// Every mounted diagram draws again when the theme or the font changes, whichever way it is
// announced: the app writes html[data-theme] and html[data-font], and macOS changes the media query.
const redraws = new Set<() => void>()
const redrawAll = (): void => {
  for (const redraw of redraws) redraw()
}
new MutationObserver(redrawAll).observe(document.documentElement, {
  attributes: true,
  attributeFilter: ['data-theme', 'data-font']
})
darkScheme.addEventListener('change', redrawAll)

const shows = new WeakMap<HTMLElement, () => void>()

// A diagram in place of its code block. eq keeps the drawing while the note changes elsewhere,
// and the drawing follows the theme and the font by itself.
class MermaidWidget extends WidgetType {
  constructor(readonly code: string) {
    super()
  }

  eq(other: MermaidWidget): boolean {
    return other.code === this.code
  }

  get estimatedHeight(): number {
    return PLACEHOLDER_HEIGHT
  }

  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement('div')
    box.className = 'mote-mermaid mote-mermaid-pending'
    box.style.minHeight = `${PLACEHOLDER_HEIGHT}px`
    let wanted: Entry | undefined
    const show = (): void => {
      const entry = drawing(this.code, currentTheme())
      wanted = entry
      const draw = (done: Drawing): void => {
        fill(box, done, this.code)
        box.style.minHeight = ''
        view.requestMeasure()
      }
      if (entry.done) return draw(entry.done)
      // The old drawing stays until the new one is ready.
      void entry.promise.then((done) => {
        if (wanted === entry) draw(done)
      })
    }
    show()
    redraws.add(show)
    shows.set(box, show)
    return box
  }

  destroy(dom: HTMLElement): void {
    const show = shows.get(dom)
    if (show) redraws.delete(show)
  }

  // A click puts the cursor at the block, which shows its source in live preview.
  ignoreEvent(): boolean {
    return false
  }
}

const fencedCode = codeRenderers.FencedCode

// A ```mermaid block that starts its line is drawn as a diagram while its source is hidden. Any
// other code block, and one inside a quote or a list item's marker line, stays a code block.
const mermaidCode: Renderer = (node, cx) => {
  const items = fencedCode(node, cx)
  const { doc } = cx.state
  const info = node.node.getChild('CodeInfo')
  if (!info || doc.sliceString(info.from, info.to).trim().split(/\s/)[0] !== 'mermaid') return items
  const first = doc.lineAt(node.from)
  if (!/^[ \t]*$/.test(doc.sliceString(first.from, node.from))) return items
  const text = node.node.getChild('CodeText')
  const code = text ? doc.sliceString(text.from, text.to) : ''
  const from = first.from
  const to = doc.lineAt(node.to).to
  const widget = Decoration.replace({ widget: new MermaidWidget(code), block: true })
  return items.map((item) => ({
    ...item,
    span: { from, to },
    reveal: { from, to },
    concealed: [widget.range(from, to)],
    block: true
  }))
}

export const mermaidRenderers: Record<string, Renderer> = {
  FencedCode: mermaidCode
}
