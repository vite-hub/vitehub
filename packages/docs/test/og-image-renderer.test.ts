import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, readdir, symlink } from "node:fs/promises"
import { join, resolve } from "node:path"
import { promisify } from "node:util"

import { expect, it } from "vitest"

import { docsModuleUrl } from "./support/nuxt.ts"
import { tempDir } from "./support/temp.ts"

it("renders share images in an app that does not install @takumi-rs/core", async () => {
  const packageModules = join(import.meta.dirname, "../node_modules")
  const root = await tempDir(".tmp-og-image-renderer-", {
    "content/index.md": "---\ntitle: Lumen\n---\nHello\n",
    "nuxt.config.ts": "export default defineNuxtConfig({})\n",
    "build.mjs": [
      "import { createRequire } from \"node:module\"",
      `import { build, loadNuxt } from ${JSON.stringify(import.meta.resolve("nuxt"))}`,
      "try { createRequire(`${process.cwd()}/`).resolve(\"@takumi-rs/core\") } catch { globalThis.unresolved = true }",
      "if (!globalThis.unresolved) throw new Error(\"The app must not resolve @takumi-rs/core.\")",
      `const { default: docs } = await import(${JSON.stringify(docsModuleUrl)})`,
      "const nuxt = await loadNuxt({ cwd: process.cwd(), ready: true, overrides: {",
      "  dev: false, devtools: { enabled: false },",
      "  modules: [[docs, { mcp: false, linkChecker: false, site: { name: \"Lumen\", url: \"https://lumen.example.com\" } }]],",
      "} })",
      "try { await build(nuxt) } finally { await nuxt.close() }",
      "",
    ].join("\n"),
  }, { parent: resolve(import.meta.dirname, "../../..") })
  await mkdir(join(root, "node_modules"))
  for (const name of await readdir(packageModules)) {
    if (name.startsWith(".") || name === "@takumi-rs") continue
    await symlink(join(packageModules, name), join(root, "node_modules", name), "junction")
  }
  const env = { ...process.env }
  delete env.NODE_PATH
  await promisify(execFile)(process.execPath, [join(root, "build.mjs")], { cwd: root, env, maxBuffer: 64 * 1024 * 1024 })

  const imagesDir = join(root, ".output/public/_og/s")
  const images = existsSync(imagesDir) ? await readdir(imagesDir) : []
  expect(images.some(file => file.endsWith(".png"))).toBe(true)
}, 240_000)
