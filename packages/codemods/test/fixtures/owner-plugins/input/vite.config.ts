import { hubAuth } from "@vite-hub/auth/vite"
import { hubContent } from "@vite-hub/content/vite"
import { hubEnv } from "@vite-hub/env/vite"
import { hubKV } from "@vite-hub/kv/vite"
import { hubQueue as queuePlugin } from "@vite-hub/queue/vite"
import { nitro } from "nitro/vite"
import { defineConfig } from "vite"

const queue = { provider: "memory" } as const

export default defineConfig({
  plugins: [
    hubKV({ driver: "memory" }),
    queuePlugin(queue),
    hubAuth({ session: true }),
    hubEnv(),
    hubContent(),
    nitro(),
  ],
})
