import { defineConfig } from "vite-plus"

import { normalizePackageExports, packDefaults } from "@vite-hub/internal/package-exports"

type PackageExports = Parameters<typeof normalizePackageExports>[0]

function withNodeBuilds(exports: PackageExports): PackageExports {
  const normalized = normalizePackageExports(exports)
  return Object.fromEntries(Object.entries(normalized).flatMap(([key, value]) => {
    if (key.endsWith(".node")) return []
    const nodeKey = key === "." ? "./index.node" : `${key}.node`
    const node = normalized[nodeKey]
    if (typeof value === "string" || !node || typeof node === "string") return [[key, value]]
    const web = value.default
    return [[key, { types: value.types, workerd: web, worker: web, browser: web, "edge-light": web, node: node.default, default: web }]]
  }))
}

export default defineConfig({
  pack: {
    ...packDefaults,
    exports: {
      ...packDefaults.exports,
      exclude: ["operations", "runtime/install", "runtime/install.node"],
      customExports: withNodeBuilds,
    },
    deps: {
      neverBundle: ["@valibot/to-json-schema", "vite", "vue"],
      alwaysBundle: [/^@vite-hub\/internal/],
      onlyBundle: false,
    },
    entry: [
      "src/index.ts",
      "src/index.node.ts",
      "src/nitro.ts",
      "src/nitro.node.ts",
      "src/operations.ts",
      "src/runtime/install.ts",
      "src/runtime/install.node.ts",
      "src/url.ts",
      "src/vite.ts",
      "src/vue.ts",
    ],
  },
})
