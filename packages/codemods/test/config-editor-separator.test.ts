import { describe, expect, it } from "vitest"

import { ConfigEditor } from "../src/shared/config-editor.ts"
import { readNuxtConfig } from "../src/shared/nuxt-config.ts"
import { createApp } from "./support/temp.ts"

async function insert(source: string, entry: string): Promise<string> {
  const cwd = await createApp({ "nuxt.config.ts": source }, { inTmp: true, prefix: "vitehub-config-editor-" })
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
