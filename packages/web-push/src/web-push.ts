/**
 * Web Push with Web Crypto only, so it runs on Cloudflare Workers and Node alike: VAPID (RFC 8292) signs who sends,
 * and aes128gcm (RFC 8291) encrypts the payload for the browser's subscription keys.
 */

export interface PushSubscriptionKeys {
  endpoint: string
  /** The browser's P-256 public key, base64url, 65 bytes uncompressed. */
  p256dh: string
  /** The browser's auth secret, base64url, 16 bytes. */
  auth: string
}

export interface VapidKeys {
  /** base64url of the 65-byte uncompressed P-256 public key, the `applicationServerKey` of the browser. */
  publicKey: string
  /** base64url of the 32-byte private scalar. */
  privateKey: string
  /** `mailto:` or `https:` contact for the push service. */
  subject: string
}

const enc = new TextEncoder()

type Bytes = Uint8Array<ArrayBuffer>

export function toBase64Url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")
}

export function fromBase64Url(text: string): Bytes {
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(text.length / 4) * 4, "="))
  return Uint8Array.from(binary, c => c.charCodeAt(0))
}

function concat(...parts: Bytes[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

function importSecret(secret: Bytes) {
  return crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"])
}

async function hkdf(key: CryptoKey, salt: Bytes, info: Bytes, length: number) {
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8))
}

function importUserAgentKey(raw: Bytes) {
  return crypto.subtle.importKey("raw", raw, { name: "ECDH", namedCurve: "P-256" }, false, [])
}

/** A new VAPID key pair. */
export async function generateVapidKeys() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey)
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))
  return { publicKey: toBase64Url(raw), privateKey: jwk.d! }
}

/** Gives the `Authorization` header that proves this server sent the push: a 12-hour ES256 JWT for the endpoint's origin. */
export type VapidSigner = (endpoint: string) => Promise<string>

const jwtLifetimeSeconds = 12 * 3600
const jwtCacheMs = 3_600_000

/** Imports the key once and caches each push service's JWT for an hour, well inside its 12-hour expiry. */
export async function createVapidSigner({ privateKey, publicKey, subject }: VapidKeys): Promise<VapidSigner> {
  const raw = fromBase64Url(publicKey)
  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: "EC", crv: "P-256", d: privateKey, x: toBase64Url(raw.slice(1, 33)), y: toBase64Url(raw.slice(33, 65)), ext: true },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  )
  const part = (value: object) => toBase64Url(enc.encode(JSON.stringify(value)))
  const header = part({ typ: "JWT", alg: "ES256" })
  const sign = async (origin: string, now: number) => {
    const unsigned = `${header}.${part({ aud: origin, exp: Math.floor(now / 1000) + jwtLifetimeSeconds, sub: subject })}`
    const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(unsigned)))
    return `vapid t=${unsigned}.${toBase64Url(signature)}, k=${publicKey}`
  }
  const signed = new Map<string, { createdAt: number, expiresAt: number, value: Promise<string> }>()
  return (endpoint) => {
    const { origin } = new URL(endpoint)
    const now = Date.now()
    const cached = signed.get(origin)
    if (cached && now >= cached.createdAt && now < cached.expiresAt) return cached.value
    if (signed.size >= 64) signed.clear()
    const value = sign(origin, now)
    const entry = { createdAt: now, expiresAt: now + jwtCacheMs, value }
    signed.set(origin, entry)
    value.catch(() => {
      if (signed.get(origin) === entry) signed.delete(origin)
    })
    return value
  }
}

/**
 * Encrypts `payload` for one subscription as a single aes128gcm record (RFC 8291). Each call makes a new key pair and
 * salt; `fixed` sets them, for the RFC's test vector.
 */
export async function encryptPayload(subscription: Pick<PushSubscriptionKeys, "p256dh" | "auth">, payload: Bytes, fixed?: { keys: CryptoKeyPair, salt: Bytes }) {
  const uaPublic = fromBase64Url(subscription.p256dh)
  const authSecret = fromBase64Url(subscription.auth)
  const local = fixed?.keys ?? await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", local.publicKey))
  const uaKey = await importUserAgentKey(uaPublic)
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, local.privateKey, 256))
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16))
  const { cek, nonce } = await contentKeys({ ecdhSecret, authSecret, uaPublic, asPublic, salt })
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"])
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, concat(payload, new Uint8Array([2]))))
  const recordSize = new Uint8Array(4)
  new DataView(recordSize.buffer).setUint32(0, 4096)
  return concat(salt, recordSize, new Uint8Array([asPublic.length]), asPublic, ciphertext)
}

/** The content key and nonce of RFC 8291 section 3.4. Exported so tests can decrypt what `encryptPayload` wrote. */
export async function contentKeys(input: { ecdhSecret: Bytes, authSecret: Bytes, uaPublic: Bytes, asPublic: Bytes, salt: Bytes }) {
  const secret = await hkdf(await importSecret(input.ecdhSecret), input.authSecret, concat(enc.encode("WebPush: info\0"), input.uaPublic, input.asPublic), 32)
  const key = await importSecret(secret)
  const cek = await hkdf(key, input.salt, enc.encode("Content-Encoding: aes128gcm\0"), 16)
  const nonce = await hkdf(key, input.salt, enc.encode("Content-Encoding: nonce\0"), 12)
  return { cek, nonce }
}

const pushEndpoint = /^https:\/\/(?:fcm\.googleapis\.com|jmt17\.google\.com|(?:[^/@]+\.)?push\.services\.mozilla\.com|(?:[^/@]+\.)?push\.apple\.com|[^/@]+\.notify\.windows\.com)\/[^#]*$/

/**
 * Whether the subscription has valid keys and an endpoint on the push service of a browser. Browsers and push services
 * give the endpoint as a serialized URL, so any other spelling is refused: it would save one device as several rows.
 */
export async function isPushSubscription({ endpoint, p256dh, auth }: PushSubscriptionKeys): Promise<boolean> {
  try {
    const key = fromBase64Url(p256dh)
    await importUserAgentKey(key)
    return pushEndpoint.test(endpoint) && new URL(endpoint).href === endpoint && endpoint.length <= 1000
      && key.length === 65 && key[0] === 4 && fromBase64Url(auth).length === 16
  }
  catch {
    return false
  }
}

/** What fits in the 4096-byte body every push service takes: 86 bytes of header, 1 delimiter and a 16-byte tag. */
export const maxPayloadBytes = 4096 - 86 - 17

/**
 * Sends one push. The push service answers 201 when it took the message, and 404 or 410 when the subscription is gone,
 * which the caller should delete.
 */
export async function sendWebPush(subscription: PushSubscriptionKeys, payload: Bytes, authorize: VapidSigner, ttlSeconds: number): Promise<Response> {
  const body = await encryptPayload(subscription, payload)
  return fetch(subscription.endpoint, {
    method: "POST",
    headers: {
      "authorization": await authorize(subscription.endpoint),
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      "ttl": String(ttlSeconds),
      "urgency": "high",
    },
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  })
}

