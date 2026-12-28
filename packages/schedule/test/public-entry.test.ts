import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { build } from "esbuild"
import { expect, it } from "vitest"

async function entryImports(entry: string): Promise<string[]> {
  const result = await build({
    bundle: true,
    entryPoints: [resolve(import.meta.dirname, entry)],
    format: "esm",
    metafile: true,
    packages: "external",
    platform: "node",
    write: false,
  })
  return Object.values(result.metafile.outputs).flatMap(output => output.imports.map(entry => entry.path))
}

it("keeps build dependencies out of the published application entry", async () => {
  const imports = await entryImports("../dist/index.js")

  expect(imports).not.toContain("esbuild")
  expect(imports).not.toContain("vite")
  expect(imports).not.toContain("node:fs")
  expect(imports).not.toContain("node:fs/promises")
  expect(imports).not.toContain("node:path")
})

it("keeps build dependencies out of the runtime Process entry", async () => {
  const imports = await entryImports("../dist/runtime/process.js")

  expect(imports).not.toContain("esbuild")
  expect(imports).not.toContain("vite")
  expect(imports).not.toContain("node:fs")
  expect(imports).not.toContain("node:fs/promises")
})

it("loads every published JavaScript entry", async () => {
  const packageJson = JSON.parse(await readFile(resolve(import.meta.dirname, "../package.json"), "utf8")) as {
    exports: Record<string, string | { import?: string }>
  }
  const targets = Object.values(packageJson.exports)
    .map(target => typeof target === "string" ? target : target.import)
    .filter((target): target is string => typeof target === "string" && target.endsWith(".js"))

  expect(targets).toContain("./dist/runtime.js")
  for (const target of targets) {
    await expect(import(pathToFileURL(resolve(import.meta.dirname, "..", target)).href), target).resolves.toBeDefined()
  }
})
