// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { gzipSync } from "node:zlib"
import { describe, expect, it } from "vitest"

const distDir = fileURLToPath(new URL("../dist", import.meta.url))

function listJs(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith(".js"))
    .map(entry => relative(dir, join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
    .sort()
}

describe("built page tools and hosted bundles", () => {
  it("keeps dist/page/loader.js as a tiny gatekeeper stub with a lazy sibling runtime chunk", () => {
    const pageDir = join(distDir, "page")
    const files = listJs(pageDir)
    expect(files).toContain("loader.js")
    const chunks = files.filter(file => file !== "loader.js")
    expect(chunks.length).toBeGreaterThanOrEqual(1)

    const loader = readFileSync(join(pageDir, "loader.js"))
    const loaderText = loader.toString("utf8")
    const loaderGzip = gzipSync(loader, { level: 9 }).length

    expect(loader.length).toBeLessThan(3072)
    expect(loaderGzip).toBeLessThan(1536)
    expect(loaderText).not.toMatch(/^\s*import\s+["']/m)
    expect(loaderText).not.toMatch(/\bexport\s*\{/)
    expect(loaderText).not.toContain("vitehub-pill-hover")
    expect(loaderText).not.toContain("createSpring")
    for (const chunk of chunks) {
      expect(loaderText).toContain(`import(\`./${chunk}\`)`)
    }
  })

  it("keeps hosted-comments/tools.js code-split and free of unreachable realtime and screenshot code", () => {
    const hostedDir = join(distDir, "hosted")
    const files = listJs(hostedDir)
    expect(files).toEqual(expect.arrayContaining([
      "hosted-comments.js",
      "hosted-comments/frame.js",
      "hosted-comments/tools.js",
    ]))

    const hostText = readFileSync(join(hostedDir, "hosted-comments.js"), "utf8")
    expect(hostText).not.toMatch(/-[\w-]{8}\.js/)

    const toolsEntry = readFileSync(join(hostedDir, "hosted-comments/tools.js"))
    expect(toolsEntry.length).toBeLessThan(10_240)

    const toolsFiles = files.filter(file => file !== "hosted-comments.js" && file !== "hosted-comments/frame.js")
    expect(toolsFiles.length).toBeGreaterThan(1)
    const combinedTools = toolsFiles.map(file => readFileSync(join(hostedDir, file), "utf8")).join("\n")
    expect(combinedTools).not.toContain("WebSocket")
    expect(combinedTools).not.toContain("domToCanvas")
    expect(combinedTools).not.toContain("modern-screenshot")
    expect(combinedTools).not.toContain("Saved as a draft. Publish it in the Console.")
  })
})
