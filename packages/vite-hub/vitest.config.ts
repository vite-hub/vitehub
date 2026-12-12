import { defineConfig } from "vitest/config"
import { fileURLToPath } from "node:url"

import vue from "@vitejs/plugin-vue"

import { registrySourceStyles } from "../ui/registry/source-styles.ts"
import { standaloneUI } from "../ui/src/standalone/vite.ts"

export default defineConfig({
  plugins: [registrySourceStyles(), vue(), standaloneUI()],
  resolve: {
    alias: [
      { find: /^#vitehub\/console\/app$/, replacement: fileURLToPath(new URL("./test/fixtures/console-app.ts", import.meta.url)) },
      { find: /^@vite-hub\/ui\/comments$/, replacement: fileURLToPath(new URL("../ui/src/comments.ts", import.meta.url)) },
      { find: /^@vite-hub\/ui\/standalone\/(.+)$/, replacement: `${fileURLToPath(new URL("../ui/src/standalone", import.meta.url))}/$1` },
    ],
  },
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    maxWorkers: 2,
    typecheck: {
      enabled: true,
      include: ["test/**/*.test-d.ts"],
      tsconfig: "tsconfig.dev.json",
    },
  },
})
