import { createServer } from "vite"
import { describe, expect, it } from "vitest"

import { prepareVivariAssets, vivariVitePlugin } from "../src/vivari-assets.ts"
import { applyVivariPatches } from "../src/vivari-patch.ts"

const context = { file: "assets/kernel-worker-x.js", version: "1.14.0" }

describe("applyVivariPatches", () => {
  it("replaces text that occurs once", () => {
    expect(applyVivariPatches("a $& b", [["$&", "$1"]], context)).toBe("a $1 b")
  })

  it.each([["no", "a b"], ["two", "a x x b"]])("throws with the Vivari version when the text occurs %s times", (_, source) => {
    expect(() => applyVivariPatches(source, [["x", "y"]], context)).toThrow(expect.objectContaining({
      code: "WEB_CONTAINER_VIVARI_PATCH_FAILED",
      message: expect.stringContaining("@vivari/core 1.14.0: expected 1 match in assets/kernel-worker-x.js"),
    }))
  })
})

describe("prepareVivariAssets", () => {
  it("returns the patched files under a versioned folder with their headers", async () => {
    const { version, files } = await prepareVivariAssets({ base: "vivari" })
    const byName = new Map(files.map(file => [file.path.replace(/^\/vivari\/[^/]+\//, ""), file]))
    const text = (name: string) => new TextDecoder().decode(byName.get(name)?.contents)
    const workers = [...byName.keys()].filter(name => name.startsWith("assets/"))

    expect(files.every(file => file.path.startsWith(`/vivari/${version}-`) || file.path === "/vivari/vivari.js")).toBe(true)
    expect(byName.get("sw.js")?.headers).toMatchObject({ "cross-origin-embedder-policy": "require-corp", "service-worker-allowed": "/" })
    expect(byName.get("index.js")?.headers).toMatchObject({ "cache-control": "public, max-age=31536000, immutable", "cross-origin-resource-policy": "same-origin" })
    expect(byName.get("/vivari/vivari.js")?.headers["cache-control"]).toBe("no-cache")
    expect(text("/vivari/vivari.js")).toMatch(/^export \{ Vivari \} from "\.\/1\.14\.\d+-\w{8}\/index\.js"/)
    expect(text("index.js")).not.toContain("\"/assets/")
    expect(workers.every(name => !text(name).includes("\"/assets/"))).toBe(true)
    expect(text("sw.js")).toMatch(/importScripts\("\/vivari\/[^"]+\/assets\/sw\.js"\)/)
    expect(text(workers.find(name => name.includes("kernel-worker-")) ?? "")).toContain("req.cookieWrites")
  })

  it("serves the files in the Vite dev server", async () => {
    const server = await createServer({ configFile: false, logLevel: "silent", plugins: [vivariVitePlugin()], server: { port: 0 } })
    await server.listen()
    try {
      const response = await fetch(new URL("/__vitehub/vivari/vivari.js", server.resolvedUrls?.local[0]))
      expect(response.headers.get("cross-origin-resource-policy")).toBe("same-origin")
      expect(await response.text()).toContain("serviceWorkerUrl")
    }
    finally {
      await server.close()
    }
  })
})
