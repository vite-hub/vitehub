/* Only the Console build can supply these imports. Project metadata is never part of the module source. */
import { isConsoleComponentEntry } from "@vite-hub/internal/console-view-spec"
import type { Plugin } from "vite"
import { viteHubErrorDiagnostics } from "../error-diagnostics.ts"

const id = "virtual:vitehub-console-components"

/** Generate literal imports so Vite resolves the host's dependencies and splits their CSS and JS together. */
export function consoleComponents(config = process.env.VITEHUB_CONSOLE_COMPONENTS): Plugin {
  let entries: unknown
  try {
    entries = JSON.parse(config ?? "{}")
  } catch {
    throw viteHubErrorDiagnostics.VITE_HUB_CONSOLE_COMPONENTS_INVALID()
  }
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) throw viteHubErrorDiagnostics.VITE_HUB_CONSOLE_COMPONENTS_INVALID()
  const loaders = Object.entries(entries).map(([section, entry]) => {
    if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(section) || !isConsoleComponentEntry(entry)) {
      throw viteHubErrorDiagnostics.VITE_HUB_CONSOLE_COMPONENTS_INVALID()
    }
    const specifier = JSON.stringify(entry)
    return `[${JSON.stringify(section)}, { entry: ${specifier}, load: () => import(${specifier}) }]`
  })
  return {
    name: "vitehub-console-components",
    resolveId(source) {
      if (source === id) return "\0" + id
    },
    load(source) {
      if (source === "\0" + id) return `export default new Map([${loaders.join(",")}])`
    },
  }
}
