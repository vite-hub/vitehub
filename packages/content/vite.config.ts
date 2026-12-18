import { defineConfig } from "vite-plus"
import { normalizePackageExports, packDefaults } from "@vite-hub/internal/package-exports"

export default defineConfig({
  pack: {
    ...packDefaults,
    deps: {
      alwaysBundle: ["comark-blocks", "comark-ui/editor", "whoasks/preference", /^@vite-hub\/internal/, /^@vite-hub\/blob$/],
      neverBundle: [/^comark-ui(?:$|\/(?!editor$))/, "@valibot/to-json-schema", /^@vite-hub\/blob\//, "@vite-hub/runtime", /^@vite-hub\/runtime\//, "@vite-hub/source", /^@vite-hub\/source\//, "@vite-hub/workspace", "comark-content", /^comark-content\//, "comark", /^comark\//, /^@tiptap\//, "@vite-hub/realtime", /^@vite-hub\/realtime\//, "@sqlite.org/sqlite-wasm", /^@sqlite\.org\/sqlite-wasm\//, "diff", "drizzle-orm", /^drizzle-orm\//, "vite", "yaml"],
      onlyBundle: false,
    },
    entry: {
      "cli": "src/cli.ts",
      "client": "src/client.ts",
      "collections": "src/collections.ts",
      "database": "src/database.ts",
      "database/postgres": "src/database-postgres.ts",
      "editor": "src/editor.ts",
      "index": "src/index.ts",
      "markdown": "src/markdown-entry.ts",
      "operations": "src/operations.ts",
      "preview": "src/preview-entry.ts",
      "realtime": "src/realtime.ts",
      "runtime/console": "src/runtime/console.ts",
      "sqlite": "src/sqlite.ts",
      "sqlite-workerd": "src/sqlite-workerd.ts",
      "store": "src/store-options.ts",
      "vite": "src/vite.ts",
    },
    exports: {
      exclude: ["operations", "runtime/console"],
      customExports(exports) {
        const { "./sqlite-workerd": _workerd, ...entries } = exports
        return normalizePackageExports(Object.fromEntries(Object.entries(entries).map(([key, value]) => {
            if (String(value) !== value || !value.endsWith(".js")) return [key, value]
            if (key === "./sqlite") return [key, { types: "./dist/sqlite.d.ts", workerd: "./dist/sqlite-workerd.js", import: value }]
            return [key, { types: value.replace(/\.js$/, ".d.ts"), import: value }]
          })))
      },
      inlinedDependencies: false,
    },
  },
})
