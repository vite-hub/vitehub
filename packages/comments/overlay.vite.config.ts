import { resolve, sep } from "node:path"

import { browserTarget } from "@vite-hub/internal/package-exports"
import { defineConfig } from "vite"

import type { Plugin } from "vite"

import { overlayAliases, standaloneStyles, standaloneUI } from "./overlay.aliases.ts"

const root = import.meta.dirname

const packages = resolve(root, "..")
const entryPackages = ["comments", "internal", "ui"].map(name => resolve(packages, name).split(sep).join("/"))

function lazyDiagnostics(): Plugin {
  return {
    name: "vitehub-comments:lazy-diagnostics",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (source !== "nostics" || !importer || entryPackages.some(directory => importer.startsWith(`${directory}/`))) return
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true })
      return resolved && { ...resolved, id: `${resolved.id}?lazy` }
    },
  }
}

export default defineConfig({
  base: "./",
  configFile: false,
  define: {
    __VUE_OPTIONS_API__: "false",
    __VUE_PROD_DEVTOOLS__: "false",
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false",
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  plugins: [lazyDiagnostics(), standaloneUI(), standaloneStyles()],
  resolve: { alias: overlayAliases, dedupe: ["vue"] },
  build: {
    emptyOutDir: true,
    minify: true,
    outDir: resolve(root, "dist/overlay"),
    rolldownOptions: {
      input: { overlay: resolve(root, "src/overlay/index.ts") },
      preserveEntrySignatures: "allow-extension",
      output: { chunkFileNames: "[name]-[hash].js", entryFileNames: "[name].js" },
    },
    target: browserTarget,
  },
})
