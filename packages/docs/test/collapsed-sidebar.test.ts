import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"

import { expect, it } from "vitest"

import type { ModuleOptions as FontsOptions } from "@nuxt/fonts"

import { buildDocsNuxtSite } from "./support/nuxt.ts"

const files: Record<string, string> = {
  "content/index.md": "---\ntitle: Lumen\nlayout: home\n---\nRead [the guide](/docs/guide).\n",
  "content/docs/index.md": "---\ntitle: Docs\n---\nDocumentation.\n",
  "content/docs/guide/.navigation.yml": "title: Guide\nicon: i-lucide-book-open\norder: 1\n",
  "content/docs/guide/index.md": "---\ntitle: Guide\n---\nStart here.\n",
  "content/docs/guide/wide.md": "---\ntitle: Wide\nsidebar: collapsed\n---\nA page that needs the width.\n",
  "content/docs/guide/plain.md": "---\ntitle: Plain\nsidebar: false\n---\nNo sidebar.\n",
  "app/pages/play.vue": "<script setup lang=\"ts\">\ndefinePageMeta({ layout: \"docs\", sidebar: \"collapsed\" })\n</script>\n\n<template>\n  <div class=\"play\">Playground</div>\n</template>\n",
}

it.each(["Markdown", "Vue", "redirect", "missing"])("collapses the sidebar to a strip with a %s root", async (rootType) => {
  const siteFiles = Object.fromEntries(Object.entries(files).filter(([file]) => rootType === "Markdown" || file !== "content/index.md"))
  if (rootType === "Vue") siteFiles["app/pages/index.vue"] = "<template><main>Lumen</main></template>\n"
  const { root, readPublic } = await buildDocsNuxtSite({
    prefix: ".tmp-collapsed-",
    files: siteFiles,
    keep: Boolean(process.env.KEEP_FIXTURE),
    staticNitro: false,
    docs: {
      mcp: false,
      ogImage: false,
      linkChecker: false,
      site: { name: "Lumen", url: "https://lumen.example.com" },
      start: { section: "guide", links: [{ label: "Start", to: "/docs/guide/plain" }] },
    },
    config: {
      fonts: { providers: { google: false, googleicons: false, bunny: false, fontshare: false, fontsource: false } } satisfies FontsOptions,
      routeRules: rootType === "redirect" ? { "/": { redirect: "/docs/guide" } } : {},
      nitro: { prerender: { routes: ["/play"] } },
    },
  })
  const page = (path: string) => readPublic(join(path, "index.html")).catch(() => readPublic(`${path}.html`))
  const brandHref = (html: string, className: string) => html.match(new RegExp(`<a[^>]*class="[^"]*\\b${className}\\b[^"]*"[^>]*>`))?.[0]?.match(/\bhref="([^"]+)"/)?.[1]
  const home = rootType === "missing" ? "/docs" : "/"
  const strip = (html: string) => html.includes('aria-label="Show navigation"')
  const hide = (html: string) => html.includes('aria-label="Hide navigation"')
  const pages = (html: string) => /<nav[^>]*aria-label="Docs pages"/.test(html)
  const headerHidden = (html: string) => /<div[^>]*data-docs-sidebar-head/.test(html)

  const wide = await page("docs/guide/wide")
  expect({ strip: strip(wide), pages: pages(wide), headerHidden: headerHidden(wide) }).toEqual({ strip: true, pages: false, headerHidden: true })
  expect(brandHref(wide, "vh-docs-strip-brand")).toBe(home)
  expect(brandHref(wide, "vh-brand")).toBe(home)
  const play = await page("play")
  expect({ strip: strip(play), pages: pages(play), headerHidden: headerHidden(play) }).toEqual({ strip: true, pages: false, headerHidden: true })
  const fill = (html: string) => html.includes('class="vh-docs-fill"')
  expect(play).toMatch(/<div id="docs-content" tabindex="-1" class="vh-docs-fill"[^>]*>(?:\s|<!--[^>]*-->)*<div class="play"/)
  expect(play).toContain('href="#docs-content" class="vh-skip-link"')
  expect(play.match(/\bid="docs-content"/g)).toHaveLength(1)
  const css = await Promise.all((await readdir(join(root, ".output/public/_nuxt"))).filter(file => file.endsWith(".css")).map(file => readFile(join(root, ".output/public/_nuxt", file), "utf8")))
  expect([play, ...css].join("\n")).toMatch(/:root:has\(\.vh-docs-fill\)\{overflow:hidden\}/)
  expect(fill(wide)).toBe(false)
  const guide = await page("docs/guide")
  expect(brandHref(guide, "vh-docs-panel-brand")).toBe(home)
  expect({ strip: strip(guide), hide: hide(guide), pages: pages(guide), fill: fill(guide) }).toEqual({ strip: false, hide: false, pages: true, fill: false })
  const pressOff = (html: string) => /<div[^>]*class="vh-docs-sidebars[^"]*"[^>]*data-motion-press="none"/.test(html)
  expect({ open: pressOff(guide), collapsed: pressOff(wide) }).toEqual({ open: true, collapsed: true })
  expect(guide).toContain('id="docs-content" tabindex="-1" class="relative"')
  const plain = await page("docs/guide/plain")
  expect({ strip: strip(plain), pages: pages(plain), headerHidden: headerHidden(plain) }).toEqual({ strip: false, pages: false, headerHidden: false })
}, 300_000)
