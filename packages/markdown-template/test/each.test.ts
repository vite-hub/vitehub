import { describe, expect, it } from "vitest"

import { renderMarkdownTemplate } from "../src/index.ts"
import { inferMarkdownTemplateDataType } from "../src/internal/vite.ts"

const files = [{ name: "a.ts", status: "added", ok: true }, { name: "b|c.ts", status: "removed", ok: false }]

describe("::each", () => {
  it("repeats list items as one tight list", async () => {
    const template = "Files:\n\n::each{:items=\"data.files\" as=\"file\"}\n- {{ file.name }} ({{ file.status }})\n::\n\nEnd."
    await expect(renderMarkdownTemplate(template, { data: { files } }))
      .resolves.toBe("Files:\n\n- a.ts (added)\n- b|c.ts (removed)\n\nEnd.")
  })

  it("keeps a table header once and repeats its rows", async () => {
    const template = "::each{:items=\"data.files\" as=\"file\"}\n| File | Status |\n| --- | --- |\n| {{ file.name }} | {{ file.status }} |\n::\n\nEnd."
    const rendered = await renderMarkdownTemplate(template, { data: { files } })
    expect(rendered.split("\n").map(line => line.replace(/ +/g, " "))).toEqual([
      "| File | Status |",
      "| ---- | ------ |",
      "| a.ts | added |",
      "| b\\|c.ts | removed |",
      "",
      "End.",
    ])
  })

  it("repeats blocks, branches, and plain items", async () => {
    await expect(renderMarkdownTemplate("::each{:items=\"data.files\" as=\"file\"}\n## {{ file.name }}\n\nStatus {{ file.status }}.\n::", { data: { files } }))
      .resolves.toBe("## a.ts\n\nStatus added.\n\n## b|c.ts\n\nStatus removed.")
    await expect(renderMarkdownTemplate("::each{:items=\"data.files\" as=\"file\"}\n::if{:condition=\"file.ok\"}\n- ok {{ file.name }}\n::else\n- bad {{ file.name }}\n::\n::\n::", { data: { files } }))
      .resolves.toBe("- ok a.ts\n- bad b|c.ts")
    await expect(renderMarkdownTemplate("::each{:items=\"data.tags\"}\n- {{ item }}\n::", { data: { tags: ["x", "y"] } }))
      .resolves.toBe("- x\n- y")
  })

  it("nests loops and still reads data", async () => {
    const template = "::each{:items=\"data.groups\" as=\"group\"}\n::each{:items=\"group.files\" as=\"file\"}\n- {{ data.repo }}/{{ group.name }}/{{ file }}\n::\n::"
    await expect(renderMarkdownTemplate(template, { data: { repo: "r", groups: [{ name: "g", files: ["a", "b"] }] } }))
      .resolves.toBe("- r/g/a\n- r/g/b")
  })

  it("renders nothing for an empty list", async () => {
    await expect(renderMarkdownTemplate("A\n\n::each{:items=\"data.files\" as=\"file\"}\n- {{ file.name }}\n::\n\nB", { data: { files: [] } }))
      .resolves.toBe("A\n\nB")
  })

  it("keeps the item name out of scope after the block", async () => {
    await expect(renderMarkdownTemplate("::each{:items=\"data.files\" as=\"file\"}\n- {{ file.name }}\n::\n\n{{ file.name }}", { data: { files } }))
      .rejects.toMatchObject({ code: "MARKDOWN_TEMPLATE_BINDING_OUTSIDE_DATA" })
  })

  it.each([
    ["::each{:items=\"data.missing\" as=\"file\"}\n- x\n::", "MARKDOWN_TEMPLATE_EACH_ITEMS", "is not defined"],
    ["::each{:items=\"data.name\" as=\"file\"}\n- x\n::", "MARKDOWN_TEMPLATE_EACH_ITEMS", "is not an array"],
    ["::each{items=\"data.files\"}\n- x\n::", "MARKDOWN_TEMPLATE_EACH_PROPS", "must be bound"],
    ["::each{:items=\"data.files\" as=\"data\"}\n- x\n::", "MARKDOWN_TEMPLATE_EACH_PROPS", "reserved"],
    ["::each{:items=\"data.files\" as=\"a-b\"}\n- x\n::", "MARKDOWN_TEMPLATE_EACH_PROPS", "plain identifier"],
    ["::each{:items=\"data.files\" :key=\"data.name\"}\n- x\n::", "MARKDOWN_TEMPLATE_EACH_PROPS", "\":key\""],
    ["| File |\n| --- |\n::each{:items=\"data.files\" as=\"file\"}\n| {{ file.name }} |\n::", "MARKDOWN_TEMPLATE_EACH_PROPS", "whole table"],
  ])("rejects %j with %s", async (template, code, why) => {
    await expect(renderMarkdownTemplate(template, { data: { files, name: "n" } }))
      .rejects.toMatchObject({ code, why: expect.stringContaining(why), fix: expect.stringContaining("::each") })
  })

  it("types the list and the item fields that the block reads", async () => {
    const template = [
      "::each{:items=\"data.files\" as=\"file\"}",
      "::if{:condition=\"file.ok\"}",
      "- {{ file.name }} in {{ data.repo }}",
      "::",
      "::",
      "::",
      "",
      "::each{:items=\"data.tags\"}",
      "- {{ item }}",
      "::",
    ].join("\n")
    await expect(inferMarkdownTemplateDataType(template)).resolves.toEqual({
      required: true,
      type: [
        "{",
        "  \"files\": Array<{",
        "    \"ok\"?: unknown",
        "    \"name\"?: string | number | boolean | null",
        "  }>",
        "  \"repo\"?: string | number | boolean | null",
        "  \"tags\": Array<string | number | boolean>",
        "}",
      ].join("\n"),
    })
  })
})
