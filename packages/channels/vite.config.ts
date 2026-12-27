import { defineConfig } from "vite-plus"

import { normalizePackageExports, packDefaults } from "@vite-hub/internal/package-exports"

export default defineConfig({
  pack: {
    ...packDefaults,
    deps: {
      alwaysBundle: [/^@vite-hub\/internal/],
      neverBundle: ["#vitehub/channels/registry", "#vitehub/env/server", "vite"],
      onlyBundle: false,
    },
    entry: [
      "src/adapters.ts",
      "src/capabilities.ts",
      "src/index.ts",
      "src/operations.ts",
      "src/runtime/empty-registry.ts",
      "src/server.ts",
      "src/server/install.ts",
      "src/server/internal.ts",
      "src/server/internal/gmail.ts",
      "src/server/internal/inbound.ts",
      "src/server/internal/sync.ts",
      "src/simulator.ts",
      "src/vite.ts",
    ],
    exports: {
      customExports(exports) {
        return normalizePackageExports(Object.fromEntries(
          Object.entries(exports).filter(([key]) => key !== "./runtime/empty-registry"),
        ))
      },
      inlinedDependencies: false,
    },
  },
})
