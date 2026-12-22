import { describe, expect, it } from "vitest"
import { parseHTML } from "linkedom"
import { Editor } from "@tiptap/core"
import { DOMParser } from "@tiptap/pm/model"

import { createRealtimeEditorExtensions } from "../src/editor.ts"
import { stubDom } from "./support/dom.ts"

describe("frontmatter HTML", () => {
  it.each([
    { sentinel: true, value: null },
    { sentinel: false, value: "" },
    { sentinel: false, value: "\nname: docs" },
  ])("round-trips frontmatter value $value", ({ sentinel, value }) => {
    stubDom()

    const source = new Editor({
      extensions: createRealtimeEditorExtensions(),
      content: { type: "doc", content: [{ type: "frontmatter", attrs: { value } }] },
      injectCSS: false,
    })

    const html = source.getHTML()
    const serialized = parseHTML(html).document.querySelector("pre")!
    expect(serialized.hasAttribute("data-frontmatter")).toBe(true)
    expect(serialized.hasAttribute("data-frontmatter-empty")).toBe(sentinel)
    expect(serialized.getAttribute("data-frontmatter-value")).toBe(value)

    const parsedDocument = parseHTML(`<!doctype html><html><body>${html}</body></html>`).document
    const parsed = DOMParser.fromSchema(source.schema).parse(parsedDocument.body)
    expect(parsed.toJSON()).toEqual({
      type: "doc",
      content: [
        { type: "frontmatter", attrs: { value } },
        { type: "paragraph" },
      ],
    })

    source.destroy()
  })
})
