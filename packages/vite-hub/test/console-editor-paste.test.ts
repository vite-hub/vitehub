// @vitest-environment happy-dom
import { Editor } from "@tiptap/core"
import { createContentEditorCodec } from "@vite-hub/content/editor"
import { flushPromises } from "@vue/test-utils"
import { ClipboardEvent, DataTransfer, File, KeyboardEvent } from "happy-dom"
import { afterEach, expect, it, vi } from "vitest"
import { consoleMarkdownPaste } from "../src/console/runtime/client/editor-paste.ts"

const codec = createContentEditorCodec({ kit: { starterKit: { undoRedo: {} } } })
const editors: Editor[] = []

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy()
  vi.restoreAllMocks()
})

function createEditor(active = () => true) {
  const editor = new Editor({ extensions: [...codec.extensions(), consoleMarkdownPaste(codec, active)] })
  editors.push(editor)
  return editor
}

function dispatchHappyDomEvent(editor: Editor, event: unknown) {
  editor.view.dom.dispatchEvent(event as Event)
}

function paste(editor: Editor, text: string, rich?: string | File) {
  const clipboardData = new DataTransfer()
  clipboardData.setData("text/plain", text)
  if (typeof rich === "string") clipboardData.setData("text/html", rich)
  else if (rich) clipboardData.items.add(rich)
  dispatchHappyDomEvent(editor, new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }))
}

it("replaces a selection with a Comark block in one undo step", async () => {
  const editor = createEditor()
  editor.commands.insertContent("Replace me")
  editor.commands.selectAll()
  const body = '::banner{tone="info"}\n## **First steps**\n\n[Read the guide](/guide)\n\n- One\n- Two\n::'
  paste(editor, body)
  await vi.waitFor(() => expect(editor.state.doc.firstChild?.type.name).toBe("comarkBlock"))
  expect(editor.getJSON()).toEqual(editor.schema.nodeFromJSON(await codec.fromMarkdown(body)).toJSON())
  expect(editor.commands.undo()).toBe(true)
  expect(editor.getText()).toBe("Replace me")
})

it("keeps an inline link inside its paragraph and its component", async () => {
  const editor = createEditor()
  editor.commands.setContent(await codec.fromMarkdown("::note\nGo here now.\n::"))
  editor.commands.setTextSelection({ from: 5, to: 9 })
  paste(editor, "[home](/)")
  await vi.waitFor(() => expect(editor.getText()).toContain("Go home now."))
  expect((await codec.toMarkdown(editor.getJSON())).trim()).toBe("::note\nGo [home](/) now.\n::")
})

it("leaves ordinary text, rich HTML, and files to their paste handlers", () => {
  const editor = createEditor()
  const verify = vi.spyOn(codec, "verify")
  paste(editor, "Two lines\nnext line")
  expect(editor.state.doc.childCount).toBe(2)
  paste(editor, "## Title", "<strong>Rich</strong>")
  expect(editor.getHTML()).toContain("<strong>Rich</strong>")
  paste(editor, "## Photo", new File([""], "photo.png", { type: "image/png" }))
  expect(verify).not.toHaveBeenCalled()
})

it("keeps Markdown literal in code and for paste without formatting", () => {
  const editor = createEditor()
  const verify = vi.spyOn(codec, "verify")
  editor.commands.setCodeBlock()
  paste(editor, "## Code")
  expect(editor.getHTML()).toContain("<code>## Code</code>")
  editor.commands.clearContent()
  dispatchHappyDomEvent(editor, new KeyboardEvent("keydown", { key: "v", ctrlKey: true, shiftKey: true }))
  paste(editor, "## **Plain**", "<h2>Plain</h2>")
  expect(editor.getHTML()).toContain("<p>## **Plain**</p>")
  expect(verify).not.toHaveBeenCalled()
})

it("pastes text when the editor cannot keep the Markdown", async () => {
  const editor = createEditor()
  vi.spyOn(codec, "verify").mockResolvedValueOnce({ writable: false })
  paste(editor, "## **Plain**")
  await flushPromises()
  expect(editor.getHTML()).toContain("<p>## **Plain**</p>")
})

it.each(["disabled", "inactive", "selection", "edit", "destroy"])("discards a pending paste after %s", async (change) => {
  let active = true
  const editor = createEditor(() => active)
  editor.commands.insertContent("Keep me")
  const parsed = await codec.fromMarkdown("## Paste")
  let resolve!: (value: typeof parsed) => void
  const pending = new Promise<typeof parsed>(done => { resolve = done })
  vi.spyOn(codec, "verify").mockResolvedValueOnce({ writable: true })
  const parse = vi.spyOn(codec, "fromMarkdown").mockReturnValueOnce(pending)
  paste(editor, "## Paste")
  await flushPromises()
  expect(parse).toHaveBeenCalled()
  if (change === "disabled") editor.setEditable(false)
  if (change === "inactive") active = false
  if (change === "selection") editor.commands.selectAll()
  if (change === "edit") editor.commands.insertContent(" too")
  if (change === "destroy") editor.destroy()
  const before = editor.getJSON()
  resolve(parsed)
  await flushPromises()
  expect(editor.getJSON()).toEqual(before)
})
