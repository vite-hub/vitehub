import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { afterEach, expect, it } from "vitest"

import { glob } from "@vite-hub/source"
import { clearSources } from "@vite-hub/source/internal/registry"

import { defineContent } from "../src/index.ts"
import { buildContentSnapshots } from "../src/snapshots.ts"

const dirs: string[] = []

afterEach(async () => {
  clearSources()
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

it("names the Markdown file whose frontmatter does not parse", async () => {
  const dir = await mkdtemp(join(process.cwd(), ".source-errors-"))
  dirs.push(dir)
  await writeFile(join(dir, "good.md"), "---\ntitle: Good page\n---\n\n# Good\n")
  await writeFile(join(dir, "broken.md"), "---\ntitle: [unclosed\n---\n\n# Broken\n")
  const content = defineContent({ access: "public", source: glob({ cwd: dir, include: "**/*.md" }) })

  const error = await content.get("/good").catch((error: unknown) => error)
  expect(error).toMatchObject({
    code: "CONTENT_R0060",
    message: expect.stringContaining("broken.md does not parse: unexpected end of the stream within a flow collection"),
    fix: expect.stringContaining("vitehub content check"),
    cause: expect.objectContaining({ message: expect.stringContaining("unexpected end of the stream") }),
  })
  const { skipped } = await buildContentSnapshots(content)
  expect(Object.values(skipped)).toEqual([expect.stringContaining("broken.md does not parse")])

  await writeFile(join(dir, "broken.md"), "---\ntitle: Fixed\n---\n")
  await expect(content.get("/good")).resolves.toMatchObject({ data: { title: "Good page" } })
})
