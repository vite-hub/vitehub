import { resolve } from "node:path"

import vue from "@vitejs/plugin-vue"
import type { PluginOption } from "vite"

import { registrySourceStyles } from "../ui/registry/source-styles.ts"
import { standaloneUI as uiStandalone } from "../ui/src/standalone/vite.ts"

export { standaloneStyles } from "../ui/src/standalone/stylesheet.ts"

const root = import.meta.dirname
const ui = resolve(root, "../ui")
export const motionCore = resolve(ui, "src/motion-core.ts")

export function standaloneUI(): PluginOption[] {
  return [vue(), uiStandalone(), registrySourceStyles()]
}

export const overlayAliases = [
  { find: /^@vite-hub\/ui\/styles\.css\?inline$/, replacement: `${resolve(ui, "styles.css")}?inline` },
  { find: /^@vite-hub\/ui\/styles\/comments\.css\?inline$/, replacement: `${resolve(ui, "styles/comments-overlay.css")}?inline` },
  { find: /^@vite-hub\/ui\/comment-marks\.css\?inline$/, replacement: `${resolve(ui, "comment-marks.css")}?inline` },
  { find: /^@vite-hub\/ui\/standalone\/(.+)$/, replacement: `${resolve(ui, "src/standalone")}/$1` },
  { find: /^@vite-hub\/ui\/comments$/, replacement: resolve(ui, "src/comments.ts") },
  { find: /^@vite-hub\/ui\/headless$/, replacement: resolve(ui, "src/headless.ts") },
  { find: /^@vite-hub\/ui\/motion$/, replacement: resolve(ui, "src/motion.ts") },
  { find: /^@vite-hub\/ui\/motion\/core$/, replacement: motionCore },
  { find: /^@vite-hub\/comments\/client$/, replacement: resolve(root, "src/client.ts") },
  { find: /^@vite-hub\/comments\/anchor$/, replacement: resolve(root, "src/anchor.ts") },
]
