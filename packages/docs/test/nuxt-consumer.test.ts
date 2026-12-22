import { readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { build } from "nuxt"
import { writeTypes } from "nuxt/kit"
import { expect, it } from "vitest"

import type { Nitro, PrerenderRoute } from "nitro/types"
import type { DocsNuxtSiteOptions } from "./support/nuxt.ts"

import { createDocsNuxtSite, loadDocsModule } from "./support/nuxt.ts"

function consumerSite(options: Partial<DocsNuxtSiteOptions> = {}) {
  return createDocsNuxtSite({
    prefix: "docs-consumer-",
    parent: tmpdir(),
    content: { "docs/guide/index.md": "---\ntitle: Guide\n---\nHello\n" },
    ...options,
  })
}

it.each([false, true])("sets up a path-mounted Nuxt consumer (Nuxt Icon first: %s)", async (iconFirst) => {
  const docs = await loadDocsModule()
  const { nuxt } = await consumerSite({
    config: {
      app: { baseURL: "/portal/" },
      ...iconFirst ? { fonts: { throwOnError: true } } : {},
      modules: [...iconFirst ? [fileURLToPath(import.meta.resolve("@nuxt/icon"))] : [], [docs, { base: "/docs/", site: { url: "https://docs.example.com" } }]],
    },
  })
  const nitro = (nuxt as unknown as { _nitro: Nitro })._nitro
  expect(nitro.options.baseURL).toBe("/portal/")
  const shell = join(import.meta.dirname, "../dist/runtime/app/app.vue").replaceAll("\\", "/")
  expect(nuxt.options.imports.transform?.include?.some(pattern => pattern.test(shell))).toBe(true)
  expect(nitro.options.runtimeConfig.public.docs).toMatchObject({
    appBase: "/portal/", base: "/docs", mcp: { url: "https://docs.example.com/portal/mcp" },
  })
  const discovery = nitro.options.runtimeConfig.agentDiscovery as { links: Array<{ href: string }>, routes: Array<{ path: string, raw: string }> }
  expect(discovery.links.map(link => link.href)).toEqual(expect.arrayContaining([
    "/portal/llms.txt", "/portal/llms-full.txt", "/portal/sitemap.md",
    "/portal/.well-known/mcp/server-card.json", "https://docs.example.com/portal/sitemap.xml",
  ]))
  expect(discovery.routes).toContainEqual({ path: "/docs/guide", raw: "/portal/raw/docs/guide.md" })
  const raw: PrerenderRoute = { route: "/raw/docs/guide.md", contentType: "text/markdown; charset=utf-8", contents: "Hello" }
  expect(nitro.options.prerender.routes).toContain(raw.route)
  await nitro.hooks.callHook("prerender:generate", raw, nitro)
  expect(raw.skip).not.toBe(true)
  expect(nitro.options.handlers).toEqual(expect.arrayContaining([
    expect.objectContaining({ route: "/api/_docs/page/**" }),
    expect.objectContaining({ route: "/api/_docs/search.json" }),
    expect.objectContaining({ route: "/mcp" }),
    expect.objectContaining({ middleware: true, route: "/**", handler: expect.stringMatching(/runtime\/server\/trailing-slash\.js$/) }),
    expect.objectContaining({ middleware: true, route: "/**", handler: expect.stringMatching(/runtime\/server\/markdown\.js$/) }),
  ]))
  const styles = nuxt.options.build.templates.find(template => template.filename === "docs/docs.css")
  const theme = /@import "([^"]+\/(?:theme|vitehub)\.css)"/.exec(String(await styles?.getContents?.({} as never)))?.[1]
  expect(theme && await readFile(theme, "utf8")).toContain(":focus-visible {\n  outline: 2px solid var(--vh-focus);")
  expect(nuxt.options).toMatchObject({
    fonts: {
      throwOnError: iconFirst,
      families: expect.arrayContaining([
        { name: "Geist", global: true, weights: ["100 900"], styles: ["normal"], subsets: ["latin"] },
        { name: "Geist Mono", global: true, weights: ["100 900"], styles: ["normal"], subsets: ["latin"] },
      ]),
    },
  })
  const fontModules = nuxt.options._installedModules.filter(({ meta }) => meta.name === "@nuxt/fonts")
  expect(fontModules.map(({ meta }) => meta.version)).toEqual([expect.stringMatching(/^1\./)])
}, 30_000)

it("lets the client read the payload of prerendered pages with the default Nuxt config", async () => {
  const { nuxt } = await consumerSite({ docs: { mcp: false }, config: { _prepare: true } })
  await build(nuxt)
  expect(nuxt.vfs[join(nuxt.options.buildDir, "nuxt.config.mjs")]).toContain("export const payloadExtraction = true")
  expect((nuxt as unknown as { _nitro: Nitro })._nitro.options.prerender.routes).toEqual(expect.arrayContaining(["/docs/guide", "/api/_docs/page/docs/guide.json"]))
}, 30_000)

it("gives a site's typecheck the declarations of each #docs template and of icon.customize", async () => {
  const { nuxt } = await consumerSite({ docs: { mcp: false }, config: { _prepare: true } })
  await writeTypes(nuxt)
  for (const file of ["tsconfig.app.json", "tsconfig.shared.json", "tsconfig.server.json"]) {
    const { compilerOptions } = JSON.parse(await readFile(join(nuxt.options.buildDir, file), "utf8")) as { compilerOptions: { paths: Record<string, string[]> } }
    expect(compilerOptions.paths["#docs/shell"], file).toEqual(["./docs/shell.d.mts"])
  }
  const types = nuxt.options.build.templates.find(template => template.filename === "types/vite-hub-docs.d.ts")
  expect(String(await types?.getContents?.({} as never))).toMatch(/interface CustomAppConfig \{[^}]*customize\?:/)
}, 120_000)
