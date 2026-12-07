import { defineConfig } from "vite-plus";

import { normalizePackageExports, packDefaults } from "@vite-hub/internal/package-exports"

export default defineConfig({
  pack: {
    ...packDefaults,
    treeshake: { moduleSideEffects: id => id.startsWith("unstorage/drivers/") ? false : undefined },
    deps: {
      neverBundle: ["vite", "#vitehub/kv/config", "@vite-hub/kv", "@cloudflare/workers-types", "@vite-hub/kv/runtime/redis-driver", "@vite-hub/kv/runtime/upstash-driver", /^unstorage\//],
      alwaysBundle: [/^@vite-hub\/internal/, "unstorage"],
      onlyBundle: false,
    },
    copy: [{ from: "src/virtual-module.d.ts", to: "dist" }],
    plugins: [{
      name: "kv-virtual-declarations",
      generateBundle(_options, bundle) {
        const chunk = bundle["virtual.d.ts"]
        if (chunk?.type === "chunk") {
          chunk.code = `/// <reference path="./virtual-module.d.ts" />\n${chunk.code}`
        }
      },
    }],
    entry: { "capabilities": "src/capabilities.ts", "cli": "src/cli.ts", "durability": "src/durability.ts", "errors": "src/errors.ts", "index": "src/index.ts", "operations": "src/operations.ts", "runtime/cloudflare-kv": "src/runtime/cloudflare-kv.ts", "runtime/cloudflare-request-env": "src/runtime/cloudflare-request-env.ts", "runtime/unstorage-driver": "src/runtime/unstorage-driver.ts", "runtime/nitro-plugin": "src/runtime/nitro-plugin.ts", "runtime/redis-driver": "src/runtime/redis-driver.ts", "runtime/upstash-driver": "src/runtime/upstash-driver.ts", "vite": "src/vite.ts", "virtual": "src/virtual.ts", config: "src/config.ts" },
    exports: {
      exclude: ["errors", "operations", "runtime/cloudflare-kv", "runtime/cloudflare-request-env", "runtime/unstorage-driver", "runtime/nitro-plugin"],
      customExports: normalizePackageExports,
      inlinedDependencies: false,
    },
  },
});
