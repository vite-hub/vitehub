import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import type { ViteBuilder } from "vite"
import { expect, it, vi } from "vitest"

import { frameworkHost } from "../src/internal/framework-host.ts"
import { vitehub } from "../src/internal/framework-vike.ts"
import { flattenPlugins } from "../src/internal/vite-config-file.ts"
import { tempDir } from "./support/slice-b/temp-dir.ts"

it("keeps the Nitro build when Vike removes the server after full prerendering", async () => {
  const root = await tempDir(".framework-vike-", import.meta.dirname)
  const host = { ...frameworkHost(), root: () => root, plugins: () => [], buildServer: vi.fn(async () => {}) }
  const plugins = await flattenPlugins([vitehub({}, host)])
  const hook = plugins.find(plugin => plugin.name === "vite-hub/vike")!.buildApp!
  if (typeof hook === "function") throw new Error("Expected a post-build hook")
  const environment = (outDir: string) => ({ config: { build: { outDir } } })
  const builder = { config: { base: "/", publicDir: join(root, "public") }, environments: { client: environment("client"), ssr: environment("server") } } as unknown as ViteBuilder
  const entry = join(root, ".vitehub/framework/vike-entry.js")
  await mkdir(join(root, "client"))
  await mkdir(join(root, "public"))
  await writeFile(join(root, "public/report.html"), "Report")
  await writeFile(join(root, "client/report.html"), "Report")
  await writeFile(join(root, "client/partial.html"), "Partial")
  await mkdir(join(root, "server"))
  await writeFile(join(root, "server/entry.mjs"), "")
  await hook.handler.call({} as never, builder)
  expect(await readFile(join(root, "client/partial/index.html"), "utf8")).toBe("Partial")
  expect(await readFile(entry, "utf8")).toContain("vike/__internal/fetch")

  await writeFile(join(root, "client/index.html"), "Home")
  await writeFile(join(root, "client/about.html"), "About")
  await rm(join(root, "server"), { recursive: true })
  await hook.handler.call({} as never, builder)
  expect(host.buildServer).toHaveBeenLastCalledWith(expect.objectContaining({ entry, publicDir: join(root, "client") }))
  expect(await readFile(join(root, "client/about/index.html"), "utf8")).toBe("About")
  expect(await readdir(join(root, "client"))).not.toContain("report")
  const service = await import(pathToFileURL(entry).href)
  expect(service.default.fetch().status).toBe(404)
})
