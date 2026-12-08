import { defineConfig } from "vite-plus"

import { normalizePackageExports, packDefaults } from "@vite-hub/internal/package-exports"

export default defineConfig({
  pack: {
    ...packDefaults,
    deps: {
      neverBundle: ["cloudflare:workers", "vite"],
      alwaysBundle: [/^@vite-hub\/internal/],
      onlyBundle: false,
    },
    entry: [
      "src/capabilities.ts",
      "src/durability.ts",
      "src/index.ts",
      "src/cli.ts",
      "src/drivers/cloudflare.ts",
      "src/drivers/durable-object.ts",
      "src/drivers/kv.ts",
      "src/drivers/memory.ts",
      "src/operations.ts",
      "src/runtime.ts",
      "src/runtime/cloudflare-counter.ts",
      "src/vite.ts",
    ],
    exports: {
      exclude: ["cli", "operations", "runtime/cloudflare-counter"],
      customExports: normalizePackageExports,
      inlinedDependencies: false,
    },
  },
})
