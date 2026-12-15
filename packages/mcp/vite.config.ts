import { defineConfig } from "vite-plus"

import { normalizePackageExports } from "@vite-hub/internal/package-exports"

export default defineConfig({
  pack: {
    copy: [{ from: "node_modules/is-mcp-ok/dist/panel", to: "dist" }],
    tsconfig: "tsconfig.build.json",
    deps: {
      alwaysBundle: [/^@vite-hub\/internal/, "is-mcp-ok/vite"],
      neverBundle: [/^#vitehub\/mcp\//, "vite", "h3", "ai", "@ai-sdk/mcp"],
      onlyBundle: false,
    },
    entry: [
      "src/agent.ts",
      "src/eval.ts",
      "src/index.ts",
      "src/internal/no-handler.ts",
      "src/runtime.ts",
      "src/vite.ts",
    ],
    exports: {
      customExports(exports) {
        return normalizePackageExports(Object.fromEntries(
          Object.entries(exports).filter(([key]) => !key.startsWith("./internal/")),
        ))
      },
      inlinedDependencies: false,
    },
    outExtensions: () => ({
      dts: ".d.ts",
      js: ".js",
    }),
    publint: true,
  },
})
