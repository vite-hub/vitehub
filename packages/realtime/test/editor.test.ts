import { Editor } from "@tiptap/core"
import Collaboration from "@tiptap/extension-collaboration"
import { parseHTML } from "linkedom"
import { afterEach, describe, expect, it, vi } from "vitest"
import * as Y from "yjs"

import { createRealtimeYDoc, diffRealtimeYDoc, parseCheckedRealtimeYDoc, realtimeJsonEqual } from "../src/document.ts"
import { createRealtimeEditorExtensions, realtimeMarkdownEditor } from "../src/editor.ts"

function stubDom() {
  const { document, window } = parseHTML("<!doctype html><html><body></body></html>")
  Object.defineProperty(document, "implementation", {
    value: { createHTMLDocument: () => parseHTML("<!doctype html><html><body></body></html>").document },
  })
  Object.defineProperty(document, "getSelection", {
    value: () => ({ addRange() {}, rangeCount: 0, removeAllRanges() {} }),
  })
  vi.stubGlobal("document", document)
  vi.stubGlobal("window", window)
}

describe("realtime editor extensions", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("adds no empty paragraph per collaborator after a document that ends in a list", () => {
    stubDom()
    const docs = [new Y.Doc(), new Y.Doc()]
    docs.forEach((doc, index) => doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== "relay") Y.applyUpdate(docs[1 - index]!, update, "relay")
    }))
    const editors = docs.map(doc => new Editor({
      extensions: [...createRealtimeEditorExtensions({ collaborative: true }), Collaboration.configure({ fragment: doc.getXmlFragment("body") })],
      injectCSS: false,
    }))
    editors[0]!.commands.setContent({ type: "doc", content: [{ type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "one" }] }] }] }] })

    for (const editor of editors) {
      expect(editor.getJSON().content?.map(node => node.type)).toEqual(["bulletList"])
      editor.destroy()
    }
  })
})

describe("realtime Markdown editor", () => {
  const readAndWrite = async (markdown: string) => realtimeMarkdownEditor.toMarkdown(await realtimeMarkdownEditor.fromMarkdown(markdown))

  it("writes a GitHub alert back as an alert", async () => {
    for (const markdown of [
      "> [!NOTE]\n> Useful to know.",
      "> [!warning]\n> Take care.\n>\n> A second paragraph.",
      "Before.\n\n> [!TIP]\n> A tip with a [link](https://example.com).\n\nAfter.",
    ]) {
      expect(await readAndWrite(markdown)).toBe(markdown)
    }
  })

  it("escapes brackets that are not an alert's first line", async () => {
    expect(await readAndWrite("> [!NOTE] on the same line")).toBe("> \\[!NOTE\\] on the same line")
    expect(await readAndWrite("> A quote.\n> [!NOTE]")).toBe("> A quote.\n> \\[!NOTE\\]")
    expect(await readAndWrite("> [!DRAFT]\n> Not an alert.")).toBe("> \\[!DRAFT\\]\n> Not an alert.")
    expect(await readAndWrite("[!NOTE]")).toBe("\\[!NOTE\\]")
  })

  it("parses, validates, checks read-back, and diffs a Y.Doc in a single pass", async () => {
    const doc = await createRealtimeYDoc(realtimeMarkdownEditor, { body: "# Heading\n\nBody paragraph.", fields: { title: "Title", tags: ["a", "b"] } })
    try {
      const checked = await parseCheckedRealtimeYDoc(realtimeMarkdownEditor, doc)
      expect(checked.fields).toEqual({ tags: ["a", "b"], title: "Title" })
      const body = await realtimeMarkdownEditor.toMarkdown(checked.content)
      expect(await checked.readsBack(body)).toBe(true)
      const emptyDiff = await diffRealtimeYDoc(realtimeMarkdownEditor, doc, { body, fields: { title: "Title", tags: ["a", "b"] } }, { body, fields: checked.fields })
      expect(emptyDiff.byteLength).toBe(0)
      expect(realtimeJsonEqual({ a: 1, b: [true, null] }, { b: [true, undefined], a: 1 })).toBe(true)
      expect(realtimeJsonEqual({ a: 1 }, { a: 2 })).toBe(false)
    }
    finally {
      doc.destroy()
    }
    const invalid = new Y.Doc()
    try {
      invalid.getXmlFragment("body").insert(0, [new Y.XmlElement("unknownNode")])
      await expect(parseCheckedRealtimeYDoc(realtimeMarkdownEditor, invalid)).rejects.toThrow()
    }
    finally {
      invalid.destroy()
    }
  })
})
