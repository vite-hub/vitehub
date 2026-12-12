import { browserTarget } from "@vite-hub/internal/package-exports"
import { defineConfig } from "vite"

import { overlayAliases, standaloneStyles, standaloneUI } from "./overlay.aliases.ts"

export default defineConfig({
  define: {
    __VUE_OPTIONS_API__: "false",
    __VUE_PROD_DEVTOOLS__: "false",
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false",
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  plugins: [standaloneUI(), standaloneStyles()],
  resolve: { alias: overlayAliases, dedupe: ["vue"] },
  build: {
    minify: true,
    rolldownOptions: {
      input: "src/card/index.ts",
      preserveEntrySignatures: "strict",
      output: { codeSplitting: false, entryFileNames: "card.js" },
    },
    target: browserTarget,
  },
})
