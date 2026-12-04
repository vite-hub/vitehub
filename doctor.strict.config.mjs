import changedLines from "./doctor.config.json" with { type: "json" };

export default {
  ...changedLines,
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
    "playground/docs/**",
    "templates/nuxt/**",
  ],
};
