import vitehub from "vite-hub/doctor";

import changedLines from "./doctor.config.json" with { type: "json" };

const portsCopyTheStylesAndImportsOfTheirVueItemForTheParityCheck = {
  files: ["packages/ui/registry/*/{react,svelte}/**"],
  rules: {
    "design-system/no-inline-styles": "off",
    "design-system/no-dynamic-inline-styles": "off",
    "design-system/no-unknown-classes": "off",
    "vite/imports/no-barrel-files": "off",
  },
};

const facadesAreTheReExportsThatTheRuleTellsAppsToImport = {
  files: ["packages/vite-hub/src/connections/azure.ts"],
  rules: { "vitehub/prefer-vite-hub-imports": "off" },
};

const theUiPackageCannotImportViteHubBecauseViteHubDependsOnIt = {
  files: ["packages/ui/src/**", "packages/ui/registry/**"],
  rules: { "vitehub/prefer-vite-hub-imports": "off" },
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
    portsCopyTheStylesAndImportsOfTheirVueItemForTheParityCheck,
    facadesAreTheReExportsThatTheRuleTellsAppsToImport,
    theUiPackageCannotImportViteHubBecauseViteHubDependsOnIt,
    {
      files: ["packages/vite-hub/src/agent/cloudflare/tracing.ts"],
      rules: { "vitehub/prefer-vite-hub-imports": "off" },
    },
    {
      files: ["packages/*/src/**", "packages/*/test/**"],
      rules: { "vitehub/no-internal-imports": "off" },
    },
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
