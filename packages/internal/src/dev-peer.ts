/** The request header that carries the evidence from the front process to the worker. */
export const viteHubDevPeerHeader = "x-vitehub-dev-peer"

/** The environment variable that carries the per-process key from the front process to the worker. */
export const viteHubDevPeerKeyEnv = "VITEHUB_DEV_PEER_KEY"

/** How long evidence stays valid. A dev worker that is still starting can hold a request for some seconds. */
export const viteHubDevPeerMaxAgeMs = 60_000
const futureSkewMs = 5_000

const version = "v1"
const evidencePattern = /^v1\.(\d{13})\.([\w-]{22})\.([\w-]{43})$/
const encoder = new TextEncoder()

type HmacKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>

interface DevPeerState {
  key?: string
  inherited?: string
  keys: Map<string, Promise<HmacKey>>
  nonces: Map<string, number>
  verified: WeakMap<Request, boolean>
}

const stateKey = Symbol.for("vitehub.dev-peer")
// SAFETY: This module owns the symbol slot. Bundled copies of it in one process share the state through the slot.
const scope = globalThis as typeof globalThis & { [stateKey]?: DevPeerState }
const state: DevPeerState = scope[stateKey] ??= { keys: new Map(), nonces: new Map(), verified: new WeakMap() }

function base64url(bytes: Uint8Array): string {
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")
}

function fromBase64url(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/"))
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

function random(length: number): string {
  return base64url(crypto.getRandomValues(new Uint8Array(length)))
}

function importKey(key: string): Promise<HmacKey> {
  let imported = state.keys.get(key)
  if (!imported) {
    imported = crypto.subtle.importKey("raw", encoder.encode(key), { hash: "SHA-256", name: "HMAC" }, false, ["sign", "verify"])
    state.keys.set(key, imported)
  }
  return imported
}

function pathnameOf(path: string): string {
  return new URL(`http://localhost${path}`).pathname
}

function payload(method: string, path: string, timestamp: string, nonce: string): Uint8Array<ArrayBuffer> {
  return encoder.encode(`vitehub-dev-peer\n${version}\n${method.toUpperCase()}\n${pathnameOf(path)}\n${timestamp}\n${nonce}`)
}

/** Whether a socket address is a loopback address. A missing address, such as a Unix socket peer, is not. */
export function isViteHubLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false
  const v4 = address.toLowerCase().startsWith("::ffff:") ? address.slice(7) : address
  return v4 === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v4)
}

/**
 * The key of this process, created on the first call and written to `process.env` so a dev worker that starts later
 * inherits it. A value that the process inherited, for example from a parent process or a shell, is replaced.
 * Call it only in the front process of a development server.
 */
export function useViteHubDevPeerKey(): string {
  state.key ??= random(32)
  process.env[viteHubDevPeerKeyEnv] = state.key
  return state.key
}

/**
 * The key that this process verifies with: its own key in the front process, or the key that a dev worker inherited
 * from its front process. `undefined` when no front process set one.
 *
 * A dev worker removes the key from its `process.env` on the first read, so a child process that the app starts, such
 * as a shell command of an Agent, does not inherit it. The module also reads once when it loads.
 */
export function readViteHubDevPeerKey(): string | undefined {
  const env = globalThis.process?.env
  const value = env?.[viteHubDevPeerKeyEnv]
  if (state.key && value === state.key) return state.key
  if (env && value !== undefined) {
    Reflect.deleteProperty(env, viteHubDevPeerKeyEnv)
    state.inherited = typeof value === "string" && value.length >= 32 ? value : undefined
  }
  return state.inherited
}

/** Create the evidence for one request that came from a loopback socket. */
export async function signViteHubDevPeer(key: string, request: { method: string, path: string }, now = Date.now()): Promise<string> {
  const timestamp = String(Math.trunc(now)).padStart(13, "0")
  const nonce = random(16)
  const signature = await crypto.subtle.sign("HMAC", await importKey(key), payload(request.method, request.path, timestamp, nonce))
  return `${version}.${timestamp}.${nonce}.${base64url(new Uint8Array(signature))}`
}

function forgetExpiredNonces(now: number): void {
  for (const [nonce, expires] of state.nonces) if (expires <= now) state.nonces.delete(nonce)
}

/**
 * Whether `request` carries valid evidence from the front process: signed with `key`, for this method and path, not
 * older than {@link viteHubDevPeerMaxAgeMs}, and not used by another request. A second check of the same `Request`
 * object gives the same answer. Missing, malformed, tampered, expired, and replayed evidence gives `false`.
 */
export async function verifyViteHubDevPeer(request: Request, key: string, now = Date.now()): Promise<boolean> {
  const known = state.verified.get(request)
  if (known !== undefined) return known
  const verified = await verify(request, key, now)
  state.verified.set(request, verified)
  return verified
}

async function verify(request: Request, key: string, now: number): Promise<boolean> {
  const match = evidencePattern.exec(request.headers.get(viteHubDevPeerHeader) ?? "")
  if (!match) return false
  const [, timestamp = "", nonce = "", signature = ""] = match
  const issued = Number(timestamp)
  if (issued < now - viteHubDevPeerMaxAgeMs || issued > now + futureSkewMs) return false
  forgetExpiredNonces(now)
  if (state.nonces.has(nonce)) return false
  const bytes = fromBase64url(signature)
  if (base64url(bytes) !== signature) return false
  const path = new URL(request.url).pathname
  if (!await crypto.subtle.verify("HMAC", await importKey(key), bytes, payload(request.method, path, timestamp, nonce))) return false
  if (state.nonces.has(nonce)) return false
  state.nonces.set(nonce, issued + viteHubDevPeerMaxAgeMs + futureSkewMs)
  return true
}

/**
 * Whether a development request came from this machine. The socket or signed front-process evidence proves the peer.
 * - A dev server whose front process signs loopback requests gives its worker a key. The worker then trusts only
 *   that evidence, because its own peer is the proxy of the front process.
 * - Without a key, require a loopback `remoteAddress` from the host adapter and no forwarding headers. An unknown
 *   peer is refused. A signed request can carry forwarding headers that Nitro's own proxy added after signing.
 */
export async function isViteHubLoopbackPeer(request: Request, remoteAddress: string | undefined): Promise<boolean> {
  if (remoteAddress && !isViteHubLoopbackAddress(remoteAddress)) return false
  const key = readViteHubDevPeerKey()
  return key ? verifyViteHubDevPeer(request, key) : isViteHubLoopbackAddress(remoteAddress) && !isViteHubForwardedRequest(Object.fromEntries(request.headers))
}

interface DevPeerEvent {
  req?: { headers: Headers }
  runtime?: { node?: { req?: DevPeerNodeRequest } }
}

interface DevPeerNodeRequest {
  headers: Record<string, string | string[] | undefined>
  method?: string
  socket?: { remoteAddress?: string }
  url?: string
}

const forwardingHeaders = new Set([
  "cdn-loop",
  "fastly-client-ip",
  "fly-client-ip",
  "forwarded",
  "true-client-ip",
  "via",
  "x-client-ip",
  "x-cluster-client-ip",
  "x-original-forwarded-for",
  "x-real-ip",
  "x-vercel-forwarded-for",
])
const forwardingHeaderPrefixes = ["x-forwarded-", "cf-", "ngrok-", "tailscale-"]

/**
 * Whether a request carries a header that a proxy, a tunnel, or a CDN adds for the client that it forwards. The front
 * process signs no such request, because it came from somewhere else through a program on this machine.
 */
export function isViteHubForwardedRequest(headers: Record<string, unknown>): boolean {
  return Object.keys(headers).some((name) => {
    const lower = name.toLowerCase()
    return forwardingHeaders.has(lower) || forwardingHeaderPrefixes.some(prefix => lower.startsWith(prefix))
  })
}

/** Whether a `Host` header names this machine: `localhost`, a `.localhost` name, a `127.0.0.0/8` address, or `[::1]`. */
export function isViteHubLoopbackHost(host: string | undefined): boolean {
  if (!host || /[/?#@\\]/.test(host)) return false
  let name: string
  try {
    name = new URL(`http://${host}`).hostname
  }
  catch { return false }
  return name === "localhost" || name.endsWith(".localhost") || name === "[::1]" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(name)
}

function takeSignableRequest(node: DevPeerNodeRequest): { method: string, path: string } | undefined {
  delete node.headers[viteHubDevPeerHeader]
  if (!isViteHubLoopbackAddress(node.socket?.remoteAddress) || !node.method || !node.url?.startsWith("/")) return
  const authority = node.headers[":authority"]
  if (authority !== undefined && node.headers.host !== undefined && node.headers.host !== authority) return
  const host = authority ?? node.headers.host
  if (typeof host !== "string" || !isViteHubLoopbackHost(host) || isViteHubForwardedRequest(node.headers)) return
  return { method: node.method, path: node.url }
}

/**
 * The Nitro dev handler that runs in the front process before Nitro forwards a request to its worker. It never
 * answers a request itself.
 */
export async function viteHubDevPeerDevHandler(event: DevPeerEvent): Promise<void> {
  const node = event.runtime?.node?.req
  const web = node ? event.req?.headers : undefined
  web?.delete(viteHubDevPeerHeader)
  if (!node) return
  const request = takeSignableRequest(node)
  if (!request) return
  const evidence = await signViteHubDevPeer(useViteHubDevPeerKey(), request)
  node.headers[viteHubDevPeerHeader] = evidence
  web?.set(viteHubDevPeerHeader, evidence)
}

/**
 * Sign a WebSocket upgrade in the front process. Nitro 3 dev servers hand an upgrade to the worker without
 * their dev handlers, and Node calls `upgrade` listeners one after another without waiting, so this signs at once with
 * `node:crypto`. It signs only in a process that {@link addViteHubDevPeerDevHandler} gave a key.
 */
export function viteHubDevPeerUpgradeListener(req: DevPeerNodeRequest): void {
  const request = takeSignableRequest(req)
  const hmac = globalThis.process?.getBuiltinModule?.("node:crypto")?.createHmac
  if (!request || !state.key || !hmac) return
  const timestamp = String(Date.now()).padStart(13, "0")
  const nonce = random(16)
  const signature = hmac("sha256", state.key).update(payload(request.method, request.path, timestamp, nonce)).digest()
  req.headers[viteHubDevPeerHeader] = `${version}.${timestamp}.${nonce}.${base64url(new Uint8Array(signature))}`
}

/** The parts of a Node HTTP server that {@link addViteHubDevPeerUpgradeSigner} uses. */
export interface ViteHubDevPeerUpgradeServer {
  listeners(event: "upgrade"): readonly unknown[]
  prependListener(event: "upgrade", listener: typeof viteHubDevPeerUpgradeListener): unknown
}

/** Run {@link viteHubDevPeerUpgradeListener} before every other `upgrade` listener of a dev server, once. */
export function addViteHubDevPeerUpgradeSigner(server: ViteHubDevPeerUpgradeServer): void {
  if (!server.listeners("upgrade").includes(viteHubDevPeerUpgradeListener)) server.prependListener("upgrade", viteHubDevPeerUpgradeListener)
}

const devHandlerMark = Symbol.for("vitehub.dev-peer.dev-handler")
const devHandler = Object.assign(viteHubDevPeerDevHandler, { [devHandlerMark]: true })

/**
 * Put the dev handler first in Nitro's `devHandlers`, once, and create the key of this process. Call it while Nitro
 * is configured for development, before its worker starts.
 */
export function addViteHubDevPeerDevHandler(devHandlers: Array<{ handler?: unknown, route?: string }>): void {
  useViteHubDevPeerKey()
  const index = devHandlers.findIndex(entry => typeof entry.handler === "function" && devHandlerMark in entry.handler)
  if (index !== -1) devHandlers.splice(index, 1)
  devHandlers.unshift({ handler: devHandler })
}

readViteHubDevPeerKey()
