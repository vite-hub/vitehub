/*
 * Finds packages that the app installs, not the packages next to ViteHub. Nuxt apps get `@vitejs/plugin-vue` through
 * `@nuxt/vite-builder`, so the lookup follows that path when the app has no direct copy.
 */
import { readFile, realpath, stat } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { isRecord } from "./object.ts"

/** The `package.json` of `name` in the nearest `node_modules` from `from` up to the file system root. */
export async function findPackage(from: string, name: string): Promise<string | undefined> {
  let directory = await realpath(from).catch(() => from)
  while (true) {
    const manifest = join(directory, "node_modules", name, "package.json")
    if (await stat(manifest).then(entry => entry.isFile(), () => false)) return await realpath(manifest)
    const parent = dirname(directory)
    if (parent === directory) return
    directory = parent
  }
}

/** Imports the ESM root export of the package whose `package.json` is `packageJson`. */
export async function importPackage(packageJson: string): Promise<Record<string, unknown>> {
  const manifest: unknown = JSON.parse(await readFile(packageJson, "utf8"))
  const root = isRecord(manifest) && isRecord(manifest.exports) ? manifest.exports["."] : undefined
  const conditions = isRecord(root) && isRecord(root.import) ? root.import : root
  const entry = typeof conditions === "string" ? conditions : isRecord(conditions) && typeof conditions.default === "string" ? conditions.default : undefined
  if (!entry) return {}
  const module: unknown = await import(pathToFileURL(resolve(dirname(packageJson), entry)).href)
  return isRecord(module) ? module : {}
}

/** The app's `@vitejs/plugin-vue`, or the copy that Nuxt's Vite builder installs. */
export async function findPluginVuePackage(projectRoot: string): Promise<string | undefined> {
  const direct = await findPackage(projectRoot, "@vitejs/plugin-vue")
  if (direct) return direct
  const nuxt = await findPackage(projectRoot, "nuxt")
  const viteBuilder = nuxt && await findPackage(dirname(nuxt), "@nuxt/vite-builder")
  return viteBuilder && await findPackage(dirname(viteBuilder), "@vitejs/plugin-vue")
}
