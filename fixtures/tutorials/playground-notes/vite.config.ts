import vue from "@vitejs/plugin-vue"
import { defineConfig } from "vite"
import { vitehub } from "vite-hub"
import viteHubUI from "vite-hub/ui/vite"

export default defineConfig({
  plugins: [
    vitehub({
      host: "node",
      realtime: { driver: "memory" },
      workspace: true,
    }),
    vue(),
    ...viteHubUI({ comark: false }),
  ],
})
