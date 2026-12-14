import vue from "@vitejs/plugin-vue"
import { defineConfig } from "vite"
import { vitehub } from "vite-hub"
import viteHubUI from "vite-hub/ui/vite"

export default defineConfig({
  plugins: [
    vitehub({
      name: "vitehub-notes-playground",
      host: "cloudflare",
      realtime: { driver: "cloudflare" },
      workspace: true,
    }),
    vue(),
    ...viteHubUI(),
  ],
})
