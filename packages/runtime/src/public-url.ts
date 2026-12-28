import { getCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env-lookup"

import { runtimeErrorDiagnostics } from "./error-diagnostics.ts"
import { configuredConsoleOrigin } from "./hosted-console-origin.ts"
import { encodeRouteSegment } from "./route-segment.ts"

const publicUrlEnv = "VITEHUB_PUBLIC_URL"

/** Public origins resolved from `vitehub({ publicUrl })` at build time, or from `VITEHUB_PUBLIC_URL` at runtime. */
export interface PublicUrlConfig {
  /** One origin for the whole deployment. */
  url?: string
  /** One origin per discovered Agent, from the function form. */
  agents?: Record<string, string>
}

declare const __VITEHUB_PUBLIC_URL__: PublicUrlConfig | undefined
declare const __VITEHUB_APP_BASE_URL__: string | undefined

const publicUrlAgentNames = new Map<string, string | null>()

/** Replace aliases when a generated Agent registry is installed. */
export function resetPublicUrlAgentNames(): void {
  publicUrlAgentNames.clear()
}

/** Associate an evaluated Agent name with the identity used by build-time URL configuration. */
export function registerPublicUrlAgentName(name: string, discoveredName: string): void {
  const previous = publicUrlAgentNames.get(name)
  publicUrlAgentNames.set(name, previous === undefined || previous === discoveredName ? discoveredName : null)
}

/**
 * The origin of an `http(s)` URL written as only a scheme and host, with an optional port and trailing `/`, such as
 * `https://shop.example.com/`, or `undefined` for any other value.
 */
export function parsePublicOrigin(value: string): string | undefined {
  const url = URL.canParse(value) ? new URL(value) : undefined
  if (!url || !/^https?:\/\/[^/?#@\\]+\/?$/i.test(value.trim()) || url.pathname !== "/") return undefined
  return url.origin
}

let lastPublicUrl: { value: string, origin: string } | undefined

function runtimePublicUrl(request?: Pick<Request, "url">): string | undefined {
  const cloudflareValue = getCloudflareEnv({ req: request })?.[publicUrlEnv]
  const value = typeof cloudflareValue === "string" ? cloudflareValue : globalThis.process?.env?.[publicUrlEnv]
  if (!value) return undefined
  if (lastPublicUrl?.value === value) return lastPublicUrl.origin
  const origin = parsePublicOrigin(value)
  if (!origin) throw runtimeErrorDiagnostics.RUNTIME_PUBLIC_URL_INVALID()
  lastPublicUrl = { value, origin }
  return origin
}

const buildConfig = typeof __VITEHUB_PUBLIC_URL__ !== "undefined" && !Object.hasOwn(globalThis, `__${publicUrlEnv}__`) ? publicUrlConfig() : undefined
const buildOrigins = buildConfig && originsOf(buildConfig)

const buildHosts = new Map<string, string>()
let indexedOrigins = 0

function originForHost(origins: string[], host: string): string | undefined {
  if (origins !== buildOrigins) return origins.find(origin => new URL(origin).host === host)
  const known = buildHosts.get(host)
  if (known) return known
  while (indexedOrigins < origins.length) {
    const origin = origins[indexedOrigins++]!
    const key = new URL(origin).host
    if (!buildHosts.has(key)) buildHosts.set(key, origin)
    if (key === host) return origin
  }
  return undefined
}

function publicUrlConfig(request?: Pick<Request, "url">): PublicUrlConfig {
  if (typeof __VITEHUB_PUBLIC_URL__ !== "undefined") return __VITEHUB_PUBLIC_URL__
  const url = runtimePublicUrl(request)
  return url ? { url } : {}
}

function applicationBasePath(): string {
  const configured = typeof __VITEHUB_APP_BASE_URL__ === "undefined" ? "/" : __VITEHUB_APP_BASE_URL__
  const segments = configured.split("/").filter(Boolean)
  return segments.length ? `/${segments.join("/")}` : ""
}

function originsOf(config: PublicUrlConfig): string[] {
  return config.url ? [config.url] : [...new Set(Object.values(config.agents ?? {}))]
}

export function configuredPublicOrigins(): string[] {
  return buildOrigins ? [...buildOrigins] : originsOf(publicUrlConfig())
}

export function configuredAppOrigin(request?: Pick<Request, "url">): string | undefined {
  const origins = buildOrigins ?? originsOf(publicUrlConfig(request))
  return origins.length === 1 ? origins[0] : undefined
}

function vercelDeploymentUrl(): string | undefined {
  const env = globalThis.process?.env ?? {}
  if (env.VERCEL_ENV !== "production" && env.VERCEL_ENV !== "preview") return undefined
  return env.VERCEL_URL ? new URL(`https://${env.VERCEL_URL}`).origin : undefined
}

function configuredAgentUrl(config: PublicUrlConfig, name: string): string | undefined {
  return config.agents && Object.hasOwn(config.agents, name) ? config.agents[name] : undefined
}

/**
 * Resolve the public origin of this deployment.
 *
 * A configured origin always wins over the request: the single `vitehub({ publicUrl })` origin, then the origin of
 * the Agent, then, for a request, the configured origin with the same host as the request or the only configured origin. When
 * `publicUrl` configures several origins and none of them fits, the result is `undefined`: the request Host cannot
 * name a new origin. When the build sets no `publicUrl`, the `VITEHUB_PUBLIC_URL` variable of the server sets the
 * single origin, except in `vite dev`. Only when nothing is configured, such as in `vite dev`, the request origin is
 * the result. When nothing is configured and there is no request, the result is the `VERCEL_URL` deployment origin
 * if Vercel exposes it in production or preview. Set `configuredOnly` when the request or the host must not supply it.
 */
export function resolvePublicUrl(options: { agentName?: string, request?: Pick<Request, "url">, configuredOnly?: boolean } = {}): string | undefined {
  const config = buildConfig ?? publicUrlConfig(options.request)
  if (config.url) return config.url
  const discoveredName = options.agentName ? publicUrlAgentNames.get(options.agentName) : undefined
  const agentUrl = options.agentName
    ? configuredAgentUrl(config, options.agentName) ?? (discoveredName ? configuredAgentUrl(config, discoveredName) : undefined)
    : undefined
  if (agentUrl) return agentUrl
  const configured = buildOrigins ?? originsOf(config)
  if (!options.request) return options.configuredOnly || configured.length ? undefined : vercelDeploymentUrl()
  const request = new URL(options.request.url)
  if (configured.length === 1) return configured[0]
  if (configured.length) return originForHost(configured, request.host)
  return options.configuredOnly ? undefined : request.origin
}

/**
 * Build the hosted Console URL that opens one Agent invocation, such as
 * `https://console.vitehub.dev/open?project=https%3A%2F%2Fapp.example.com&path=%2Fagents%2Fbot%2Finvocations%2Fid`.
 * `origin` must not include the application base path. The hosted Console checks the project URL when it opens the link.
 * A self-hosted Console of `vitehub({ console: { url } })` replaces the hosted origin.
 */
export function consoleInvocationUrl(origin: string, agentName: string, invocationId: string): string {
  const project = `${new URL(origin).origin}${applicationBasePath()}`
  const path = `/agents/${encodeRouteSegment(agentName)}/invocations/${encodeURIComponent(invocationId)}`
  return `${configuredConsoleOrigin()}/open?project=${encodeURIComponent(project)}&path=${encodeURIComponent(path)}`
}
