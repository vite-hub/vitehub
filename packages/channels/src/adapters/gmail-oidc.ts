import * as v from "valibot"

import { channelErrors } from "../error-diagnostics.ts"
import { decodeBase64Url, decodeBase64UrlBytes } from "./gmail-body.ts"

const googleCertsUrl = "https://www.googleapis.com/oauth2/v3/certs"
const googleIssuers = new Set(["https://accounts.google.com", "accounts.google.com"])
const requestTimeoutMs = 30_000
const clockSkewMs = 60_000

const jwkSchema = v.object({ e: v.string(), kid: v.string(), kty: v.literal("RSA"), n: v.string() })
const jwksSchema = v.object({ keys: v.array(v.looseObject({ kid: v.optional(v.string()), kty: v.optional(v.string()) })) })
const jwtHeaderSchema = v.object({ alg: v.string(), kid: v.optional(v.string()) })
const oidcClaimsSchema = v.object({
  aud: v.union([v.string(), v.array(v.string())]),
  email: v.optional(v.string()),
  email_verified: v.optional(v.boolean()),
  exp: v.number(),
  iat: v.optional(v.number()),
  iss: v.string(),
})

type GoogleJwk = v.InferOutput<typeof jwkSchema>
type ImportedCryptoKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>

interface CachedGoogleKeys {
  cryptoKeys: Map<string, Promise<ImportedCryptoKey>>
  expiresAt: number
  fetchedAt: number
  keys: GoogleJwk[]
}

const googleKeyCaches = new WeakMap<typeof fetch, CachedGoogleKeys>()
const googleKeyInFlight = new WeakMap<typeof fetch, Promise<CachedGoogleKeys>>()
const oidcTextEncoder = new TextEncoder()

async function responseJson(response: Response): Promise<unknown> {
  const text = await response.text()
  if (!text) return undefined
  try {
    return JSON.parse(text)
  }
  catch {
    return undefined
  }
}

function googleJwkCacheKey(key: GoogleJwk): string {
  return `${key.kid}\0${key.n}\0${key.e}`
}

function importGoogleCryptoKey(cache: CachedGoogleKeys, key: GoogleJwk): Promise<ImportedCryptoKey> {
  const cacheKey = googleJwkCacheKey(key)
  const cached = cache.cryptoKeys.get(cacheKey)
  if (cached) return cached
  const imported = crypto.subtle.importKey(
    "jwk",
    { alg: "RS256", e: key.e, ext: true, kty: "RSA", n: key.n },
    { hash: "SHA-256", name: "RSASSA-PKCS1-v1_5" },
    false,
    ["verify"],
  )
  cache.cryptoKeys.set(cacheKey, imported)
  imported.catch(() => {
    if (cache.cryptoKeys.get(cacheKey) === imported) cache.cryptoKeys.delete(cacheKey)
  })
  return imported
}

async function googleKeys(fetchImpl: typeof fetch, refresh: boolean): Promise<CachedGoogleKeys> {
  const cached = googleKeyCaches.get(fetchImpl)
  if (cached && (refresh ? Date.now() - cached.fetchedAt < 60_000 : cached.expiresAt > Date.now())) return cached
  const pending = googleKeyInFlight.get(fetchImpl)
  if (pending) return await pending
  const fetchPromise = (async () => {
    const response = await fetchImpl(googleCertsUrl, { signal: AbortSignal.timeout(requestTimeoutMs) })
    const body = await responseJson(response)
    const parsed = v.safeParse(jwksSchema, body)
    if (!response.ok || !parsed.success) throw Object.assign(channelErrors.CHANNEL_GMAIL_CERTIFICATES_FAILED({ status: response.status }), { status: response.status })
    const keys = parsed.output.keys.flatMap((key) => {
      const jwk = v.safeParse(jwkSchema, key)
      return jwk.success ? [jwk.output] : []
    })
    const cryptoKeys = new Map<string, Promise<ImportedCryptoKey>>()
    if (cached) {
      for (const key of keys) {
        const cacheKey = googleJwkCacheKey(key)
        const existing = cached.cryptoKeys.get(cacheKey)
        if (existing) cryptoKeys.set(cacheKey, existing)
      }
    }
    const maxAge = Number(/max-age=(\d+)/.exec(response.headers.get("cache-control") || "")?.[1] || 3600)
    const next: CachedGoogleKeys = { cryptoKeys, expiresAt: Date.now() + maxAge * 1000, fetchedAt: Date.now(), keys }
    googleKeyCaches.set(fetchImpl, next)
    return next
  })()
  googleKeyInFlight.set(fetchImpl, fetchPromise)
  try {
    return await fetchPromise
  }
  finally {
    if (googleKeyInFlight.get(fetchImpl) === fetchPromise) googleKeyInFlight.delete(fetchImpl)
  }
}

function jsonSegment(segment: string): unknown {
  try {
    return JSON.parse(decodeBase64Url(segment))
  }
  catch {
    return undefined
  }
}

export interface GoogleOidcExpectation {
  audience: string
  fetch: typeof fetch
  serviceAccount: string
}

/**
 * Verifies the Google-signed OIDC token that Pub/Sub sends with a push request:
 * RS256 signature, issuer, audience, expiry, and the verified service account email.
 * Returns the reason when the token is not accepted.
 */
export async function verifyGoogleOidcToken(token: string, expected: GoogleOidcExpectation): Promise<string | undefined> {
  const [headerSegment, claimsSegment, signatureSegment, extra] = token.split(".")
  if (!headerSegment || !claimsSegment || !signatureSegment || extra !== undefined) return "malformed token"
  const header = v.safeParse(jwtHeaderSchema, jsonSegment(headerSegment))
  const claims = v.safeParse(oidcClaimsSchema, jsonSegment(claimsSegment))
  if (!header.success || !claims.success) return "malformed token"
  if (header.output.alg !== "RS256" || !header.output.kid) return "unsupported token algorithm"
  const kid = header.output.kid
  let keyCache = await googleKeys(expected.fetch, false)
  let key = keyCache.keys.find(candidate => candidate.kid === kid)
  if (!key) {
    keyCache = await googleKeys(expected.fetch, true)
    key = keyCache.keys.find(candidate => candidate.kid === kid)
  }
  if (!key) return "unknown signing key"
  let signature: Uint8Array<ArrayBuffer>
  try {
    signature = decodeBase64UrlBytes(signatureSegment)
  }
  catch {
    return "malformed token"
  }
  const cryptoKey = await importGoogleCryptoKey(keyCache, key)
  const signed = oidcTextEncoder.encode(`${headerSegment}.${claimsSegment}`)
  if (!await crypto.subtle.verify("RSASSA-PKCS1-v1_5", cryptoKey, signature, signed)) return "invalid signature"
  const { aud, email, email_verified: emailVerified, exp, iat, iss } = claims.output
  const now = Date.now()
  if (!googleIssuers.has(iss)) return "unexpected issuer"
  if (!(Array.isArray(aud) ? aud.includes(expected.audience) : aud === expected.audience)) return "unexpected audience"
  if (exp * 1000 <= now - clockSkewMs) return "expired token"
  if (iat !== undefined && iat * 1000 > now + clockSkewMs) return "token issued in the future"
  if (email !== expected.serviceAccount || emailVerified !== true) return "unexpected service account"
}

const pushInputSchema = v.object({
  payload: v.optional(v.unknown()),
  request: v.object({ headers: v.record(v.string(), v.string()) }),
})
const pushBodySchema = v.object({
  message: v.object({ data: v.string() }),
  subscription: v.string(),
})
const notificationSchema = v.object({
  emailAddress: v.string(),
  historyId: v.pipe(v.union([v.string(), v.number()]), v.transform(String), v.regex(/^\d+$/)),
})

export type GmailPushResult =
  | { emailAddress: string, historyId: string, ok: true }
  | { ok: false, reason: string, status: 400 | 401 | 503 }

export interface GmailPubSubSettings {
  pubsubAudience?: string
  pubsubServiceAccount?: string
  pubsubSubscription?: string
}

/** Authenticates a Pub/Sub push request and reads the Gmail notification from it. */
export async function readGmailPush(input: unknown, settings: GmailPubSubSettings, fetchImpl: typeof fetch): Promise<GmailPushResult> {
  const { pubsubAudience: audience, pubsubServiceAccount: serviceAccount, pubsubSubscription: subscription } = settings
  if (!audience || !serviceAccount || !subscription) {
    return { ok: false, reason: "Gmail push needs GMAIL_PUBSUB_AUDIENCE, GMAIL_PUBSUB_SERVICE_ACCOUNT, and GMAIL_PUBSUB_SUBSCRIPTION.", status: 503 }
  }
  const parsed = v.safeParse(pushInputSchema, input)
  if (!parsed.success) return { ok: false, reason: "Invalid Pub/Sub push request.", status: 400 }
  const token = /^Bearer (\S+)$/i.exec(parsed.output.request.headers.authorization || "")?.[1]
  if (!token) return { ok: false, reason: "Missing Pub/Sub OIDC token.", status: 401 }
  const rejected = await verifyGoogleOidcToken(token, { audience, fetch: fetchImpl, serviceAccount })
  if (rejected) return { ok: false, reason: `Invalid Pub/Sub OIDC token: ${rejected}.`, status: 401 }
  const body = v.safeParse(pushBodySchema, parsed.output.payload)
  if (!body.success || body.output.subscription !== subscription) return { ok: false, reason: "Unexpected Pub/Sub subscription.", status: 400 }
  let notification: unknown
  try {
    notification = JSON.parse(decodeBase64Url(body.output.message.data))
  }
  catch {
    return { ok: false, reason: "Invalid Gmail notification.", status: 400 }
  }
  const parsedNotification = v.safeParse(notificationSchema, notification)
  if (!parsedNotification.success) return { ok: false, reason: "Invalid Gmail notification.", status: 400 }
  return { emailAddress: parsedNotification.output.emailAddress, historyId: parsedNotification.output.historyId, ok: true }
}
