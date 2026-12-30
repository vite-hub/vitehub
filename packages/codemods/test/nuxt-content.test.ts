import { describe, expect, it } from "vitest"

import { detectCodemods, runCodemod } from "../src/index.ts"
import { expectFixtureSnapshot } from "./support/codemod.ts"
import { createApp, readText } from "./support/temp.ts"

describe("nuxt-content", () => {
  it("moves the collections of content.config.ts to Content Sources", async () => {
    await expectFixtureSnapshot("nuxt-content")
  })

  it("leaves a Docus site to the docus codemod", async () => {
    const cwd = await createApp({
      "nuxt.config.ts": "export default defineNuxtConfig({ extends: ['docus'], modules: ['@nuxt/content'] })\n",
      "content.config.ts": "export default defineContentConfig({ collections: {} })\n",
      "content/index.md": "---\ntitle: Home\n---\n",
    })
    expect((await detectCodemods(cwd)).map(entry => entry.codemod.name)).toEqual(["docus"])
  })

  it("stops without edits when a collection source is computed", async () => {
    const cwd = await createApp({
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@nuxt/content'] })\n",
      "content.config.ts": "import { defineCollection, defineContentConfig } from '@nuxt/content'\nexport default defineContentConfig({ collections: { docs: defineCollection({ type: 'page', source: sources() }) } })\n",
    })
    await expect(runCodemod("nuxt-content", { cwd, dryRun: true })).rejects.toThrow("No collection of content.config.ts could be moved")
  })

  it.each([
    ["{ include: 'blog/**/*.md', prefix: '/posts', exclude: ['**/drafts/**'] }", "", /exclude cannot be safely rebased/],
    ["{ include: 'blog/post-*.md', prefix: '/posts' }", "", /prefix .* cannot be preserved/],
    ["'blog/*.md'", ", schema: article", /schema references article/],
    ["'blog/*.md'", ", schema: z.object({ title: z.string().editor({}) })", /\.editor\(\) schema helper/],
  ])("leaves all collections intact when one cannot migrate: %s%s", async (source, schema, message) => {
    const config = "export default defineNuxtConfig({ modules: ['@nuxt/content'] })\n"
    const content = `import { defineCollection, defineContentConfig, z } from '@nuxt/content'\nconst article = z.object({ title: z.string() })\nexport default defineContentConfig({ collections: { home: defineCollection({ type: 'page', source: 'about.md' }), blog: defineCollection({ type: 'page', source: ${source}${schema} }) } })\n`
    const cwd = await createApp({ "nuxt.config.ts": config, "content.config.ts": content, "content/blog/drafts/private.md": "# Private\n" })
    await expect(runCodemod("nuxt-content", { cwd })).rejects.toThrow(message)
    expect(await readText(cwd, "content.config.ts")).toBe(content)
    expect(await readText(cwd, "nuxt.config.ts")).toBe(config)
    await expect(readText(cwd, "server/content.ts")).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("preserves a literal filename with a prefix and a Zod alias", async () => {
    const cwd = await createApp({
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@nuxt/content'] })\n",
      "content.config.ts": "import { defineCollection, defineContentConfig, z as schema } from '@nuxt/content'\nexport default defineContentConfig({ collections: { home: defineCollection({ type: 'page', source: { include: 'about.md', prefix: '/company' }, schema: schema.object({ title: schema.string() }) }) } })\n",
      "content/about.md": "# About\n",
    })
    await runCodemod("nuxt-content", { cwd })
    const output = await readText(cwd, "server/content.ts")
    expect(output).toContain("import { z as schema } from 'zod'")
    expect(output).toContain("glob({ cwd: 'content', include: 'about.md', prefix: 'company', ignore:")
  })

  it("does not uninstall a Content module referenced by an import", async () => {
    const config = "import contentModule from '@nuxt/content'\nexport default defineNuxtConfig({ modules: [contentModule] })\n"
    const cwd = await createApp({
      "nuxt.config.ts": config,
      "content.config.ts": "import { defineCollection, defineContentConfig } from '@nuxt/content'\nexport default defineContentConfig({ collections: { home: defineCollection({ type: 'page', source: 'about.md' }) } })\n",
    })
    await expect(runCodemod("nuxt-content", { cwd })).rejects.toThrow("remaining @nuxt/content reference")
    expect(await readText(cwd, "nuxt.config.ts")).toBe(config)
  })

  it("keeps Nuxt Content's editor backup exclusions after moving the source base", async () => {
    const cwd = await createApp({
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@nuxt/content'] })\n",
      "content.config.ts": "import { defineCollection, defineContentConfig } from '@nuxt/content'\nexport default defineContentConfig({ collections: { posts: defineCollection({ type: 'page', source: { include: 'blog/**/*.md', prefix: '/posts' } }) } })\n",
      "content/blog/intro.md": "# Intro\n",
      "content/blog/~intro.md": "# Unpublished backup\n",
    })
    await runCodemod("nuxt-content", { cwd })
    const output = await readText(cwd, "server/content.ts")
    expect(output).toContain("'**/~*'")
  })
})
