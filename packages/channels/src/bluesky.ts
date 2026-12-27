import { isRecord } from "@vite-hub/internal/object"
import { parseDuration, type Duration } from "@vite-hub/runtime"

import type { BlueskyApis, BlueskyPostRecord } from "@vite-hub/connections/bluesky"
import type { ConnectionClient } from "@vite-hub/connections"

import { blueskyCapabilities, type ChannelCapabilities } from "./capabilities.ts"
import type { ChannelEvent, ChannelFirehoseConnectOptions, ChannelFirehoseItem, ChannelPullOptions, ChannelPullPage, ChannelSendReceipt } from "./types.ts"
import { detectFacets, detectLinks, graphemeLength } from "./bluesky-facets.ts"
import { blueskyErrors } from "./error-diagnostics.ts"

type MaybePromise<T> = T | Promise<T>

async function loadConnections(): Promise<typeof import("@vite-hub/connections/server")> {
  try {
    return await import("@vite-hub/connections/server")
  }
  catch (cause) {
    throw blueskyErrors.BLUESKY_CONNECTIONS_LOAD_FAILED({ cause })
  }
}

/** The labels that a post can give itself. */
export type BlueskySelfLabel = "porn" | "sexual" | "nudity" | "graphic-media"

/** A link card: an external embed. `thumb` is at most 1 MB. */
export interface BlueskyLinkCard {
  uri: string
  title: string
  description?: string
  /** The preview image. A `Blob` carries its content type. */
  thumb?: Blob
}

export interface BlueskyImage {
  /** The image bytes. A `Blob` carries its content type. At most 1 MB. */
  data: Blob
  /** The text for people who cannot see the image. */
  alt: string
  aspectRatio?: { width: number, height: number }
}

interface BlueskyStrongRef {
  uri: string
  cid: string
}

/** A strong reference to the root and the parent of a thread. A mention event has the pair in `data.reply`. */
export interface BlueskyReplyRefs {
  root: BlueskyStrongRef
  parent: BlueskyStrongRef
}

/** A post that `send()` creates. A string is a post with text only. */
export interface BlueskyPost {
  /** At most 300 graphemes and 3,000 UTF-8 bytes. `https://` links and `@handle.domain` mentions become facets. */
  text: string
  /** A link card. Use it or `images`, not both. */
  card?: BlueskyLinkCard
  /** Up to 4 images. Use them or `card`, not both. */
  images?: BlueskyImage[]
  /** Self labels, such as `["porn"]`. */
  labels?: BlueskySelfLabel[]
  /** Makes the post a reply. */
  reply?: BlueskyReplyRefs
  langs?: string[]
  /** An ISO timestamp. Defaults to now. */
  createdAt?: string
}

export type BlueskyMessage = string | BlueskyPost

/** What a `mention` event carries: the post that mentions the account. */
export interface BlueskyMention {
  uri: string
  cid: string
  author: { did: string, handle?: string }
  text: string
  /** The links of the post: the URIs of its link facets, then the `http://` and `https://` links in `text` that no link facet covers. */
  links: string[]
  createdAt?: string
  /** Pass it to `send({ reply })` to answer in the same thread. */
  reply: BlueskyReplyRefs
}

interface BlueskyNotificationInput {
  uri: string
  cid: string
  author: BlueskyMention["author"]
  reason: string
  record: unknown
}

interface FirehoseCid {
  readonly asCID: unknown
  toString(): string
}

/** A post event of Jetstream, or of `@atproto/sync`'s Firehose. Only `create` events of posts become mentions. */
export type BlueskyCommitEvent
  = | { did: string, kind: "commit", commit: { operation: string, collection: string, rkey: string, cid?: string, record?: unknown } }
    | { did: string, event: string, collection: string, rkey: string, commit?: FirehoseCid, cid?: string | FirehoseCid, record?: unknown }

/** A commit event of Jetstream, as `firehose()` yields it. `receive()` takes it too, and reads mentions from posts. */
export interface BlueskyJetstreamCommit {
  did: string
  /** The Jetstream time of the event in microseconds. Events of one repo commit share it. */
  time_us: number
  kind: "commit"
  commit: { rev: string, operation: "create" | "update" | "delete", collection: string, rkey: string, cid?: string, record?: unknown }
}

/** What `receive()` takes: a Jetstream or Firehose post event, or an item of `listNotifications`. */
export type BlueskyInbound = BlueskyCommitEvent | BlueskyNotificationInput

export interface BlueskyAdapterOptions {
  /** The name of the Connection that has the `bluesky()` provider. */
  connection: string
  /** The Connection actor for access rules, such as `"schedule:mentions"`. Defaults to `server`. */
  actor?: string
  /**
   * Allows replies to these accounts only. `send({ reply })` fails with `BLUESKY_REPLY_NOT_ALLOWED` when the parent
   * post is from another DID. Anyone can mention a public account, so set it when the Channel replies to mentions.
   * Without it, replies go to any account. A function can read the list from Server Env.
   */
  replyTo?: { dids: readonly string[] | (() => MaybePromise<readonly string[]>) }
  /**
   * How far back `pull()` and `firehose()` read, such as `"6h"`. The first pull has no cursor and starts at now, and the
   * first firehose starts at the live tail. After a long stop, they read at most this window, not the whole backlog.
   * Defaults to `"1h"`.
   */
  maxReplay?: Duration
  /** The Jetstream subscribe URL that `firehose()` reads. Defaults to `wss://jetstream2.us-east.bsky.network/subscribe`. */
  jetstream?: string
}

/** The adapter from `bluesky()`. */
export interface BlueskyChannelAdapter {
  readonly kind: "bluesky"
  readonly channelCapabilities: ChannelCapabilities
  send: (message: BlueskyMessage) => Promise<ChannelSendReceipt>
  receive: (raw: BlueskyInbound) => Promise<ChannelEvent<BlueskyMention> | undefined>
  pull: (options: ChannelPullOptions) => Promise<ChannelPullPage>
  firehose: (options: ChannelFirehoseConnectOptions) => AsyncIterable<ChannelFirehoseItem<BlueskyJetstreamCommit>>
}

const imageLimit = 1_000_000
const textLimit = 300
const textByteLimit = 3_000
const pullOverlapMs = 5 * 60_000
const pullPageBudget = 10
const missingRetryMs = 30_000
const labels = new Set<string>(["porn", "sexual", "nudity", "graphic-media"])
const postCollection = "app.bsky.feed.post"
const defaultJetstream = "wss://jetstream2.us-east.bsky.network/subscribe"
const queueCompactThreshold = 1024
const queueLimit = 4096

function invalid(detail: string): Error {
  return blueskyErrors.BLUESKY_POST_INVALID({ detail })
}

function isStrongRef(value: unknown): value is BlueskyStrongRef {
  return isRecord(value) && typeof value.uri === "string" && typeof value.cid === "string"
}

function readCid(value: unknown): string | undefined {
  if (typeof value === "string") return value
  if (!isRecord(value) || value.asCID !== value || typeof value.toString !== "function") return
  const cid: unknown = value.toString()
  if (typeof cid === "string") return cid
}

function readPost(message: BlueskyMessage): BlueskyPost {
  const post = typeof message === "string" ? { text: message } : message
  if (typeof post.text !== "string") throw invalid("A Bluesky post needs `text`.")
  const bytes = new TextEncoder().encode(post.text).length
  if (bytes > textByteLimit) throw invalid(`The post text is ${bytes} bytes. Bluesky allows ${textByteLimit}.`)
  const graphemes = graphemeLength(post.text)
  if (graphemes > textLimit) throw invalid(`The post text has ${graphemes} graphemes. Bluesky allows ${textLimit}.`)
  if (post.card && post.images?.length) throw invalid("A post has a link card or images, not both.")
  if (post.images && post.images.length > 4) throw invalid("A post has at most 4 images.")
  for (const image of post.images ?? []) {
    if (typeof image.alt !== "string") throw invalid("Each image needs `alt` text.")
    if (image.data.size > imageLimit) throw invalid(`An image is ${image.data.size} bytes. Bluesky allows ${imageLimit}.`)
  }
  if (post.card?.thumb && post.card.thumb.size > imageLimit) throw invalid(`The link card thumb is ${post.card.thumb.size} bytes. Bluesky allows ${imageLimit}.`)
  for (const label of post.labels ?? []) {
    if (!labels.has(label)) throw invalid(`"${label}" is not a self label. Use ${[...labels].join(", ")}.`)
  }
  if (post.reply && !(isStrongRef(post.reply.root) && isStrongRef(post.reply.parent))) throw invalid("`reply` needs `root` and `parent`, each with `uri` and `cid`.")
  return post
}

function didOfPostUri(uri: string): string | undefined {
  return /^at:\/\/(did:[^/]+)\//.exec(uri)?.[1]
}

function linksOf(text: string, facets: unknown): string[] {
  const linked = (Array.isArray(facets) ? facets : []).flatMap((facet) => {
    if (!isRecord(facet) || !Array.isArray(facet.features)) return []
    const index = isRecord(facet.index) ? facet.index : {}
    const start = typeof index.byteStart === "number" ? index.byteStart : 0
    const end = typeof index.byteEnd === "number" ? index.byteEnd : 0
    return facet.features.flatMap(feature => isRecord(feature) && feature.$type === "app.bsky.richtext.facet#link" && typeof feature.uri === "string" ? [{ uri: feature.uri, start, end }] : [])
  })
  const plain = detectLinks(text).filter(link => !linked.some(({ start, end }) => link.index.byteStart >= start && link.index.byteStart < end))
  return [...new Set([...linked, ...plain].map(link => link.uri))]
}

function mentionFrom(uri: string, cid: string, did: string, handle: string | undefined, record: unknown): BlueskyMention | undefined {
  if (!isRecord(record) || typeof record.text !== "string") return
  const self = { uri, cid }
  const reply = isRecord(record.reply) && isStrongRef(record.reply.root) ? { root: { uri: record.reply.root.uri, cid: record.reply.root.cid }, parent: self } : { root: self, parent: self }
  const links = linksOf(record.text, record.facets)
  return { uri, cid, author: { did, ...(handle ? { handle } : {}) }, text: record.text, links, ...(typeof record.createdAt === "string" ? { createdAt: record.createdAt } : {}), reply }
}

function mentionedDids(record: unknown): string[] {
  if (!isRecord(record) || !Array.isArray(record.facets)) return []
  return record.facets.flatMap(facet => isRecord(facet) && Array.isArray(facet.features) ? facet.features : []).flatMap(feature => isRecord(feature) && feature.$type === "app.bsky.richtext.facet#mention" && typeof feature.did === "string" ? [feature.did] : [])
}

/**
 * Posts to Bluesky and reads mentions, through a Connection with the `bluesky()` provider.
 *
 * `send()` takes text or `{ text, card, images, labels, reply }`. `receive()` reads a Jetstream or Firehose post event,
 * or an item of `listNotifications`, into a `mention` event with the post URI as its ID. `pull()` reads the mention
 * notifications with a five-minute overlap at the cursor, for a Schedule. The Channel keeps the cursor. The first pull
 * starts at now. Later pulls with that cursor never read before that start or further back than `maxReplay`. One pull
 * reads at most 10 pages. When the backlog is longer, the cursor keeps the page, and the next pull continues there.
 * After a continued scan, a second scan starts at the head with the old overlap before the checkpoint advances.
 *
 * @example
 * export default defineChannel({
 *   adapter: bluesky({ connection: 'bluesky', replyTo: { dids: ['did:plc:owner'] } }),
 *   on: { mention: event => useQueue('reply').send(event.data) },
 * })
 */
export function bluesky(options: BlueskyAdapterOptions): BlueskyChannelAdapter {
  const { connection, actor } = options
  const maxReplayMs = parseDuration(options.maxReplay ?? "1h", "maxReplay")
  let account: Promise<string> | undefined
  let missingUntil = 0
  let warned = false

  async function client(): Promise<ConnectionClient<BlueskyApis>> {
    const { useConnection } = await loadConnections()
    // SAFETY: The `bluesky()` provider has the BlueskyApis catalog. The name is a runtime string, so the registry types do not know it.
    return useConnection(connection, actor ? { actor } : {}) as unknown as ConnectionClient<BlueskyApis>
  }

  function did(): Promise<string> {
    return account ??= (async () => {
      const { getConnectionsRuntime } = await loadConnections()
      const id = (await getConnectionsRuntime().inspect(connection)).account?.id
      if (!id) throw blueskyErrors.BLUESKY_NOT_CONNECTED({ connection })
      return id
    })().catch((error: unknown) => {
      account = undefined
      throw error
    })
  }

  /**
   * The account DID for firehose events, or `undefined` while the Connection has no account. A firehose cannot
   * mention an account that does not exist, so the events are skipped, with one warning until the account appears.
   * The Connection is read again at most every 30 seconds.
   */
  async function firehoseAccount(): Promise<string | undefined> {
    if (Date.now() < missingUntil) return
    try {
      const id = await did()
      warned = false
      return id
    }
    catch (error) {
      if (!blueskyErrors.BLUESKY_NOT_CONNECTED.is(error)) throw error
      missingUntil = Date.now() + missingRetryMs
      if (warned) return
      warned = true
      console.warn(`[channels] The Bluesky adapter skips firehose mentions, because the Connection "${connection}" has no Bluesky account yet. Run \`vitehub connections set-key ${connection}\`.`)
    }
  }

  async function checkReply(reply: BlueskyReplyRefs): Promise<void> {
    if (!options.replyTo) return
    const { dids } = options.replyTo
    const allowed = typeof dids === "function" ? await dids() : dids
    const author = didOfPostUri(reply.parent.uri)
    if (!author || !allowed.includes(author)) throw blueskyErrors.BLUESKY_REPLY_NOT_ALLOWED({ did: author ?? reply.parent.uri })
  }

  return {
    kind: "bluesky",
    channelCapabilities: blueskyCapabilities,

    async send(message: BlueskyMessage): Promise<ChannelSendReceipt> {
      const post = readPost(message)
      if (post.reply) await checkReply(post.reply)
      const { atproto } = await client()
      const upload = async (blob: Blob) => {
        const [error, uploaded] = await atproto.repo.uploadBlob({ requestBody: blob })
        if (error) throw error
        return uploaded.blob
      }
      const facets = await detectFacets(post.text, async (handle) => {
        const [error, resolved] = await atproto.identity.resolveHandle({ handle })
        return error ? undefined : resolved.did
      })
      const record: BlueskyPostRecord = {
        $type: postCollection,
        text: post.text,
        // SAFETY: BlueskyPostFacet adds the optional `$type` that `@atproto/api` puts on mention facets.
        ...(facets ? { facets: facets as BlueskyPostRecord["facets"] } : {}),
        ...(post.reply ? { reply: { root: post.reply.root, parent: post.reply.parent } } : {}),
        ...(post.card
          ? {
              embed: {
                $type: "app.bsky.embed.external" as const,
                external: {
                  uri: post.card.uri,
                  title: post.card.title,
                  description: post.card.description ?? "",
                  ...(post.card.thumb ? { thumb: await upload(post.card.thumb) } : {}),
                },
              },
            }
          : {}),
        ...(post.images?.length
          ? {
              embed: {
                $type: "app.bsky.embed.images" as const,
                images: await Promise.all(post.images.map(async image => ({
                  alt: image.alt,
                  image: await upload(image.data),
                  ...(image.aspectRatio ? { aspectRatio: image.aspectRatio } : {}),
                }))),
              },
            }
          : {}),
        ...(post.labels?.length ? { labels: { $type: "com.atproto.label.defs#selfLabels" as const, values: post.labels.map(val => ({ val })) } } : {}),
        ...(post.langs ? { langs: post.langs } : {}),
        createdAt: post.createdAt ?? new Date().toISOString(),
      }
      const [error, created] = await atproto.repo.createRecord({ requestBody: { repo: await did(), collection: postCollection, record } })
      if (error) throw error
      return { id: created.uri, raw: created }
    },

    async receive(raw: BlueskyInbound): Promise<ChannelEvent<BlueskyMention> | undefined> {
      const event: unknown = raw
      if (!isRecord(event)) return
      if (typeof event.reason === "string") {
        const author = event.author
        if (event.reason !== "mention" || !isRecord(author) || typeof event.uri !== "string" || typeof event.cid !== "string" || typeof author.did !== "string") return
        const data = mentionFrom(event.uri, event.cid, author.did, typeof author.handle === "string" ? author.handle : undefined, event.record)
        return data && { name: "mention", id: data.uri, data }
      }
      const jetstream = event.kind === "commit"
      const commit = jetstream ? event.commit : event
      if (!isRecord(commit) || (jetstream ? commit.operation : commit.event) !== "create" || commit.collection !== postCollection || typeof event.did !== "string" || typeof commit.rkey !== "string") return
      const cid = readCid(commit.cid)
      const mentioned = mentionedDids(commit.record)
      if (!cid || !mentioned.length) return
      const self = await firehoseAccount()
      if (!self || event.did === self || !mentioned.includes(self)) return
      const data = mentionFrom(`at://${event.did}/${postCollection}/${commit.rkey}`, cid, event.did, undefined, commit.record)
      return data && { name: "mention", id: data.uri, data }
    },

    async pull({ cursor, limit = 50 }: ChannelPullOptions): Promise<ChannelPullPage> {
      const now = Date.now()
      if (cursor === undefined) return { events: [], cursor: `bluesky:${now}:${now}` }
      const managed = /^bluesky(-recheck)?:(-?\d+|):(-?\d+)(?::(-?\d+)(?::(.+))?)?$/.exec(cursor)
      const recheck = managed?.[1] !== undefined
      const startedAt = managed?.[2] ? Number(managed[2]) : undefined
      const checkpoint = managed ? Number(managed[3]) : Date.parse(cursor)
      const savedNewest = managed?.[4]
      const resumed = managed?.[5]
      let newest = savedNewest === undefined ? checkpoint : Number(savedNewest)
      if (!Number.isSafeInteger(checkpoint) || !Number.isSafeInteger(newest) || newest < checkpoint || (startedAt !== undefined && (!Number.isSafeInteger(startedAt) || startedAt > checkpoint)) || (recheck ? savedNewest === undefined : savedNewest !== undefined && resumed === undefined)) {
        throw blueskyErrors.BLUESKY_PULL_CURSOR_INVALID()
      }
      const since = Math.max(checkpoint - pullOverlapMs, now - maxReplayMs, startedAt ?? -Infinity)
      const { bsky } = await client()
      const events: BlueskyNotificationInput[] = []
      const scanCursor = (prefix: string, page?: string) => `${prefix}:${startedAt ?? ""}:${checkpoint}:${newest}${page === undefined ? "" : `:${page}`}`
      const caughtUp = (): ChannelPullPage => {
        if (resumed !== undefined && !recheck) return { events: events.reverse(), cursor: scanCursor("bluesky-recheck") }
        const next = newest === checkpoint && !recheck ? cursor : startedAt === undefined ? new Date(newest).toISOString() : `bluesky:${startedAt}:${newest}`
        return { events: events.reverse(), cursor: next }
      }
      let page = resumed
      for (let pages = 0; pages < pullPageBudget; pages++) {
        const [error, listed] = await bsky.notification.listNotifications({ reasons: ["mention"], limit, ...(page ? { cursor: page } : {}) })
        if (error) throw error
        for (const item of listed.notifications) {
          const time = Date.parse(item.indexedAt)
          if (time < since) return caughtUp()
          events.push(item)
          newest = Math.max(newest, time)
        }
        page = listed.cursor
        if (!page) return caughtUp()
      }
      return { events: events.reverse(), cursor: scanCursor(recheck ? "bluesky-recheck" : "bluesky", page) }
    },

    async* firehose({ collections, cursor, signal, startedAt = Date.now() }: ChannelFirehoseConnectOptions): AsyncGenerator<ChannelFirehoseItem<BlueskyJetstreamCommit>> {
      const floor = (startedAt - maxReplayMs) * 1000
      const [time = "", ...handled] = cursor?.split(" ") ?? []
      let at = cursor === undefined ? Date.now() * 1000 : Number(time)
      let firstId: string | undefined
      let seen: Set<string> | undefined
      let atCursor: string
      if (at < floor) {
        at = floor
        atCursor = String(at)
      }
      else if (handled.length === 0) {
        atCursor = String(at)
      }
      else {
        const initial = new Set(handled)
        if (initial.size === 1) {
          const [only] = initial
          firstId = only
          atCursor = `${at} ${only}`
        }
        else {
          seen = initial
          atCursor = [at, ...initial].join(" ")
        }
      }
      if (cursor === undefined) yield { cursor: atCursor }
      if (signal.aborted) return
      const url = new URL(options.jetstream ?? defaultJetstream)
      for (const collection of collections) url.searchParams.append("wantedCollections", collection)
      url.searchParams.set("cursor", String(at))
      const collectionFilter = createCollectionFilter(collections)
      const socket = new WebSocket(url)
      let queue: Array<BlueskyJetstreamCommit | undefined> = []
      let head = 0
      let ended = false
      let wake: (() => void) | undefined
      const notify = () => {
        wake?.()
        wake = undefined
      }
      const onMessage = (message: MessageEvent) => {
        if (ended) return
        const event = readJetstreamCommit(message.data, collectionFilter)
        if (!event || event.time_us < at) return
        if (event.time_us === at && (firstId !== undefined || seen !== undefined)) {
          const id = `${event.did}/${event.commit.collection}/${event.commit.rkey}`
          if (firstId === id || seen?.has(id)) return
        }
        queue.push(event)
        if (queue.length - head >= queueLimit) {
          ended = true
          socket.close()
        }
        notify()
      }
      const end = () => {
        ended = true
        notify()
      }
      socket.addEventListener("message", onMessage)
      socket.addEventListener("close", end)
      socket.addEventListener("error", end)
      signal.addEventListener("abort", end, { once: true })
      try {
        while (!signal.aborted) {
          if (head < queue.length) {
            const event = queue[head]
            queue[head++] = undefined
            if (head === queue.length) {
              if (queue.length > queueCompactThreshold) queue = []
              else queue.length = 0
              head = 0
            }
            else if (head >= queueCompactThreshold && head * 2 >= queue.length) {
              queue = queue.slice(head)
              head = 0
            }
            if (event === undefined || event.time_us < at) continue
            const id = `${event.did}/${event.commit.collection}/${event.commit.rkey}`
            if (event.time_us > at) {
              at = event.time_us
              firstId = id
              seen = undefined
              atCursor = `${at} ${id}`
            }
            else if (seen !== undefined) {
              if (seen.has(id)) continue
              seen.add(id)
              atCursor = `${atCursor} ${id}`
            }
            else if (firstId === undefined) {
              firstId = id
              atCursor = `${at} ${id}`
            }
            else {
              if (firstId === id) continue
              seen = new Set([firstId, id])
              atCursor = `${atCursor} ${id}`
            }
            yield { cursor: atCursor, event }
          }
          else if (ended) return
          else await new Promise<void>(resolve => wake = resolve)
        }
      }
      finally {
        ended = true
        queue = []
        head = 0
        socket.removeEventListener("message", onMessage)
        socket.removeEventListener("close", end)
        socket.removeEventListener("error", end)
        signal.removeEventListener("abort", end)
        socket.close()
      }
    },
  }
}

interface CollectionFilter {
  matchRaw: (data: string) => boolean
  matchCollection: (collection: string) => boolean
}

function createCollectionFilter(collections: readonly string[]): CollectionFilter | undefined {
  if (collections.length === 0) return undefined
  const exact = new Set<string>()
  const prefixes: string[] = []
  const rawTokens: string[] = []
  for (const collection of collections) {
    const star = collection.indexOf("*")
    if (star !== -1) {
      if (star === 0 || star !== collection.length - 1) return undefined
      const prefix = collection.slice(0, -1)
      prefixes.push(prefix)
      rawTokens.push(JSON.stringify(prefix).slice(0, -1))
    }
    else {
      exact.add(collection)
      rawTokens.push(JSON.stringify(collection))
    }
  }
  const singleRaw = rawTokens.length === 1 ? rawTokens[0] : undefined
  const singleExact = prefixes.length === 0 && exact.size === 1 ? collections[0] : undefined
  return {
    matchRaw: singleRaw !== undefined
      ? data => data.includes(singleRaw)
      : (data) => {
          for (let i = 0; i < rawTokens.length; i++) {
            if (data.includes(rawTokens[i]!)) return true
          }
          return false
        },
    matchCollection: singleExact !== undefined
      ? collection => collection === singleExact
      : (collection) => {
          if (exact.has(collection)) return true
          for (let i = 0; i < prefixes.length; i++) {
            if (collection.startsWith(prefixes[i]!)) return true
          }
          return false
        },
  }
}

function readJetstreamCommit(data: unknown, filter?: CollectionFilter): BlueskyJetstreamCommit | undefined {
  if (typeof data !== "string") return
  if ((!data.includes('"commit"') || (filter !== undefined && !filter.matchRaw(data))) && !data.includes("\\u")) return
  let value: unknown
  try {
    value = JSON.parse(data)
  }
  catch {
    return
  }
  if (!isRecord(value) || value.kind !== "commit" || typeof value.did !== "string" || typeof value.time_us !== "number" || !Number.isSafeInteger(value.time_us)) return
  const { commit } = value
  if (!isRecord(commit) || typeof commit.rev !== "string" || typeof commit.collection !== "string" || typeof commit.rkey !== "string") return
  if (filter !== undefined && !filter.matchCollection(commit.collection)) return
  const { operation } = commit
  if (operation !== "create" && operation !== "update" && operation !== "delete") return
  const parsed: BlueskyJetstreamCommit["commit"] = {
    rev: commit.rev,
    operation,
    collection: commit.collection,
    rkey: commit.rkey,
  }
  if (typeof commit.cid === "string") parsed.cid = commit.cid
  if ("record" in commit) parsed.record = commit.record
  return {
    did: value.did,
    time_us: value.time_us,
    kind: "commit",
    commit: parsed,
  }
}
