import { defineConfig } from "vite-plus";

import { normalizePackageExports, packDefaults } from "@vite-hub/internal/package-exports"

const privateEntries = new Set(["./definition", "./operations", "./runtime/console", "./runtime/state"]);

const exportNames: Record<string, string> = {
  "./runtime": "./internal/runtime",
  "./runtime/kv": "./internal/runtime/kv",
  "./runtime/process": "./internal/runtime/process",
  "./runtime/static": "./internal/runtime/static",
}

export default defineConfig({
  pack: {
    ...packDefaults,
    copy: [{ from: "src/registry-module.d.ts", to: "dist" }],
    deps: {
      alwaysBundle: [/^@vite-hub\/internal/],
      neverBundle: ["vite", "#vitehub/schedule/registry"],
      onlyBundle: false,
    },
    plugins: [{
      name: "schedule-registry-declarations",
      generateBundle(_options, bundle) {
        for (const fileName of ["index.d.ts", "runtime.d.ts"]) {
          const chunk = bundle[fileName]
          if (chunk?.type === "chunk") {
            chunk.code = `/// <reference path="./registry-module.d.ts" />\n${chunk.code}`
          }
        }
      },
    }],
    entry: [
      "src/capabilities.ts",
      "src/definition.ts",
      "src/durability.ts",
      "src/index.ts",
      "src/operations.ts",
      "src/os.ts",
      "src/runtime.ts",
      "src/runtime/console.ts",
      "src/runtime/kv.ts",
      "src/runtime/process.ts",
      "src/runtime/state.ts",
      "src/runtime/static.ts",
      "src/vite.ts",
    ],
    exports: {
      customExports(exports) {
        return normalizePackageExports(Object.fromEntries(Object.entries(exports).filter(([key]) => !privateEntries.has(key)).map(([key, value]) => [exportNames[key] ?? key, value])));
      },
      inlinedDependencies: false,
    },
  },
});
