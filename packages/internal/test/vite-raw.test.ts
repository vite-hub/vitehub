import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { build } from "esbuild"
import { describe, expect, it } from "vitest"

import { bundleEsbuildEntry } from "../src/build/esbuild.ts"
import { bundleEsmEntry } from "../src/build/rolldown.ts"
import { parseViteRawRequest, resolveViteRawSpecifier } from "../src/build/vite-raw.ts"
import { tempDir, tempProject, writeText } from "./support/temp.ts"

describe("parseViteRawRequest", () => {
  it.each([
    ["./context.md?raw", "./context.md"],
    ["./context.md?raw&inline", "./context.md"],
    ["./context.md?inline&raw", "./context.md"],
    ["/@fs/app/context.md?raw", "/@fs/app/context.md"],
  ])("reads the bare raw flag of %s", (id, path) => {
    expect(parseViteRawRequest(id)).toEqual({ path })
  })

  it.each(["./context.md", "./context.md?raw=1", "./context.md?rawish", "./context.md?url", "./raw.md"])("ignores %s", (id) => {
    expect(parseViteRawRequest(id)).toBeUndefined()
  })
})

describe("resolveViteRawSpecifier", () => {
  it("prefers public files, then root files, then an existing file path", async () => {
    const rootDir = await tempProject("vitehub-internal-vite-raw-", {
      "public/robots.txt": "public\n",
      "robots.txt": "root\n",
      "root-only.md": "root\n",
    })
    const outsideFile = await writeText(join(await tempDir("vitehub-internal-vite-raw-"), "outside.md"), "outside\n")

    await expect(resolveViteRawSpecifier("/robots.txt", rootDir)).resolves.toBe(join(rootDir, "public", "robots.txt"))
    await expect(resolveViteRawSpecifier("/root-only.md", rootDir)).resolves.toBe(join(rootDir, "root-only.md"))
    await expect(resolveViteRawSpecifier(outsideFile, rootDir)).resolves.toBe(outsideFile)
    await expect(resolveViteRawSpecifier("/missing.md", rootDir)).resolves.toBe(join(rootDir, "missing.md"))
    await expect(resolveViteRawSpecifier(`/@fs/${outsideFile}`, rootDir)).resolves.toBe(outsideFile)
    await expect(resolveViteRawSpecifier("/robots.txt", undefined)).resolves.toBe("/robots.txt")
    await expect(resolveViteRawSpecifier("./context.md", rootDir)).resolves.toBe("./context.md")
  })
})

describe.each([
  ["esbuild", (entry: string, outfile: string, rootDir: string) => bundleEsbuildEntry(build, entry, outfile, { platform: "node", rootDir })],
  ["rolldown", (entry: string, outfile: string, rootDir: string) => bundleEsmEntry(entry, outfile, { format: "esm", platform: "node", rootDir })],
])("%s Vite raw imports", (_, bundle) => {
  it("loads relative, root, public, /@fs/, and file path imports as text", async () => {
    const outsideFile = await writeText(join(await tempDir("vitehub-internal-vite-raw-"), "outside.md"), "outside\n")
    const rootDir = await tempProject("vitehub-internal-vite-raw-", {
      "context.md": "relative\n",
      "src/root.md": "root\n",
      "robots.txt": "root robots\n",
      "public/robots.txt": "public robots\n",
      "entry.mjs": [
        `import relative from "./context.md?raw&inline"`,
        `import root from "/src/root.md?raw"`,
        `import robots from "/robots.txt?raw"`,
        `import fs from ${JSON.stringify(`/@fs/${outsideFile}?raw`)}`,
        `import file from ${JSON.stringify(`${outsideFile}?raw`)}`,
        `export default { file, fs, relative, robots, root }`,
        ``,
      ].join("\n"),
    })
    const outfile = join(rootDir, "bundle.mjs")

    await bundle(join(rootDir, "entry.mjs"), outfile, rootDir)

    const loaded = await import(`${pathToFileURL(outfile).href}?t=${Date.now()}`) as { default: Record<string, string> }
    expect(loaded.default).toEqual({ file: "outside\n", fs: "outside\n", relative: "relative\n", robots: "public robots\n", root: "root\n" })
  })

  it("does not load a raw value query as text", async () => {
    const rootDir = await tempProject("vitehub-internal-vite-raw-", {
      "context.md": "# Context\n",
      "entry.mjs": 'import context from "./context.md?raw=1"\nexport default context\n',
    })

    await expect(bundle(join(rootDir, "entry.mjs"), join(rootDir, "bundle.mjs"), rootDir)).rejects.toThrow(/context\.md/)
  })
})
