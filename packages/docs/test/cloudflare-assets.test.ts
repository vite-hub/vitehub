import { writeFileSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { docsCloudflareWorkerFirst } from "../src/cloudflare-assets.ts"
import { tempDirSync } from "./support/temp.ts"

const site = (rootDir: string) => ({
  preset: "cloudflare_module",
  rootDir,
  baseURL: "/",
  handlers: [{ handler: join(rootDir, ".vitehub/nitro/cloudflare-assets.mjs") }],
  publicAssets: [{ baseURL: "/_nuxt/" }, { baseURL: "/_nuxt/builds", fallthrough: false }, { baseURL: "/_docs" }, { baseURL: "/" }, { baseURL: "/media", fallthrough: true }],
})

describe("docsCloudflareWorkerFirst", () => {
  it("runs the Worker before a prerendered page, so a request for Markdown does not get the HTML file", () => {
    const app = tempDirSync("docs-cloudflare-")
    expect(docsCloudflareWorkerFirst(site(app))).toEqual(["/*", "!/_nuxt/*", "!/_docs/*"])
    expect(docsCloudflareWorkerFirst({ ...site(app), preset: "cloudflare-durable", baseURL: "/portal" })).toEqual(["/portal/*", "!/portal/_nuxt/*", "!/portal/_docs/*"])
  })

  it("keeps the rules that the app sets, and the static pages of a site that cannot serve them from the Worker", () => {
    const app = tempDirSync("docs-cloudflare-")
    expect(docsCloudflareWorkerFirst({ ...site(app), preset: "node-server" })).toBeUndefined()
    expect(docsCloudflareWorkerFirst({ ...site(app), handlers: [] })).toBeUndefined()
    expect(docsCloudflareWorkerFirst({ ...site(app), cloudflare: { wrangler: { assets: { run_worker_first: false } } } })).toBeUndefined()
    writeFileSync(join(app, "wrangler.jsonc"), JSON.stringify({ assets: { run_worker_first: ["/docs/*"] } }))
    expect(docsCloudflareWorkerFirst(site(app))).toBeUndefined()
  })
})
