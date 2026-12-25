import { existsSync } from "node:fs"
import { join } from "node:path"

import { build } from "nuxt"
import { expect, it, onTestFinished, vi } from "vitest"

import type { ModuleOptions as SchemaOrgOptions } from "nuxt-schema-org"

import { buildDocsNuxtSite, createDocsNuxtSite } from "./support/nuxt.ts"

const meta = (html: string, property: string) => new RegExp(`<meta (?:property|name)="${property}" content="([^"]*)"`).exec(html)?.[1]

it("reports a broken Markdown link before Nuxt Link Checker exits", async () => {
  const exit = vi.spyOn(process, "exit").mockImplementation(() => { throw new Error("Nuxt Link Checker exited") })
  onTestFinished(() => { exit.mockRestore() })
  const { nuxt } = await createDocsNuxtSite({
    prefix: ".tmp-links-",
    content: {
      "index.md": "---\ntitle: Home\nlayout: home\n---\nWelcome\n",
      "docs/guide/index.md": "---\ntitle: Guide\n---\n\n[Missing](/docs/guide/missing)\n",
    },
    docs: { mcp: false, ogImage: false, seoAudit: false, site: { url: "https://docs.test" } },
    generate: true,
    staticNitro: true,
  })
  await expect(build(nuxt)).rejects.toMatchObject({
    code: "DOCS_LINKS_BROKEN",
    problems: [expect.stringContaining("docs/guide/index.md:5: /docs/guide links to /docs/guide/missing")],
  })
  expect(exit).not.toHaveBeenCalled()
}, 180_000)

it.each([true, false])("gives prerendered pages site meta and Schema.org with image generation enabled: %s", async (images) => {
  const { root, readPublic } = await buildDocsNuxtSite({
    prefix: ".tmp-seo-",
    content: {
      "index.md": "---\ntitle: Lumen\nlayout: home\n---\nRead [the guide](/docs/guide) or [its Markdown](/raw/docs/guide.md).\n",
      "docs/index.md": "---\ntitle: Documentation\nlayout: landing\n---\nWelcome to the docs.\n",
      "docs/license.md": "---\ntitle: License\n---\nLicense text.\n",
      "docs/guide/index.md": "---\ntitle: Guide\nlayout: landing\n---\nHello\n",
      "docs/guide/install.md": "---\ntitle: Install\ndescription: From zero to a running site.\n---\n## Install\n\nInstall\n",
      "docs/guide/own.md": "---\ntitle: Own\nseo.image: /own.png\n---\nOwn\n",
      "docs/guide/bare.md": "---\ntitle: Bare\nseo.image: own.png\n---\nBare\n",
      "docs/guide/none.md": "---\ntitle: None\nseo:\n  image: false\n---\nNone\n",
      "docs/guide/embedded.md": "---\ntitle: Lumenate\n---\nA distinct word\n",
      "docs/guide/named.md": "---\ntitle: LUMEN!\n---\nThe site name\n",
      "docs/guide/no-sidebar.md": "---\ntitle: No sidebar\nsidebar: false\n---\nPlain page\n",
    },
    files: {
      "app/components/DocsHeaderActions.vue": '<template><button type="button" data-custom-docs-action>Package menu</button></template>\n',
      "public/own.png": "",
    },
    docs: { mcp: false, ...images ? {} : { ogImage: false, builtWith: false }, site: { name: "Lumen", url: "https://lumen.example.com", description: "Lumen docs" } },
    config: {
      schemaOrg: { defaults: false } satisfies Partial<SchemaOrgOptions>,
      app: { head: { meta: [
        { property: "og:image", content: "https://lumen.example.com/own.png" },
        { property: "og:image:type", content: "image/png" },
        { property: "og:image:width", content: "1200" },
        { property: "og:image:height", content: "630" },
        { property: "og:image:alt", content: "Global image" },
        { name: "twitter:image", content: "https://lumen.example.com/own.png" },
        { name: "twitter:image:alt", content: "Global image" },
      ] } },
    },
  })
  const page = (path: string) => readPublic(`${path}.html`)

  const install = await page("docs/guide/install")
  expect(meta(install, "og:title")).toBe("Install")
  expect(meta(install, "og:description")).toBe("From zero to a running site.")
  expect(meta(install, "og:site_name")).toBe("Lumen")
  const image = meta(install, "og:image")
  if (images) {
    expect(image).toMatch(/^https:\/\/lumen\.example\.com\/_og\/.+\.png$/)
    expect(meta(install, "og:image:height")).toBe("630")
    expect(existsSync(join(root, ".output/public", new URL(image!).pathname))).toBe(true)
  }
  else {
    expect(image).toBe("https://lumen.example.com/own.png")
    expect(existsSync(join(root, ".output/public/_og"))).toBe(false)
  }
  const stylesheet = /<link[^>]* href="(\/_docs\/comark-(?:base-)?[0-9a-f]{10}\.css)"/.exec(install)?.[1]
  expect(stylesheet).toBeDefined()
  expect(existsSync(join(root, ".output/public", stylesheet!))).toBe(true)
  expect.soft(install).toContain("\"@type\":\"WebSite\"")
  expect(install).toContain("\"@type\":\"WebPage\"")
  expect(install).toContain("\"@type\":[\"Article\",\"TechArticle\"]")
  expect(install).toContain("\"@type\":\"BreadcrumbList\"")

  const home = await page("index")
  expect(home).not.toMatch(/\/_docs\/comark-/)
  expect(home).toContain("Read <a")
  expect(home).not.toMatch(/class="[^"]*vh-docs-rail/)
  expect(home).toMatch(/class="vh-docs-header sticky top-0 z-50"/)
  expect(home).not.toMatch(/<div[^>]*data-docs-sidebar-head/)
  expect(home.match(/data-custom-docs-action/g)).toHaveLength(1)
  expect(install).toMatch(/<div[^>]*data-docs-sidebar-head/)
  expect(install).toContain("vh-docs-aside-footer")
  const creditLink = /Built with <a href="https:\/\/vitehub\.dev\/docs\/docs-site"/g
  const landing = await page("docs")
  const standalone = await page("docs/license")
  const overview = await page("docs/guide")
  for (const html of [landing, standalone, home, overview, install]) {
    expect(html.match(creditLink) ?? []).toHaveLength(images ? 1 : 0)
  }
  expect(install.match(/data-custom-docs-action/g)).toHaveLength(1)
  const noSidebar = await page("docs/guide/no-sidebar")
  expect(noSidebar).not.toMatch(/<div[^>]*data-docs-sidebar-head/)
  expect(noSidebar).toMatch(/class="vh-docs-header sticky top-0 z-50"/)
  expect(noSidebar.match(/data-custom-docs-action/g)).toHaveLength(1)
  expect.soft(await page("docs/guide/embedded")).toContain("<title>Lumenate · Lumen</title>")
  expect(await page("docs/guide/named")).toContain("<title>LUMEN!</title>")

  expect(meta(overview, "og:description")).toBe("Lumen docs")
  const own = await page("docs/guide/own")
  expect(meta(own, "og:image")).toBe("https://lumen.example.com/own.png")
  expect(meta(own, "twitter:image")).toBe("https://lumen.example.com/own.png")
  const bare = await page("docs/guide/bare")
  expect(meta(bare, "og:image")).toBe("https://lumen.example.com/own.png")
  expect(meta(bare, "twitter:image")).toBe("https://lumen.example.com/own.png")
  for (const tag of ["og:image:url", "og:image:secure_url", "og:image:type", "og:image:width", "og:image:height", "og:image:alt", "twitter:image:alt"]) expect.soft(meta(own, tag)).toBeUndefined()
  const none = await page("docs/guide/none")
  for (const tag of ["og:image", "og:image:type", "og:image:width", "og:image:height", "og:image:alt", "twitter:image", "twitter:image:alt"]) expect.soft(meta(none, tag)).toBeUndefined()
}, 180_000)
