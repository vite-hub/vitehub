import nuxtUi from "@nuxt/ui/vite";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";
import { registrySourceStyles } from "./registry/source-styles.ts";

// The standalone stand-ins read their icons from a module that `standaloneUI()` writes. Tests get no icons.
const standaloneIcons = {
  name: "standalone-icons",
  resolveId: (id: string) => (id === "virtual:vitehub-ui-icons" ? `\0${id}` : undefined),
  load: (id: string) => (id === "\0virtual:vitehub-ui-icons" ? "export const icons = {};" : undefined),
};

export default defineConfig({
  plugins: [registrySourceStyles(), vue(), nuxtUi({ dts: false }), standaloneIcons],
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    typecheck: {
      enabled: true,
      include: ["test/**/*.test-d.ts"],
    },
  },
});
