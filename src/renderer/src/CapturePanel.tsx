import { Check } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CaptureResult, CaptureTarget } from '../../core/ipc'

// How long the confirmation stays before the panel hides.
const SAVED_MS = 900
// The textarea grows with its text up to this height, then scrolls.
const MAX_INPUT_PX = 220

type Notice = { kind: 'saved' | 'error'; text: string } | null

// 随手记: one paragraph into today's daily note. Main shows and hides this page's panel.
export default function CapturePanel(): React.JSX.Element {
  const [target, setTarget] = useState<CaptureTarget | null>(null)
  const [text, setText] = useState('')
  // The heading line picked with Tab or a click. Null means the first heading.
  const [chosen, setChosen] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice>(null)
  const [busy, setBusy] = useState(false)
  // Goes up each time a target arrives, so the panel measures itself and takes focus.
  const [shown, setShown] = useState(0)
  const panel = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const hideTimer = useRef<number | undefined>(undefined)

  const fit = useCallback((): void => {
    if (panel.current) window.mote.fitCapture(panel.current.offsetHeight)
  }, [])

  useEffect(() => {
    const load = (): void => {
      window.clearTimeout(hideTimer.current)
      void window.mote.captureTarget().then((next) => {
        setTarget(next)
        setNotice(next.ok ? null : { kind: 'error', text: next.error })
        setShown((count) => count + 1)
      })
    }
    load()
    return window.mote.onCaptureShown(load)
  }, [])

  // Main shows the panel once it knows the height, so the height goes to main only after the
  // first target is in, and again whenever the text grows or shrinks.
  useEffect(() => {
    const el = panel.current
    if (!el || !shown) return
    const observer = new ResizeObserver(fit)
    observer.observe(el)
    return () => observer.disconnect()
  }, [fit, shown])

  useLayoutEffect(() => {
    if (!shown) return
    fit()
    input.current?.focus()
  }, [fit, shown])

  useLayoutEffect(() => {
    const el = input.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, MAX_INPUT_PX)}px`
    el.style.overflowY = el.scrollHeight > MAX_INPUT_PX ? 'auto' : 'hidden'
  }, [text])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      // Esc in an input method's composition cancels the composition, not the panel.
      if (event.isComposing || event.keyCode === 229) return
      if (event.key === 'Escape') window.mote.hideCapture()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  const headings = target?.ok ? target.headings : []
  const current = headings.find((heading) => heading.line === chosen) ?? headings[0] ?? null

  const cycle = (step: number): void => {
    if (!current) return
    const at = headings.indexOf(current)
    setChosen(headings[(at + step + headings.length) % headings.length].line)
  }

  const save = async (open: boolean): Promise<void> => {
    if (busy || !target?.ok || !text.trim()) return
    setBusy(true)
    const result: CaptureResult = await window.mote
      .capture({ text, heading: current?.line ?? null, open })
      .catch((error: unknown) => ({
        ok: false,
        error: error instanceof Error ? error.message : String(error)
      }))
    setBusy(false)
    if (!result.ok) {
      setNotice({ kind: 'error', text: result.error })
      return
    }
    setText('')
    setChosen(null)
    if (open) return
    setNotice({ kind: 'saved', text: `已记到 ${result.where}` })
    hideTimer.current = window.setTimeout(() => window.mote.hideCapture(), SAVED_MS)
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    // Enter that ends an input method's composition picks the characters. It must not save.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Tab') {
      event.preventDefault()
      cycle(event.shiftKey ? -1 : 1)
    } else if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      void save(event.metaKey)
    }
  }

  const onChange = (event: React.ChangeEvent<HTMLTextAreaElement>): void => {
    setText(event.target.value)
    // Typing again after a save keeps the panel open for the next one.
    if (notice?.kind === 'saved') {
      window.clearTimeout(hideTimer.current)
      setNotice(null)
    }
  }

  return (
    <div className="capture" ref={panel}>
      <textarea
        ref={input}
        rows={1}
        value={text}
        placeholder="想到什么写什么，回车存进今天的日记"
        aria-label="随手记"
        spellCheck={false}
        onChange={onChange}
        onKeyDown={onKeyDown}
      />
      <div className="capture-foot">
        {headings.length > 0 && (
          <span className="capture-chips" role="group" aria-label="记到哪一节">
            {headings.map((heading) => (
              <button
                key={heading.line}
                type="button"
                className="capture-chip"
                tabIndex={-1}
                aria-pressed={heading === current}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setChosen(heading.line)}
              >
                {heading.label || heading.line}
              </button>
            ))}
          </span>
        )}
        {target?.ok && (
          <span className="capture-dest">
            → {target.day}
            {current && (
              <>
                {' · '}
                <b>{current.label || current.line}</b>
              </>
            )}
          </span>
        )}
        {notice ? (
          <span
            className={`capture-end capture-notice ${notice.kind}`}
            role={notice.kind === 'error' ? 'alert' : 'status'}
          >
            {notice.kind === 'saved' && <Check size={14} aria-hidden="true" />}
            {notice.text}
          </span>
        ) : (
          <span className="capture-end capture-keys">
            <kbd>↩</kbd>记下 <kbd>⇧↩</kbd>换行 <kbd>⌘↩</kbd>并打开 <kbd>esc</kbd>
          </span>
        )}
      </div>
    </div>
  )
}
