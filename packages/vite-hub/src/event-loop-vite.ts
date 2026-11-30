import { defaultEventLoopWarningMs } from "@vite-hub/runtime/event-loop"

import { viteHubErrorDiagnostics } from "./error-diagnostics.ts"
import { generatedNitroPlugin } from "./generated-nitro-plugin.ts"

import type { Plugin } from "vite"

export interface EventLoopWarningOptions {
  /** How long the event loop may stay blocked before the server logs it. Default: 10 000 ms. */
  afterMs?: number
}

/** The boot plugin. The dev server skips it, because a debugger breakpoint or a rebuild blocks the loop on purpose. */
export function renderEventLoopPlugin(options: EventLoopWarningOptions = {}): string {
  const afterMs = options.afterMs ?? defaultEventLoopWarningMs
  if (!Number.isInteger(afterMs) || afterMs < 100) throw viteHubErrorDiagnostics.VITE_HUB_EVENT_LOOP_WARNING_INVALID({ value: JSON.stringify(afterMs) ?? String(afterMs) })
  return [
    "import { definePlugin } from 'nitro'",
    "import { watchEventLoop } from 'vite-hub/runtime/event-loop'",
    "",
    "// Logs when a synchronous call blocks the server, such as a local SQLite file on a stalled disk.",
    "export default definePlugin(() => {",
    "  if (import.meta.dev) return",
    `  watchEventLoop({ afterMs: ${afterMs} })`,
    "})",
    "",
  ].join("\n")
}

/**
 * Makes a Node server log when its event loop stops running: while it is blocked, with the state of the main thread on
 * Linux, and again when it runs. Without it, a blocked server answers nothing and prints nothing. A wrong `afterMs`
 * fails the build. Prerender skips it, since it is not a server that answers requests.
 */
export function viteHubEventLoopPlugin(options: EventLoopWarningOptions = {}): Plugin[] {
  const source = renderEventLoopPlugin(options)
  return [
    generatedNitroPlugin("vite-hub/event-loop/nitro", "event-loop/plugin.mjs", () => source),
    {
      name: "vite-hub/event-loop",
      nitro: {
        name: "vite-hub/event-loop",
        setup(nitro) {
          nitro.hooks.hook("prerender:config", (config) => {
            config.plugins = config.plugins?.filter(plugin => !plugin.replace(/\\/g, "/").endsWith("/.vitehub/nitro/event-loop/plugin.mjs"))
          })
        },
      },
    },
  ]
}
