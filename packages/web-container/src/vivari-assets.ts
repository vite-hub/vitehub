/**
 * The files that a page needs to boot `vivari()` from `@vite-hub/web-container/vivari`, with their response headers.
 *
 * `prepareVivariAssets()` reads `@vivari/core` from node_modules and returns files under `base`:
 * - `<base>vivari.js`, the entry that the runtime imports. It names the versioned folder, so it is not cached.
 * - `<base><version>/`, Vivari's own files, moved there from `/assets/` and patched (see vivari-patch.ts), and the
 *   service worker wrapper `sw.js` (see vivari-sw.ts). The folder name holds the Vivari version and a hash of the
 *   files, so these files can be cached forever.
 *
 * A host serves each file at its `path` with its `headers`. `vivariVitePlugin()` does that in Vite dev and preview and
 * writes the files into the build. Nothing in node_modules changes.
 */
import { createHash } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import type { IncomingMessage, ServerResponse } from "node:http"
import type { Plugin } from "vite"

import { webContainerErrorDiagnostics } from "./error-diagnostics.ts"
import { applyVivariPatches, cookiePatches, processTagPatches, serviceWorkerChecks } from "./vivari-patch.ts"
import type { VivariPatch } from "./vivari-patch.ts"
import { vivariCacheName, vivariServiceWorkerSource } from "./vivari-sw.ts"

/** The default URL folder of the Vivari files. Pass the same `base` to `vivari()` if you change it. */
export const defaultVivariBase = "/__vitehub/vivari/"

export interface VivariAssetOptions {
  /**
   * The URL folder of the files, on the origin of the page that boots Vivari.
   * @default "/__vitehub/vivari/"
   */
  base?: string
  /**
   * Path prefixes that your server answers, such as `/_gateway/`. A preview page that requests one of them gets your
   * server's response, not that of the server in the container.
   */
  networkPaths?: readonly string[]
}

export interface VivariAsset {
  /** The URL path, such as `/__vitehub/vivari/vivari.js`. */
  path: string
  contents: Uint8Array
  /** Response headers for the file. */
  headers: Record<string, string>
}

export interface VivariAssets {
  /** The `@vivari/core` version. */
  version: string
  files: VivariAsset[]
}

const scriptHeaders = {
  "content-type": "text/javascript; charset=utf-8",
  "cross-origin-embedder-policy": "require-corp",
  "cross-origin-resource-policy": "same-origin",
}
const immutable = "public, max-age=31536000, immutable"

function normalizeVivariBase(base?: string): string {
  return `/${(base ?? defaultVivariBase).replace(/^\/+|\/+$/g, "")}/`.replace(/^\/\/$/, "/")
}

/** Reads `@vivari/core`, patches it, and returns the files to serve with their headers. */
export async function prepareVivariAssets(options: VivariAssetOptions = {}): Promise<VivariAssets> {
  const base = normalizeVivariBase(options.base)
  const networkPaths = options.networkPaths ?? []
  const packageJson = createRequire(import.meta.url).resolve("@vivari/core/package.json")
  const manifest: unknown = JSON.parse(await readFile(packageJson, "utf8"))
  const version = typeof manifest === "object" && manifest !== null ? Reflect.get(manifest, "version") : undefined
  if (typeof version !== "string") throw webContainerErrorDiagnostics.WEB_CONTAINER_VIVARI_PATCH_FAILED({ file: "package.json", found: 0, text: "a version", version: "(unknown)" })
  const dist = join(dirname(packageJson), "dist")
  const patches = new Map<string, readonly VivariPatch[]>([["kernel-worker", cookiePatches], ["process-worker", processTagPatches], ["sw", serviceWorkerChecks]])

  const sources = new Map<string, string>()
  sources.set("index.js", applyVivariPatches(await readFile(join(dist, "index.js"), "utf8"), [["\"/assets/", "\"./assets/"]], { file: "index.js", version }))
  for (const name of (await readdir(join(dist, "assets"))).filter(name => name.endsWith(".js")).sort()) {
    const file = `assets/${name}`
    const role = name === "sw.js" ? "sw" : name.replace(/-[\w-]{8}\.js$/, "")
    const source = (await readFile(join(dist, file), "utf8")).replaceAll("\"/assets/", "\"./")
    const patch = patches.get(role)
    patches.delete(role)
    sources.set(file, patch ? applyVivariPatches(source, patch, { file, version }) : source)
  }
  const [missing] = patches.keys()
  if (missing) throw webContainerErrorDiagnostics.WEB_CONTAINER_VIVARI_PATCH_FAILED({ file: `assets/${missing}-*.js`, found: 0, text: "a file to patch", version })

  const hash = createHash("sha256").update(vivariServiceWorkerSource({ assets: "", base, networkPaths, vivari: "" }))
  for (const [file, source] of sources) hash.update(`\0${file}\0${source}`)
  const folder = `${version}-${hash.digest("hex").slice(0, 8)}`
  const assets = `${base}${folder}/`
  sources.set("sw.js", vivariServiceWorkerSource({ assets, base, networkPaths, vivari: `${assets}assets/sw.js` }))

  const encoder = new TextEncoder()
  const files: VivariAsset[] = [...sources].map(([file, source]) => ({
    path: `${assets}${file}`,
    contents: encoder.encode(source),
    headers: { ...scriptHeaders, "cache-control": immutable, ...file === "sw.js" && { "service-worker-allowed": "/" } },
  }))
  const entry = [
    `export { Vivari } from "./${folder}/index.js"`,
    `export const serviceWorkerUrl = ${JSON.stringify(`${assets}sw.js`)}`,
    `export const previewScriptUrl = new URL(${JSON.stringify(`${assets}preview.js`)}, import.meta.url).href`,
    `export const cacheName = ${JSON.stringify(vivariCacheName)}`,
    "",
  ].join("\n")
  files.unshift({ path: `${base}vivari.js`, contents: encoder.encode(entry), headers: { ...scriptHeaders, "cache-control": "no-cache" } })
  return { version, files }
}

/** Serves the files of `prepareVivariAssets()` in Vite dev and preview, and writes them into the client build. */
export function vivariVitePlugin(options: VivariAssetOptions = {}): Plugin {
  const base = normalizeVivariBase(options.base)
  let prepared: Promise<Map<string, VivariAsset>> | undefined
  const load = () => prepared ??= prepareVivariAssets(options).then(({ files }) => new Map(files.map(file => [file.path, file])))
  const serve = (req: IncomingMessage, res: ServerResponse, next: (error?: unknown) => void) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname
    if (!path.startsWith(base)) return next()
    load().then((files) => {
      const file = files.get(path)
      if (!file) return next()
      res.writeHead(200, file.headers)
      res.end(file.contents)
    }, next)
  }
  return {
    name: "vite-hub:web-container-vivari",
    configureServer(server) {
      server.middlewares.use(serve)
    },
    configurePreviewServer(server) {
      server.middlewares.use(serve)
    },
    async generateBundle() {
      if (this.environment.name !== "client") return
      for (const file of (await load()).values()) this.emitFile({ type: "asset", fileName: file.path.slice(1), source: file.contents })
    },
  }
}
