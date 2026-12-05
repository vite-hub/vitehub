import { hubAuth } from "@vite-hub/auth/vite"
import { nitro } from "nitro/vite"
import { defineConfig } from "vite"
import { vitehub } from "vite-hub"

const queue = { provider: "memory" } as const

export default defineConfig({
  plugins: [
    vitehub({ kv: { driver: "memory" }, queue }),
    hubAuth({ session: true }),
    nitro(),
  ],
})
