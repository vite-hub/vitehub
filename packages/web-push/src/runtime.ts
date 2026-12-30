import { isRecord } from "@vite-hub/internal/object"
import { readBoundedText } from "@vite-hub/internal/runtime/bounded-body"
import { memoryClientRateLimit } from "@vite-hub/internal/runtime/client-rate-limit"
import { applicationRequestOrigin } from "@vite-hub/internal/runtime/request-origin"
import { registerViteHubUserData } from "@vite-hub/internal/runtime/user-data"
import { resolvePublicUrl } from "@vite-hub/runtime"
import { isResponse } from "@vite-hub/runtime/internal/response"

import { createWebPush, installedWebPush, installWebPush } from "./index.ts"
import { webPushTableNames } from "./table-names.ts"
import { workerSource } from "./worker.ts"

import type { CreateWebPushOptions, WebPushErrorCode, WebPushInstance, WebPushSubscriptionInput } from "./index.ts"
import type { Result } from "@vite-hub/runtime"

const maxBytes = 4096
const policy = { limit: 60, window: "1m" }

function contact(): string {
  const url = resolvePublicUrl()
  return url?.startsWith("https:") ? url : "mailto:push@example.com"
}

/** Puts the Web Push of the app in place, and lets Auth delete the subscriptions of a deleted user. */
export function installAppWebPush(app: unknown, options: Omit<CreateWebPushOptions, "subject">): void {
  const webPush = createWebPush({ ...options, subject: contact })
  installWebPush(webPush)
  registerViteHubUserData(app, {
    owner: "web-push",
    tables: [webPushTableNames.webPushSubscriptions],
    async delete(user) {
      const [error] = await webPush.remove({ user })
      if (error) throw error
    },
  })
}

export interface WebPushHandlerOptions {
  /** The signed-in user of a request, from Auth. */
  session: (request: Request) => Promise<{ user: string, session: string } | Response | null>
}

function reply(status: number, body?: Record<string, unknown>): Response {
  return new Response(body ? JSON.stringify(body) : null, { status, headers: { "cache-control": "no-store", ...body ? { "content-type": "application/json" } : {} } })
}

function sameOrigin(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site")
  return (!site || site === "same-origin") && request.headers.get("origin") === applicationRequestOrigin(request)
}

function parseSubscription(text: string | undefined): WebPushSubscriptionInput | undefined {
  let body: unknown
  try {
    body = JSON.parse(text ?? "")
  }
  catch {
    return undefined
  }
  if (!isRecord(body) || typeof body.endpoint !== "string") return undefined
  const { auth, p256dh } = isRecord(body.keys) ? body.keys : {}
  return { endpoint: body.endpoint, keys: { p256dh: typeof p256dh === "string" ? p256dh : "", auth: typeof auth === "string" ? auth : "" } }
}

function answer<T>([error, data]: Result<T, WebPushErrorCode>, body: (data: T) => Record<string, unknown> | undefined = () => undefined): Response {
  if (!error) {
    // SAFETY: A result without an error holds the data.
    const value = body(data as T)
    return reply(value ? 200 : 204, value)
  }
  if (error.code === "WEB_PUSH_SUBSCRIPTION_INVALID") return reply(400)
  console.error("[vitehub] Web Push could not answer a browser", error)
  return reply(502)
}

async function write(request: Request, webPush: WebPushInstance, { session, user }: { user: string, session: string }): Promise<Response> {
  const subscription = parseSubscription(await readBoundedText(request, maxBytes))
  if (!subscription) return reply(400)
  if (request.method === "DELETE") return answer(await webPush.removeEndpoint(subscription.endpoint, user))
  if (new URL(request.url).pathname.endsWith("/status")) return answer(await webPush.has(subscription.endpoint, user, session), saved => ({ saved }))
  return answer(await webPush.save(subscription, { user, session }))
}

/**
 * The routes of the browser client below `<base>/_vitehub/web-push/`: `GET worker.js`, `GET subscription` for the public
 * key, `POST` and `DELETE subscription`, and `POST status`. All but the worker need a signed-in user.
 */
export function createWebPushHandler(options: WebPushHandlerOptions): { fetch: (request: Request) => Promise<Response> } {
  const limit = memoryClientRateLimit()
  return {
    async fetch(request) {
      const read = request.method === "GET"
      if (read && new URL(request.url).pathname.endsWith("/worker.js")) return new Response(workerSource, { headers: { "cache-control": "no-cache", "content-type": "text/javascript; charset=utf-8" } })
      if (!read && !["DELETE", "POST"].includes(request.method)) return reply(405)
      if (!read && !sameOrigin(request)) return reply(403)
      const webPush = installedWebPush()
      if (!webPush) return reply(503)
      const owner = await options.session(request)
      if (isResponse(owner)) return owner
      if (!owner) return new URL(request.url).pathname.endsWith("/status") ? reply(200, { saved: false }) : reply(401)
      if (!limit(owner.user, policy).allowed) return reply(429)
      return read ? answer(await webPush.publicKey(), publicKey => ({ publicKey })) : await write(request, webPush, owner)
    },
  }
}
