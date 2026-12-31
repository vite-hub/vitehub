import { expect, it } from "vitest"

import type { Nuxt } from "nuxt/schema"

import { createDocsNuxtSite } from "./support/nuxt.ts"

it("keeps Worker routing disabled when Docs disables Markdown pages and Agent Discovery loads", async () => {
  let options: unknown
  await createDocsNuxtSite({
    prefix: ".tmp-cloudflare-markdown-",
    content: { "guide.md": "---\ntitle: Guide\n---\nHello\n" },
    docs: { markdownPages: false, mcp: false, linkChecker: false },
    config: { nitro: { preset: "cloudflare-module" } },
    modules: [(_options: unknown, nuxt: Nuxt) => {
      nuxt.hook("nitro:config", (config) => {
        Object.assign(config, {
          viteHubCloudflareAssets: true,
          cloudflare: { wrangler: { assets: { run_worker_first: false } } },
        })
      })
      nuxt.hook("nitro:init", (nitro) => {
        options = nitro.options
      })
    }],
  })

  expect(options).toMatchObject({
    viteHubMarkdownPages: false,
    cloudflare: { wrangler: { assets: { run_worker_first: false } } },
  })
}, 60_000)
