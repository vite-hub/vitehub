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
  let binary = ""
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")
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

async function hmac(key: Bytes, data: Bytes) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data))
}

async function generateKeyPair(name: "ECDH" | "ECDSA", usages: KeyUsage[]): Promise<CryptoKeyPair> {
  // SAFETY: Web Crypto returns a single key for symmetric algorithms only, and both names are elliptic-curve algorithms.
  return await crypto.subtle.generateKey({ name, namedCurve: "P-256" }, true, usages) as CryptoKeyPair
}

/** A new VAPID key pair. */
export async function generateVapidKeys() {
  const pair = await generateKeyPair("ECDSA", ["sign", "verify"])
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey)
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))
  return { publicKey: toBase64Url(raw), privateKey: jwk.d! }
}

/** The `Authorization` header that proves this server sent the push: a 12-hour ES256 JWT for the endpoint's origin. */
export async function vapidAuthorization(endpoint: string, vapid: VapidKeys, now = Date.now()) {
  const raw = fromBase64Url(vapid.publicKey)
  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: "EC", crv: "P-256", d: vapid.privateKey, x: toBase64Url(raw.slice(1, 33)), y: toBase64Url(raw.slice(33, 65)), ext: true },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  )
  const part = (value: object) => toBase64Url(enc.encode(JSON.stringify(value)))
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: vapid.subject })}`
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(unsigned)))
  return `vapid t=${unsigned}.${toBase64Url(signature)}, k=${vapid.publicKey}`
}

/**
 * Encrypts `payload` for one subscription as a single aes128gcm record (RFC 8291). Each call makes a new key pair and
 * salt; `fixed` sets them, for the RFC's test vector.
 */
export async function encryptPayload(subscription: Pick<PushSubscriptionKeys, "p256dh" | "auth">, payload: Bytes, fixed?: { keys: CryptoKeyPair, salt: Bytes }) {
  const uaPublic = fromBase64Url(subscription.p256dh)
  const authSecret = fromBase64Url(subscription.auth)
  const local = fixed?.keys ?? await generateKeyPair("ECDH", ["deriveBits"])
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", local.publicKey))
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, [])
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
  const prkKey = await hmac(input.authSecret, input.ecdhSecret)
  const ikm = await hmac(prkKey, concat(enc.encode("WebPush: info\0"), input.uaPublic, input.asPublic, new Uint8Array([1])))
  const prk = await hmac(input.salt, ikm)
  const cek = (await hmac(prk, enc.encode("Content-Encoding: aes128gcm\0\x01"))).slice(0, 16)
  const nonce = (await hmac(prk, enc.encode("Content-Encoding: nonce\0\x01"))).slice(0, 12)
  return { cek, nonce }
}

const pushServices = /^(?:fcm\.googleapis\.com|jmt17\.google\.com|(?:.+\.)?push\.services\.mozilla\.com|(?:.+\.)?push\.apple\.com|.+\.notify\.windows\.com)$/

/** Whether the subscription has valid keys and an endpoint on the push service of a browser. */
export function isPushSubscription({ endpoint, p256dh, auth }: PushSubscriptionKeys): boolean {
  try {
    const { protocol, hostname, port, username } = new URL(endpoint)
    const key = fromBase64Url(p256dh)
    return protocol === "https:" && !port && !username && endpoint.length <= 1000 && pushServices.test(hostname)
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
export async function sendWebPush(subscription: PushSubscriptionKeys, payload: Bytes, vapid: VapidKeys, ttlSeconds: number): Promise<Response> {
  const body = await encryptPayload(subscription, payload)
  return fetch(subscription.endpoint, {
    method: "POST",
    headers: {
      "authorization": await vapidAuthorization(subscription.endpoint, vapid),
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

