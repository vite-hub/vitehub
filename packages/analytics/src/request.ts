import { addressKey } from "@vite-hub/internal/runtime/client-rate-limit"
import { applicationRequestOrigin } from "@vite-hub/internal/runtime/request-origin"
import { parseUserAgent } from "@vite-hub/internal/runtime/user-agent"
import { getStandardContext } from "@vite-hub/runtime"

import type { AnalyticsClient, AnalyticsEvent } from "./types.ts"

/** What the browser knows about the page and the server cannot read from the request. */
export interface AnalyticsPage {
  url: string
  referrer: string
}

type RequestFields = Pick<AnalyticsEvent, "browser" | "campaign" | "country" | "device" | "medium" | "os" | "path" | "referrer" | "source">

const countryHeaders = ["cf-ipcountry", "x-vercel-ip-country"]

function parseUrl(value: string | null | undefined): URL | undefined {
  return value ? URL.parse(value) ?? undefined : undefined
}

function text(value: string | null | undefined, max = 200): string | null {
  return value ? value.slice(0, max) : null
}

function netlifyCountry(header: string | null): string | null {
  if (!header) return null
  try {
    const geo: unknown = JSON.parse(atob(header))
    const code: unknown = Reflect.get(Object(Reflect.get(Object(geo), "country")), "code")
    return typeof code === "string" ? code : null
  }
  catch {
    return null
  }
}

function countryOf(request: Request): string | null {
  const code = countryHeaders.map(name => request.headers.get(name)).find(Boolean) ?? netlifyCountry(request.headers.get("x-nf-geo"))
  return code && /^[A-Z]{2}$/.test(code) && code !== "XX" ? code : null
}

/** The `Request` of an H3 event, or the value itself when it is a `Request`. */
export function requestOf(event: unknown): Request {
  const request: unknown = Reflect.get(Object(event), "req")
  // SAFETY: getStandardContext() accepts the Request or the event, and throws for anything else.
  return (request ?? event) as Request
}

/** The address and browser that tell one visitor from another. */
export function clientOf(request: Request): AnalyticsClient {
  const { runtime } = getStandardContext(request)
  return {
    address: runtime?.clientAddress ?? (runtime?.cloudflare ? request.headers.get("cf-connecting-ip") : undefined) ?? undefined,
    userAgent: request.headers.get("user-agent") ?? "",
    host: new URL(applicationRequestOrigin(request)).host,
  }
}

/** The text whose hash is the visitor. */
export function visitorKey({ address = "unknown", host, userAgent }: AnalyticsClient): string {
  return [host, addressKey(address), userAgent].join("\n")
}

/** The fields of an event that come from its request, and from `page` when the browser sent the event. */
export function requestFields(request: Request, page?: AnalyticsPage): RequestFields {
  const origin = applicationRequestOrigin(request)
  const sent = parseUrl(request.headers.get("referer"))
  const own = sent?.origin === origin ? sent : undefined
  const url = page ? parseUrl(page.url) : own ?? (request.method === "GET" ? parseUrl(request.url) : undefined)
  const from = page ? parseUrl(page.referrer) : own ? undefined : sent
  const { browser, device, os } = parseUserAgent(request.headers.get("user-agent") ?? "")
  const parameter = (name: string) => text(url?.searchParams.get(name))
  return {
    path: text(url?.pathname, 300),
    referrer: from && from.origin !== origin ? text(from.hostname.replace(/^www\./, "")) : null,
    country: countryOf(request),
    device: browser || os ? device : null,
    browser: browser ?? null,
    os: os ?? null,
    source: parameter("utm_source"),
    medium: parameter("utm_medium"),
    campaign: parameter("utm_campaign"),
  }
}
