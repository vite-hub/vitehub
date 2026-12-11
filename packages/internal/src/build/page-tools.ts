import { viteHubBasePath, viteHubPageSessionPath, viteHubPageToolsAssets, viteHubPageToolsInlineScript, viteHubPageToolsMarker } from "../runtime/page-tools-shared.ts"
import { ownAccessRouteMeta } from "../nitro-kit.ts"
import { VITEHUB_APP_BASE_URL } from "./vite.ts"

import type { NitroServerKit } from "../nitro-kit.ts"

export interface ViteHubPageToolRoutesOptions {
  /** A module whose default export is `viteHubPageSessionHandler` from `@vite-hub/internal/runtime/page-tools`. */
  handler: string
  /** The directory with the built `loader.js`. */
  loader: string
  /** The prefix of the routes in the Nitro configuration, from `viteHubPageToolsBase(config).mount`. Default: none. */
  mount?: string
}

/**
 * Adds the session route `GET <mount>/_vitehub/page/tools` and the loader script at
 * `<mount>/_vitehub/page/assets/loader.js` to a Nitro configuration. Each owner package of a page tool calls it from its
 * Vite plugin, so the routes exist without the Console. The first owner wins: a later call keeps the route and the asset
 * that are already there, because the page tools registry is shared by every copy of this package.
 */
export function addViteHubPageToolRoutes(kit: NitroServerKit, options: ViteHubPageToolRoutesOptions): void {
  const mount = options.mount ?? ""
  const route = `${mount}${viteHubPageSessionPath}`
  const assetsBase = `${mount}${viteHubPageToolsAssets}`
  const handlers = Array.isArray(kit.config.handlers) ? kit.config.handlers : []
  if (!handlers.some(handler => Object(handler) === handler && Reflect.get(Object(handler), "route") === route)) {
    kit.addHandler({ handler: options.handler, meta: { ...ownAccessRouteMeta }, route })
  }
  const assets = Array.isArray(kit.config.publicAssets) ? [...kit.config.publicAssets] : []
  if (!assets.some(asset => Object(asset) === asset && Reflect.get(Object(asset), "baseURL") === assetsBase)) {
    assets.push({ baseURL: assetsBase, dir: options.loader, maxAge: 300 })
  }
  kit.config.publicAssets = assets
}

/** Where the page tools of an app are. */
export interface ViteHubPageToolsBase {
  /** The path of the app base in the browser, such as `/portal`. `""` at the root. */
  base: string
  /**
   * The prefix of the ViteHub routes in the Nitro configuration. Nitro serves its routes below its own `baseURL`, such
   * as Nuxt `app.baseURL`, so this is the part of `base` that Nitro does not add.
   */
  mount: string
}

function readStringField(value: unknown, key: string): string | undefined {
  const field: unknown = value !== null && typeof value === "object" ? Reflect.get(value, key) : undefined
  return typeof field === "string" ? field : undefined
}

/**
 * The app base of a Vite configuration. ViteHub's application-base config field or `__VITEHUB_APP_BASE_URL__` constant
 * takes precedence over the Vite `base`; the Nuxt module sets both from `app.baseURL`. Only a root-relative Vite `base`
 * supplies an application path; absolute and protocol-relative URLs are asset CDN bases. The Nitro base is
 * `nitro.baseURL`, else `NITRO_APP_BASE_URL`, else the root-relative Vite `base`, as the Nitro Vite plugin sets it.
 */
export function viteHubPageToolsBase(config: unknown, env: Record<string, string | undefined> = process.env): ViteHubPageToolsBase {
  const define: unknown = config !== null && typeof config === "object" ? Reflect.get(config, "define") : undefined
  const defined = readStringField(define, "__VITEHUB_APP_BASE_URL__")
  const viteBase = readStringField(config, "base")
  let appBase = viteBase?.startsWith("/") && !viteBase.startsWith("//") ? viteBase : undefined
  if (defined) {
    try {
      const value: unknown = JSON.parse(defined)
      if (typeof value === "string") appBase = value
    }
    catch {
      // Non-JSON define expressions fall back to the Vite base path.
    }
  }
  const base = viteHubBasePath(readStringField(config, VITEHUB_APP_BASE_URL) ?? appBase)
  return { base, mount: mountBelow(base, viteHubNitroBase(config, env)) }
}

function mountBelow(base: string, nitroBase: string): string {
  return nitroBase && (base === nitroBase || base.startsWith(`${nitroBase}/`)) ? base.slice(nitroBase.length) : base
}

/** The served path prefix for page tools, including the resolved Nitro base. */
export function viteHubPageToolsServedBase(base: string, nitroBaseURL: string): string {
  const nitroBase = viteHubBasePath(nitroBaseURL)
  return `${nitroBase}${mountBelow(base, nitroBase)}`
}

interface NitroRouteBaseTarget {
  options: {
    baseURL: string
    handlers: Array<{ route?: string }>
    publicAssets: Array<{ baseURL?: string }>
  }
}

const routeBaseModuleKey = Symbol.for("vitehub.route-base-module")

/**
 * Adds a Nitro module that moves the `/_vitehub` routes and assets of the Nitro configuration to the final Nitro
 * `baseURL`. A Vite `config` hook reads `viteHubPageToolsBase(config).mount` before Nitro resolves a `baseURL` from the
 * Nitro plugin options or `nitro.config.ts`, so the mount can be wrong. The module runs after Nitro resolves its options
 * and keeps the routes at the app base. Each owner of a ViteHub route calls it; the first call adds the module.
 */
export function addViteHubRouteBaseModule(kit: NitroServerKit, config: unknown): void {
  const modules = Array.isArray(kit.config.modules) ? [...kit.config.modules] : []
  if (modules.some(module => typeof module === "function" && Reflect.has(module, routeBaseModuleKey))) return
  const { base, mount } = viteHubPageToolsBase(config)
  const from = `${mount}/_vitehub`
  const module = Object.assign((nitro: NitroRouteBaseTarget) => {
    const target = mountBelow(base, viteHubBasePath(nitro.options.baseURL))
    if (target === mount) return
    const move = (path: string): string => path === from || path.startsWith(`${from}/`) ? `${target}${path.slice(mount.length)}` : path
    for (const handler of nitro.options.handlers) {
      if (handler.route) handler.route = move(handler.route)
    }
    for (const asset of nitro.options.publicAssets) {
      if (asset.baseURL) asset.baseURL = move(asset.baseURL)
    }
  }, { [routeBaseModuleKey]: true })
  kit.config.modules = [...modules, module]
}

/**
 * The base path that Nitro serves its routes below: `nitro.baseURL`, else `NITRO_APP_BASE_URL`, else the root-relative
 * Vite `base`, as the Nitro Vite plugin sets it. A route at `viteHubPageToolsBase(config).mount` answers at this base
 * plus the mount.
 */
export function viteHubNitroBase(config: unknown, env: Record<string, string | undefined> = process.env): string {
  const viteBase = readStringField(config, "base")
  const pathBase = viteBase?.startsWith("/") && !viteBase.startsWith("//") ? viteBase : undefined
  const nitro: unknown = config !== null && typeof config === "object" ? Reflect.get(config, "nitro") : undefined
  return viteHubBasePath(readStringField(nitro, "baseURL") ?? (env.NITRO_APP_BASE_URL || pathBase))
}

/**
 * Adds the page tools bootstrap to the `index.html` of a single page app, for an owner's Vite `transformIndexHtml` hook.
 * The added module script loads `<base>/_vitehub/page/assets/loader.js` in the browser when the page has the hint, by
 * the rule of `viteHubPageToolsWanted()`. It works where no server changes the HTML: in the Vite dev server, and for a
 * built `index.html` that a host serves as a static file. It returns `undefined` when the page already has
 * the loader, so several owner packages add one script. `base` is the Vite `base`, such as `/portal/`.
 */
export function viteHubPageToolsIndexHtml(html: string, base: string | undefined): string | undefined {
  if (html.includes(viteHubPageToolsMarker)) return undefined
  const script = viteHubPageToolsInlineScript(base)
  const index = html.search(/<\/body\s*>/i)
  return index === -1 ? `${html}${script}` : `${html.slice(0, index)}${script}${html.slice(index)}`
}
