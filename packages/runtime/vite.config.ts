import { defineConfig } from "vite-plus";

import { normalizePackageExports, packDefaults } from "@vite-hub/internal/package-exports";

type PackageExports = Parameters<typeof normalizePackageExports>[0];

function withNodeBuilds(exports: PackageExports): PackageExports {
  const normalized = normalizePackageExports(exports);
  return Object.fromEntries(Object.entries(normalized).flatMap(([key, value]) => {
    if (key.endsWith(".node")) return [];
    const node = normalized[`${key}.node`];
    if (typeof value === "string" || !node || typeof node === "string") return [[key, value]];
    const web = value.default;
    return [[key, { types: value.types, workerd: web, worker: web, browser: web, "edge-light": web, node: node.default, default: web }]];
  }));
}

export default defineConfig({
  pack: {
    ...packDefaults,
    exports: { ...packDefaults.exports, customExports: withNodeBuilds },
    deps: {
      alwaysBundle: [/^@vite-hub\/internal/],
    },
    entry: ["src/body.ts", "src/capabilities.ts", "src/defer.ts", "src/durability.ts", "src/duration.ts", "src/execution.ts", "src/grammar.ts", "src/fetch.ts", "src/fetch.node.ts", "src/internal/egress.ts", "src/internal/egress-resolve.ts", "src/internal/egress-resolve.node.ts", "src/event-loop.ts", "src/internal/h3.ts", "src/index.ts", "src/operations.ts", "src/internal/node.ts", "src/internal/public-url.ts", "src/internal/shutdown.ts", "src/internal/drain.ts", "src/internal/grant.ts", "src/internal/hub-events.ts", "src/internal/run-failed.ts", "src/internal/run-scope.ts", "src/internal/runtime-type.ts", "src/internal/execution-budget.ts", "src/internal/test-mode.ts", "src/internal/test-mode-setup.ts", "src/internal/console.ts", "src/internal/detect-host.ts", "src/internal/context.ts", "src/internal/error-diagnostics.ts", "src/internal/response.ts", "src/internal/trace.ts"],
  },
});
