import { execFile } from "node:child_process"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { describe, expect, it } from "vitest"

import { commentNoticeRoom, commentRoom } from "../src/page.ts"

describe("built Comments overlay", () => {
  it.each(["", "/portal", "/nested/portal"])("imports no chunk before it runs, loads its lazy chunks from its own directory, and uses only the authorized page room below the asset's app base %s", async (base) => {
    // Native ESM evaluation preserves import.meta.url without rewriting the prebuilt overlay.
    const { stdout } = await promisify(execFile)(process.execPath, [
      "--experimental-vm-modules",
      fileURLToPath(new URL("./fixtures/overlay-built.mjs", import.meta.url)),
      base,
    ])
    const { imports, preloads, sockets }: { imports: string[], preloads: string[], sockets: string[] } = JSON.parse(stdout)
    // A static import of `overlay.js` is one more round trip before the overlay runs.
    expect(imports).toEqual([])
    for (const preload of preloads) expect(preload).toMatch(new RegExp(`^https://site\\.test${base}/_vitehub/comments/assets/[\\w-]+\\.js$`))
    const urls = sockets.map((href) => {
      const socket = new URL(href)
      expect(socket.searchParams.get("clientId")).toMatch(/^\d+$/)
      socket.searchParams.delete("clientId")
      return socket.href
    })
    expect(urls).toEqual([
      `wss://site.test${base}/_vitehub/realtime/comments/${commentRoom("/articles/example")}?page=%2Farticles%2Fexample`,
      `wss://site.test${base}/_vitehub/realtime/comments-notices/${commentNoticeRoom({ kind: "page", id: "/articles/example" }).split("/").map(encodeURIComponent).join("/")}?page=%2Farticles%2Fexample`,
    ])
  })
})
