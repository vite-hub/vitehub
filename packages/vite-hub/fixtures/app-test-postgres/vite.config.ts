/// <reference types="vitest/config" />
import { defineConfig } from "vite"
import { vitehub } from "vite-hub"

export default defineConfig({
  plugins: [vitehub({ database: true, host: "node" })],
  test: { environment: "node", include: ["test/*.test.ts"] },
})
