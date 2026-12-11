import { createRequire } from "node:module"
import { build, loadNuxt } from "file:///home/maxi/.t3/worktrees/vitehub/t3-5f7dbc0b-54becd2aedc1fc9b/node_modules/.pnpm/nuxt-nightly@5.0.0-2611222336-0ed8910_4e52b90af6fee0ad131e847bfb19fdca/node_modules/nuxt-nightly/dist/index.mjs"
try { createRequire(`${process.cwd()}/`).resolve("@takumi-rs/core") } catch { globalThis.unresolved = true }
if (!globalThis.unresolved) throw new Error("The app must not resolve @takumi-rs/core.")
const { default: docs } = await import("file:///home/maxi/.t3/worktrees/vitehub/t3-5f7dbc0b-54becd2aedc1fc9b/packages/docs/dist/nuxt.js")
const nuxt = await loadNuxt({ cwd: process.cwd(), ready: true, overrides: {
  dev: false, devtools: { enabled: false },
  modules: [[docs, { mcp: false, linkChecker: false, site: { name: "Lumen", url: "https://lumen.example.com" } }]],
} })
try { await build(nuxt) } finally { await nuxt.close() }
