import { fileURLToPath } from "node:url"

import { defineConfig, mergeConfig } from "vitest/config"

import { serialNodeAndTypeTests } from "../../vitest.shared.ts"

export default mergeConfig(serialNodeAndTypeTests, defineConfig({
  resolve: {
    alias: {
      "#vitehub/channels/registry": fileURLToPath(new URL("./test/fixtures/runtime-registry.ts", import.meta.url)),
      "#vitehub/connections/registry": fileURLToPath(new URL("../connections/src/runtime/empty-registry.ts", import.meta.url)),
      "@vite-hub/connections/server": fileURLToPath(new URL("../connections/src/server.ts", import.meta.url)),
      "#vitehub/env/server": fileURLToPath(new URL("./test/fixtures/server-env.ts", import.meta.url)),
      "#vitehub/queue/node-client": fileURLToPath(new URL("../queue/src/internal/runtime/postgres-client.ts", import.meta.url)),
    },
  },
}))
