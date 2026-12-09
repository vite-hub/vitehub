import { describe, expect, it } from "vitest"

import { markdown, renderContentHtml } from "../src/index.ts"
import { markdown as collectionsMarkdown, optional } from "../src/collections.ts"

describe("markdown()", () => {
  it("accepts Markdown text and rejects other values", () => {
    const field = markdown()
    expect(field["~standard"].validate("Hello **world**")).toEqual({ value: "Hello **world**" })
    expect(field["~standard"].validate("")).toEqual({ value: "" })
    for (const value of [1, undefined, null, { text: "a" }, { toString: "text" }]) {
      expect(field["~standard"].validate(value)).toEqual({ issues: [{ message: "Expected Markdown text." }] })
    }
  })

  it("describes the field as Markdown with the x-vitehub-markdown keyword", () => {
    expect(markdown()["~standard"].jsonSchema.input({ target: "draft-2020-12" })).toEqual({
      type: "string",
      contentMediaType: "text/markdown",
      description: "Markdown text, such as **bold**, [links](/about), and lists.",
      "x-vitehub-markdown": true,
    })
  })

  it("is a collections field helper that optional() can wrap", () => {
    const field = optional(collectionsMarkdown())
    expect(field["~standard"].validate(undefined)).toEqual({ value: undefined })
    expect(field["~standard"].jsonSchema.output({ target: "draft-2020-12" })["x-vitehub-markdown"]).toBe(true)
  })

  it("renders the field value with renderContentHtml()", async () => {
    const html = await renderContentHtml("Open **daily**.\n\n- [Menu](/menu)\n\n<script>alert(1)</script>")
    expect(html).toContain("<strong>daily</strong>")
    expect(html).toContain("<a href=\"/menu\">Menu</a>")
    expect(html).not.toContain("alert(1)")
  })
})
