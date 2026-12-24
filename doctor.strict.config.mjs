import vitehub from "vite-hub/doctor";

import changedLines from "./doctor.config.json" with { type: "json" };

const portsCopyTheInlineStylesOfTheirVueItemForTheParityCheck = {
  files: ["packages/ui/registry/*/{react,svelte}/**"],
  rules: { "design-system/no-inline-styles": "off" },
};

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
    "packages/flags/examples/nuxt/**",
    "packages/docs/playground/**",
    "packages/flags/examples/nuxt/**",
    "playground/docs/**",
    "templates/nuxt/**",
  ],
  overrides: [
    ...changedLines.overrides,
    portsCopyTheInlineStylesOfTheirVueItemForTheParityCheck,
    {
      files: ["playground/_shared/**"],
      extends: ["vitehub/recommended"],
    },
  ],
};
