import { createHash } from "node:crypto"

export const PASSWORD = "abcd-efgh-ijkl-mnop"
export const DID = "did:plc:fakeaccount1"
export const OWNER = "did:plc:owner"
export const STRANGER = "did:plc:stranger"
export const HANDLE = "alice.test"
export const CREATED_AT = "2026-12-06T10:00:00.000Z"

export interface Hit { body: Buffer, contentType?: string, method: string, path: string, query: URLSearchParams }

export const postCid = "bafyreidfayvfuwqa7qlnopdjiqrxzs6blmoeu4rujcjtnci5beludirz2a"
export const blobCids = ["bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy", "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy", "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku"]

export const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url")

export function fakePds() {
  const hits: Hit[] = []
  const blobs = new Map<string, string>()
  const state = { notifications: [] as Array<Record<string, unknown>>, notificationTimeCursor: false, posts: 0, tokens: new Set<string>(), offline: false }
  const origin = "https://pds.test"
  const json = (status: number, body: unknown) => Response.json(body, { status })
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (state.offline) throw new TypeError("PDS offline")
    const request = new Request(input, init)
    const url = new URL(request.url)
    if (url.origin !== origin) throw new Error(`Unexpected PDS origin: ${url.origin}`)
    const contentType = request.headers.get("content-type") ?? undefined
    const hit: Hit = { body: Buffer.from(await request.arrayBuffer()), method: request.method, path: url.pathname.replace("/xrpc/", ""), query: url.searchParams, contentType }
    hits.push(hit)
    if (hit.path === "com.atproto.server.createSession") {
      const body: { password?: string } = JSON.parse(hit.body.toString())
      if (body.password !== PASSWORD) return json(401, { error: "AuthenticationRequired" })
      const exp = Math.floor(Date.now() / 1000) + 7200
      const accessJwt = `${encode({ alg: "HS256" })}.${encode({ exp, scope: "access", sub: DID })}.sig`
      state.tokens.add(accessJwt)
      return json(200, { accessJwt, refreshJwt: `${encode({ alg: "HS256" })}.${encode({ exp: exp + 86_400, scope: "refresh", sub: DID })}.sig`, did: DID, handle: HANDLE, active: true })
    }
    if (!state.tokens.has(request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "")) return json(400, { error: "ExpiredToken" })
    if (hit.path === "com.atproto.identity.resolveHandle") {
      return hit.query.get("handle") === "bob.test" ? json(200, { did: "did:plc:bob" }) : json(400, { error: "InvalidRequest" })
    }
    if (hit.path === "com.atproto.repo.uploadBlob") {
      const digest = createHash("sha256").update(hit.body).digest("hex")
      if (!blobs.has(digest)) blobs.set(digest, blobCids[blobs.size % blobCids.length]!)
      const cid = blobs.get(digest)
      return json(200, { blob: { $type: "blob", ref: { $link: cid }, mimeType: hit.contentType, size: hit.body.length } })
    }
    if (hit.path === "com.atproto.repo.createRecord") {
      state.posts += 1
      return json(200, { uri: `at://${DID}/app.bsky.feed.post/${state.posts}`, cid: postCid })
    }
    if (hit.path === "app.bsky.notification.listNotifications") {
      const reasons = hit.query.getAll("reasons")
      const items = state.notifications.filter(item => !reasons.length || reasons.includes(String(item.reason)))
      const cursor = hit.query.get("cursor")
      const limit = Number(hit.query.get("limit") ?? 50)
      if (state.notificationTimeCursor) {
        const remaining = cursor === null ? items : items.filter(item => String(item.indexedAt) < cursor)
        const page = remaining.slice(0, limit)
        return json(200, { notifications: page, ...(limit < remaining.length ? { cursor: page.at(-1)?.indexedAt } : {}) })
      }
      const offset = Number(cursor ?? 0)
      const page = items.slice(offset, offset + limit)
      return json(200, { notifications: page, ...(offset + limit < items.length ? { cursor: String(offset + limit) } : {}) })
    }
    return json(404, { error: "MethodNotImplemented" })
  }
  return { fetch, hits, origin, state }
}
