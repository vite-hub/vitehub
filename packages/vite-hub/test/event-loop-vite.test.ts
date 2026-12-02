import { describe, expect, it } from "vitest"

import { renderEventLoopPlugin } from "../src/event-loop-vite.ts"
import { vitehub } from "../src/index.ts"
import { isIncludedNitroPlugin } from "../src/nitro-plugin.ts"

import type { Plugin, PluginOption } from "vite"

function pluginNames(plugins: PluginOption[]): string[] {
  // SAFETY: vitehub() returns concrete plugins, and the included Nitro plugins as one nested list.
  return (plugins.flat() as Plugin[]).filter(plugin => !isIncludedNitroPlugin(plugin)).map(plugin => plugin.name)
}

describe("event loop warning", () => {
  it("boots the watcher in a built Node server, after 10 s by default", () => {
    const source = renderEventLoopPlugin()
    expect(source).toContain("import { watchEventLoop } from 'vite-hub/runtime/event-loop'")
    expect(source).toContain("if (import.meta.dev) return")
    expect(source).toContain("watchEventLoop({ afterMs: 10000 })")
    expect(renderEventLoopPlugin({ afterMs: 2500 })).toContain("watchEventLoop({ afterMs: 2500 })")
  })

  it.each([0, 99, 1.5, Number.NaN, "5000"])("fails the build for afterMs %s", (afterMs) => {
    // SAFETY: the test passes values a JavaScript config could hold.
    expect(() => renderEventLoopPlugin({ afterMs: afterMs as number })).toThrow(/must be a whole number of milliseconds of 100 or more/)
  })

  it("runs only on Node hosts, unless turned off", () => {
    expect(pluginNames(vitehub({ host: "node" }))).toContain("vite-hub/event-loop/nitro")
    expect(pluginNames(vitehub({ host: "node", node: { eventLoopWarning: false } }))).not.toContain("vite-hub/event-loop/nitro")
    expect(pluginNames(vitehub({ host: "cloudflare" }))).not.toContain("vite-hub/event-loop/nitro")
    expect(() => vitehub({ host: "node", node: { eventLoopWarning: { afterMs: 10 } } })).toThrow()
  })
})
