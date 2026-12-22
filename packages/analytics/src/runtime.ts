import { isRecord } from "@vite-hub/internal/object"
import { readBoundedText } from "@vite-hub/internal/runtime/bounded-body"
import { clientAddressKey, memoryClientRateLimit } from "@vite-hub/internal/runtime/client-rate-limit"
import { getActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { applicationRequestOrigin } from "@vite-hub/internal/runtime/request-origin"
import { isAutomatedUserAgent } from "@vite-hub/internal/runtime/user-agent"
import { registerViteHubUserData } from "@vite-hub/internal/runtime/user-data"
import { getStandardContext } from "@vite-hub/runtime"
import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"

import { analyticsErrors } from "./errors.ts"
import { createAnalytics, installAnalytics, installedAnalytics } from "./index.ts"
import { analyticsTableNames } from "./table-names.ts"

import type { AnalyticsDriver, AnalyticsProperties } from "./types.ts"

const maxBytes = 16_384
const primitiveEventPrefix = "vitehub."
const policy = { limit: 120, window: "1m" }

/** Server variables by name: `process.env`, the Cloudflare bindings, and the values of `setEnv()` in app tests. */
export type AnalyticsEnv = Readonly<Record<string, unknown>>

/** Makes a driver from the server variables. A hosted platform needs its keys, which some hosts give only per request. */
export type AnalyticsDriverFactory = (env: AnalyticsEnv) => AnalyticsDriver

function serverEnv(): AnalyticsEnv {
  return { ...globalThis.process?.env, ...getActiveCloudflareEnv(), ...getViteHubTestMode()?.env }
}

function lazyDriver(name: string, create: AnalyticsDriverFactory): AnalyticsDriver {
  let driver: AnalyticsDriver | undefined
  const get = () => driver ??= create(serverEnv())
  const read = <T>(operation: string, call: (driver: AnalyticsDriver) => Promise<T> | undefined): Promise<T> => {
    const result = call(get())
    if (!result) throw analyticsErrors.ANALYTICS_OPERATION_UNSUPPORTED({ driver: get().name, operation })
    return result
  }
  return {
    get name() { return driver?.name ?? name },
    write: async (events, client) => await get().write(events, client),
    salt: async day => await get().salt(day),
    query: async query => await read("read counts", target => target.query?.(query)),
    funnel: async query => await read("read funnels", target => target.funnel?.(query)),
    deleteUser: async user => await get().deleteUser?.(user),
  }
}

/** What the generated Nitro plugin passes. */
export interface AnalyticsInstallOptions {
  name: string
  create: AnalyticsDriverFactory
}

/** Puts the Analytics of the app in place, and lets Auth remove a deleted user from the events. */
export function installAppAnalytics(app: unknown, { create, name }: AnalyticsInstallOptions): void {
  const driver = lazyDriver(name, create)
  installAnalytics(createAnalytics(driver))
  registerViteHubUserData(app, { owner: "analytics", tables: name === "database" ? Object.values(analyticsTableNames) : [], delete: async user => await driver.deleteUser?.(user) })
}

export interface AnalyticsHandlerOptions {
  /** The signed-in user of a request, from Auth. */
  session?: (request: Request) => Promise<{ user: { id: string } } | Response | null>
}

function reply(status: number, headers: Record<string, string> = {}): Response {
  return new Response(null, { status, headers: { "cache-control": "no-store", ...headers } })
}

function sameOrigin(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site")
  return (!site || site === "same-origin") && request.headers.get("origin") === applicationRequestOrigin(request)
}

function parseBody(text: string): { name: string, props: AnalyticsProperties, page: { url: string, referrer: string } } | undefined {
  let body: unknown
  try {
    body = JSON.parse(text)
  }
  catch {
    return undefined
  }
  if (!isRecord(body)) return undefined
  const { name, props, referrer, url } = body
  if (typeof name !== "string" || name.startsWith(primitiveEventPrefix) || typeof url !== "string" || typeof referrer !== "string" || !isRecord(props)) return undefined
  // SAFETY: collect() checks each property before it stores the event.
  return { name, props: props as AnalyticsProperties, page: { url, referrer } }
}

/** The route `POST <base>/_vitehub/analytics` that receives the events of the browser. It ignores crawlers. */
export function createAnalyticsHandler(options: AnalyticsHandlerOptions = {}): { fetch: (request: Request) => Promise<Response> } {
  const limit = memoryClientRateLimit()
  return {
    async fetch(request) {
      if (!sameOrigin(request)) return reply(403)
      if (isAutomatedUserAgent(request.headers.get("user-agent") ?? "")) return reply(204)
      const decision = limit(clientAddressKey(request, getStandardContext(request)), policy)
      if (!decision.allowed) return reply(429, { "retry-after": String(Math.ceil(decision.retryAfter ?? 60)) })
      const text = await readBoundedText(request, maxBytes)
      if (text === undefined) return reply(413)
      const body = parseBody(text)
      const instance = installedAnalytics()
      if (!body || !instance) return reply(body ? 503 : 400)
      const session = request.headers.has("cookie") ? await options.session?.(request) : null
      const user = session && !(session instanceof Response) ? session.user.id : undefined
      const [error] = await instance.collect({ ...body, request, ...user ? { user } : {} })
      if (!error) return reply(204)
      if (error.code === "ANALYTICS_EVENT_INVALID") return reply(400)
      console.error("[vitehub] Analytics could not record a browser event", error)
      return reply(502)
    },
  }
}
