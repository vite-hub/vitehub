import { defineConfig } from "vite-plus"

import { packDefaults } from "@vite-hub/internal/package-exports"

export default defineConfig({
  pack: {
    ...packDefaults,
    deps: {
      neverBundle: ["vite", "vue", "@webcontainer/api", "@msgpack/msgpack", "modern-tar", "@vivari/core", "crossws"],
      alwaysBundle: [/^@vite-hub\/internal/],
      onlyBundle: false,
    },
    entry: [
      "src/index.ts",
      "src/connect.ts",
      "src/env.ts",
      "src/gateway.ts",
      "src/snapshot.ts",
      "src/vite.ts",
      "src/vivari.ts",
      "src/vivari-assets.ts",
      "src/vue.ts",
    ],
  },
})
