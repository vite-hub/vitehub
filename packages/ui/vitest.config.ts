import nuxtUi from "@nuxt/ui/vite";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";
import { registrySourceStyles } from "./registry/source-styles.ts";

export default defineConfig({
  plugins: [registrySourceStyles(), vue(), nuxtUi({ dts: false })],
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    typecheck: {
      enabled: true,
      include: ["test/**/*.test-d.ts"],
    },
  },
});
