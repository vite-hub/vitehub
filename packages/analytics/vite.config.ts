import { defineConfig } from "vite-plus"

import { packDefaults } from "@vite-hub/internal/package-exports"

export default defineConfig({
  pack: {
    ...packDefaults,
    deps: {
      neverBundle: ["drizzle-orm", "nostics", "valibot", "vite"],
      alwaysBundle: [/^@vite-hub\/internal/],
      onlyBundle: false,
    },
    entry: ["src/index.ts", "src/client.ts", "src/database.ts", "src/operations.ts", "src/runtime.ts", "src/vite.ts", "src/drivers/database.ts", "src/drivers/kv.ts", "src/drivers/memory.ts", "src/drivers/posthog.ts", "src/drivers/cloudflare.ts", "src/drivers/plausible.ts", "src/drivers/umami.ts"],
  },
})
