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

  it("keeps list continuations tight across empty items and resets after a paragraph", async () => {
    const template = '::each{:items="data.items"}\n:insert{:markdown="item"}\n::'
    const items = ["- first\n\n  continued", "", "1. second\n\nNote", "- third"]
    await expect(renderMarkdownTemplate(template, { data: { items } }))
      .resolves.toBe("- first\n\n  continued\n- second\n\nNote\n\n- third")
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

  it("does not merge different tables that share a header", async () => {
    const template = [
      '::each{:items="data.files" as="file"}',
      "| Name |\n| :--- |\n| {{ file.name }} |",
      "",
      "Second table:",
      "",
      "| Name |\n| ---: |\n| {{ file.status }} |",
      "::",
    ].join("\n")
    const output = await renderMarkdownTemplate(template, { data: { files } })
    const blocks = output.split("\n\n").map(block => block.replace(/ +/g, " "))
    expect(blocks.map(block => block.split("\n").at(-1))).toEqual([
      "| a.ts |", "Second table:", "| added |", "| b\\|c.ts |", "Second table:", "| removed |",
    ])
    expect(blocks.filter(block => block.startsWith("| Name |\n"))).toHaveLength(4)
  })

  it("allows pipe-led paragraphs even after a table", async () => {
    const start = '| File |\n| --- |\n::each{:items="data.tags"}\n'
    const data = { tags: ["a", "b"] }
    for (const paragraph of ["| {{ item }}", "\\| {{ item }} |"]) {
      const template = `${start}${paragraph}\n::`
      const output = await renderMarkdownTemplate(template, { data })
      expect(output).toContain("| a")
      expect(output).toContain("| b")
      await expect(renderMarkdownTemplate(template, { data: { tags: [] } })).resolves.not.toContain("{{ item }}")
    }
    await expect(renderMarkdownTemplate('::each{:items="data.tags"}\n| {{ item }} |\n::', { data })).resolves.toBe("| a |\n\n| b |")
  })

  it("renders and infers an authored each element as HTML", async () => {
    const template = '<each :title="data.title">Hello</each>'
    await expect(renderMarkdownTemplate(template, { data: { title: "A & B" } }))
      .resolves.toBe('<each title="A &amp; B">Hello</each>')
    await expect(inferMarkdownTemplateDataType(template)).resolves.toEqual({
      required: true,
      type: '{\n  "title": string | number | boolean\n}',
    })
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

  it("keeps guarded reads of data and outer items optional", async () => {
    const template = [
      '::each{:items="data.groups" as="group"}',
      '::if{:condition="data.enabled"}',
      '::each{:items="group.files" as="file"}',
      "{{ data.title }} / {{ group.name }} / {{ file.name }}",
      "::",
      "::",
      "::",
    ].join("\n")
    await expect(renderMarkdownTemplate(template, { data: { groups: [{}], enabled: false } })).resolves.toBe("")
    await expect(inferMarkdownTemplateDataType(template)).resolves.toEqual({
      required: true,
      type: [
        "{",
        '  "groups": Array<{',
        '    "files"?: Array<{',
        '      "name": string | number | boolean',
        "    }> | null",
        '    "name"?: string | number | boolean | null',
        "  }>",
        '  "enabled"?: unknown',
        '  "title"?: string | number | boolean | null',
        "}",
      ].join("\n"),
    })
  })
})
