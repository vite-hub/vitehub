import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

export interface DocsCloudflareNitroOptions {
  baseURL?: string
  cloudflare?: { wrangler?: { assets?: Record<string, unknown> } }
  handlers?: Array<{ handler: string }>
  preset?: string
  publicAssets?: Array<{ baseURL?: string, fallthrough?: boolean }>
  rootDir?: string
}

/**
 * The Wrangler `assets.run_worker_first` rules of a docs site on Cloudflare Workers. Cloudflare answers a prerendered
 * page from its static file before the Worker runs, so `Accept: text/markdown` and an AI fetcher got the HTML. The
 * rules send every request to the Worker first, except the build files with hashed names, such as `/_nuxt/*`.
 *
 * Returns nothing when the app sets the rules itself, in the Nitro config or in its Wrangler file, and when ViteHub's
 * static files middleware is not installed: without it the Worker would render each prerendered page again.
 */
export function docsCloudflareWorkerFirst(nitro: DocsCloudflareNitroOptions): string[] | undefined {
  const preset = nitro.preset?.replaceAll("_", "-")
  if (preset !== "cloudflare-module" && preset !== "cloudflare-durable") return
  if (!nitro.handlers?.some(entry => entry.handler.endsWith(".vitehub/nitro/cloudflare-assets.mjs"))) return
  if (nitro.cloudflare?.wrangler?.assets?.run_worker_first !== undefined) return
  for (const name of ["wrangler.json", "wrangler.jsonc", "wrangler.toml"]) {
    const file = join(nitro.rootDir ?? process.cwd(), name)
    if (existsSync(file) && readFileSync(file, "utf8").includes("run_worker_first")) return
  }
  const base = nitro.baseURL?.endsWith("/") ? nitro.baseURL : `${nitro.baseURL ?? ""}/`
  const prefixes = (nitro.publicAssets ?? [])
    .filter(asset => !asset.fallthrough && asset.baseURL && asset.baseURL !== "/")
    .map(asset => `${base}${asset.baseURL!.replace(/^\/+|\/+$/g, "")}/`)
    .sort((a, b) => a.length - b.length)
  const buildFiles = prefixes.filter((prefix, index) => !prefixes.slice(0, index).some(shorter => prefix.startsWith(shorter)))
  return [`${base}*`, ...buildFiles.map(prefix => `!${prefix}*`)]
}

/** Writes the rules of {@link docsCloudflareWorkerFirst} into the Wrangler config that Nitro generates. */
export function setDocsCloudflareWorkerFirst(nitro: DocsCloudflareNitroOptions): void {
  const rules = docsCloudflareWorkerFirst(nitro)
  if (!rules) return
  const wrangler = (nitro.cloudflare ??= {}).wrangler ??= {}
  wrangler.assets = { ...wrangler.assets, run_worker_first: rules }
}
