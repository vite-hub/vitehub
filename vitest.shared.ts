import { defineConfig } from "vitest/config"

export function keepConfigWorkerLimit(limit: number) {
  return {
    name: "vitehub:keep-config-worker-limit",
    config() {
      if (Number.parseInt(process.env.VITEST_MAX_WORKERS ?? "", 10) >= limit) delete process.env.VITEST_MAX_WORKERS
    },
  }
}

export const nodeTests = defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
  },
})

export const nodeAndTypeTests = defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    typecheck: {
      enabled: true,
      include: ["test/**/*.test-d.ts"],
    },
  },
})

export const serialNodeAndTypeTests = defineConfig({
  plugins: [keepConfigWorkerLimit(1)],
  test: {
    environment: "node",
    fileParallelism: false,
    include: ["test/**/*.test.ts"],
    typecheck: {
      enabled: true,
      include: ["test/**/*.test-d.ts"],
    },
  },
})
