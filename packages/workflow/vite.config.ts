import { defineConfig } from "vite-plus";

import { normalizePackageExports, packDefaults } from "@vite-hub/internal/package-exports"
import packageManifest from "./package.json" with { type: "json" };

const privateEntries = new Set([
  "./definition",
  "./operations",
  "./runtime/cloudflare-concurrency",
  "./runtime/cloudflare-runner",
  "./runtime/cloudflare-shared",
  "./runtime/cloudflare-vite",
  "./runtime/dev-runs",
  "./runtime/execute",
  "./runtime/openworkflow-worker",
  "./runtime/vercel-step",
  "./runtime/vercel-step-attempt",
  "./runtime/vercel-vite",
])

export default defineConfig({
  pack: {
    ...packDefaults,
    deps: {
      alwaysBundle: [/^@vite-hub\/internal/],
      neverBundle: ["cloudflare:workers", "vite", "esbuild", "#vitehub/workflow/registry"],
      onlyBundle: false,
    },
    entry: [
      "src/capabilities.ts",
      "src/definition.ts",
      "src/durability.ts",
      "src/index.ts",
      "src/vite.ts",
      "src/operations.ts",
      "src/runtime/cloudflare-concurrency.ts",
      "src/runtime/cloudflare-runner.ts",
      "src/runtime/cloudflare-vite.ts",
      "src/runtime/cloudflare-shared.ts",
      "src/runtime/dev-runs.ts",
      "src/runtime/execute.ts",
      "src/runtime/openworkflow.ts",
      "src/runtime/openworkflow-worker.ts",
      "src/openworkflow.ts",
      "src/runtime/state.ts",
      "src/runtime/vercel-step.ts",
      "src/runtime/vercel-step-attempt.ts",
      "src/runtime/vercel-vite.ts",
    ],
    exports: {
      customExports: (exports) => normalizePackageExports(Object.fromEntries(Object.entries({
        ...packageManifest.exports,
        ...exports,
      }).filter(([key]) => !privateEntries.has(key)))),
      inlinedDependencies: false,
    },
  },
});
