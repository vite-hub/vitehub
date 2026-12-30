import { isRecord } from "@vite-hub/internal/object"

import { webPushClientErrors } from "./errors.ts"

declare const __VITEHUB_APP_BASE_URL__: string | undefined

const base = `${typeof __VITEHUB_APP_BASE_URL__ === "undefined" ? "/" : __VITEHUB_APP_BASE_URL__}_vitehub/web-push/`

/**
 * - `on`: this browser gets the notifications of the signed-in user.
 * - `off`: it does not, and `subscribe()` can turn them on.
 * - `blocked`: the user refused notifications. Only the browser settings can change that.
 * - `needs-install`: iPhone and iPad give Web Push only to a site on the Home Screen.
 * - `unsupported`: this browser has no Web Push.
 */
export type WebPushStatus = "on" | "off" | "blocked" | "needs-install" | "unsupported"

function unavailable(): WebPushStatus | undefined {
  if ("serviceWorker" in navigator && "PushManager" in window && "Notification" in window) return Notification.permission === "denied" ? "blocked" : undefined
  return "standalone" in navigator && !navigator.standalone && navigator.maxTouchPoints > 0 ? "needs-install" : "unsupported"
}

async function current() {
  const registration = await navigator.serviceWorker.getRegistration(base)
  return registration?.scope === new URL(base, location.origin).href ? await registration.pushManager.getSubscription() : null
}

async function activeRegistration() {
  const registration = await navigator.serviceWorker.register(`${base}worker.js`, { scope: base })
  const worker = registration.active ?? registration.waiting ?? registration.installing
  if (worker && worker.state !== "activated") {
    await new Promise<void>((resolve) => {
      worker.addEventListener("statechange", () => {
        if (worker.state === "activated" || worker.state === "redundant") resolve()
      })
    })
  }
  return registration
}

async function request(path: "status" | "subscription", method: "GET" | "POST" | "DELETE", body?: unknown): Promise<Response> {
  const response = await fetch(`${base}${path}`, { method, ...body ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {} })
  if (response.status === 404) throw webPushClientErrors.WEB_PUSH_ROUTES_MISSING()
  if (!response.ok) throw webPushClientErrors.WEB_PUSH_REQUEST_REFUSED({ status: response.status })
  return response
}

async function isSaved({ endpoint }: PushSubscription): Promise<boolean> {
  const answer: unknown = await (await request("status", "POST", { endpoint })).json()
  return isRecord(answer) && answer.saved === true
}

async function readPublicKey(): Promise<string> {
  const response = await request("subscription", "GET")
  const answer: unknown = await response.json()
  if (!isRecord(answer) || typeof answer.publicKey !== "string") throw webPushClientErrors.WEB_PUSH_REQUEST_REFUSED({ status: response.status })
  return answer.publicKey
}

function sameKey(subscription: PushSubscription, publicKey: string) {
  const bytes = new Uint8Array(subscription.options.applicationServerKey ?? new ArrayBuffer())
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "") === publicKey
}

export interface WebPushClient {
  /** Whether this browser gets notifications. It asks the server, so it is right after a sign-in as another user. */
  status: () => Promise<WebPushStatus>
  /** Asks for permission and saves this browser. Call it from a click: browsers ignore the question otherwise. */
  subscribe: () => Promise<WebPushStatus>
  /** Stops the notifications of this browser. */
  unsubscribe: () => Promise<WebPushStatus>
}

/** Notifications of this browser. A request that the server refuses throws, such as `subscribe()` of a signed-out user. */
export const webPush: WebPushClient = {
  async status() {
    const blocked = unavailable()
    if (blocked) return blocked
    const subscription = Notification.permission === "granted" ? await current() : null
    return subscription && await isSaved(subscription) && sameKey(subscription, await readPublicKey()) ? "on" : "off"
  },
  async subscribe() {
    const blocked = unavailable()
    if (blocked) return blocked
    if (Notification.permission === "default") await Notification.requestPermission()
    if (Notification.permission !== "granted") return unavailable() ?? "off"
    const publicKey = await readPublicKey()
    const { pushManager } = await activeRegistration()
    let subscription = await pushManager.getSubscription()
    if (subscription && !(sameKey(subscription, publicKey) && await isSaved(subscription))) {
      await request("subscription", "DELETE", { endpoint: subscription.endpoint })
      await subscription.unsubscribe()
      subscription = null
    }
    subscription ??= await pushManager.subscribe({ applicationServerKey: publicKey, userVisibleOnly: true })
    await request("subscription", "POST", subscription)
    return "on"
  },
  async unsubscribe() {
    const blocked = unavailable()
    if (blocked) return blocked
    const subscription = await current()
    if (subscription) {
      await request("subscription", "DELETE", { endpoint: subscription.endpoint })
      await subscription.unsubscribe()
    }
    return "off"
  },
}
