import {
  insertNewlineContinueMarkup,
  markdownKeymap,
  markdownLanguage
} from '@codemirror/lang-markdown'
import {
  forceParsing,
  indentNodeProp,
  Language,
  languageDataProp,
  syntaxTree
} from '@codemirror/language'
import { ChangeSet, Prec, type Extension, type Transaction } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { markdownParser } from '../../../core/markdown'

// The shared parser plus two node props that only the editor reads; the tree is the same.
// lang-markdown's Enter and Backspace act only where the top node carries markdownLanguage.data.
// Without an indent rule on Document, Enter would drop a line's indentation.
const parser = markdownParser.configure({
  props: [
    languageDataProp.add({ Document: markdownLanguage.data }),
    indentNodeProp.add({ Document: () => null })
  ]
})

// insertNewlineContinueMarkup trims whitespace before the cursor, which strips the space after
// `[ ]` when Enter is pressed right before a task's text. Without that trailing space, the
// line stops parsing as a TaskMarker and shows `[ ]` as source. Restore that space.
export function continueMarkdownNewline(view: EditorView): boolean {
  // A transaction parses with a 20 ms budget and can leave a partial tree, for example after
  // Tab indents a list on a busy machine. insertNewlineContinueMarkup then finds no list node
  // at the cursor, or misses the items after it when it renumbers an ordered list, so the
  // result depends on how fast the machine parsed. Parse the whole note first.
  forceParsing(view, view.state.doc.length, 100)

  let tr: Transaction | null = null
  const handled = insertNewlineContinueMarkup({
    state: view.state,
    dispatch: (next) => {
      tr = next
    }
  })
  if (!handled || !tr) return false

  const nextTr: Transaction = tr
  if (!nextTr.docChanged) {
    view.dispatch(nextTr)
    return true
  }

  const { state } = view
  const tree = syntaxTree(state)
  const seen = new Set<number>()
  const fixes: { from: number; insert: string }[] = []

  for (const range of state.selection.ranges) {
    if (!range.empty) continue
    const line = state.doc.lineAt(range.from)
    let markerTo = -1
    tree.iterate({
      from: line.from,
      to: line.to,
      enter(node) {
        if (node.name !== 'TaskMarker') return
        const mappedFrom = nextTr.changes.mapPos(node.from, 1)
        const mappedTo = nextTr.changes.mapPos(node.to, -1)
        if (mappedTo - mappedFrom !== node.to - node.from) return
        if (
          nextTr.newDoc.sliceString(mappedFrom, mappedTo) !==
          state.doc.sliceString(node.from, node.to)
        )
          return
        if (!/[ \t]/.test(state.doc.sliceString(node.to, node.to + 1))) return
        if (/[ \t]/.test(nextTr.newDoc.sliceString(mappedTo, mappedTo + 1))) return
        markerTo = mappedTo
        return false
      }
    })
    if (markerTo >= 0 && !seen.has(markerTo)) {
      seen.add(markerTo)
      fixes.push({ from: markerTo, insert: ' ' })
    }
  }

  if (fixes.length === 0) {
    view.dispatch(nextTr)
    return true
  }

  const extra = ChangeSet.of(fixes, nextTr.newDoc.length)
  view.dispatch(
    state.update({
      changes: nextTr.changes.compose(extra),
      selection: nextTr.newSelection.map(extra, 1),
      scrollIntoView: true,
      userEvent: 'input'
    })
  )
  return true
}

const editorKeymap = markdownKeymap.map((binding) =>
  binding.key === 'Enter' ? { ...binding, run: continueMarkdownNewline } : binding
)

// Enter continues a list or quote, and Backspace removes its markup.
export const markdown: Extension = [
  new Language(markdownLanguage.data, parser, [], 'markdown').extension,
  Prec.high(keymap.of(editorKeymap))
]
