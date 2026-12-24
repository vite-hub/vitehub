import vitehub from "vite-hub/doctor";

import changedLines from "./doctor.config.json" with { type: "json" };

export default {
  ...changedLines,
  extensions: [vitehub],
  extends: [
    "vite/strict",
    "typescript/strict",
    "mcp/strict",
    "vue/strict",
    "nitro/strict",
    "h3/strict",
    "nuxt/strict",
    "design-system/recommended",
  ],
  exclude: [
    "docs/**",
    "packages/codemods/examples/nuxt-safe-runtime-config/**",
    "packages/docs/playground/**",
    "packages/flags/examples/nuxt/**",
    "playground/docs/**",
    "templates/nuxt/**",
  ],
  overrides: [
    ...changedLines.overrides,
    {
      files: ["playground/_shared/**"],
      extends: ["vitehub/recommended"],
    },
  ],
};
