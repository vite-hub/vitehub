import { readFileSync } from "node:fs"

import { defineConfig } from "vite-plus"

import { normalizePackageExports, packDefaults } from "@vite-hub/internal/package-exports"

export default defineConfig({
  pack: {
    ...packDefaults,
    copy: [
      { from: "src/host-declarations.d.ts", to: "dist" },
      { from: "src/bun-sqlite.d.ts", to: "dist" },
    ],
    deps: {
      neverBundle: [
        "better-auth",
        "react",
        /^svelte(?:\/|$)/,
        "vue",
        "vite",
        "#vitehub/auth/abilities",
        "#vitehub/auth/client",
        "#vitehub/auth/definition",
        "#app",
        "#vitehub/env/server",
        "@vite-hub/auth/server",
        "@vite-hub/auth/internal/server",
        "@vite-hub/auth/runtime/server",
        /^@vite-hub\/env(?:\/|$)/,
        /^@vite-hub\/database(?:\/|$)/,
      ],
      alwaysBundle: [/^@vite-hub\/internal/],
      onlyBundle: false,
    },
    plugins: [{
      name: "auth-svelte-component",
      resolveId(source) {
        return source === "./AuthPermission.svelte" ? { external: true, id: source } : undefined
      },
      generateBundle() {
        for (const [fileName, from, to] of [["AuthPermission.svelte", "./svelte.svelte.ts", "./svelte.svelte.js"], ["AuthPermission.svelte.d.ts", "./abilities.ts", "./abilities.js"]] as const) {
          this.emitFile({ fileName, source: readFileSync(new URL(`./src/${fileName}`, import.meta.url), "utf8").replace(from, to), type: "asset" })
        }
      },
    }, {
      name: "auth-host-declarations",
      generateBundle(_options, bundle) {
        for (const file of ["agent.d.ts", "index.d.ts", "internal/server.d.ts", "nuxt.d.ts", "server.d.ts", "react.d.ts", "svelte.svelte.d.ts", "vite.d.ts", "vue.d.ts"]) {
          const chunk = bundle[file]
          if (chunk?.type === "chunk") {
            const reference = file.includes("/") ? "../host-declarations.d.ts" : "./host-declarations.d.ts"
            chunk.code = `/// <reference path="${reference}" />\n${chunk.code}`
            if (file === "svelte.svelte.d.ts") chunk.code = chunk.code.replace('"./AuthPermission.svelte"', '"./AuthPermission.svelte.js"')
          }
        }
      },
    }],
    entry: [
      "src/abilities.ts",
      "src/agent.ts",
      "src/cli.ts",
      "src/runtime/console.ts",
      "src/console.ts",
      "src/console-runtime.ts",
      "src/database.ts",
      "src/forward.ts",
      "src/mcp.ts",
      "src/index.ts",
      "src/internal/server.ts",
      "src/runtime/client-request-plugin.ts",
      "src/runtime/empty-abilities.ts",
      "src/runtime/empty-client.ts",
      "src/runtime/empty-definition.ts",
      "src/runtime/nuxt.ts",
      "src/runtime/vue-nuxt.ts",
      "src/runtime/server.ts",
      "src/server.ts",
      "src/nuxt.ts",
      "src/presets.ts",
      "src/schema.ts",
      "src/schema-postgres.ts",
      "src/schema-sqlite.ts",
      "src/test.ts",
      "src/vue.ts",
      "src/react.ts",
      "src/svelte.svelte.ts",
      "src/vite.ts",
    ],
    exports: {
      customExports(exports) {
        return normalizePackageExports(Object.fromEntries(
          Object.entries(exports).map(([key, value]) => [key.replace(/\.svelte$/, ""), value] as const).filter(([key]) => !["./runtime/client-request-plugin", "./runtime/empty-abilities", "./runtime/empty-client", "./runtime/empty-definition", "./runtime/nuxt", "./runtime/vue-nuxt", "./schema-postgres", "./schema-sqlite"].includes(key)),
        ))
      },
      inlinedDependencies: false,
    },
  },
})
