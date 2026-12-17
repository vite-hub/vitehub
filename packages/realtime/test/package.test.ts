import { execFile } from "node:child_process"
import { promisify } from "node:util"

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

  it("loads the Markdown editor only when a room requests it", async () => {
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "--eval", `
      import assert from "node:assert/strict"
      import { registerHooks } from "node:module"

      const hooks = registerHooks({
        resolve(specifier, context, next) {
          assert.doesNotMatch(specifier, /^(?:@tiptap[/]|prosemirror-|marked$)/)
          return next(specifier, context)
        },
      })

      const { defineRealtime } = await import("@vite-hub/realtime")
      const { workspaceDocument } = await import("@vite-hub/realtime/server")
      const { resolveRealtimeDefinition } = await import("@vite-hub/realtime/internal/server")
      const room = resolveRealtimeDefinition(defineRealtime({ access: "public", document: workspaceDocument("docs") }), "docs")
      hooks.deregister()

      const editor = await room.editor()
      const doc = await editor.fromMarkdown("# Hello")
      console.log(doc.content[0].type)
    `], { cwd: new URL("..", import.meta.url) })

    expect(stdout.trim()).toBe("heading")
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
