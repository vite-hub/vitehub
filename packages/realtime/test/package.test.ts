import { build } from "vite"
import { describe, expect, it } from "vitest"

import { verifyBuiltPackageExports } from "../../internal/test-utils/built-package-exports.js"

describe("@vite-hub/realtime package contract", () => {
  it("loads documented exports from built package targets", async () => {
    await verifyBuiltPackageExports(new URL("../", import.meta.url), "@vite-hub/realtime", [
      ".",
      "./bus",
      "./capabilities",
      "./editor",
      "./internal/server",
      "./server",
    ])
  })

  it("keeps the handler wiring off the public server export", async () => {
    const server = await import("@vite-hub/realtime/server")
    const internal = await import("@vite-hub/realtime/internal/server")
    expect(Object.keys(server)).not.toContain("createRealtimeHandler")
    expect(typeof internal.createRealtimeHandler).toBe("function")
  })

  it("exports the room handle from the package root and the server export", async () => {
    const root = await import("@vite-hub/realtime")
    const server = await import("@vite-hub/realtime/server")
    expect(typeof root.useRealtime).toBe("function")
    expect(root.useRealtime).toBe(server.useRealtime)
  })

  it("keeps Node built-ins out of a client bundle that imports the root", async () => {
    const bundle = async (code: string) => {
      const result = await build({
        configFile: false,
        logLevel: "silent",
        build: { write: false, minify: false, rollupOptions: { input: "virtual:entry" } },
        plugins: [{
          name: "entry",
          resolveId: id => (id === "virtual:entry" ? "\0entry" : null),
          load: id => (id === "\0entry" ? code : null),
        }],
      })
      return (Array.isArray(result) ? result : [result]).flatMap(item => ("output" in item ? item.output : [])).map(chunk => ("code" in chunk ? chunk.code : "")).join("\n")
    }
    const define = await bundle('import { defineRealtime } from "@vite-hub/realtime"; console.log(defineRealtime)')
    const room = await bundle('import { useRealtime } from "@vite-hub/realtime"; console.log(useRealtime)')
    expect(define).not.toMatch(/node:async_hooks|new AsyncLocalStorage|durableRoomRequest/)
    expect(room).not.toMatch(/node:async_hooks|new AsyncLocalStorage/)
  })
})
