import { existsSync } from "node:fs"

import { expect, it } from "vitest"

import type { Nuxt, NuxtHooks } from "nuxt/schema"

import { createDocsNuxtSite } from "./support/nuxt.ts"

async function inspectNitro(prefix: string, onInit: NuxtHooks["nitro:init"]) {
  await createDocsNuxtSite({
    prefix,
    content: { "index.md": "---\ntitle: Lumen\n---\nHello\n" },
    docs: { mcp: false, linkChecker: false, site: { name: "Lumen", url: "https://lumen.example.com" } },
    modules: [(_options: unknown, nuxt: Nuxt) => {
      nuxt.hook("nitro:init", onInit)
    }],
  })
}

it("gives share images no runtime cache, so Nitro does not install lru-cache into the app", async () => {
  let drivers: string[] | undefined
  await inspectNitro(".tmp-og-image-cache-", (nitro) => {
    drivers = Object.values({ ...nitro.options.storage, ...nitro.options.devStorage }).map((mount: { driver?: string }) => mount.driver ?? "")
  })

  expect(drivers).toBeDefined()
  expect(drivers).not.toContain("lru-cache")
}, 60_000)

it("resolves the mocked-exports import of the share image mocks from this package", async () => {
  let alias: Record<string, string> | undefined
  let mock: unknown
  await inspectNitro(".tmp-og-image-mocks-", (nitro) => {
    alias = nitro.options.alias
    mock = nitro.options.virtual["utf-8-validate"]
  })

  expect(mock).toContain("mocked-exports/proxy")
  expect(alias?.["mocked-exports/proxy"]).toMatch(/[\\/]mocked-exports[\\/]lib[\\/]proxy\.mjs$/)
  expect(existsSync(alias!["mocked-exports/proxy"]!)).toBe(true)
}, 60_000)
