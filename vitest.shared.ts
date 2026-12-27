import { join } from "node:path"

import { defineConfig } from "vitest/config"
import type { Plugin } from "vitest/config"

const missingOptionalPeer = "__vite-optional-peer-dep:"

export function recheckOptionalPeers(): Plugin {
  let importer = ""
  return {
    name: "vitehub:recheck-optional-peers",
    enforce: "pre",
    configResolved(config) {
      importer = join(config.root, "package.json")
    },
    async resolveId(source, _importer, options) {
      if (!source.startsWith(missingOptionalPeer)) return
      const resolved = await this.resolve(source.slice(missingOptionalPeer.length, source.lastIndexOf(":")), importer, options)
      if (resolved && !resolved.id.startsWith(missingOptionalPeer)) return resolved
    },
  }
}

export function keepConfigWorkerLimit(limit: number) {
  return {
    name: "vitehub:keep-config-worker-limit",
    config() {
      if (Number.parseInt(process.env.VITEST_MAX_WORKERS ?? "", 10) >= limit) delete process.env.VITEST_MAX_WORKERS
    },
  }
}

export const nodeTests = defineConfig({
  plugins: [recheckOptionalPeers()],
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
  },
})

export const nodeAndTypeTests = defineConfig({
  plugins: [recheckOptionalPeers()],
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
  plugins: [keepConfigWorkerLimit(1), recheckOptionalPeers()],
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
