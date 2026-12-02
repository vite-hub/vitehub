import { readFileSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { serveConsolePageAsset } from "../src/assets.ts"
import { consolePageAssetFiles, readConsoleAssets, viteHubPackageRoot } from "../src/assets-build.ts"

const assets = readConsoleAssets()
const root = viteHubPackageRoot()
const get = (path: string, method = "GET") => new Request(`https://console.example.com${path}`, { method })

describe("the Console page tools files", () => {
  it.each(Object.keys(consolePageAssetFiles))("serve %s at a URL of its content, cached for a year", async (file) => {
    const asset = assets.page[file]
    expect(asset).toBeDefined()
    const moved = serveConsolePageAsset(get(`/page/${assets.version}/${file}?base=%2Fportal`), assets)
    expect(moved.status).toBe(307)
    expect(moved.headers.get("location")).toBe(`/page/${assets.version}/${asset?.hash}/${file}?base=%2Fportal`)
    expect(moved.headers.get("cache-control")).toBe("public, max-age=300")
    expect(moved.headers.get("access-control-allow-origin")).toBe("*")

    const response = serveConsolePageAsset(get(moved.headers.get("location") ?? ""), assets)
    expect(response.status).toBe(200)
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "access-control-allow-origin": "*",
      "cache-control": "public, max-age=31536000, immutable",
      "content-type": "text/javascript; charset=utf-8",
      "cross-origin-resource-policy": "cross-origin",
      "x-content-type-options": "nosniff",
    })
    expect(await response.text()).toBe(readFileSync(join(root, consolePageAssetFiles[file as keyof typeof consolePageAssetFiles]), "utf8"))
  })

  it("move an old content URL or another version to the current content, without a cache", () => {
    const hash = assets.page["page-tool.js"]?.hash
    for (const path of [`/page/${assets.version}/0123456789abcdef/page-tool.js`, "/page/0.0.1/page-tool.js", `/page/0.0.1/${hash}/page-tool.js`]) {
      const response = serveConsolePageAsset(get(path), assets)
      expect(response.status, path).toBe(307)
      expect(response.headers.get("location")).toBe(`/page/${assets.version}/${hash}/page-tool.js`)
      expect(response.headers.get("cache-control")).toBe("no-store")
    }
  })

  it("serve only the page tools files", () => {
    for (const path of [`/page/${assets.version}/loader.js`, `/page/${assets.version}/__proto__`, "/page/page-tool.js", `/page/${assets.version}/a/b/page-tool.js`]) {
      expect(serveConsolePageAsset(get(path), assets).status, path).toBe(404)
    }
    expect(serveConsolePageAsset(get(`/page/${assets.version}/page-tool.js`, "POST"), assets).status).toBe(405)
  })
})
