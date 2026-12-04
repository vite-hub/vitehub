import { defineConfig } from "vitest/config"

import { overlayAliases, standaloneUI } from "./overlay.aliases.ts"

export default defineConfig({
  plugins: [standaloneUI()],
  resolve: { alias: overlayAliases, dedupe: ["vue"] },
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    typecheck: {
      enabled: true,
      include: ["test/**/*.test-d.ts"],
    },
  },
})
