import { configDefaults, defineConfig } from "vitest/config"
import { fileURLToPath } from "node:url"

import vue from "@vitejs/plugin-vue"

import { registrySourceStyles } from "../ui/registry/source-styles.ts"
import { standaloneUI } from "../ui/src/standalone/vite.ts"
import { keepConfigWorkerLimit, recheckOptionalPeers } from "../../vitest.shared.ts"

const largeMemoryTests = [
  "test/agent-channel-replay.test.ts",
  "test/agent-invocations-postgres-migrate.test.ts",
  "test/agent-startup.test.ts",
  "test/agent-workflow-cloudflare-route.test.ts",
  "test/auth-database-postgres-uuid.test.ts",
  "test/auth-postgres-migrate.test.ts",
  "test/auth-relations.test.ts",
  "test/console-database-postgres.test.ts",
  "test/console-operation-loader.test.ts",
  "test/content-cms-store-zero-config.test.ts",
  "test/content-cms-store.test.ts",
  "test/content-preview-build.test.ts",
  "test/deployment-integration.test.ts",
  "test/drizzle-build-check.test.ts",
  "test/flags-example.test.ts",
  "test/forge-build-check.test.ts",
  "test/i18n-build.test.ts",
  "test/nuxt-deno-schedule.test.ts",
  "test/nuxt-request-types.test.ts",
  "test/nuxt-vercel-workflow.test.ts",
  "test/nuxt-webhook-alias.test.ts",
]

const migrationOrderTest = "test/cloudflare-migration-order.test.ts"

const envWorkers = Number.parseInt(process.env.VITEST_MAX_WORKERS ?? "", 10)

export default defineConfig({
  plugins: [registrySourceStyles(), vue(), standaloneUI(), keepConfigWorkerLimit(1), recheckOptionalPeers()],
  resolve: {
    alias: [
      { find: /^#vitehub\/console\/app$/, replacement: fileURLToPath(new URL("./test/fixtures/console-app.ts", import.meta.url)) },
      { find: /^@vite-hub\/ui\/comments$/, replacement: fileURLToPath(new URL("../ui/src/comments.ts", import.meta.url)) },
      { find: /^@vite-hub\/ui\/standalone\/(.+)$/, replacement: `${fileURLToPath(new URL("../ui/src/standalone", import.meta.url))}/$1` },
    ],
  },
  test: {
    environment: "node",
    maxWorkers: envWorkers > 0 ? Math.min(envWorkers, 3) : 3,
    projects: [
      {
        extends: true,
        test: {
          name: "vite-hub",
          include: ["test/**/*.test.ts"],
          exclude: [...configDefaults.exclude, ...largeMemoryTests, migrationOrderTest],
        },
      },
      {
        extends: true,
        test: {
          name: "large-memory",
          include: largeMemoryTests,
          fileParallelism: false,
          sequence: { groupOrder: 1 },
        },
      },
      {
        extends: true,
        test: {
          name: "migration-order",
          include: [migrationOrderTest],
          sequence: { groupOrder: 2 },
        },
      },
    ],
  },
})
