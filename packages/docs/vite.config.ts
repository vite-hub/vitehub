import { defineConfig } from "vite-plus"

import { normalizePackageExports, packDefaults } from "@vite-hub/internal/package-exports"

export default defineConfig({
  pack: [{
    ...packDefaults,
    exports: false,
    deps: { alwaysBundle: ["@vite-hub/icons"], neverBundle: ["vue", /^@vite-hub\/(?!icons$)/], onlyBundle: false },
    entry: ["src/primitive-rail.ts"],
    outExtensions: () => ({ dts: ".d.ts", js: ".js" }),
    tsconfig: "tsconfig.vue.json",
  }, {
    ...packDefaults,
    clean: false,
    copy: [{ from: "runtime/app", to: "dist/runtime" }, { from: "runtime/theme", to: "dist/runtime" }, { from: "src/runnable/snapshot-worker.mjs", to: "dist" }],
    deps: {
      alwaysBundle: [/^@vite-hub\/internal/],
      neverBundle: [/^#/, /^@nuxt\//, "nuxt", "vue", /^@vite-hub\/(?!internal(?:\/|$))/, /^comark/, /^@comark\//, /^shiki/, /^@shikijs\//, "yaml", "h3", /^nitro(\/|$)/, "defu", "nuxt-agent-discovery"],
      onlyBundle: false,
    },
    entry: ["src/index.ts", "src/assistant.ts", "src/assistant-worker.ts", "src/link-checker-redirects.ts", "src/navigation.ts", "src/nuxt.ts", "src/runnable.ts", "src/server.ts", "src/theme.ts", "src/runtime/server/*.ts", "!src/runtime/server/*.d.ts"],
    exports: {
      customExports(exports) {
        const entries = normalizePackageExports(Object.fromEntries(Object.entries(exports).filter(([key]) => !key.startsWith("./runtime/") && key !== "./theme" && key !== "./assistant-worker" && key !== "./link-checker-redirects")))
        const worker = "./dist/assistant-worker.js"
        const vue = Object.fromEntries(["./primitive-rail"].map(key => [key, { types: `./dist${key.slice(1)}.d.ts`, import: `./dist${key.slice(1)}.js`, default: `./dist${key.slice(1)}.js` }]))
        return { ...entries, ...vue, "./assistant": { types: "./dist/assistant.d.ts", workerd: worker, worker, import: "./dist/assistant.js", default: "./dist/assistant.js" } }
      },
      inlinedDependencies: false,
    },
  }],
})
