import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

import { inferCollection, inferFields } from "../src/infer.ts"

const cwd = fileURLToPath(new URL("./fixtures/infer", import.meta.url))

describe("inferFields", () => {
  it("types each key and marks keys that some files lack as optional", () => {
    expect(inferFields([
      { file: "a.md", fields: { title: "A", n: 1, on: true, when: "2026-01-02", tags: ["x"], meta: { a: 1 }, mixed: [1, "x"] } },
      { file: "b.md", fields: { title: "B" } },
    ])).toEqual([
      { name: "meta", required: false, type: "object" },
      { name: "mixed", required: false, type: "array" },
      { name: "n", required: false, type: "number" },
      { name: "on", required: false, type: "boolean" },
      { name: "tags", required: false, type: "string[]" },
      { name: "title", required: true, type: "string" },
      { name: "when", required: false, type: "date" },
    ])
  })

  it("keeps the most common type and lists the files that disagree", () => {
    expect(inferFields([
      { file: "a.md", fields: { views: 1 } },
      { file: "b.md", fields: { views: 2 } },
      { file: "c.md", fields: { views: "many" } },
    ])).toEqual([{ conflicts: { string: ["c.md"] }, name: "views", required: true, type: "number" }])
  })
})

describe("inferCollection", () => {
  it("prints a documents() call for a folder of Markdown files", async () => {
    const result = await inferCollection("posts/**/*.md", cwd)
    expect(result).toMatchObject({ files: 4, format: "markdown", skipped: [], titleField: "title" })
    expect(result.block).toBe([
      "documents({",
      "  path: \"posts/**/*.md\",",
      "  titleField: \"title\",",
      "  fields: {",
      "    author: z.record(z.string(), z.unknown()).optional(),",
      "    date: z.coerce.date(),",
      "    draft: z.boolean().optional(),",
      "    tags: z.array(z.string()).optional(),",
      "    title: z.string(),",
      "    views: z.number().optional(),",
      "  },",
      "})",
    ].join("\n"))
    expect(result.fields.find(field => field.name === "views")?.conflicts).toEqual({ string: ["posts/nested.md"] })
  })

  it("fails when no file matches", async () => {
    await expect(inferCollection("none/**/*.md", cwd)).rejects.toMatchObject({ code: "CONTENT_INFER_NO_MATCH", message: expect.stringContaining("found no file") })
  })
})
