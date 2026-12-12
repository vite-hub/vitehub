import { defineConfig } from "vite-plus"

import { browserTarget, normalizePackageExports, packDefaults } from "@vite-hub/internal/package-exports"

import { motionCore } from "./overlay.aliases.ts"

export default defineConfig({
  pack: [
    {
      ...packDefaults,
      deps: {
        alwaysBundle: [/^@vite-hub\/internal/],
        neverBundle: ["nostics"],
        onlyBundle: false,
      },
      entry: [
        "src/anchor.ts",
        "src/client.ts",
        "src/database/postgres.ts",
        "src/operations.ts",
        "src/rpc.ts",
        "src/server.ts",
        "src/testing.ts",
        "src/database.ts",
        "src/index.ts",
        "src/realtime.ts",
        "src/runtime/auth.ts",
        "src/runtime/client-request-plugin.ts",
        "src/runtime/connect.ts",
        "src/runtime/connect/node.ts",
        "src/runtime/console.ts",
        "src/runtime/index.ts",
        "src/vite.ts",
      ],
      exports: {
        exclude: ["operations", "runtime/client-request-plugin", "runtime/console"],
        customExports: exports => ({
          ...normalizePackageExports(exports),
          "./card.js": { types: "./dist/card.d.ts", default: "./dist/card.js" },
        }),
        inlinedDependencies: false,
      },
    },
    {
      entry: { card: "src/card/index.ts" },
      dts: { emitDtsOnly: true },
      outExtensions: packDefaults.outExtensions,
      deps: { neverBundle: true },
      treeshake: { moduleSideEffects: false },
      tsconfig: "tsconfig.json",
    },
    {
      alias: { "@vite-hub/ui/motion/core": motionCore },
      deps: { alwaysBundle: [/./], onlyBundle: false },
      dts: false,
      entry: { "page/loader": "src/overlay/loader.ts" },
      minify: true,
      outExtensions: () => ({ js: ".js" }),
      outputOptions: {
        chunkFileNames: chunk => chunk.name === "page-tools-runtime" ? "page/runtime-v1.js" : "page/[name]-[hash].js",
        minifyInternalExports: false,
      },
      platform: "browser",
      target: browserTarget,
      tsconfig: "tsconfig.build.json",
    },
  ],
})
