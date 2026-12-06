import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { ConfigEditor } from "../src/shared/config-editor.ts"
import { readNuxtConfig } from "../src/shared/nuxt-config.ts"

const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

async function insert(source: string, entry: string): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), "vitehub-config-editor-"))
  directories.push(cwd)
  await writeFile(join(cwd, "nuxt.config.ts"), source)
  const config = await readNuxtConfig(cwd)
  const editor = new ConfigEditor(config)
  editor.insertProperties(config.root, [entry], new Set())
  return editor.output.toString()
}

describe("ConfigEditor.insertProperties separator", () => {
  it.each([
    ["a line comment", "export default defineNuxtConfig({\n  modules: [] // keep, this\n})\n"],
    ["a block comment", "export default defineNuxtConfig({\n  modules: [] /* one, two, three */\n})\n"],
    ["a comment on its own line", "export default defineNuxtConfig({\n  modules: []\n  // a, b\n})\n"],
  ])("adds the comma after the last property when %s holds commas", async (_name, source) => {
    const output = await insert(source, "devtools: false")
    expect(output).toContain("modules: [],")
    expect(output).toContain("  devtools: false,\n")
  })

  it("adds no second comma when the last property has one", async () => {
    const output = await insert("export default defineNuxtConfig({\n  modules: [], // keep, this\n})\n", "devtools: false")
    expect(output).not.toContain(",,")
    expect(output).toContain("modules: [], // keep, this")
  })

  it("counts the comma of a nested property as no separator of the outer object", async () => {
    const output = await insert("export default defineNuxtConfig({\n  runtimeConfig: { a: 1, b: 2 }\n})\n", "devtools: false")
    expect(output).toContain("runtimeConfig: { a: 1, b: 2 },")
  })
})
