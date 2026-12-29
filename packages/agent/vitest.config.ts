import { fileURLToPath } from "node:url"

import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: {
    alias: {
      "@vite-hub/agent/env-identity": fileURLToPath(new URL("../agent/src/env-identity.ts", import.meta.url)),
      "@vite-hub/env": fileURLToPath(new URL("../env/src", import.meta.url)),
      "@vite-hub/forge": fileURLToPath(new URL("../forge/src/index.ts", import.meta.url)),
      "#vitehub/env/server": fileURLToPath(new URL("./test/fixtures/server-env.ts", import.meta.url)),
      "#vitehub/agent/provider-agent": fileURLToPath(new URL("./src/provider-agent.ts", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    execArgv: ["--no-wasm-tier-up", "--no-wasm-lazy-compilation"],
    exclude: ["test/output/**", "test/local/**"],
    include: ["test/**/*.test.ts"],
    setupFiles: ["./test/support/setup.ts"],
    testTimeout: 15_000,
    unstubEnvs: true,
  },
})
