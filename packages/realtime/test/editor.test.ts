import { Editor } from "@tiptap/core"
import type { JSONContent } from "@tiptap/core"
import Collaboration from "@tiptap/extension-collaboration"
import { describe, expect, it, onTestFinished, vi } from "vitest"
import * as Y from "yjs"

import { createRealtimeYDoc, diffRealtimeYDoc, parseCheckedRealtimeYDoc, realtimeJsonEqual } from "../src/document.ts"
import { createRealtimeEditorExtensions, realtimeMarkdownEditor } from "../src/editor.ts"
import { stubDom } from "./support/dom.ts"

describe("realtime editor extensions", () => {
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
    onTestFinished(() => invalid.destroy())
    invalid.getXmlFragment("body").insert(0, [new Y.XmlElement("unknownNode")])
    await expect(parseCheckedRealtimeYDoc(realtimeMarkdownEditor, invalid)).rejects.toThrow()
  })

  function referenceFromMarkdown(markdown: string): JSONContent {
    const editor = new Editor({
      content: markdown || { type: "doc", content: [{ type: "paragraph" }] },
      contentType: "markdown",
      extensions: createRealtimeEditorExtensions(),
      injectCSS: false,
    })
    try {
      const document = editor.getJSON()
      if (document.content?.length === 1 && document.content[0]?.type === "frontmatter") {
        document.content.push({ type: "paragraph", attrs: {} })
      }
      return document
    }
    finally {
      editor.destroy()
    }
  }

  function referenceToMarkdown(document: JSONContent): string {
    const editor = new Editor({ content: document, extensions: createRealtimeEditorExtensions(), injectCSS: false })
    try {
      return editor.getMarkdown()
    }
    finally {
      editor.destroy()
    }
  }

  async function captureOutcome<T>(run: () => Promise<T> | T): Promise<{ ok: true, value: T } | { ok: false, message: string }> {
    try {
      return { ok: true, value: await run() }
    }
    catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  }

  it("matches a fresh TipTap Editor across Markdown edge cases in headless mode", async () => {
    const samples = [
      "",
      "\n\n",
      "\t \n\n  ",
      "---\n---",
      "---\n\n---",
      "---\ntitle: Only Frontmatter\nauthor: Ada\n---",
      "---\r\ntitle: Windows\r\n---\r\n\r\n# Heading\r\n\r\nParagraph.",
      "> [!NOTE]\n> Useful to know.",
      "> [!warning]\n> Take care.\n>\n> A second paragraph.",
      "Before.\n\n> [!TIP]\n> A tip with a [link](https://example.com).\n\nAfter.",
      "> [!IMPORTANT]\n> Crucial detail.",
      "> [!CAUTION]\n> Dangerous step.",
      "> [!NOTE] on the same line",
      "> A quote.\n> [!NOTE]",
      "> [!DRAFT]\n> Not an alert.",
      "[!NOTE]",
      "---\ntitle: Full\n---\n\n# Heading\n\n- item 1\n  - nested\n- item 2\n\n3. third\n4. fourth\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```ts\nconst x = 1\n```\n\nUse **`code`** and *italic* and ~~strike~~.\n\n![alt](https://example.com/a.png)\n\n---\n\nLine 1\\\nLine 2",
      "<em>hi</em>",
      "Hello <strong>world</strong> and <em>friends</em>!",
      "line 1<br>line 2",
      "<!-- comment -->",
      "Before\n\n<!-- hidden -->\n\nAfter",
      "<foo>bar</foo>",
      "Hello <foo>bar</foo> world",
    ]

    for (const markdown of samples) {
      const expectedDoc = referenceFromMarkdown(markdown)
      const actualDoc = await realtimeMarkdownEditor.fromMarkdown(markdown)
      expect(actualDoc).toEqual(expectedDoc)

      const expectedMd = referenceToMarkdown(expectedDoc)
      const actualMd = await realtimeMarkdownEditor.toMarkdown(actualDoc)
      expect(actualMd).toBe(expectedMd)
      expect(await realtimeMarkdownEditor.fromMarkdown(actualMd)).toEqual(referenceFromMarkdown(expectedMd))
    }

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    onTestFinished(() => warn.mockRestore())

    expect(await captureOutcome(() => realtimeMarkdownEditor.fromMarkdown("   "))).toEqual(
      await captureOutcome(() => referenceFromMarkdown("   ")),
    )

    const docSamples: JSONContent[] = [
      { type: "doc" },
      { type: "doc", content: [{ type: "frontmatter", attrs: { value: null } }] },
      { type: "doc", content: [{ type: "frontmatter", attrs: { value: "" } }] },
      { type: "doc", content: [{ type: "frontmatter", attrs: { value: "title: hi" } }] },
      { type: "doc", content: [{ type: "frontmatter", attrs: { value: "title: hi" } }, { type: "paragraph" }] },
      { type: "doc", content: [{ type: "nonexistentNode" }] },
      {},
    ]

    for (const document of docSamples) {
      expect(await captureOutcome(() => realtimeMarkdownEditor.toMarkdown(document))).toEqual(
        await captureOutcome(() => referenceToMarkdown(document)),
      )
    }

    const afterErrors = "---\ntitle: Recovery\n---\n\n> [!NOTE]\n> Still clean."
    const recoveredDoc = await realtimeMarkdownEditor.fromMarkdown(afterErrors)
    expect(recoveredDoc).toEqual(referenceFromMarkdown(afterErrors))
    expect(await realtimeMarkdownEditor.toMarkdown(recoveredDoc)).toBe(referenceToMarkdown(recoveredDoc))
  })

  it("matches a fresh TipTap Editor across HTML, whitespace, and malformed inputs with a DOM", async () => {
    stubDom()
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    onTestFinished(() => warn.mockRestore())

    for (const markdown of ["   ", "<em>hi</em>", "<!-- comment -->", "<foo>bar</foo>", "Hello <foo>bar</foo> world"]) {
      const expectedDoc = referenceFromMarkdown(markdown)
      const actualDoc = await realtimeMarkdownEditor.fromMarkdown(markdown)
      expect(actualDoc).toEqual(expectedDoc)
      expect(await realtimeMarkdownEditor.toMarkdown(actualDoc)).toBe(referenceToMarkdown(expectedDoc))
    }

    const malformed: JSONContent[] = [
      { type: "doc", content: [{ type: "nonexistentNode" }] },
      {},
    ]
    for (const document of malformed) {
      expect(await realtimeMarkdownEditor.toMarkdown(document)).toBe(referenceToMarkdown(document))
    }
  })

  it("returns isolated documents across repeated calls", async () => {
    const table = "| A | B |\n| --- | --- |\n| C | D |"
    async function cellAttributes() {
      const document = await realtimeMarkdownEditor.fromMarkdown(table)
      return document.content?.[0]?.content?.[1]?.content?.[0]?.attrs
    }
    const attrs = await cellAttributes()
    if (!attrs) throw new Error("Missing table cell attributes")
    attrs.colspan = 2
    expect(await cellAttributes()).toMatchObject({ colspan: 1 })

    const firstEmpty = await realtimeMarkdownEditor.fromMarkdown("")
    firstEmpty.content?.push({ type: "paragraph", content: [{ type: "text", text: "mutated" }] })
    expect(await realtimeMarkdownEditor.fromMarkdown("")).toEqual({ type: "doc", content: [{ type: "paragraph" }] })

    const first = await realtimeMarkdownEditor.fromMarkdown("# Hello")
    first.content?.push({ type: "paragraph", content: [{ type: "text", text: "extra" }] })
    const second = await realtimeMarkdownEditor.fromMarkdown("# Hello")
    expect(second).not.toEqual(first)
    expect(await realtimeMarkdownEditor.toMarkdown(second)).toBe("# Hello")
  })
})
