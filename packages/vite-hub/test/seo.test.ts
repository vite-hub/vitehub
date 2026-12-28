import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { contentRequestRuntimeKey } from "@vite-hub/internal/content-host"
import { afterEach, describe, expect, it } from "vitest"

import { defineSitemap } from "../src/seo.ts"
import { defineRobotsRoute, defineSitemapRoute } from "../src/seo/runtime.ts"
import { isSitemapPage, nitroSitemapPages, viteHubSeoPlugin } from "../src/seo/vite.ts"

import type { SeoContent } from "../src/seo/runtime.ts"
import type { SeoOptions } from "../src/seo/vite.ts"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vitehub-seo-"))
  roots.push(root)
  for (const [file, contents] of Object.entries(files)) {
    await mkdir(join(root, file, ".."), { recursive: true })
    await writeFile(join(root, file), contents)
  }
  return root
}

function content(overrides: Partial<SeoContent> = {}): SeoContent {
  return {
    seo: {},
    sitemap: async ({ site }) => [{ loc: `${site}/blog/hello`, lastmod: "2026-11-01T00:00:00.000Z" }],
    ...overrides,
  }
}

async function sitemapOf(route: { fetch(request: Request): Promise<Response> }, url = "https://shop.example.com/sitemap.xml"): Promise<string> {
  const response = await route.fetch(new Request(url))
  expect(response.headers.get("content-type")).toBe("application/xml; charset=utf-8")
  return await response.text()
}

function locs(xml: string): string[] {
  return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]!)
}

describe("/sitemap.xml", () => {
  it("lists the static pages, the Content pages, and the server/sitemap.ts entries once, sorted by URL", async () => {
    const route = defineSitemapRoute({
      site: "https://shop.example.com",
      base: "/",
      pages: ["/", "/about", "/blog/hello"],
      exclude: [],
      content: async () => content(),
      app: async () => defineSitemap(async () => [
        { loc: "/products/kettle", lastmod: new Date("2026-11-10T00:00:00Z") },
        { loc: "https://cdn.example.com/catalog" },
      ]),
    })
    const xml = await sitemapOf(route)
    expect(locs(xml)).toEqual([
      "https://cdn.example.com/catalog",
      "https://shop.example.com/",
      "https://shop.example.com/about",
      "https://shop.example.com/blog/hello",
      "https://shop.example.com/products/kettle",
    ])
    expect(xml).toContain("<loc>https://shop.example.com/blog/hello</loc>\n    <lastmod>2026-11-01T00:00:00.000Z</lastmod>")
    expect(xml).toContain("<lastmod>2026-11-10T00:00:00.000Z</lastmod>")
  })

  it("uses the request origin when the build has no site, and puts the app base before each path", async () => {
    const route = defineSitemapRoute({ site: null, base: "/shop/", pages: ["/cart"], exclude: [], app: async () => [{ loc: "/products/kettle" }] })
    expect(locs(await sitemapOf(route, "http://localhost:3000/shop/sitemap.xml"))).toEqual(["http://localhost:3000/shop/cart", "http://localhost:3000/shop/products/kettle"])
  })

  it("lists each page of the site at the address that redirects.trailingSlash sends it to", async () => {
    const sitemap = (trailingSlash: "add" | "remove") => defineSitemapRoute({
      site: "https://shop.example.com",
      base: "/",
      pages: ["/", "/about", "/blog/"],
      exclude: [],
      trailingSlash,
      content: async () => content(),
      app: async () => [{ loc: "/about/" }, { loc: "/feed.xml" }, { loc: "/products/kettle?color=red" }, { loc: "https://cdn.example.com/catalog" }],
    })
    expect(locs(await sitemapOf(sitemap("add")))).toEqual([
      "https://cdn.example.com/catalog",
      "https://shop.example.com/",
      "https://shop.example.com/about/",
      "https://shop.example.com/blog/",
      "https://shop.example.com/blog/hello/",
      "https://shop.example.com/feed.xml",
      "https://shop.example.com/products/kettle/?color=red",
    ])
    expect(locs(await sitemapOf(sitemap("remove")))).toEqual([
      "https://cdn.example.com/catalog",
      "https://shop.example.com/",
      "https://shop.example.com/about",
      "https://shop.example.com/blog",
      "https://shop.example.com/blog/hello",
      "https://shop.example.com/feed.xml",
      "https://shop.example.com/products/kettle?color=red",
    ])
  })

  it("reads the request runtime of a Content with tenants", async () => {
    const route = defineSitemapRoute({
      site: "https://shop.example.com",
      base: "/",
      pages: [],
      exclude: [],
      content: async () => ({ [contentRequestRuntimeKey]: content({ sitemap: async () => [{ loc: "https://shop.example.com/tenant-page" }] }) }),
    })
    expect(locs(await sitemapOf(route))).toEqual(["https://shop.example.com/tenant-page"])
  })

  it("normalizes equivalent origins and encoded base paths without touching sibling URLs", async () => {
    const route = defineSitemapRoute({
      site: "https://shop.example.com",
      base: "/café/",
      pages: [],
      exclude: [],
      trailingSlash: "add",
      content: async () => content({ sitemap: async () => [{ loc: "https://shop.example.com/caf%C3%A9/guide" }] }),
      app: async () => [{ loc: "https://SHOP.example.com:443/café" }, { loc: "https://shop.example.com/caf%C3%A9-shop" }],
    })
    expect(locs(await sitemapOf(route))).toEqual([
      "https://shop.example.com/caf%C3%A9-shop",
      "https://shop.example.com/caf%C3%A9/",
      "https://shop.example.com/caf%C3%A9/guide/",
    ])
  })

  it.each([undefined, "add", "remove"] as const)("excludes paths from every source with slash mode %s", async (trailingSlash) => {
    const route = defineSitemapRoute({
      site: "https://shop.example.com",
      base: "/shop/",
      pages: ["/admin", "/admin/users", "/administrators"],
      exclude: ["/admin", "/café"],
      trailingSlash,
      content: async () => content({ sitemap: async ({ site }) => [{ loc: `${site}/admin/guide` }, { loc: `${site}/caf%c3%a9/guide` }] }),
      app: async () => [{ loc: "/admin/?tab=stats" }, { loc: "/admin?tab=stats" }, { loc: "/café/menu" }, { loc: "https://shop.example.com/shop-next/admin/" }],
    })
    expect(locs(await sitemapOf(route))).toEqual([
      "https://shop.example.com/shop-next/admin/",
      `https://shop.example.com/shop/administrators${trailingSlash === "add" ? "/" : ""}`,
    ])
  })

  it("lists Content pages only when a reader without a user may read them", async () => {
    const pages = async (overrides: Partial<SeoContent>) => locs(await sitemapOf(defineSitemapRoute({ site: "https://shop.example.com", base: "/", pages: [], exclude: [], content: async () => content(overrides) })))
    expect(await pages({ hasPolicy: true, can: async () => false })).toEqual([])
    expect(await pages({ hasPolicy: true, can: async ({ user }) => user === null })).toEqual(["https://shop.example.com/blog/hello"])
    expect(await pages({ hasPolicy: true, access: "public", can: async () => false })).toEqual(["https://shop.example.com/blog/hello"])
    expect(await pages({ seo: { sitemap: false } })).toEqual([])
  })

  it("fails with SEO_SITEMAP_ENTRY_INVALID for an entry that is not a page", async () => {
    for (const entry of [{ loc: "products/kettle" }, { loc: "//evil.example.com/" }, { loc: "https://" }, { loc: "https://not a host" }, { loc: "/a", lastmod: "not a date" }]) {
      const route = defineSitemapRoute({ site: "https://shop.example.com", base: "/", pages: [], exclude: [], app: async () => [entry] })
      await expect(route.fetch(new Request("https://shop.example.com/sitemap.xml"))).rejects.toMatchObject({ code: "SEO_SITEMAP_ENTRY_INVALID" })
    }
  })

  it("fails with SEO_SITEMAP_TOO_LARGE above 50,000 URLs", async () => {
    const entries = Array.from({ length: 50_001 }, (_, index) => ({ loc: `/products/${index}` }))
    const route = defineSitemapRoute({ site: "https://shop.example.com", base: "/", pages: [], exclude: [], app: async () => entries })
    await expect(route.fetch(new Request("https://shop.example.com/sitemap.xml"))).rejects.toMatchObject({ code: "SEO_SITEMAP_TOO_LARGE" })
  })
})

describe("/robots.txt", () => {
  it("allows crawling and names the sitemap, with the disallow paths of seo.robots and of Content", async () => {
    const plain = await defineRobotsRoute({ site: "https://shop.example.com", sitemap: true, disallow: [] }).fetch(new Request("http://localhost/robots.txt"))
    expect(await plain.text()).toBe("User-agent: *\nAllow: /\n\nSitemap: https://shop.example.com/sitemap.xml\n")
    const withContent = await defineRobotsRoute({ site: null, sitemap: true, disallow: ["/api/"], content: async () => content({ seo: { robots: { disallow: ["/_vitehub", "/api/"] } } }) }).fetch(new Request("http://localhost:3000/robots.txt"))
    expect(await withContent.text()).toBe("User-agent: *\nDisallow: /api/\nDisallow: /_vitehub\n\nSitemap: http://localhost:3000/sitemap.xml\n")
  })

  it("names no sitemap when neither ViteHub nor Content serves one", async () => {
    const response = await defineRobotsRoute({ site: null, sitemap: false, disallow: ["/api/"] }).fetch(new Request("https://drop.example.com/robots.txt"))
    expect(await response.text()).toBe("User-agent: *\nDisallow: /api/\n")
    const contentSitemap = await defineRobotsRoute({ site: null, sitemap: false, disallow: [], content: async () => content({ seo: { sitemap: true } }) }).fetch(new Request("https://drop.example.com/robots.txt"))
    expect(await contentSitemap.text()).toContain("Sitemap: https://drop.example.com/sitemap.xml")
  })
})

describe("static pages", () => {
  it("keeps only pages without a dynamic part, a file extension, or a server path", () => {
    expect(["/", "/about", "/blog/hello", "/products/:slug", "/docs/**", "/[...slug]", "/feed.xml", "/api/orders", "/_vitehub/rpc", "/apidocs"].filter(isSitemapPage))
      .toEqual(["/", "/about", "/blog/hello", "/apidocs"])
  })

  it("reads the prerender routes and the static prerender route rules of Nitro", () => {
    expect(nitroSitemapPages({
      prerender: { routes: ["/", "/sitemap.xml", "/pricing"] },
      routeRules: { "/about": { prerender: true }, "/blog/**": { prerender: true }, "/admin": { prerender: false } },
    })).toEqual(["/", "/pricing", "/about"])
  })
})

describe("vitehub({ seo: { sitemap } }) plugin", () => {
  async function configure(root: string, command: "build" | "serve", publicUrl?: string, options: SeoOptions = { sitemap: { exclude: ["/admin/"] } }) {
    const plugin = viteHubSeoPlugin(options, publicUrl)
    const config: Record<string, unknown> = { root, nitro: {} }
    const hook = plugin.config as (config: Record<string, unknown>, env: { command: string, mode: string }) => Promise<void>
    await hook(config, { command, mode: command === "build" ? "production" : "development" })
    return { plugin, config }
  }
  const routesOf = (config: Record<string, unknown>) => (config.nitro as { handlers: Array<{ route: string }> }).handlers.map(handler => handler.route)
  const nitroHost = (options: Record<string, unknown> = {}) => ({ options, hooks: { hook: () => {} } })

  it("generates /sitemap.xml with the site, the pages, server/sitemap.ts, and Content, and /robots.txt", async () => {
    const root = await project({
      "server/sitemap.ts": "export default []\n",
      "server/content.ts": "export default {}\n",
    })
    const { plugin, config } = await configure(root, "build", "https://shop.example.com")
    await plugin.nitro.setup(nitroHost({ prerender: { routes: ["/pricing"] } }))
    await plugin.api.setPages(["/", "/products/:slug"])
    expect((config.nitro as { handlers: unknown[] }).handlers).toEqual([
      { handler: join(root, ".vitehub/nitro/seo/sitemap.mjs"), method: "get", route: "/sitemap.xml" },
      { handler: join(root, ".vitehub/nitro/seo/robots.mjs"), method: "get", route: "/robots.txt" },
    ])
    const sitemap = await readFile(join(root, ".vitehub/nitro/seo/sitemap.mjs"), "utf8")
    expect(sitemap).toContain(`site: "https://shop.example.com", base: "/", pages, exclude: ["/admin"]`)
    expect(sitemap).toContain(`app: () => import(${JSON.stringify(pathToFileURL(join(root, "server/sitemap.ts")).href)})`)
    expect(sitemap).toContain(`content: () => import(${JSON.stringify(pathToFileURL(join(root, "server/content.ts")).href)})`)
    expect(await readFile(join(root, ".vitehub/nitro/seo/pages.mjs"), "utf8")).toBe(`export default ["/","/pricing"]\n`)
  })

  it("uses the request origin without publicUrl, and fails only a build that prerenders the files", async () => {
    const root = await project({})
    const { plugin } = await configure(root, "build")
    expect(await readFile(join(root, ".vitehub/nitro/seo/sitemap.mjs"), "utf8")).toContain("site: null")
    await plugin.nitro.setup(nitroHost({ prerender: { routes: ["/"] } }))
    await expect(plugin.nitro.setup(nitroHost({ prerender: { routes: ["/sitemap.xml"] } }))).rejects.toMatchObject({ code: "SEO_PUBLIC_URL_MISSING" })
    await plugin.nitro.setup(nitroHost({ dev: true, prerender: { routes: ["/sitemap.xml"] } }))
    const { plugin: withUrl } = await configure(root, "build", "https://shop.example.com")
    await withUrl.nitro.setup(nitroHost({ prerender: { routes: ["/sitemap.xml"] } }))
  })

  it("lists no discovered pages with pages: false", async () => {
    const root = await project({})
    const { plugin } = await configure(root, "serve", undefined, { sitemap: { pages: false } })
    await plugin.nitro.setup(nitroHost({ prerender: { routes: ["/pricing"] } }))
    await plugin.api.setPages(["/", "/about"])
    expect(await readFile(join(root, ".vitehub/nitro/seo/pages.mjs"), "utf8")).toBe("export default []\n")
  })

  it("serves robots.txt alone with seo.robots, and none with robots: false", async () => {
    const root = await project({})
    const { config } = await configure(root, "serve", undefined, { robots: { disallow: ["/api/"] } })
    expect(routesOf(config)).toEqual(["/robots.txt"])
    expect(await readFile(join(root, ".vitehub/nitro/seo/robots.mjs"), "utf8")).toContain(`sitemap: false, disallow: ["/api/"]`)
    const { config: off } = await configure(await project({}), "serve", undefined, { sitemap: true, robots: false })
    expect(routesOf(off)).toEqual(["/sitemap.xml"])
  })

  it("leaves robots.txt to the app when it has one", async () => {
    for (const file of ["public/robots.txt", "server/routes/robots.txt.ts", "server/routes/robots.txt.get.ts"]) {
      const root = await project({ [file]: "" })
      const { config } = await configure(root, "serve")
      expect(routesOf(config)).toEqual(["/sitemap.xml"])
    }
  })

  it("fails the build with SEO_SITEMAP_ROUTE_EXISTS when the app has its own /sitemap.xml route", async () => {
    const root = await project({})
    const { plugin } = await configure(root, "serve")
    let buildBefore: (() => void) | undefined
    await plugin.nitro.setup({ options: {}, hooks: { hook: (_name, callback) => { buildBefore = callback } }, scannedHandlers: [{ route: "/sitemap.xml" }] })
    expect(() => buildBefore?.()).toThrow(expect.objectContaining({ code: "SEO_SITEMAP_ROUTE_EXISTS" }))
  })
})
