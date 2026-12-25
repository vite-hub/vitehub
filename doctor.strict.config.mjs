import vitehub from "vite-hub/doctor";

import changedLines from "./doctor.config.json" with { type: "json" };

const portsCopyTheInlineStylesOfTheirVueItemForTheParityCheck = {
  files: ["packages/ui/registry/*/{react,svelte}/**"],
  rules: { "design-system/no-inline-styles": "off" },
};

export default {
  ...changedLines,
  extensions: [vitehub],
  extends: "strict",
  exclude: [
    "docs/**",
    "packages/codemods/examples/nuxt-safe-runtime-config/**",
    "packages/flags/examples/nuxt/**",
    "packages/agent/frameworks/**",
    "packages/ui/frameworks/**",
    "packages/docs/playground/**",
    "playground/chatgpt/**",
    "playground/docs/**",
    "playground/vite/**",
    "scripts/console-weight/fixture/**",
    "templates/nuxt/**",
  ],
  overrides: [
    ...changedLines.overrides,
    portsCopyTheInlineStylesOfTheirVueItemForTheParityCheck,
    {
      files: ["packages/*/src/**", "packages/*/test/**"],
      rules: { "vitehub/no-internal-imports": "off" },
    },
    {
      files: ["packages/agent/examples/vite/server/**", "playground/content/server/**"],
      rules: { "vitehub/definition-location": "off" },
    },
  ],
};
