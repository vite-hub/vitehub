import { defineConfig } from "vite-plus"

import { packDefaults } from "@vite-hub/internal/package-exports"

export default defineConfig({
  pack: {
    ...packDefaults,
    deps: {
      neverBundle: ["@valibot/to-json-schema", /^@vite-hub\/runtime(?:\/|$)/, "drizzle-orm", "valibot", "vite"],
      alwaysBundle: [/^@vite-hub\/internal/],
      onlyBundle: false,
    },
    entry: ["src/index.ts", "src/cloudflare.ts", "src/database.ts", "src/operations.ts", "src/runtime.ts", "src/vite.ts"],
  },
})
