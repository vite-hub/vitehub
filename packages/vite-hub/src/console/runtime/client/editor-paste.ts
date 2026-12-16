/**
 * Console pastes Markdown through the same codec as the document. Rich HTML and files keep
 * their own paste handlers. A conversion can only replace the selection it started with.
 */
import { Extension } from "@tiptap/core"
import { closeHistory } from "@tiptap/pm/history"
import { Slice } from "@tiptap/pm/model"
import { Plugin } from "@tiptap/pm/state"
import { useConsoleToast } from "./toast"

import type { EditorView } from "@tiptap/pm/view"
import type { createContentEditorCodec } from "@vite-hub/content/editor"

type PasteCodec = Pick<ReturnType<typeof createContentEditorCodec>, "verify" | "fromMarkdown">

const markdown = /^ {0,3}(?:#{1,6}[ \t]|::[a-z]|```|~~~|(?:[-+*>]|\d+[.)])[ \t])|\]\(|:[a-z][\w-]*\[|\*\*|~~/m

export function consoleMarkdownPaste(codec: PasteCodec, active: () => boolean): Extension {
  const toast = useConsoleToast()

  async function paste(view: EditorView, text: string, original: Slice, literal: boolean) {
    const { doc, selection, schema } = view.state
    let slice = original
    try {
      if (!literal && (await codec.verify(text)).writable) {
        const { content } = schema.nodeFromJSON(await codec.fromMarkdown(text))
        slice = new Slice(content, content.firstChild?.type.name === "paragraph" ? 1 : 0, content.lastChild?.type.name === "paragraph" ? 1 : 0)
      }
    }
    catch {
      toast.error("Couldn't read the Markdown. Pasting as text.")
    }
    if (view.isDestroyed || !view.editable || !active()) return
    if (view.state.doc !== doc || !view.state.selection.eq(selection)) {
      toast.error("The document or selection changed. Paste again.")
      return
    }
    view.dispatch(closeHistory(view.state.tr.replaceSelection(slice).setMeta("paste", true).scrollIntoView()))
  }

  return Extension.create({
    name: "vitehubMarkdownPaste",
    addProseMirrorPlugins() {
      let literal = false
      return [new Plugin({
        props: {
          transformPasted(slice, _view, plain) {
            literal = plain
            return slice
          },
          handlePaste(view, event, slice) {
            const data = event.clipboardData
            if (!data || data.files.length || !view.editable || !active()) return false
            if (!literal && data.getData("text/html")) return false
            const text = data.getData("text/plain")
            if (!text || (!literal && !markdown.test(text))) return false
            void paste(view, text, slice, literal)
            return true
          },
        },
      })]
    },
  })
}
