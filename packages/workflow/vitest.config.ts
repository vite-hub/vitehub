import { configDefaults, defineConfig } from "vitest/config"

import { keepConfigWorkerLimit } from "../../vitest.shared.ts"

export default defineConfig({
  plugins: [keepConfigWorkerLimit(1)],
  test: {
    environment: "node",
    fileParallelism: false,
    isolate: true,
    exclude: [...configDefaults.exclude, "**/.vitehub/**"],
    typecheck: {
      enabled: true,
      include: ["test/**/*.test-d.ts"],
    },
  },
})
