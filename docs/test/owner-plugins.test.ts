import { readFile, readdir } from "node:fs/promises"
import { relative, resolve } from "node:path"

import { describe, expect, it } from "vitest"

const contentRoot = resolve(import.meta.dirname, "../content/docs")

/** Pages that may call an owner plugin such as `hubKV()`. Apps turn features on through `vitehub()` only. Diagnostic pages come from the error catalogs. */
const ownerPluginCalls: Record<string, string> = {
  "reference/doctor-rules.md": "The rules report owner plugin calls, so their examples show them.",
  "codemods/index.md": "The owner-plugins diff shows the config that the codemod rewrites.",
  "web-container/reference.md": "The row names the removed hubWebContainer() and its replacement.",
}

async function markdownFiles(directory: string): Promise<string[]> {
  const files: string[] = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name)
    if (entry.isDirectory() && entry.name !== "diagnostics") files.push(...await markdownFiles(path))
    else if (entry.name.endsWith(".md")) files.push(path)
  }
  return files
}

describe("owner plugins in docs", () => {
  it("shows vitehub() options instead of owner plugin calls", async () => {
    const pages = new Set<string>()
    for (const path of await markdownFiles(contentRoot)) {
      if (/\bhub[A-Z]\w*\(/.test(await readFile(path, "utf8"))) pages.add(relative(contentRoot, path))
    }
    expect([...pages].sort()).toEqual(Object.keys(ownerPluginCalls).sort())
  })
})
