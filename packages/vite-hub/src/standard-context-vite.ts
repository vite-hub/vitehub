import { ownModule } from "@vite-hub/internal/build/paths"
import { VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { VITEHUB_NUXT_HINTS } from "@vite-hub/internal/hints"
import { generatedNitroPlugin } from "./generated-nitro-plugin.ts"

import type { Plugin } from "vite"

/**
 * Render the Nitro plugin that sets `event["~standard"]` for each request, so ViteHub primitives read one
 * Standard Context. Delete it when H3 implements Standard Context.
 */
export function renderStandardContextNitroPlugin(): string {
  return [
    `import { installStandardContext } from ${JSON.stringify(ownModule(import.meta.url, "_internal/runtime/internal/h3"))}`,
    "",
    "export default function viteHubStandardContextPlugin(nitroApp) {",
    `  // HookableCore stores request callbacks in`,
    `  // an array, so prepend the installer to cover callbacks registered earlier.`,
    `  const requestHooks = nitroApp.hooks._hooks?.request`,
    `  if (Array.isArray(requestHooks)) requestHooks.unshift(installStandardContext)`,
    `  else nitroApp.hooks.hook("request", installStandardContext)`,
    "}",
    "",
  ].join("\n")
}

/**
 * Add `~standard` to the app's request event types: the H3Event, and in a Nuxt app the `RequestEvent` that a
 * `nuxt/server` handler receives. Nuxt does not derive it from the H3Event.
 */
export function renderStandardContextTypes(nuxt: boolean): string {
  const runtime = JSON.stringify(ownModule(import.meta.url, "_internal/runtime/internal/h3"))
  return [
    ...nuxt
      ? [
          `import type { ViteHubStandardProps } from ${runtime}`,
          "",
          `declare module "nuxt/schema" {`,
          "  interface RequestEvent {",
          `    readonly "~standard": ViteHubStandardProps`,
          "  }",
          "}",
        ]
      : [`import type {} from ${runtime}`],
    "",
    "export {}",
    "",
  ].join("\n")
}

/** Register the generated Nitro plugin first, so request hooks of other plugins can read `event["~standard"]`. */
export function standardContextVitePlugin(): Plugin {
  return generatedNitroPlugin("vite-hub/standard-context", "standard-context.mjs", renderStandardContextNitroPlugin, {
    position: "start",
    types: config => renderStandardContextTypes(Boolean(Reflect.get(config, VITEHUB_NUXT_HINTS) || Reflect.get(config, VITEHUB_SERVER_DIRS))),
  })
}
