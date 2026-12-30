import { nitro } from "nitro/vite"
import { defineConfig } from "vite"
import { vitehub } from "vite-hub"

export default defineConfig({
  plugins: [vitehub({ host: "node" }), nitro()],
  nitro: { serverDir: "./server" },
  server: { strictPort: true },
})
