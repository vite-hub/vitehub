import { readFile, readdir } from "node:fs/promises"
import { relative, resolve } from "node:path"

import { describe, expect, it } from "vitest"

const contentRoot = resolve(import.meta.dirname, "../content/docs")

/** Pages that may import `nitro/h3` or `h3`. Every other page imports H3 helpers from `vite-hub/server`. */
const h3Pages: Record<string, string> = {
  "agents/sandbox-tutorial.md": "The tutorial runs @vite-hub/sandbox alone with plain Nitro.",
  "channels/server-api.md": "The demo route installs @vite-hub/channels and h3 without vite-hub.",
  "codemods/nuxt-modules.md": "The diff shows an H3 import that the codemod does not change.",
  "getting-started/installation.md": "The existing Nitro app section keeps the Nitro import of the health route.",
  "reference/doctor-rules.md": "The import rule shows the h3 import that it reports.",
}

async function markdownFiles(directory: string): Promise<string[]> {
  const files: string[] = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name)
    if (entry.isDirectory()) files.push(...await markdownFiles(path))
    else if (entry.name.endsWith(".md")) files.push(path)
  }
  return files
}

describe("server imports in docs", () => {
  it("imports H3 helpers from vite-hub/server except on allowlisted pages", async () => {
    const pages: string[] = []
    for (const file of await markdownFiles(contentRoot)) {
      const source = await readFile(file, "utf8")
      if (/from\s+['"](?:nitro\/h3|h3)['"]/.test(source)) pages.push(relative(contentRoot, file).replaceAll("\\", "/"))
    }

    expect(pages.sort()).toEqual(Object.keys(h3Pages).sort())
  })
})
