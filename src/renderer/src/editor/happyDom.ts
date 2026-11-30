// Helpers for tests that run a real EditorView in happy-dom.

// happy-dom fires selectionchange inside the call that moves the selection. Browsers queue it as
// a task, and CodeMirror relies on that: the event arrives in the middle of its own update and
// it throws. This queues the event as browsers do. happy-dom calls dispatchEvent again for each
// phase of the queued event; those calls go through.
export function queueSelectionChange(): void {
  const dispatch = document.dispatchEvent.bind(document)
  const queued = new WeakSet<Event>()
  document.dispatchEvent = (event: Event): boolean => {
    if (event.type !== 'selectionchange' || queued.has(event)) return dispatch(event)
    queued.add(event)
    setTimeout(() => dispatch(event))
    return true
  }
}

export const wait = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
