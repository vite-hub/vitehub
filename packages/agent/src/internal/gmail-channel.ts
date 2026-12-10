import { acquireLockWith, releaseLockWith, requireAtomicAgentStateLock, type AgentStateCacheMutation, type AtomicAgentStateLockAdapter } from "./state-lock.ts"
import * as v from "valibot"

import { isRuntimeDiagnostic } from "@vite-hub/runtime"

import { agentDiagnostics } from "../agent-diagnostics.ts"
import { acquireChannelStateLock } from "./channel-state.ts"
import { redactCredentialText } from "./credential-redaction.ts"
import type { agentEnvIdentity } from "./env-identity.ts"
import { getGmailInboxMessage, getGmailMessage, getGmailMessages, gmailErrorStatus, gmailMailboxProfile, listGmailHistory, listGmailMessageIds, startGmailWatch } from "@vite-hub/channels/server/internal"

import type { ReplayChannelResult } from "../channel-replay.ts"
import type { AgentCallbackContext, AgentChannelHistoryCollection, AgentChannelHistoryQuery, AgentChannelStateBinding, AgentHostIdentity } from "../types.ts"
import type { AgentChannelSkippedMessage, AgentChannelStatus } from "./channel-status.ts"
import type { GmailClient, GmailMessage } from "@vite-hub/channels/adapters"

type GmailConnectionHistoryFactory = (context: AgentCallbackContext & { [agentEnvIdentity]: AgentHostIdentity }) => AgentChannelHistoryCollection<GmailMessage>
export const gmailConnectionHistory: WeakMap<AgentChannelHistoryCollection, GmailConnectionHistoryFactory> = new WeakMap()
const syncLockTtlMs = 60_000
const syncDeadlineMs = 4 * 60_000
const stuckSyncMs = syncDeadlineMs + 60_000
const watchRenewalMarginMs = 24 * 60 * 60_000
const messageFetchConcurrency = 5
export const gmailDefaultMaxAttempts = 5
const maxSkippedMessages = 100
const failingAfterSyncs = 2
const maxErrorLength = 500

export function gmailMessagePrompt(message: GmailMessage): string {
  const lines = [
    `From: ${message.from}`,
    `To: ${message.to.join(", ")}`,
    ...(message.cc.length ? [`Cc: ${message.cc.join(", ")}`] : []),
    `Subject: ${message.subject}`,
    ...(message.date ? [`Date: ${message.date}`] : []),
    ...(message.labelIds.length ? [`Labels: ${message.labelIds.join(", ")}`] : []),
    ...(message.attachments.length
      ? [`Attachments: ${message.attachments.map(attachment => `${attachment.filename} (${attachment.mimeType}, ${attachment.size} bytes)`).join(", ")}`]
      : []),
  ]
  return `${lines.join("\n")}\n\n${message.body || message.snippet}`
}

function log(event: string, details: Record<string, unknown>): void {
  console.info(JSON.stringify({ event, scope: "vitehub.channel.gmail", ...details }))
}

export interface GmailMailboxSync {
  bodyLimit: number
  client: GmailClient
  /**
   * The last cursor that this process read or wrote, by State key prefix and mailbox. A push that it already covers
   * costs no State request. The sync updates it.
   */
  cursors?: Map<string, string>
  /**
   * The time budget of this call in milliseconds. Defaults to 4 minutes. Between pages and messages, a sync past it saves
   * its checkpoint and returns `{ finished: false }`.
   */
  deadlineMs?: number
  /** Starts one Invocation per message with a stable Invocation ID. */
  dispatch: (messages: GmailMessage[]) => Promise<ReplayChannelResult>
  /**
   * The lowercase address of the credentials' mailbox. A stored cursor of another mailbox counts as no cursor, because
   * history IDs of two mailboxes cannot be compared.
   */
  mailbox?: string
  /** Sync attempts for one message before the Channel skips it. Defaults to `gmailDefaultMaxAttempts`. */
  maxAttempts?: number
  /**
   * The history ID of the push notification, or a function that reads the current one for a poll.
   * The cursor starts there when none is stored. A push that is not newer than the stored cursor reads nothing.
   */
  notificationHistoryId: string | (() => Promise<string>)
  state: AgentChannelStateBinding
  /** Reject on mailbox contention or after saving the retry checkpoint when message Invocations fail. */
  throwOnDispatchFailure?: boolean
  /** Pub/Sub topic of the watch. The sync renews the watch when it expires within a day. */
  topic?: string
}

interface GmailSyncProgress {
  historyId: string
  mode: "history" | "recovery"
  query?: string
  pageToken?: string
  nextPageToken?: string
  pageLoaded: boolean
  done: boolean
  pendingIds: string[]
  retryIds: string[]
  attempts?: Record<string, { attempts: number, error: string }>
}

interface GmailSyncHealth {
  error: string
  failingSince: string
  failures: number
}

interface GmailMailboxRecord {
  historyId?: string
  mailbox?: string
  health?: GmailSyncHealth
  progress?: GmailSyncProgress
  syncedAt?: string
  syncStartedAt?: string
  watchExpiresAt?: string
}

function finishedRecord(record: GmailMailboxRecord): GmailMailboxRecord {
  const { syncStartedAt: _syncStartedAt, ...finished } = record
  return finished
}

function mailboxKeys(keyPrefix: string) {
  return {
    legacyCursor: `${keyPrefix}history-id`,
    legacyProgress: `${keyPrefix}sync-progress`,
    lock: `${keyPrefix}sync`,
    mailbox: `${keyPrefix}mailbox`,
    pending: `${keyPrefix}sync-pending`,
    seen: `${keyPrefix}sync-seen-ids`,
    skipped: `${keyPrefix}sync-skipped`,
  }
}

type GmailMailboxKeys = ReturnType<typeof mailboxKeys>

function mailboxState(binding: AgentChannelStateBinding): AtomicAgentStateLockAdapter {
  const atomic = requireAtomicAgentStateLock(binding.state)
  return requireAtomicAgentStateLock(atomic.forCacheLocks?.() ?? atomic)
}

async function readMailboxRecord(
  state: AtomicAgentStateLockAdapter,
  keys: GmailMailboxKeys,
  mailbox: string | undefined,
  stored?: { record: GmailMailboxRecord | null },
): Promise<{ legacy: boolean, record: GmailMailboxRecord }> {
  const record = stored ? stored.record : await state.get<GmailMailboxRecord>(keys.mailbox)
  if (record) return { legacy: false, record: mailbox && record.mailbox && record.mailbox !== mailbox ? {} : record }
  const historyId = await state.get<string>(keys.legacyCursor)
  if (!historyId) return { legacy: false, record: {} }
  const legacyProgress = await state.get<GmailSyncProgress & { startHistoryId?: string }>(keys.legacyProgress)
  if (legacyProgress?.startHistoryId !== historyId) return { legacy: true, record: { historyId } }
  const { startHistoryId: _startHistoryId, ...progress } = legacyProgress
  return { legacy: true, record: { historyId, progress } }
}

function cursorCacheKey(keyPrefix: string, mailbox: string | undefined): string {
  return `${keyPrefix}\n${mailbox ?? ""}`
}

/**
 * Whether this process already synced the mailbox past `historyId`. The cache holds only cursors of mailboxes that a sync
 * verified, so this needs no Gmail or State request.
 */
export function isGmailNotificationCovered(cursors: ReadonlyMap<string, string>, binding: AgentChannelStateBinding, mailbox: string, historyId: string): boolean {
  const known = cursors.get(cursorCacheKey(binding.keyPrefix, mailbox))
  return known !== undefined && !isNewerHistoryId(historyId, known)
}

function isNewerHistoryId(historyId: string, cursor: string): boolean {
  return BigInt(historyId) > BigInt(cursor)
}

function failureText(error: unknown): string {
  return redactCredentialText(error instanceof Error ? error.message : String(error)).slice(0, maxErrorLength)
}

function isMessageFailure(error: unknown): boolean {
  if (isRuntimeDiagnostic(error) && (error.code === "CHANNEL_GMAIL_OAUTH_REFRESH_FAILED" || error.code === "CHANNEL_GMAIL_CONNECTION_FAILED")) return false
  const status = gmailErrorStatus(error)
  return status !== 401 && status !== 403 && status !== 429
}

async function updateSkippedMessages(
  state: AtomicAgentStateLockAdapter,
  keyPrefix: string,
  update: (skipped: AgentChannelSkippedMessage[]) => AgentChannelSkippedMessage[],
): Promise<void> {
  const key = mailboxKeys(keyPrefix).skipped
  const lock = await acquireChannelStateLock(state, `${key}:lock`)
  try {
    const current = await state.get<AgentChannelSkippedMessage[]>(key) ?? []
    const next = update(current)
    if (next === current) return
    const mutation: AgentStateCacheMutation = next.length ? { key, type: "set", value: next } : { key, type: "delete" }
    if (!await state.mutateWithLock(lock, [mutation])) throw agentDiagnostics.AGENT_GMAIL_LOCK_LOST({ lock: "skipped messages" })
  }
  finally {
    await state.releaseLock(lock)
  }
}

/** Sync health, retried messages, and skipped messages of a Gmail Channel. */
export async function readGmailChannelStatus(binding: AgentChannelStateBinding): Promise<AgentChannelStatus> {
  const state = mailboxState(binding)
  const keys = mailboxKeys(binding.keyPrefix)
  const [record, skipped] = await Promise.all([
    state.get<GmailMailboxRecord>(keys.mailbox),
    state.get<AgentChannelSkippedMessage[]>(keys.skipped),
  ])
  const health = record?.health
  const stuckSince = record?.syncStartedAt && Date.now() - Date.parse(record.syncStartedAt) > stuckSyncMs ? record.syncStartedAt : undefined
  return {
    ...(stuckSince
      ? { error: `A sync started at ${stuckSince} and did not finish.`, failingSince: stuckSince }
      : health ? { error: health.error, failingSince: health.failingSince } : {}),
    failures: health?.failures ?? 0,
    retrying: Object.entries(record?.progress?.attempts ?? {}).map(([id, attempt]) => ({ id, ...attempt })),
    skipped: skipped ?? [],
    status: stuckSince || (health?.failures ?? 0) >= failingAfterSyncs ? "failing" : "ok",
    ...(record?.syncedAt ? { syncedAt: record.syncedAt } : {}),
  }
}

/** Removes messages from the skipped list, for example after a replay. */
export async function clearGmailSkippedMessages(binding: AgentChannelStateBinding, ids: readonly string[]): Promise<void> {
  const remove = new Set(ids)
  await updateSkippedMessages(mailboxState(binding), binding.keyPrefix, skipped =>
    skipped.some(message => remove.has(message.id)) ? skipped.filter(message => !remove.has(message.id)) : skipped)
}

interface MailboxLease {
  assertOwner: () => void
  keys: GmailMailboxKeys
  pastDeadline: () => boolean
  record: GmailMailboxRecord
  state: AtomicAgentStateLockAdapter
  write: (record: GmailMailboxRecord, mutations?: readonly AgentStateCacheMutation[]) => Promise<void>
  finish: (record: GmailMailboxRecord, mutations?: readonly AgentStateCacheMutation[]) => void
}

type MailboxSyncOutcome = "advanced" | "current" | "resumed" | "retrying" | "stopped"

async function syncMailboxOnce(sync: GmailMailboxSync, lease: MailboxLease, notification: string | undefined): Promise<MailboxSyncOutcome> {
  const { client } = sync
  const { keys, state } = lease
  const maxAttempts = sync.maxAttempts ?? gmailDefaultMaxAttempts
  const record = lease.record
  const cursor = record.historyId
  if (notification !== undefined && cursor && !isNewerHistoryId(notification, cursor)) return "current"
  if (!record.syncStartedAt) await lease.write({ ...record, syncStartedAt: new Date().toISOString() })
  if (!cursor) {
    const historyId = typeof sync.notificationHistoryId === "string" ? sync.notificationHistoryId : await sync.notificationHistoryId()
    await lease.write({ ...finishedRecord(lease.record), historyId, progress: undefined }, [{ key: keys.seen, type: "delete" }])
    log("cursor.initialized", { historyId })
    return "advanced"
  }
  const resumable = record.progress !== undefined
  let progress: GmailSyncProgress = record.progress ?? {
    historyId: cursor, mode: "history", pageLoaded: false, done: false, pendingIds: [], retryIds: [],
  }
  const seen = new Set(resumable ? await state.get<string[]>(keys.seen) ?? [] : [])
  let seenStored = resumable
  const save = async (next: GmailSyncProgress, saveSeen = false): Promise<void> => {
    await lease.write({ ...lease.record, progress: next }, saveSeen || !seenStored ? [{ key: keys.seen, type: "set", value: [...seen] }] : [])
    seenStored = true
    progress = next
  }
  const stop = async (): Promise<MailboxSyncOutcome> => {
    await lease.write({ ...finishedRecord(lease.record), progress }, seenStored ? [] : [{ key: keys.seen, type: "set", value: [...seen] }])
    log("sync.stopped", { pendingIds: progress.pendingIds.length })
    return "stopped"
  }
  let restartedPageToken = false
  const restartExpiredPageToken = async (error: unknown): Promise<boolean> => {
    if (gmailErrorStatus(error) !== 400 || !progress.pageToken || restartedPageToken) return false
    restartedPageToken = true
    await save({ ...progress, pageToken: undefined, nextPageToken: undefined })
    return true
  }

  const settle = async (id: string, failure: string | undefined, dispatched: boolean): Promise<boolean> => {
    const { [id]: previous, ...attempts } = progress.attempts ?? {}
    const count = (previous?.attempts ?? 0) + 1
    const retry = failure !== undefined && count < maxAttempts
    if (failure !== undefined && !retry) {
      lease.assertOwner()
      const skippedAt = new Date().toISOString()
      await updateSkippedMessages(state, sync.state.keyPrefix, skipped =>
        [{ attempts: count, error: failure, id, skippedAt }, ...skipped.filter(message => message.id !== id)].slice(0, maxSkippedMessages))
      log("message.skipped", { attempts: count, error: failure, id })
    }
    const pending = retry && !dispatched
    await save({
      ...progress,
      attempts: retry ? { ...attempts, [id]: { attempts: count, error: failure } } : attempts,
      pendingIds: pending ? progress.pendingIds : progress.pendingIds.filter(pendingId => pendingId !== id),
      retryIds: retry && dispatched ? [...new Set([...progress.retryIds, id])] : retry ? progress.retryIds : progress.retryIds.filter(retryId => retryId !== id),
    })
    return retry
  }
  const dispatchMessageIds = async (ids: readonly string[], retrying = false): Promise<boolean> => {
    for (let start = 0; start < ids.length; start += messageFetchConcurrency) {
      if (lease.pastDeadline()) return false
      lease.assertOwner()
      const batch = ids.slice(start, start + messageFetchConcurrency)
      const fetched = await Promise.allSettled(batch.map(id => retrying
        ? getGmailMessage(client, id, sync.bodyLimit)
        : getGmailInboxMessage(client, id, sync.bodyLimit)))
      for (const [index, id] of batch.entries()) {
        const result = fetched[index]!
        if (result.status === "rejected") {
          if (!isMessageFailure(result.reason)) throw result.reason
          if (await settle(id, failureText(result.reason), false)) throw result.reason
          continue
        }
        const message = result.value
        let failure: string | undefined
        if (message && (retrying || message.labelIds.includes("INBOX"))) {
          if (lease.pastDeadline()) return false
          lease.assertOwner()
          const dispatched = await sync.dispatch([message])
          if (dispatched.failed > 0 || dispatched.items.some(item => item.reason === "existing" && item.invocationStatus === "failed")) failure = "The Invocation failed."
        }
        await settle(id, failure, true)
      }
    }
    return true
  }
  if (!await dispatchMessageIds(progress.retryIds, true)) return await stop()
  while (!progress.done) {
    if (!progress.pageLoaded) {
      if (lease.pastDeadline()) return await stop()
      lease.assertOwner()
      let ids: string[]
      let nextPageToken: string | undefined
      let historyId = progress.historyId
      if (progress.mode === "history") {
        const page = await listGmailHistory(client, { pageToken: progress.pageToken, startHistoryId: cursor }).catch(async (error: unknown) => {
          if (await restartExpiredPageToken(error)) return null
          if (gmailErrorStatus(error) !== 404) throw error
          return undefined
        })
        if (page === null) continue
        if (!page) {
          const profile = await gmailMailboxProfile(client)
          await save({
            ...progress, mode: "recovery", historyId: profile.historyId,
            query: `after:${Math.floor((Date.now() - 2 * 24 * 60 * 60 * 1000) / 1000)}`,
            pageToken: undefined, nextPageToken: undefined,
          })
          continue
        }
        ids = page.ids
        nextPageToken = page.nextPageToken
        historyId = page.historyId
      } else {
        const page = await listGmailMessageIds(client, {
          includeSpamTrash: true, limit: 100, query: progress.query, pageToken: progress.pageToken,
        }).catch(async (error: unknown) => {
          if (await restartExpiredPageToken(error)) return undefined
          throw error
        })
        if (!page) continue
        ids = page.ids
        nextPageToken = page.nextPageToken
      }
      const pendingIds = ids.filter(id => {
        if (seen.has(id)) return false
        seen.add(id)
        return true
      })
      const loaded = { ...progress, historyId, nextPageToken, pendingIds, pageLoaded: true }
      if (pendingIds.length) await save(loaded, true)
      else progress = loaded
    }
    if (!await dispatchMessageIds(progress.pendingIds)) return await stop()
    const next = { ...progress, pageToken: progress.nextPageToken, nextPageToken: undefined, pageLoaded: false, done: !progress.nextPageToken }
    if (next.done && !next.retryIds.length) progress = next
    else await save(next)
  }
  if (progress.retryIds.length) {
    if (sync.throwOnDispatchFailure) throw agentDiagnostics.AGENT_GMAIL_DISPATCH_FAILED({ count: progress.retryIds.length })
    return "retrying"
  }
  if (progress.mode === "recovery") log("history.expired", { historyId: cursor, recovered: seen.size })
  lease.finish(
    { historyId: progress.historyId, syncedAt: new Date().toISOString(), ...(lease.record.watchExpiresAt ? { watchExpiresAt: lease.record.watchExpiresAt } : {}) },
    seenStored ? [{ key: keys.seen, type: "delete" }] : [],
  )
  return resumable ? "resumed" : "advanced"
}

export interface GmailMailboxSyncResult {
  /**
   * `false` when another sync held the mailbox, or when the sync used its time budget and work remains:
   * a checkpoint, newer history, or a pending notification.
   */
  finished: boolean
}

/**
 * Reads new Inbox messages since the stored history cursor and dispatches them.
 * One process holds the mailbox lock. A notification that arrives during a sync marks it pending,
 * and the lock holder runs once more, so overlapping notifications never read the same history twice.
 */
export async function syncGmailMailbox(sync: GmailMailboxSync): Promise<GmailMailboxSyncResult> {
  const deadline = Date.now() + (sync.deadlineMs ?? syncDeadlineMs)
  const pastDeadline = () => Date.now() >= deadline
  const keyPrefix = sync.state.keyPrefix
  const state = mailboxState(sync.state)
  const keys = mailboxKeys(keyPrefix)
  const notification = typeof sync.notificationHistoryId === "string" ? sync.notificationHistoryId : undefined
  const cacheKey = cursorCacheKey(keyPrefix, sync.mailbox)
  if (notification !== undefined) {
    let known = sync.cursors?.get(cacheKey)
    if (known === undefined) {
      known = (await readMailboxRecord(state, keys, sync.mailbox)).record.historyId
      if (known) sync.cursors?.set(cacheKey, known)
    }
    if (known && !isNewerHistoryId(notification, known)) return { finished: true }
  }
  const acquire = async (clear: boolean) => {
    const { lock, values } = await acquireLockWith(state, keys.lock, syncLockTtlMs, clear ? [{ key: keys.pending, type: "delete" }] : [], [keys.mailbox])
    // SAFETY: Only this sync writes the mailbox key, always with a GmailMailboxRecord.
    return lock ? { lock, stored: { record: (values[0] ?? null) as GmailMailboxRecord | null } } : undefined
  }
  let acquired = await acquire(false)
  let clearPending = false
  if (!acquired) {
    await state.set(keys.pending, true)
    acquired = await acquire(true)
    if (!acquired) {
      if (sync.throwOnDispatchFailure) throw agentDiagnostics.AGENT_GMAIL_SYNC_BUSY()
      return { finished: false }
    }
    clearPending = true
  }
  let unfinished = false
  const failures: unknown[] = []
  let watchFailure: unknown
  for (let first = true; ; first = false) {
    const { lock: heldLock, stored } = acquired
    const previousFailures = failures.length
    let outcome: MailboxSyncOutcome | undefined
    let ownershipLost = false
    const lost = () => {
      ownershipLost = true
      return agentDiagnostics.AGENT_GMAIL_LOCK_LOST({ lock: "mailbox" })
    }
    let legacy = false
    let finishing: { record: GmailMailboxRecord, mutations: readonly AgentStateCacheMutation[] } | undefined
    const recordWrite = (next: GmailMailboxRecord, mutations: readonly AgentStateCacheMutation[]) => {
      const record: GmailMailboxRecord = { ...next, ...(sync.mailbox ? { mailbox: sync.mailbox } : {}) }
      const compatibility: AgentStateCacheMutation[] = [
        ...(legacy ? [{ key: keys.legacyProgress, type: "delete" as const }] : []),
        ...(record.historyId ? [{ key: keys.legacyCursor, type: "set" as const, value: record.historyId }] : []),
      ]
      return { mutations: [{ key: keys.mailbox, type: "set" as const, value: record }, ...compatibility, ...mutations], record }
    }
    const written = (record: GmailMailboxRecord) => {
      legacy = false
      lease.record = record
      if (record.historyId) sync.cursors?.set(cacheKey, record.historyId)
    }
    const lease: MailboxLease = {
      assertOwner: () => { if (ownershipLost) throw lost() },
      keys,
      pastDeadline,
      record: {},
      state,
      write: async (next, mutations = []) => {
        const write = recordWrite(next, [...finishing?.mutations ?? [], ...mutations])
        if (ownershipLost || !await state.mutateWithLock(heldLock, write.mutations)) throw lost()
        finishing = undefined
        written(write.record)
      },
      finish: (next, mutations = []) => {
        finishing = { record: next, mutations: [...finishing?.mutations ?? [], ...mutations] }
        lease.record = next
      },
    }
    let renewalTask = Promise.resolve()
    const timer = setInterval(() => {
      if (pastDeadline()) return
      renewalTask = renewalTask.then(async () => {
        if (ownershipLost || !await state.extendLock(heldLock, syncLockTtlMs)) ownershipLost = true
      }).catch(() => { ownershipLost = true })
    }, syncLockTtlMs / 3)
    let recordRead = false
    let pendingMark: unknown = null
    try {
      const read = await readMailboxRecord(state, keys, sync.mailbox, stored)
      legacy = read.legacy
      lease.record = read.record
      recordRead = true
      if (legacy) await lease.write(lease.record)
      do {
        outcome = await syncMailboxOnce(sync, lease, first && !clearPending ? notification : undefined)
      } while (outcome === "resumed" && !pastDeadline())
      if (outcome === "stopped" || outcome === "resumed") unfinished = true
      if (outcome !== "stopped" && sync.topic && (!lease.record.watchExpiresAt || Date.parse(lease.record.watchExpiresAt) - Date.now() <= watchRenewalMarginMs)) {
        if (finishing) await lease.write(lease.record)
        try {
          const watch = await startGmailWatch(sync.client, sync.topic)
          await lease.write({ ...lease.record, watchExpiresAt: watch.expiration })
          log("watch.renewed", { expiration: watch.expiration })
        }
        catch (error) {
          watchFailure = error
        }
      }
    }
    catch (error) {
      failures.push(error)
    }
    finally {
      const failure = failures.length > previousFailures ? failureText(failures.at(-1)) : outcome === "retrying" ? "Messages failed and will be retried on the next sync." : undefined
      if (failure !== undefined) {
        await (async () => {
          if (!recordRead) {
            const read = await readMailboxRecord(state, keys, sync.mailbox, stored)
            legacy = read.legacy
            lease.record = read.record
          }
          const current = lease.record.health
          await lease.write({ ...finishedRecord(lease.record), health: { error: failure, failingSince: current?.failingSince ?? new Date().toISOString(), failures: (current?.failures ?? 0) + 1 } })
        })().catch((error: unknown) => log("health.failed", { error: failureText(error) }))
      }
      clearInterval(timer)
      await renewalTask
      const final = finishing && !ownershipLost ? recordWrite(finishing.record, finishing.mutations) : undefined
      const released = await releaseLockWith(state, heldLock, final?.mutations ?? [], [keys.pending])
      if (final && released.committed) written(final.record)
      else if (finishing) failures.push(lost())
      pendingMark = released.values[0] ?? null
    }
    if (pendingMark === null) break
    if (pastDeadline()) {
      unfinished = true
      break
    }
    acquired = await acquire(true)
    if (!acquired) break
    clearPending = true
  }
  if (failures.length === 1) throw failures[0]
  if (failures.length > 1) throw new AggregateError(failures, "Gmail mailbox synchronization failed while draining pending notifications.")
  if (watchFailure !== undefined) throw watchFailure
  return { finished: !unfinished }
}

const historyQuerySchema = v.object({
  ids: v.optional(v.array(v.pipe(v.string(), v.minLength(1)))),
  labelIds: v.optional(v.array(v.string())),
  query: v.optional(v.string(), "in:inbox"),
})

type GmailHistoryQuery = v.InferOutput<typeof historyQuerySchema>

/** Past Gmail messages from `messages.list`. The cursor is Gmail's `nextPageToken`. */
export function gmailHistoryCollection(
  resolveClient: () => Promise<GmailClient>,
  bodyLimit: number,
): AgentChannelHistoryCollection<GmailMessage> {
  return {
    async page(options) {
      const query = v.parse(historyQuerySchema, options.query)
      const client = await resolveClient()
      if (query.ids) {
        const ids = [...new Set(query.ids)]
        let start = options.cursor === undefined ? 0 : Number(options.cursor)
        if (options.cursor !== undefined && !(Number.isSafeInteger(start) && start > 0 && start < ids.length)) throw agentDiagnostics.AGENT_R0936({ message: "[vitehub] Invalid Gmail history cursor." })
        while (true) {
          const end = Math.min(ids.length, start + Math.min(Math.max(options.limit ?? 50, 1), 100))
          const items = await getGmailMessages(client, ids.slice(start, end), bodyLimit)
          if (items.length || end === ids.length) return { items, nextCursor: end < ids.length ? String(end) : null }
          start = end
        }
      }
      let cursor = options.cursor
      while (true) {
        let page: { ids: string[], nextPageToken?: string }
        try {
          page = await listGmailMessageIds(client, {
            labelIds: query.labelIds,
            limit: Math.min(Math.max(options.limit ?? 50, 1), 100),
            ...(cursor ? { pageToken: cursor } : {}),
            query: query.query,
          })
        }
        catch (error) {
          if (cursor && gmailErrorStatus(error) === 400) throw agentDiagnostics.AGENT_R0936({ message: "[vitehub] Invalid Gmail history cursor." })
          throw error
        }
        const items = await getGmailMessages(client, page.ids, bodyLimit)
        if (items.length || !page.nextPageToken) return { items, nextCursor: page.nextPageToken ?? null }
        cursor = page.nextPageToken
      }
    },
    async parseQuery(input: AgentChannelHistoryQuery): Promise<GmailHistoryQuery> {
      const { ids, labelIds } = input
      return v.parse(historyQuerySchema, {
        ...input,
        ...(typeof ids === "string" ? { ids: [ids] } : {}),
        ...(typeof labelIds === "string" ? { labelIds: [labelIds] } : {}),
      })
    },
    querySchema: historyQuerySchema,
  }
}

