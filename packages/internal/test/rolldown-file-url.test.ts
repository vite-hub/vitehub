import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { expect, it } from "vitest"

import { bundleEsmEntry } from "../src/build/rolldown.ts"
import { tempDir, writeText } from "./support/temp.ts"

it("bundles modules imported through file URLs", async () => {
  const dir = await tempDir("vitehub-internal-rolldown-file-url-")
  const dependency = await writeText(join(dir, "dependency.mjs"), 'export default "file URL dependency"\n')
  const entry = await writeText(join(dir, "entry.mjs"), `export { default } from ${JSON.stringify(pathToFileURL(dependency).href)}\n`)
  const outfile = join(dir, "bundle.mjs")

  await bundleEsmEntry(entry, outfile, { format: "esm", platform: "node" })

  expect(await readFile(outfile, "utf8")).toContain("file URL dependency")
})
