import vitehub from "vite-hub/doctor";

import changedLines from "./doctor.config.json" with { type: "json" };

export default {
  ...changedLines,
  extensions: [vitehub],
  extends: "strict",
  exclude: [
    "docs/**",
    "packages/codemods/examples/nuxt-safe-runtime-config/**",
    "packages/docs/playground/**",
    "playground/chatgpt/**",
    "playground/docs/**",
    "playground/vite/**",
    "scripts/console-weight/fixture/**",
    "templates/nuxt/**",
  ],
  overrides: [
    ...changedLines.overrides,
    {
      // Discovery is relative to each app's root. doctor-strict scans both apps separately.
      files: ["packages/agent/examples/vite/server/**", "playground/content/server/**"],
      rules: { "vitehub/definition-location": "off" },
    },
  ],
};
