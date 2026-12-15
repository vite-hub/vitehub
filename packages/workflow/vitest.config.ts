import { configDefaults, defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    environment: "node",
    fileParallelism: false,
    isolate: true,
    exclude: [...configDefaults.exclude, "**/.vitehub/**"],
    server: {
      deps: {
        external: [
          /[\\/]\.vercel[\\/]output[\\/]/,
          /[\\/]vitehub-workflow-vercel-nitro-[^\\/]+[\\/]server\.mjs$/,
        ],
      },
    },
    typecheck: {
      enabled: true,
      include: ["test/**/*.test-d.ts"],
    },
  },
})
