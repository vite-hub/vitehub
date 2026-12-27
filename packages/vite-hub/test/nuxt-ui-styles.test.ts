import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { resolve } from "node:path"
import { describe, expect, it, onTestFinished } from "vitest"

import { addViteHubUIStyles } from "../src/internal/nuxt-ui-styles.ts"
import viteHubNuxtModule from "../src/nuxt.ts"

async function appWithKit() {
  const rootDir = await mkdtemp(resolve(tmpdir(), "vitehub-nuxt-ui-styles-dedupe-"))
  onTestFinished(() => rm(rootDir, { force: true, recursive: true }))
  const kit = resolve(rootDir, "node_modules/@vite-hub/kit")
  await mkdir(resolve(kit, "dist/styles"), { recursive: true })
  const files = ["tokens.css", "default.css", "default.scoped.css"]
  await writeFile(
    resolve(kit, "package.json"),
    JSON.stringify({
      name: "@vite-hub/kit",
      exports: Object.fromEntries(files.map(name => [`./styles/${name}`, `./dist/styles/${name}`])),
    }),
  )
  for (const name of files) await writeFile(resolve(kit, "dist/styles", name), "")
  return { kit, rootDir }
}

describe("Nuxt ViteHub UI styles deduplication", () => {
  const resolvedUiStyles = createRequire(import.meta.url).resolve("@vite-hub/ui/styles.css")

  it("skips injecting core.css when @vite-hub/ui/nuxt is installed", async () => {
    const { kit, rootDir } = await appWithKit()
    const buildDir = resolve(rootDir, ".nuxt")
    const nuxt = {
      options: {
        _installedModules: [{ meta: { name: "@vite-hub/ui" } }],
        buildDir,
        css: [resolvedUiStyles],
        rootDir,
      },
    }

    addViteHubUIStyles(nuxt, true)

    const generated = resolve(buildDir, "vitehub/ui.css")
    expect(nuxt.options.css).toEqual([generated, resolvedUiStyles])
    const contents = await readFile(generated, "utf8")
    expect(contents.split("\n")).toEqual([
      "@layer theme, base, kit, comark, components, utilities;",
      `@import ${JSON.stringify(resolve(kit, "dist/styles/tokens.css"))} layer(theme);`,
      `@import ${JSON.stringify(resolve(kit, "dist/styles/default.css"))} layer(kit);`,
      "",
    ])
    expect(contents).not.toContain("core.css")
  })

  it.each([
    ["@vite-hub/ui/styles.css"],
    ["@vite-hub/ui/styles/core.css"],
    ["vite-hub/ui/styles.css"],
    [resolvedUiStyles],
    ["/custom/workspace/packages/ui/dist/styles.css"],
  ])("skips injecting core.css when nuxt.options.css already contains %s", async (existingEntry) => {
    const { rootDir } = await appWithKit()
    const buildDir = resolve(rootDir, ".nuxt")
    const nuxt = {
      options: {
        _installedModules: [],
        buildDir,
        css: [existingEntry],
        rootDir,
      },
    }

    addViteHubUIStyles(nuxt, true)

    const contents = await readFile(resolve(buildDir, "vitehub/ui.css"), "utf8")
    expect(contents).not.toContain("core.css")
  })

  it("enables rolldown lazyBarrel in vite-hub/nuxt without overriding an explicit false", async () => {
    const { rootDir } = await appWithKit()
    const hooks: Array<() => void> = []
    const createMockNuxt = (vite: Record<string, unknown> = {}) => ({
      _version: "5.0.0",
      hook(name: string, callback: () => void) {
        if (name === "modules:done") hooks.push(callback)
      },
      options: {
        _installedModules: [{ meta: { name: "@vite-hub/ui" } }],
        _nitroMajor: 3,
        build: { transpile: [] },
        buildDir: resolve(rootDir, ".nuxt"),
        css: [resolvedUiStyles],
        dev: false,
        nitro: {},
        plugins: [],
        rootDir,
        vite,
      },
    })

    const defaultNuxt = createMockNuxt()
    await viteHubNuxtModule({ console: false, env: false, host: "node" }, defaultNuxt)
    for (const run of hooks.splice(0)) run()
    expect(
      (defaultNuxt.options.vite as { build?: { rolldownOptions?: { experimental?: { lazyBarrel?: boolean } } } })
        .build?.rolldownOptions?.experimental?.lazyBarrel,
    ).toBe(true)
    const vitePlugins = ((defaultNuxt.options.vite as { plugins?: unknown[] }).plugins ?? []).flat(Infinity)
    expect(
      vitePlugins.filter(
        plugin => plugin && typeof plugin === "object" && "name" in plugin && plugin.name === "vite-hub:ui:katex-woff2",
      ),
    ).toHaveLength(1)

    const optedOutNuxt = createMockNuxt({
      build: { rolldownOptions: { experimental: { lazyBarrel: false } } },
    })
    await viteHubNuxtModule({ console: false, env: false, host: "node" }, optedOutNuxt)
    for (const run of hooks.splice(0)) run()
    expect(
      (optedOutNuxt.options.vite as { build?: { rolldownOptions?: { experimental?: { lazyBarrel?: boolean } } } })
        .build?.rolldownOptions?.experimental?.lazyBarrel,
    ).toBe(false)
  })
})
