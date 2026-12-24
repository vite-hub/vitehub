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
  it("keeps the gatekeeper tiny and its v1 runtime URL and export stable across deploys", async () => {
    const pageDir = join(distDir, "page")
    expect(listJs(pageDir)).toEqual(["loader.js", "runtime-v1.js"])

    const loader = readFileSync(join(pageDir, "loader.js"))
    const loaderText = loader.toString("utf8")
    const loaderGzip = gzipSync(loader, { level: 9 }).length

    expect(loader.length).toBeLessThan(3072)
    expect(loaderGzip).toBeLessThan(1536)
    expect(loaderText).not.toMatch(/^\s*import\s+["']/m)
    expect(loaderText).not.toMatch(/\bexport\s*\{/)
    expect(loaderText).not.toContain("vitehub-pill-hover")
    expect(loaderText).not.toContain("createSpring")
    expect(loaderText).toMatch(/import\(["'`]\.\/runtime-v1\.js["'`]\)/)
    const runtime = await import(new URL("../dist/page/runtime-v1.js", import.meta.url).href)
    expect(runtime.mountViteHubPageTools).toBeTypeOf("function")
  })

  it("keeps hosted tools self-contained and free of unreachable app code", () => {
    const hostedDir = join(distDir, "hosted")
    expect(listJs(hostedDir)).toEqual([
      "hosted-comments.js",
      "hosted-comments/frame.js",
      "hosted-comments/tools.js",
    ])

    const hostText = readFileSync(join(hostedDir, "hosted-comments.js"), "utf8")
    expect(hostText).not.toMatch(/-[\w-]{8}\.js/)

    const tools = readFileSync(join(hostedDir, "hosted-comments/tools.js"), "utf8")
    expect(tools).not.toContain("Comment on the highlighted area (Enter)")
    expect(tools).not.toContain("highlight.webp")
    expect(tools).not.toContain("Edit text (E)")
    expect(tools.length).toBeLessThan(710_000)
    expect(tools).not.toMatch(/-[\w-]{8}\.js/)
    expect(tools).not.toContain("WebSocket")
    expect(tools).not.toContain("connectRealtimeRoom")
    expect(tools).not.toContain("domToCanvas")
    expect(tools).not.toContain("modern-screenshot")
    expect(tools).not.toContain("connectRealtimeRoom")
    expect(tools).not.toContain("Saved as a draft. Publish it in the Console.")
  })
})
