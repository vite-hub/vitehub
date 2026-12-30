import { mkdtemp, readFile, rm } from "node:fs/promises"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { build, loadNuxt } from "nuxt"
import { onTestFinished } from "vitest"

import type { NuxtConfig } from "nuxt/schema"
import type { DocsModuleOptions } from "../../src/nuxt.ts"

import { writeFiles, type FixtureFiles } from "./temp.ts"

const testDir = resolve(import.meta.dirname, "..")
export const docsModuleUrl = pathToFileURL(resolve(testDir, "../dist/nuxt.js")).href

let cachedDocsModule: unknown
export async function loadDocsModule(): Promise<never> {
  cachedDocsModule ??= (await import(docsModuleUrl)).default
  return cachedDocsModule as never
}

type ExtraConfig = NuxtConfig & Record<string, unknown>

export interface DocsNuxtSiteOptions {
  prefix: string
  files?: FixtureFiles
  content?: FixtureFiles
  docs?: DocsModuleOptions
  modules?: NuxtConfig["modules"] | ((root: string) => NuxtConfig["modules"])
  config?: ExtraConfig | ((root: string) => ExtraConfig)
  generate?: boolean
  staticNitro?: boolean
  parent?: string
  keep?: boolean
}

export interface DocsNuxtSite {
  root: string
  nuxt: Awaited<ReturnType<typeof loadNuxt>>
  readPublic: (path: string) => Promise<string>
  close: () => Promise<void>
}

export async function createDocsNuxtSite(options: DocsNuxtSiteOptions): Promise<DocsNuxtSite> {
  const files: FixtureFiles = {
    "nuxt.config.ts": "export default defineNuxtConfig({})\n",
    ...options.files,
  }
  for (const [path, text] of Object.entries(options.content ?? {})) {
    files[`content/${path}`] = text
  }
  const root = await mkdtemp(join(options.parent ?? testDir, options.prefix))
  let nuxt: Awaited<ReturnType<typeof loadNuxt>> | undefined
  let closed = false
  const close = async () => {
    if (closed || !nuxt) return
    closed = true
    await nuxt.close()
  }
  onTestFinished(async () => {
    try {
      await close()
    }
    finally {
      if (!options.keep) await rm(root, { recursive: true, force: true })
    }
  })

  await writeFiles(root, files)
  const docs = await loadDocsModule()
  const config = typeof options.config === "function" ? options.config(root) : options.config
  const extraModules = typeof options.modules === "function" ? options.modules(root) : options.modules
  const overrides: ExtraConfig = {
    dev: false,
    devtools: { enabled: false },
    ...config,
    modules: config?.modules ?? [[docs, options.docs ?? {}], ...extraModules ?? []],
    ...(options.generate ? { _generate: true } : {}),
    ...(options.staticNitro ? { nitro: { ...(config?.nitro as Record<string, unknown> | undefined), static: true } } : {}),
  }
  nuxt = await loadNuxt({ cwd: root, overrides, ready: true })
  const readPublic = (path: string) => readFile(join(root, ".output/public", path), "utf8")
  return { root, nuxt, readPublic, close }
}

export async function buildDocsNuxtSite(options: DocsNuxtSiteOptions): Promise<DocsNuxtSite> {
  const site = await createDocsNuxtSite({ generate: true, staticNitro: true, ...options })
  await build(site.nuxt)
  return site
}
