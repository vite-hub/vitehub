import { defineConfig } from "vite-plus";

import { packDefaults } from "@vite-hub/internal/package-exports";

export default defineConfig({
  pack: {
    ...packDefaults,
    dts: false,
    entry: ["src/index.ts"],
    exports: false,
  },
});
