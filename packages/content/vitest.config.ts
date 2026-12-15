import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    server: {
      deps: {
        external: [/\/\.vitest-tmp\//, /\/packages\/[^/]+\/dist\//],
      },
    },
  },
})
