import { installStandaloneOperationRpc, publishStandaloneOperationServer } from "@vite-hub/internal/operations-vite"
import { durabilityModuleFile } from "@vite-hub/internal/durability"
import { ownModule } from "@vite-hub/internal/build/paths"
import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"

import { writeFileIfChanged } from "@vite-hub/internal/definition-catalog"
import { composeNitroCloudflareProviderOutput, contributeCloudflareProviderOutput, contributeProviderRuntime, createProviderDeploymentOutputGenerationState, useProviderOutputCatalog } from "@vite-hub/internal/build/deployment-output"
import { viteHubNitroBase } from "@vite-hub/internal/build/page-tools"
import { contributeServerEnv, createNoExternalAddition, getDeploymentHost, getResolvedFeatureOptions, hasNitroConfigContext, installsPackage, isServerEnvironment, resolveNitroVercelFunctionName, resolveViteHubProjectRoot, VITEHUB_APP_BASE_URL, VITEHUB_PREPARE, VITEHUB_SERVER_DIRS, viteHubNitroCodeDir } from "@vite-hub/internal/build/vite"
import { createNitroServerKit, mergeNitroExternal, ownAccessRouteMeta } from "@vite-hub/internal/nitro-kit"
import { viteHubBasePath } from "@vite-hub/internal/runtime/page-tools-shared"
import { getHostingProvider, resolveHost } from "@vite-hub/internal/hosting"
import { cloneRecord as cloneNitroConfig } from "@vite-hub/internal/object"
import { normalizeRoute } from "nitro/h3"
import { init as initCommonJS, parse as parseCommonJS } from "cjs-module-lexer"
import { relative, resolve } from "pathe"

import { vercelFunctionRequestBodyBytes } from "./internal/host-limits.ts"
import { blobPackageName, cloudflareImagesBinding, createCloudflareR2Bindings, getBlobVercelRuntimePackages, renderBlobRuntimeModule } from "./internal/nitro-runtime.ts"
import { prerenderBlobOptions } from "./config.ts"
import { blobSignedRoute } from "./internal/signed-route.ts"
import { blobDeploymentEnv, blobDeploymentWriteTargets } from "./deployment-env.ts"
import { blobServerEnv } from "./server-env.ts"
import { inspectBlobResources } from "./inspect.ts"
import { createBlobCloudflareProvisionStep, createBlobVercelProvisionStep } from "./provision.ts"
import {
  BLOB_VIRTUAL_CONFIG_ID,
  BLOB_VITE_PLUGIN_NAME,
  resolveBlobViteConfig,
} from "./vite-config.ts"

import type { BlobViteRuntimeConfig } from "./vite-config.ts"
import type { BlobOptions, BlobServeConfig, ResolvedBlobModuleOptions, ResolvedBlobStoreConfig } from "./types.ts"
import type { DeploymentEnvContribution, DeploymentWriteTargetsContribution } from "@vite-hub/internal/build/deployment-plan-output"
import type { DurabilityPluginMetadata } from "@vite-hub/internal/durability"
import type { ViteHubCliContributor } from "@vite-hub/internal/cli"
import type { ViteHubDefinitionSummary, ViteHubInspectionContributor } from "@vite-hub/internal/inspect"
import type { OperationContributionEntry } from "@vite-hub/internal/operations"
import { blobErrorDiagnostics } from "./error-diagnostics.ts"
import { findMissingStorePeers } from "./internal/files-sdk-peers.ts"
import type { Plugin, ResolvedConfig, UserConfig } from "vite"

const operationsModule = ownModule(import.meta.url, "operations")
const runtimeStateModule = ownModule(import.meta.url, "runtime/state")
const signedRouteModule = ownModule(import.meta.url, "runtime/signed")
/** The module whose `checkBlobStoreHealth(name)` the generated health route calls. */
export const blobHealthModule: string = ownModule(import.meta.url, "runtime/storage")
const signedNitroRoute = `${blobSignedRoute}/**`

const RESOLVED_BLOB_VIRTUAL_CONFIG_ID = `\0${BLOB_VIRTUAL_CONFIG_ID}`
function generatedBlobFiles(config: UserConfig | ResolvedConfig) {
  const dir = viteHubNitroCodeDir(config)
  return {
    plugin: `${dir}/nitro/blob/plugin.ts`,
    runtime: `${dir}/nitro/blob/runtime.mjs`,
    middleware: `${dir}/nitro/blob/middleware.ts`,
    serve: `${dir}/blob/serve-route.ts`,
  }
}

const generatedBlobTypes = ".vitehub/types/blob.d.ts"
const blobServeModuleExtensions = [".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"]
const AUTH_SERVER_ID = "#vitehub/auth/server"
const AUTH_VITE_PLUGIN_NAME = "@vite-hub/auth/vite"

export { BLOB_VIRTUAL_CONFIG_ID, BLOB_VITE_PLUGIN_NAME, resolveBlobViteConfig }
export { hasS3BlobEnv } from "./config.ts"
export type { BlobViteRuntimeConfig } from "./vite-config.ts"

export interface BlobVitePluginAPI {
  /** The variables that the Blob stores read on the deployed host. See `blobDeploymentEnv()`. */
  deploymentEnv: DeploymentEnvContribution
  deploymentWriteTargets: DeploymentWriteTargetsContribution
  getConfig: () => BlobViteRuntimeConfig
}

interface BlobProvisionContributingPlugin {
  vitehub?: {
    cli?: () => Promise<ViteHubCliContributor>
    inspect?: () => ViteHubInspectionContributor
  }
}

export type BlobVitePlugin = Plugin & BlobProvisionContributingPlugin & { api: BlobVitePluginAPI, vitehub: DurabilityPluginMetadata & { operations: readonly OperationContributionEntry[]
  /**
   * The process environment for a framework that prerenders in plain Node, outside Nitro. `VITEHUB_PRERENDER_BLOB`
   * holds the stores of `prerenderBlobOptions()`, and the Blob runtime reads it when it has no generated config.
   */
  frameworkPrerenderEnv: () => Record<string, string>
} }

interface InternalBlobModuleOptions {
  importBase?: string
  presetDriver?: boolean | ((options: BlobOptions | undefined) => boolean)
}

const mergeNoExternal = createNoExternalAddition(blobPackageName)

function describeDevelopmentStore(store: ResolvedBlobStoreConfig): string {
  if (store.remote) return "Remote. `vite dev` uses the real store, so writes change real data."
  if (store.driver === "fs") return `Local. \`vite dev\` uses the \`fs\` driver in ${store.base}.`
  if (store.driver === "cloudflare" && store.localFallback) {
    return `Local. \`vite dev\` uses the dev runner's R2 binding, or the \`fs\` driver in ${store.localFallback.base} on Node without a binding. Miniflare requires a local R2 binding.`
  }
  return `\`vite dev\` uses the configured \`${store.driver}\` driver.`
}

function inspectBlobStores(blob: BlobViteRuntimeConfig["blob"], file: string): ViteHubDefinitionSummary[] {
  if (!blob) return []
  return Object.entries(blob.stores ?? { default: blob.store }).map(([name, store]) => ({
    fields: [{ label: "Development", value: describeDevelopmentStore(store) }],
    file,
    name,
    source: "blob config",
  }))
}

function serializeVirtualConfig(config: BlobViteRuntimeConfig): string {
  return [
    `export const hosting = ${JSON.stringify(config.hosting)};`,
    `export const blob = ${JSON.stringify(config.blob)};`,
    "export default { hosting, blob };",
  ].join("\n")
}

type BlobRuntimeContribution = Parameters<typeof contributeProviderRuntime>[1]

function hasFsStore(blob: ResolvedBlobModuleOptions): boolean {
  return Object.values(blob.stores || { default: blob.store }).some(store => store.driver === "fs")
}

function createSiblingRuntimeContribution(runtimeFile: string, blob: BlobViteRuntimeConfig["blob"], provider: "cloudflare" | "vercel" | undefined): BlobRuntimeContribution | undefined {
  if (!blob || !provider || hasFsStore(blob)) return
  return provider === "cloudflare"
    ? { owner: "blob", runtimeModules: { cloudflare: runtimeFile } }
    : { owner: "blob", runtimeModules: { vercel: runtimeFile }, vercelRuntimePackages: getBlobVercelRuntimePackages(blob) }
}

function isNitroCloudflareHost(value: unknown): boolean {
  return resolveHost({ nitro: value }) === "cloudflare"
}

function mergeNitroCloudflareBlobOutput(config: object, nitro: Record<string, unknown>, blob: BlobOptions | undefined, cloudflareHost: boolean): Record<string, unknown> {
  const providerOutput = useProviderOutputCatalog(config)
  if (!cloudflareHost) {
    contributeCloudflareProviderOutput(providerOutput, { owner: "blob" })
    return composeNitroCloudflareProviderOutput(providerOutput, nitro)
  }
  const bindings = createCloudflareR2Bindings(resolveBlobViteConfig(blob, { hosting: "cloudflare" }).blob)
  const cloudflare = cloneNitroConfig(nitro.cloudflare)
  const wrangler = cloneNitroConfig(cloudflare.wrangler)
  const compatibilityFlags = Array.isArray(wrangler.compatibility_flags) ? [...wrangler.compatibility_flags] : []
  if (!compatibilityFlags.includes("nodejs_compat")) compatibilityFlags.push("nodejs_compat")
  const rollupConfig = cloneNitroConfig(nitro.rollupConfig)
  const imagesBinding = cloudflareImagesBinding(resolveBlobViteConfig(blob, { hosting: "cloudflare" }).blob)
  const baseNitro = {
    ...nitro,
    cloudflare: { ...cloudflare, wrangler: { ...wrangler, compatibility_flags: compatibilityFlags, ...(imagesBinding && !wrangler.images ? { images: imagesBinding } : {}) } },
    rollupConfig: { ...rollupConfig, external: mergeNitroExternal(rollupConfig.external, "cloudflare:workers") },
  }
  contributeCloudflareProviderOutput(providerOutput, { owner: "blob", ...(bindings ? { r2Buckets: bindings } : {}) })
  return composeNitroCloudflareProviderOutput(providerOutput, baseNitro, nitro)
}

function normalizeNitroRoute(route: string): string {
  return (route.startsWith("/") ? route : `/${route}`).replace(/\[([^\]]+)\]/g, ":$1")
}

function blobServeNitroRoute(serve: BlobServeConfig): string {
  return `${normalizeNitroRoute(serve.route).replace(/\/+$/, "")}/**`
}

function isGeneratedNitroRegistration(value: unknown, generatedPath: string): boolean {
  return typeof value === "string"
    && (value === generatedPath || value.replaceAll("\\", "/").endsWith(`/${generatedPath}`))
}

function hasLocalStore(blob: BlobViteRuntimeConfig["blob"]): boolean {
  if (!blob) return false
  return Object.values(blob.stores ?? { default: blob.store }).some(store => store.driver === "fs" || (store.driver === "cloudflare" && Boolean(store.localFallback)))
}

function mergeNitroBlobConfig(config: UserConfig | ResolvedConfig, value: unknown, serve: BlobServeConfig | undefined, cloudflare: boolean, root?: string, signedRoute = false): Record<string, unknown> {
  const nitro = cloneNitroConfig(value)
  const files = generatedBlobFiles(config)
  const plugin = root ? resolve(root, files.plugin) : files.plugin
  const middleware = root ? resolve(root, files.middleware) : files.middleware
  const serveHandler = root ? resolve(root, files.serve) : files.serve
  nitro.plugins = Array.isArray(nitro.plugins)
    ? nitro.plugins.filter(entry => !isGeneratedNitroRegistration(entry, files.plugin))
    : []
  nitro.handlers = Array.isArray(nitro.handlers)
    ? nitro.handlers.filter(handler => !isGeneratedNitroRegistration(handler?.handler, files.middleware) && handler?.route !== signedNitroRoute)
    : []
  const kit = createNitroServerKit(nitro)
  kit.addPlugin(plugin)
  if (cloudflare) kit.addHandler({ handler: middleware, middleware: true, route: "/**" })
  if (signedRoute) kit.addHandler({ handler: signedRouteModule, meta: { ...ownAccessRouteMeta }, route: signedNitroRoute })
  if (!serve) return kit.config
  if (Array.isArray(kit.config.handlers)) {
    const existingHandlers = kit.config.handlers.filter(handler =>
      !isGeneratedNitroRegistration(handler?.handler, files.serve),
    )
    kit.config.handlers.splice(0, kit.config.handlers.length, ...existingHandlers)
  }
  kit.addHandler({ handler: serveHandler, route: blobServeNitroRoute(serve) })
  return kit.config
}

function renderNitroBlobPlugin(blob: BlobViteRuntimeConfig["blob"], cloudflare: boolean, workersModule = true, imageModule?: ImageModule, requestBodyLimit?: number): string {
  const cloudflareGlobals = cloudflare && workersModule
  const setters = [
    cloudflareGlobals ? "setActiveCloudflareEnv" : undefined,
    "setBlobRuntimeConfig",
    imageModule === "sharp" ? "setBlobSharpModule" : imageModule === "photon" ? "setBlobPhotonLoader" : undefined,
    imageModule === "photon" && cloudflareGlobals ? "loadWorkerPhoton" : undefined,
    requestBodyLimit === undefined ? undefined : "setBlobRequestBodyLimit",
  ]
  return [
    cloudflareGlobals ? "import { env as vitehubEnv } from 'cloudflare:workers'" : undefined,
    cloudflare ? undefined : "import { blobConfig } from './runtime.mjs'",
    imageModule === "sharp" ? "import * as vitehubSharp from 'sharp'" : undefined,
    `import { ${setters.filter(Boolean).join(", ")} } from ${JSON.stringify(runtimeStateModule)}`,
    "",
    cloudflare ? `const blobConfig: Parameters<typeof setBlobRuntimeConfig>[0] = ${JSON.stringify(blob)}` : undefined,
    "",
    "export default function vitehubBlobPlugin() {",
    cloudflareGlobals ? "  setActiveCloudflareEnv(vitehubEnv as unknown as Record<string, unknown>)" : undefined,
    imageModule === "sharp" ? "  setBlobSharpModule(vitehubSharp)" : undefined,
    imageModule === "photon"
      ? cloudflareGlobals
        ? "  setBlobPhotonLoader(() => loadWorkerPhoton(import('@cf-wasm/photon/others'), import('@cf-wasm/photon/photon.wasm')))"
        : "  setBlobPhotonLoader(() => import('@cf-wasm/photon'))"
      : undefined,
    "  setBlobRuntimeConfig(blobConfig)",
    requestBodyLimit === undefined ? undefined : `  setBlobRequestBodyLimit(${requestBodyLimit})`,
    "}",
    "",
  ].filter(line => typeof line === "string").join("\n")
}

type ImageModule = "photon" | "sharp"

function devServerHost(config: object) {
  return getHostingProvider(resolveHost({ hosting: getDeploymentHost(config), nitro: Reflect.get(config, "nitro") }))
}

async function resolveImageModule(config: ResolvedConfig, root: string, blob: BlobViteRuntimeConfig["blob"], cloudflare: boolean, provider?: "cloudflare" | "vercel", development = false): Promise<ImageModule | undefined> {
  if (!blob || blob.images === false) return undefined
  const transformer = blob.images?.transformer ?? "auto"
  const workersDefault = transformer === "auto" && (cloudflare || provider === "cloudflare") && !development
  if (transformer === "photon" || workersDefault) {
    const entry = typeof config.createResolver === "function"
      ? await config.createResolver()("@cf-wasm/photon", resolve(root, generatedBlobFiles(config).plugin)).catch(() => undefined)
      : installsPackage(root, "@cf-wasm/photon") ? "@cf-wasm/photon" : undefined
    if (entry && !entry.startsWith("__vite-optional-peer-dep:")) return "photon"
    if (workersDefault) return undefined
    throw blobErrorDiagnostics.BLOB_B0007({ message: "[vitehub] `blob.images.transformer` is \"photon\", but the project cannot resolve @cf-wasm/photon. Install it with: pnpm add @cf-wasm/photon" })
  }
  if (cloudflare || provider === "cloudflare") return undefined
  if (transformer !== "auto" && transformer !== "sharp") return undefined
  const installed = installsPackage(root, "sharp")
  if (!installed && transformer === "sharp") {
    throw blobErrorDiagnostics.BLOB_B0005({ message: "[vitehub] `blob.images.transformer` is \"sharp\", but the project cannot resolve sharp. Install it with: pnpm add sharp" })
  }
  return installed ? "sharp" : undefined
}

function renderNitroBlobMiddleware(workersModule = true): string {
  return [
    ...(workersModule
      ? [
          "// @ts-ignore Cloudflare provides this virtual module at runtime.",
          "import { env as vitehubEnv } from 'cloudflare:workers'",
        ]
      : []),
    `import { getRequestCloudflareEnv, setActiveCloudflareEnv } from ${JSON.stringify(runtimeStateModule)}`,
    "",
    "export default function vitehubBlobMiddleware(event: Parameters<typeof getRequestCloudflareEnv>[0]) {",
    ...(workersModule
      ? ["  const env = getRequestCloudflareEnv(event) ?? (vitehubEnv as unknown as Record<string, unknown>)", "  setActiveCloudflareEnv(env)"]
      : [
          "  // A Node dev runner has no Cloudflare env. Keep the active env as it is.",
          "  const env = getRequestCloudflareEnv(event)",
          "  if (env) setActiveCloudflareEnv(env)",
        ]),
    "}",
    "",
  ].join("\n")
}

function renderBlobServeRouteHandler(serve: BlobServeConfig, importBase = blobPackageName, authorizeModule?: string): string {
  const headers = serve.headers && Object.keys(serve.headers).length > 0 ? serve.headers : undefined
  const cacheControl = Object.entries(headers ?? {}).findLast(([name]) => name.toLowerCase() === "cache-control")?.[1]
    ?? (serve.authorize ? "private, no-cache" : "public, max-age=0, s-maxage=0")
  const cors = Object.fromEntries(Object.entries(headers ?? {}).filter(([name]) => name.toLowerCase().startsWith("access-control-")))
  const errorInit = (status: number) => Object.keys(cors).length ? `{ headers: ${JSON.stringify(cors)}, status: ${status} }` : `{ status: ${status} }`
  const routeSegments = normalizeRoute(normalizeNitroRoute(serve.route)).split("/").filter(Boolean)
  return [
    `import { blob } from '${importBase}'`,
    `import { parseImageVariant } from '${importBase}/media'`,
    ...(serve.authorize ? [`import { ${serve.anonymous ? "withAnonymousAuthorization" : "withAuthorization"} } from ${JSON.stringify(AUTH_SERVER_ID)}`, "import { defineHandler } from 'nitro/h3'"] : []),
    ...(authorizeModule ? [`import { authorize } from ${JSON.stringify(authorizeModule)}`] : []),
    "",
    "type RouteRequest = Request & { context?: { params?: { _?: string } } }",
    "",
    `const storeName = ${JSON.stringify(serve.store)}`,
    `const routeSegments: string[] = ${JSON.stringify(routeSegments)}`,
    "",
    "// Nitro exposes its exact raw catch-all on the Request, including for root routes and a baseURL.",
    "// A direct Fetchable call has no router context and matches the configured route at the URL root.",
    "function blobPathname(request: RouteRequest, url: URL): string {",
    "  if (request.context?.params) return request.context.params._ ?? ''",
    "  const segments = url.pathname.split('/').slice(1)",
    "  if (routeSegments.every((segment, index) => segment.startsWith(':') ? Boolean(segments[index]) : segment === segments[index])) {",
    "    return segments.slice(routeSegments.length).join('/')",
    "  }",
    "  return ''",
    "}",
    "",
    "async function serveBlob(request: Request): Promise<Response> {",
    "  const response = await serveBlobResponse(request)",
    "  const { res } = (request as Request & { '~standard'?: { res: { headers?: Headers } } })['~standard'] ?? {}",
    "  if (response.status < 400) {",
    "    // H3 replaces the Response headers with the headers that middleware set. When Blob sets a CSP, such as the",
    "    // sandbox of an HTML or SVG file, this route writes the final CSP: the Blob CSP after a non-empty middleware CSP,",
    "    // as two policies that the browser applies both. A middleware CSP, also an empty one, cannot remove the sandbox.",
    "    const blobPolicy = response.headers.get('content-security-policy')",
    "    if (!res?.headers || !blobPolicy) return response",
    "    const appPolicy = res.headers.get('content-security-policy')",
    "    res.headers.delete('content-security-policy')",
    "    const headers = new Headers(response.headers)",
    "    headers.set('content-security-policy', appPolicy ? `${appPolicy}, ${blobPolicy}` : blobPolicy)",
    "    return new Response(response.body, { headers, status: response.status, statusText: response.statusText })",
    "  }",
    "  // H3 drops pending middleware headers for error Responses. Keep them, with the Blob headers taking precedence.",
    "  const headers = new Headers(res?.headers)",
    "  for (const [name, value] of response.headers) {",
    "    if (name !== 'set-cookie') headers.set(name, value)",
    "  }",
    "  for (const cookie of response.headers.getSetCookie()) headers.append('set-cookie', cookie)",
    "  return new Response(request.method === 'HEAD' ? null : response.body, { headers, status: response.status, statusText: response.statusText })",
    "}",
    "",
    "async function serveBlobResponse(request: Request): Promise<Response> {",
    "  const url = new URL(request.url)",
    "  const pathname = blobPathname(request, url)",
    `  if (!pathname) return Response.json({ error: 'Blob not found.' }, ${errorInit(404)})`,
    "  // ?w=&h=&fit=&fmt=&q=&crop= selects an image variant. Invalid values are client errors.",
    `  const options: { variant?: NonNullable<ReturnType<typeof parseImageVariant>>, cacheControl: string, headers?: Record<string, string> } = { cacheControl: ${JSON.stringify(cacheControl)}${headers ? `, headers: ${JSON.stringify(headers)}` : ""} }`,
    "  try {",
    "    const variant = parseImageVariant(url.searchParams)",
    "    if (variant) options.variant = variant",
    "  }",
    "  catch (error) {",
    `    return Response.json({ error: error instanceof Error ? error.message : 'Invalid image variant' }, ${errorInit(400)})`,
    "  }",
    ...(serve.authorize
      ? [
          "  // H3 adds the headers that middleware set before this route over the returned Response. An authorized object",
          "  // belongs to one user, so drop an earlier Cache-Control and keep the private policy of this route.",
          "  const { res } = (request as Request & { '~standard'?: { res: { headers?: Headers } } })['~standard'] ?? {}",
          "  res?.headers?.delete('cache-control')",
        ]
      : []),
    "  return blob.store(storeName).serve(request, pathname, options)",
    "}",
    "",
    ...(serve.authorize
      ? [
          "// Authorize before the store read and before conditional request handling. `authorize` gets the H3 event.",
          serve.anonymous
            ? "export default defineHandler(event => withAnonymousAuthorization(authorize, () => serveBlob(event.req))(event))"
            : `export default defineHandler(event => withAuthorization(${authorizeModule ? "authorize" : "true"}, () => serveBlob(event.req))(event))`,
        ]
      : ["export default { fetch: serveBlob }"]),
    "",
  ].join("\n")
}

function hasAuthDefinition(plugins: readonly unknown[]): boolean {
  return plugins.flat(Infinity).some((plugin) => {
    if (Object(plugin) !== plugin || Reflect.get(Object(plugin), "name") !== AUTH_VITE_PLUGIN_NAME) return false
    const getConfig: unknown = Reflect.get(Object(Reflect.get(Object(plugin), "api")), "getConfig")
    return getConfig instanceof Function && getConfig() !== undefined
  })
}

const commonJSSyntax = /(?:[\s;]|^)(?:module\.exports\b|exports\.\w|require\s*\(|global\.\w)/m

async function discoverBlobAuthorizeModule(rootDir: string, serverDirs: string[] | undefined): Promise<string | undefined> {
  const directories = (serverDirs === undefined ? ["server"] : serverDirs).map(directory => resolve(rootDir, directory))
  const files = directories
    .flatMap(directory => blobServeModuleExtensions.map(extension => resolve(directory, `blob${extension}`)))
    .filter(file => existsSync(file))
  if (files.length > 1) {
    throw blobErrorDiagnostics.BLOB_B0003({ message: `[vitehub] Only one Blob serve module is allowed. Found:\n${files.map(file => `  - ${file}`).join("\n")}` })
  }
  const file = files[0]
  if (!file) return
  const source = await readFile(file, "utf8")
  const { exportNames } = await import("@vite-hub/internal/build/scan-module")
  if (exportNames(source, file).includes("authorize")) return file
  if (!file.endsWith(".cts") && !file.endsWith(".cjs") && !commonJSSyntax.test(source)) return
  let commonJS = source
  if (file.endsWith(".cts")) {
    const { transformWithOxc } = await import("vite")
    commonJS = (await transformWithOxc(source, file, { lang: "ts" })).code
  }
  await initCommonJS()
  return parseCommonJS(commonJS, file).exports.includes("authorize") ? file : undefined
}

async function resolveBlobServeAuthorizeModule(
  config: ResolvedConfig,
  rootDir: string,
  serve: BlobServeConfig | undefined,
): Promise<string | undefined> {
  if (!serve) return
  // SAFETY: ViteHub hosts add the shared server directory symbol to the resolved Vite config.
  const serverDirs = (config as ResolvedConfig & { [VITEHUB_SERVER_DIRS]?: string[] })[VITEHUB_SERVER_DIRS]
  const authorizeModule = await discoverBlobAuthorizeModule(rootDir, serverDirs)
  if (authorizeModule && !serve.authorize) {
    throw blobErrorDiagnostics.BLOB_B0001({ message: `[vitehub] ${JSON.stringify(authorizeModule)} exports \`authorize\`, but \`blob.serve.authorize\` is not true. Set \`blob.serve.authorize: true\` so the serve route uses it.` })
  }
  if (serve.authorize && !hasAuthDefinition(config.plugins)) {
    throw blobErrorDiagnostics.BLOB_B0002({ message: "[vitehub] `blob.serve.authorize` requires an Auth Definition. Enable Auth and add `server/auth.ts`." })
  }
  if (serve.anonymous && !authorizeModule) {
    throw blobErrorDiagnostics.BLOB_B0006({ message: "[vitehub] `blob.serve.anonymous` requires an `authorize` export in `server/blob.ts` to decide signed-out requests." })
  }
  return authorizeModule
}

function isAuthDefinitionPath(file: string, rootDir: string, serverDirs: string[] | undefined): boolean {
  const projectRelativePath = relative(rootDir, resolve(file)).replaceAll("\\", "/")
  if (/^server\.auth\.(?:[cm]?[jt]s)$/.test(projectRelativePath)) return true
  const directories = serverDirs === undefined ? [resolve(rootDir, "server")] : serverDirs.map(directory => resolve(rootDir, directory))
  return directories.some(directory => {
    const path = relative(directory, resolve(file)).replaceAll("\\", "/")
    return !path.startsWith("../") && !path.startsWith("/") && /^auth\.(?:[cm]?[jt]s)$/.test(path)
  })
}

async function refreshBlobGeneratedFiles(config: ResolvedConfig, root: string, blob: BlobViteRuntimeConfig["blob"], serve: BlobServeConfig | undefined, cloudflare: boolean, importBase = blobPackageName, provider?: "cloudflare" | "vercel", authorizeModule?: string, development = false, requestBodyLimit?: number): Promise<void> {
  const files = generatedBlobFiles(config)
  const runtimeFile = resolve(root, files.runtime)
  const imageModule = await resolveImageModule(config, root, blob, cloudflare, provider, development)
  await writeFileIfChanged(resolve(root, generatedBlobTypes), renderBlobStoreTypes(blob, importBase))
  if (Reflect.get(config, VITEHUB_PREPARE) !== true) {
    await Promise.all([
      writeFileIfChanged(runtimeFile, renderBlobRuntimeModule(runtimeFile, blob, provider)),
      writeFileIfChanged(resolve(root, files.plugin), renderNitroBlobPlugin(blob, cloudflare, !development, imageModule, requestBodyLimit)),
      writeFileIfChanged(resolve(root, files.middleware), renderNitroBlobMiddleware(!development)),
    ])
  }
  if (!serve) return
  const file = resolve(root, files.serve)
  await writeFileIfChanged(file, renderBlobServeRouteHandler(serve, importBase, authorizeModule))
}

function renderBlobStoreTypes(blob: BlobViteRuntimeConfig["blob"], importBase: string): string {
  if (!blob) return "export {}\n"
  return [
    "export {}",
    "",
    `declare module ${JSON.stringify(importBase)} {`,
    "  interface BlobStoreRegistry {",
    ...Object.keys(blob.stores ?? { default: blob.store }).map(name => `    ${JSON.stringify(name)}: true`),
    "  }",
    "}",
    "",
  ].join("\n")
}

function assertDriverSdksInstalled(blob: BlobViteRuntimeConfig["blob"], nativeCloudflareR2 = false) {
  if (!blob) return
  const stores = Object.values(blob.stores ?? { default: blob.store })
  const cloudflareR2Stores = stores.filter(store => store.driver === "cloudflare")
  const nativeR2 = nativeCloudflareR2
    && cloudflareR2Stores.length > 0
    && cloudflareR2Stores.every(store => Boolean(store.bucketName))
  const skipDrivers = nativeR2
    ? ["cloudflare" as const]
    : []
  const missing = findMissingStorePeers(stores, undefined, skipDrivers)
  if (!missing.length) return
  const lines = missing.map(({ driver, peers }) => `The "${driver}" blob driver requires ${peers.join(", ")}.`)
  const install = [...new Set(missing.flatMap(({ peers }) => peers))].join(" ")
  throw blobErrorDiagnostics.BLOB_B0004({ message: `[vitehub] ${lines.join(" ")} Install it in your app with: pnpm add ${install}` })
}

export function hubBlob(options?: BlobOptions, internalOptions: InternalBlobModuleOptions = {}): BlobVitePlugin {
  const importBase = internalOptions.importBase ?? blobPackageName
  let blob: BlobOptions | undefined = options
  let nitroBasePath: string | undefined
  let nitroCloudflare = false
  let rootDir = process.cwd()
  let runtimeConfig: BlobViteRuntimeConfig | undefined
  let command: string | undefined
  let resolved: ResolvedConfig | undefined
  let siblingRuntime: BlobRuntimeContribution | undefined
  const presetDriver = () => typeof internalOptions.presetDriver === "function" ? internalOptions.presetDriver(blob) : internalOptions.presetDriver
  const siblingRuntimeGenerations = createProviderDeploymentOutputGenerationState()
  const getConfig = () => runtimeConfig ??= resolveBlobViteConfig(options)

  return {
    name: BLOB_VITE_PLUGIN_NAME,
    api: {
      deploymentEnv: context => blobDeploymentEnv(getConfig().blob, context),
      deploymentWriteTargets: context => blobDeploymentWriteTargets(getConfig().blob, context),
      getConfig,
    },
    nitro: { setup(nitro) { nitroBasePath = viteHubBasePath(nitro.options.baseURL) } },
    vitehub: {
      durability: () => {
        const config = getConfig().blob
        if (!config) return []
        const stores = Object.fromEntries(Object.entries({ default: config.store, ...config.stores }).map(([name, store]) => [name, { driver: store.driver, ...("base" in store && typeof store.base === "string" ? { base: store.base } : {}) }]))
        return [{ export: "blobDurability", input: { stores }, module: durabilityModuleFile(import.meta.url), primitive: "blob" }]
      },
      operations: [{ export: "blobOperations", load: async () => (await import(/* @vite-ignore */ import.meta.url.endsWith(".ts") ? "./operations.ts" : "./operations.js")).blobOperations, module: operationsModule }],
      cli: async () => {
        const { createBlobCliNamespaces, createBlobCliSeeds } = await import(/* @vite-ignore */ "./cli.js")
        return {
          namespaces: createBlobCliNamespaces(),
          seeds: createBlobCliSeeds({ projectRoot: () => rootDir }),
          provision: [createBlobCloudflareProvisionStep(() => blob), createBlobVercelProvisionStep(() => blob)],
        }
      },
      frameworkPrerenderEnv: () => {
        const config = resolveBlobViteConfig(options, { presetDriver: presetDriver() }).blob
        return { VITEHUB_PRERENDER_BLOB: JSON.stringify(config && prerenderBlobOptions(config)) }
      },
      inspect: () => ({
        definitions: [{
          kind: "blob",
          label: "Blob stores",
          list: () => inspectBlobStores(
            resolveBlobViteConfig(blob, { dev: true, presetDriver: presetDriver(), hosting: resolved ? devServerHost(resolved) : undefined }).blob,
            resolved?.configFile ? relative(rootDir, resolved.configFile) : "vite.config",
          ),
        }],
        resources: () => inspectBlobResources(blob, { hosting: nitroCloudflare ? "cloudflare" : undefined }),
      }),
    },
    config: {
      order: "pre",
      handler(config, env) {
        command = env.command
        blob = getResolvedFeatureOptions<BlobOptions>(config, "blob") ?? blob
        const configuredNitro = (config as { nitro?: unknown }).nitro
        const cloudflare = isNitroCloudflareHost(configuredNitro)
        const development = env.command === "serve"
        const blobConfig = resolveBlobViteConfig(blob, { dev: development, presetDriver: presetDriver(), hosting: development ? devServerHost(config) : cloudflare ? "cloudflare" : undefined })
        const nitro = mergeNitroBlobConfig(
          config,
          configuredNitro,
          blobConfig.blob ? blobConfig.blob.serve : undefined,
          cloudflare,
          hasNitroConfigContext(config) ? resolveViteHubProjectRoot(config.root || process.cwd()) : undefined,
          hasLocalStore(blobConfig.blob),
        )
        const composedNitro = mergeNitroCloudflareBlobOutput(config, nitro, blob, cloudflare)
        ;(config as { nitro?: unknown }).nitro = composedNitro
        contributeServerEnv(config, "blob", blobServerEnv(blobConfig.blob, resolveHost({ nitro: configuredNitro })))
        return installStandaloneOperationRpc(config, env?.command ?? "build", operationsModule)
      },
    },
    async configResolved(config) {
      resolved = config
      rootDir = resolveViteHubProjectRoot(config.root)
      blob = getResolvedFeatureOptions<BlobOptions>(config, "blob") ?? blob
      const configuredNitro = (config as { nitro?: unknown }).nitro
      const cloudflare = isNitroCloudflareHost(configuredNitro)
      nitroCloudflare = cloudflare
      const development = (config.command ?? command) === "serve"
      const blobConfig = resolveBlobViteConfig(blob, { dev: development, presetDriver: presetDriver(), hosting: development ? devServerHost(config) : cloudflare ? "cloudflare" : undefined })
      const serve = blobConfig.blob ? blobConfig.blob.serve : undefined
      const nitro = mergeNitroBlobConfig(
        config,
        configuredNitro,
        serve,
        cloudflare,
        rootDir,
        hasLocalStore(blobConfig.blob),
      )
      ;(config as { nitro?: unknown }).nitro = mergeNitroCloudflareBlobOutput(config, nitro, blob, cloudflare)
      const appBase: unknown = Reflect.get(config, VITEHUB_APP_BASE_URL)
      const base = (hasNitroConfigContext(config) ? undefined : nitroBasePath)
        ?? viteHubNitroBase(typeof appBase === "string" ? { nitro: configuredNitro, base: appBase } : config)
      runtimeConfig = base && blobConfig.blob && serve && !serve.publicBaseUrl
        ? { ...blobConfig, blob: { ...blobConfig.blob, serve: { ...serve, route: `${base}/${serve.route.replace(/^\/+/, "")}` } } }
        : blobConfig
      const hosting = getHostingProvider(resolveHost({ nitro: configuredNitro }))
        ?? blobConfig.hosting
        ?? (resolveNitroVercelFunctionName(config, "blob") ? "vercel" : undefined)
      if (config.command === "build") assertDriverSdksInstalled(blobConfig.blob, cloudflare)
      const provider = hosting === "cloudflare" || hosting === "vercel" ? hosting : undefined
      siblingRuntime = createSiblingRuntimeContribution(resolve(rootDir, generatedBlobFiles(config).runtime), runtimeConfig.blob, provider)
      if (siblingRuntime) {
        contributeProviderRuntime(useProviderOutputCatalog(config), siblingRuntime)
      }
      await refreshBlobGeneratedFiles(
        config,
        rootDir,
        runtimeConfig.blob,
        serve,
        cloudflare,
        importBase,
        provider,
        await resolveBlobServeAuthorizeModule(config, rootDir, serve),
        development,
        development && devServerHost(config) === "vercel" ? vercelFunctionRequestBodyBytes : undefined,
      )
    },
    configureServer(server) {
      publishStandaloneOperationServer(server)
      if (!runtimeConfig?.blob || !runtimeConfig.blob.serve?.authorize) return
      // SAFETY: ViteHub hosts add the optional shared server directories to the resolved Vite config.
      const serverDirs = (server.config as ResolvedConfig & { [VITEHUB_SERVER_DIRS]?: string[] })[VITEHUB_SERVER_DIRS]
      const watchedDirectories = (serverDirs ?? [resolve(rootDir, "server")]).map(directory => resolve(rootDir, directory))
      server.watcher.add([...watchedDirectories, rootDir])
      const restartForAuthChange = (file: string) => {
        if (!isAuthDefinitionPath(file, rootDir, serverDirs)) return
        void server.restart()
      }
      server.watcher.on("add", restartForAuthChange)
      server.watcher.on("unlink", restartForAuthChange)
    },
    configEnvironment(name, config) {
      if (!isServerEnvironment(name, config)) {
        return
      }

      return {
        resolve: {
          noExternal: mergeNoExternal(config.resolve?.noExternal),
        },
      }
    },
    buildStart() {
      siblingRuntimeGenerations.capture(this, resolved && useProviderOutputCatalog(resolved))
      if (!resolved || !siblingRuntime) return
      contributeProviderRuntime(useProviderOutputCatalog(resolved), siblingRuntime, siblingRuntimeGenerations.get(this))
    },
    load: {
      filter: { id: /^\0#vitehub\/blob\/config$/ },
      handler(id) {
        if (id === RESOLVED_BLOB_VIRTUAL_CONFIG_ID) {
          return serializeVirtualConfig(getConfig())
        }
      },
    },
    resolveId: {
      filter: { id: /^#vitehub\/blob\/config$/ },
      handler(id) {
        if (id === BLOB_VIRTUAL_CONFIG_ID) {
          return RESOLVED_BLOB_VIRTUAL_CONFIG_ID
        }
      },
    },
  }
}
