import { resolve } from "node:path"

import vue from "@vitejs/plugin-vue"
import type { PluginOption } from "vite"

import { registrySourceStyles } from "../ui/registry/source-styles.ts"
import { standaloneUI as uiStandalone } from "../ui/src/standalone/vite.ts"

export { standaloneStyles } from "../ui/src/standalone/stylesheet.ts"
export { registrySourceStyles } from "../ui/registry/source-styles.ts"

const root = import.meta.dirname
const ui = resolve(root, "../ui")
export const motionCore = resolve(ui, "src/motion-core.ts")

/**
 * The `@vite-hub/ui` parts are Vue SFCs, so every build of their sources compiles `.vue` files too. Their styles come
 * from `styles.css?inline`, so the CSS imports of the registry items stay empty.
 */
export function standaloneUI(): PluginOption[] {
  return [vue(), uiStandalone(), registrySourceStyles()]
}

/**
 * The overlay builds the comment parts from the `@vite-hub/ui` sources. `@vite-hub/ui` depends on this package, so this
 * package cannot depend on it. The parts read the client of this build, so threads and anchors are one module.
 */
export const overlayAliases = [
  { find: /^@vite-hub\/ui\/styles\.css\?inline$/, replacement: `${resolve(ui, "styles.css")}?inline` },
  { find: /^@vite-hub\/ui\/comment-marks\.css\?inline$/, replacement: `${resolve(ui, "comment-marks.css")}?inline` },
  { find: /^@vite-hub\/ui\/comment-send\.css\?inline$/, replacement: `${resolve(ui, "comment-send.css")}?inline` },
  { find: /^@vite-hub\/ui\/standalone\/(.+)$/, replacement: `${resolve(ui, "src/standalone")}/$1` },
  { find: /^@vite-hub\/ui\/comments$/, replacement: resolve(ui, "src/comments.ts") },
  { find: /^@vite-hub\/ui\/headless$/, replacement: resolve(ui, "src/headless.ts") },
  { find: /^@vite-hub\/ui\/motion$/, replacement: resolve(ui, "src/motion.ts") },
  { find: /^@vite-hub\/ui\/motion\/core$/, replacement: motionCore },
  { find: /^@vite-hub\/comments\/client$/, replacement: resolve(root, "src/client.ts") },
]
