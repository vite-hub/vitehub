import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { runInThisContext } from "node:vm"
import { afterEach, describe, expect, it } from "vitest"
import { z } from "zod"

import { documents, validateFields } from "../src/documents.ts"
import { inferCollection, inferFields } from "../src/infer.ts"

const cwd = fileURLToPath(new URL("./fixtures/infer", import.meta.url))
const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

async function tempRoot() {
  const root = await mkdtemp(join(tmpdir(), "vitehub-infer-"))
  roots.push(root)
  return root
}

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

  it("reports empty lists as conflicts when a scalar wins the vote", () => {
    expect(inferFields([
      { file: "a.json", fields: { scores: 1, tags: true } },
      { file: "b.json", fields: { scores: 2, tags: false } },
      { file: "c.json", fields: { scores: [], tags: [] } },
      { file: "d.json", fields: { scores: [1], tags: ["item"] } },
    ])).toEqual([
      { conflicts: { array: ["c.json", "d.json"] }, name: "scores", required: true, type: "number" },
      { conflicts: { array: ["c.json"], "string[]": ["d.json"] }, name: "tags", required: true, type: "boolean" },
    ])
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

  it("rejects glob syntax that documents() does not support", async () => {
    await expect(inferCollection("posts/{hello,second}*.md", cwd)).rejects.toMatchObject({ code: "CONTENT_DOCUMENTS_PATH_INVALID" })
  })

  it("matches hidden files and folders but skips directories with the file extension", async () => {
    const root = await tempRoot()
    await mkdir(join(root, "posts/.nested"), { recursive: true })
    await mkdir(join(root, "posts/assets.md"))
    await writeFile(join(root, "posts/.draft.md"), "---\nhidden: true\n---\n")
    await writeFile(join(root, "posts/.nested/a.md"), "---\ntitle: Nested\n---\n")
    expect(await inferCollection("posts/*.md", root)).toMatchObject({
      files: 1,
      fields: [{ name: "hidden", required: true, type: "boolean" }],
    })
    expect(await inferCollection("./posts/**/*.md", root)).toMatchObject({ files: 2, skipped: [] })
  })

  it("generates fields that validate nulls, missing keys, empty lists and invalid date strings", async () => {
    const root = await tempRoot()
    const samples = [
      { title: null, subtitle: null, note: null, scores: [], tags: [], empty: [], date: "2026-13-01" },
      { title: "Second", subtitle: "Present", note: null, scores: [], tags: ["item"], empty: [], date: "2026-13-01" },
      { title: "Third", note: null, scores: [1], tags: [], empty: [], date: "2026-13-01" },
    ]
    for (const [index, sample] of samples.entries()) await writeFile(join(root, `${index}.json`), JSON.stringify(sample))
    const result = await inferCollection("*.json", root)
    const makeDefinition: (define: typeof documents, schemas: typeof z) => ReturnType<typeof documents> = runInThisContext(`(documents, z) => ${result.block}`)
    const definition = makeDefinition(documents, z)
    for (const sample of samples) expect((await validateFields(definition.fields, sample)).issues).toBeUndefined()
    expect(result.fields).toEqual([
      { name: "date", required: true, type: "string" },
      { name: "empty", required: true, type: "array" },
      { name: "note", required: true, type: "null" },
      { name: "scores", required: true, type: "array" },
      { name: "subtitle", nullable: true, required: false, type: "string" },
      { name: "tags", required: true, type: "string[]" },
      { name: "title", nullable: true, required: true, type: "string" },
    ])
  })
})
