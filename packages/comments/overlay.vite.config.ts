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

// The overlay that the page tools loader imports, at `/_vitehub/comments/assets/overlay.js`, with Vue, the comment
// parts of `@vite-hub/ui`, and their styles. Presence loads the Realtime client, a lazy chunk with its own `nostics`:
// a module shared with `overlay.js` would be a chunk it imports first, one more round trip before the overlay runs.
export default defineConfig({
  // Nitro serves the overlay below the app base, such as `/portal/_vitehub/comments/assets/`. A relative base makes
  // Vite resolve the chunks it preloads against `import.meta.url` of the overlay, not against the site root.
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
    // Only this build writes here, so old chunks go.
    emptyOutDir: true,
    minify: true,
    outDir: resolve(root, "dist/overlay"),
    rolldownOptions: {
      input: { overlay: resolve(root, "src/overlay/index.ts") },
      // The loader imports the default export.
      preserveEntrySignatures: "exports-only",
      output: { chunkFileNames: "[name]-[hash].js", entryFileNames: "[name].js" },
    },
    target: browserTarget,
  },
})
