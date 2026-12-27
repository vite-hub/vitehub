/**
 * Web Push from the server to the browsers and apps of a user.
 *
 * - A push service can answer 410 for a subscription made less than a second ago and take the next push, so `send` tries
 *   a new subscription once more before it removes the row.
 * - Mozilla answers 401 after a VAPID key change, which is no proof that the subscription is gone. The browser client
 *   removes the old row when it subscribes again.
 * - A subscription comes from the client, so `save` takes the push services of the browsers only. Otherwise a user could
 *   make the server call any host.
 * - The subscription keys sit next to the VAPID key in the Database. Sealing the VAPID key keeps a copy of the Database
 *   from being enough to send. A private key that an app's own migration copied in plain text is sealed on first use.
 */
import { parseDuration, toResultError } from "@vite-hub/runtime"

import { webPushErrors } from "./errors.ts"
import { createWebPushStore, isMissingWebPushTable } from "./store.ts"
import { createVapidSigner, generateVapidKeys, isPushSubscription, maxPayloadBytes, sendWebPush } from "./web-push.ts"

import type { Result } from "@vite-hub/runtime"
import type { WebPushDatabase, StoredKeys, StoredSubscription } from "./store.ts"
import type { WebPush, WebPushErrorCode, WebPushMessage, WebPushOwner, WebPushSendOptions, WebPushSubscriptionInput } from "./types.ts"
import type { VapidSigner } from "./web-push.ts"

const encoder = new TextEncoder()
const sealPurpose = "web-push:vapid"
const plainPrivateKey = /^[\w-]{43}$/
const settlingMs = 60_000
const maxParallelSends = 50

export interface CreateWebPushOptions {
  database: () => WebPushDatabase
  /** `seal()` and `unseal()` of Env. */
  seal: (purpose: string, value: unknown) => Promise<string>
  unseal: (purpose: string, sealed: string) => Promise<Result<unknown, string>>
  /** The ids of the live Auth sessions of a user. Without it, no subscription ends with a session. */
  sessions?: (user: string, event: unknown) => Promise<readonly string[]>
  /** The `https:` or `mailto:` contact that push services see. */
  subject: () => string
}

/** `WebPush` and what only the browser route calls. */
export interface WebPushInstance extends WebPush {
  has: (endpoint: string, user: string, session: string) => Promise<Result<boolean, WebPushErrorCode>>
  removeEndpoint: (endpoint: string, user: string) => Promise<Result<void, WebPushErrorCode>>
}

const isGone = (response?: Response) => response?.status === 404 || response?.status === 410

function encodeMessage({ to: _to, ttl = "1d", data, ...notification }: WebPushMessage) {
  const invalid = (issue: string, cause?: unknown) => webPushErrors.WEB_PUSH_MESSAGE_INVALID({ issue, cause })
  if (!notification.title && !data) throw invalid("it has no `title` and no `data`.")
  let payload: Uint8Array<ArrayBuffer>
  try {
    payload = encoder.encode(JSON.stringify({ ...data, ...notification }))
  }
  catch (cause) {
    throw invalid("its `data` is not JSON.", cause)
  }
  if (payload.length > maxPayloadBytes) throw invalid(`it has ${payload.length} bytes, and a push service takes ${maxPayloadBytes}.`)
  try {
    return { payload, ttlSeconds: Math.round(parseDuration(ttl, "ttl") / 1000) }
  }
  catch (cause) {
    throw invalid(`\`ttl\` is ${JSON.stringify(ttl)}.`, cause)
  }
}

/** Creates Web Push over a Drizzle Database, for a script or a test. In an app, import `webPush`. */
export function createWebPush({ database, seal, sessions, subject, unseal }: CreateWebPushOptions): WebPushInstance {
  const store = createWebPushStore(database)
  let cachedSigner: { key: string, signer: Promise<VapidSigner> } | undefined

  const run = async <T>(action: string, task: () => Promise<T>): Promise<Result<T, WebPushErrorCode>> => {
    try {
      return [undefined, await task()]
    }
    catch (cause) {
      if (webPushErrors.is(cause)) return [toResultError(cause), undefined]
      return [isMissingWebPushTable(cause) ? webPushErrors.WEB_PUSH_TABLES_MISSING({ cause }) : webPushErrors.WEB_PUSH_OPERATION_FAILED({ action, cause }), undefined]
    }
  }

  const storedKeys = async (): Promise<StoredKeys> => {
    const stored = await store.readKeys()
    if (stored) return stored
    const { privateKey, publicKey } = await generateVapidKeys()
    await store.addKeys({ publicKey, privateKey: await seal(sealPurpose, privateKey) })
    return (await store.readKeys())!
  }

  const vapidSigner = async (): Promise<VapidSigner> => {
    const stored = await storedKeys()
    const contact = subject()
    let sealedPrivateKey = stored.privateKey
    let plainKey: string | undefined
    if (plainPrivateKey.test(sealedPrivateKey)) {
      plainKey = sealedPrivateKey
      sealedPrivateKey = await seal(sealPurpose, plainKey)
      await store.sealKeys(plainKey, sealedPrivateKey)
    }
    const cacheKey = `${stored.publicKey}\0${sealedPrivateKey}\0${contact}`
    if (cachedSigner?.key === cacheKey) return await cachedSigner.signer
    const create = async () => {
      const privateKey = plainKey ?? await (async () => {
        const [error, opened] = await unseal(sealPurpose, sealedPrivateKey)
        if (error || typeof opened !== "string") throw webPushErrors.WEB_PUSH_KEYS_UNREADABLE({ cause: error })
        return opened
      })()
      return await createVapidSigner({ publicKey: stored.publicKey, privateKey, subject: contact })
    }
    const entry = { key: cacheKey, signer: create() }
    cachedSigner = entry
    entry.signer.catch(() => {
      if (cachedSigner === entry) cachedSigner = undefined
    })
    return await entry.signer
  }

  const live = async (rows: StoredSubscription[], user: string, event: unknown): Promise<StoredSubscription[]> => {
    if (!sessions || !rows.some(row => row.session)) return rows
    const open = await sessions(user, event)
    const ended = rows.filter(row => row.session && !open.includes(row.session))
    await Promise.all(ended.map(row => store.removeUnchanged(row).catch(() => console.error("[vitehub] Web Push could not remove the subscription of an ended session"))))
    return rows.filter(row => !ended.includes(row))
  }

  return {
    publicKey: () => run("read its public key", async () => (await storedKeys()).publicKey),
    save: ({ endpoint, keys }: WebPushSubscriptionInput, { device, session, user }: WebPushOwner) => run("save the subscription", async () => {
      const subscription = { endpoint, p256dh: keys.p256dh, auth: keys.auth }
      if (!await isPushSubscription(subscription)) throw webPushErrors.WEB_PUSH_SUBSCRIPTION_INVALID()
      await store.save({ ...subscription, user, session: session ?? null, device: device ?? null, createdAt: Date.now() })
    }),
    remove: target => run("remove the subscriptions", () => store.remove(target)),
    has: (endpoint, user, session) => run("read the subscription", () => store.has(endpoint, user, session)),
    removeEndpoint: (endpoint, user) => run("remove the subscription", () => store.removeEndpoint(endpoint, user)),
    send: (message, { event }: WebPushSendOptions = {}) => run("send the message", async () => {
      const { payload, ttlSeconds } = encodeMessage(message)
      const report = { sent: 0, gone: 0, failed: 0 }
      const rows = await live(await store.find(message.to), message.to.user, event)
      if (!rows.length) return report
      const authorize = await vapidSigner()
      for (let start = 0; start < rows.length; start += maxParallelSends) {
        const wave = rows.slice(start, start + maxParallelSends)
        let liveWave = wave
        if (start > 0) {
          try {
            liveWave = await live(wave, message.to.user, event)
          }
          catch {
            liveWave = wave.filter(row => !row.session)
            report.failed += wave.length - liveWave.length
            console.error("[vitehub] Web Push could not verify the sessions")
          }
        }
        if (!liveWave.length) continue
        let ready: StoredSubscription[]
        try {
          const stillUnchanged = await store.unchangedBatch(liveWave)
          ready = liveWave.filter(row => stillUnchanged.has(row.endpoint))
        }
        catch {
          report.failed += liveWave.length
          console.error("[vitehub] Web Push could not verify the subscriptions")
          continue
        }
        await Promise.all(ready.map(async (row) => {
          const post = () => sendWebPush(row, payload, authorize, ttlSeconds)
          try {
            let response = await post()
            if (isGone(response) && Date.now() - row.createdAt < settlingMs) {
              await new Promise(resolve => setTimeout(resolve, 1000))
              if (row.session && !(await live([row], row.user, event)).length) {
                report.gone++
                return
              }
              if (!await store.unchanged(row)) {
                report.gone++
                return
              }
              response = await post()
            }
            if (response.ok) report.sent++
            else if (isGone(response)) {
              await store.removeUnchanged(row)
              report.gone++
            }
            else {
              report.failed++
              console.error(`[vitehub] Web Push could not reach a device: ${new URL(row.endpoint).host} answered ${response.status}`)
            }
          }
          catch {
            report.failed++
            console.error("[vitehub] Web Push could not reach a device")
          }
        }))
      }
      return report
    }),
  }
}
