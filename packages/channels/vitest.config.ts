import { fileURLToPath } from "node:url"

import { defineConfig, mergeConfig } from "vitest/config"

import { serialNodeAndTypeTests } from "../../vitest.shared.ts"

export default mergeConfig(serialNodeAndTypeTests, defineConfig({
  resolve: {
    alias: {
      "#vitehub/queue/node-client": fileURLToPath(new URL("../queue/src/internal/runtime/postgres-client.ts", import.meta.url)),
    },
  },
}))
