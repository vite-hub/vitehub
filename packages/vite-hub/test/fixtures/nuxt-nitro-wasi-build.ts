import viteHubNuxt from "vite-hub/nuxt"
import { buildNitro, createNuxt } from "../support/nuxt-nitro-build.ts"

const app = process.argv[2]
if (!app) throw new Error("Pass the app directory.")

const { nitroConfig, nuxt } = createNuxt(app, false)
await viteHubNuxt({ env: false, host: "node" }, nuxt)
await buildNitro(await nitroConfig())
