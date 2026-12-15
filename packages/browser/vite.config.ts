import { defineConfig } from "vite-plus";

import { normalizePackageExports, packDefaults } from "@vite-hub/internal/package-exports";

const browser = {
  tsconfig: packDefaults.tsconfig,
  outExtensions: packDefaults.outExtensions,
  deps: {
    alwaysBundle: [/^@vite-hub\/internal/],
    neverBundle: [/^#vitehub\/browser\//, "@cloudflare/playwright", "playwright-core", "vite"],
    onlyBundle: false,
  },
  entry: [
    "src/capabilities.ts",
    "src/index.ts",
    "src/internal/chromium.ts",
    "src/internal/chromium.workerd.ts",
    "src/internal/host-driver.ts",
    "src/internal/local.workerd.ts",
    "src/internal/runtime/empty-registry.ts",
    "src/internal/runtime/unavailable.ts",
    "src/internal/runtime/unconfigured.ts",
    "src/controllers/cdp.ts",
    "src/controllers/playwright.ts",
    "src/drivers/cdp.ts",
    "src/drivers/cloudflare.ts",
    "src/drivers/local.ts",
    "src/sidecar.ts",
    "src/vite.ts",
  ],
};

export default defineConfig({
  pack: [
    {
      ...packDefaults,
      ...browser,
      dts: false,
      exports: {
        customExports(exports) {
          return normalizePackageExports(
            Object.fromEntries(
              Object.entries(exports).filter(([key]) => !key.startsWith("./internal/")),
            ),
          );
        },
        inlinedDependencies: false,
      },
    },
    {
      ...browser,
      dts: { emitDtsOnly: true },
    },
  ],
});
