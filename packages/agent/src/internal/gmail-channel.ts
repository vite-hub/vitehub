import { acquireLockWith, getManyCacheValues, releaseLockWith, requireAtomicAgentStateLock, type AgentStateCacheMutation, type AtomicAgentStateLockAdapter } from "./state-lock.ts"

import { isRuntimeDiagnostic } from "@vite-hub/runtime"

import { agentDiagnostics } from "../runtime-diagnostics.ts"
import { acquireChannelStateLock } from "./channel-state.ts"
import { redactCredentialText } from "./credential-redaction.ts"
import { getGmailMessageLabelsSettled, getGmailMessagesSettled, gmailErrorStatus, gmailMailboxProfile, listGmailHistory, listGmailMessageIds, startGmailWatch } from "@vite-hub/channels/server/internal/gmail"

import type { ReplayChannelResult } from "../channel-replay.ts"
import type { AgentChannelStateBinding } from "../types.ts"
import type { AgentChannelSkippedMessage, AgentChannelStatus } from "./channel-status.ts"
import type { GmailClient, GmailMessage } from "@vite-hub/channels/adapters"

const syncLockTtlMs = 60_000
const syncDeadlineMs = 4 * 60_000
const stuckSyncMs = syncDeadlineMs + 60_000
const watchRenewalMarginMs = 24 * 60 * 60_000
const messageFetchConcurrency = 5
const checkpointIntervalMs = 2_500
const minimalBatchSize = 50
const fullBatchSize = 20
export const gmailDefaultMaxAttempts = 5
const maxSkippedMessages = 100
const failingAfterSyncs = 2
const maxErrorLength = 500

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
  /**
   * Optional callback reporting whether a Gmail write (`modify` or `trash`) occurred during `dispatch`.
   * When true, the sync runs a fast `history.list` sweep before finishing so self-triggered echo pushes hit the cursor cache.
   */
  didWrite?: () => boolean
  /** Starts one Invocation per message with a stable Invocation ID. */
  dispatch: (messages: GmailMessage[], options?: { prechecked: true, gmailRetries: number }) => Promise<ReplayChannelResult>
  /**
   * Optional batched pre-check run before fetching a page of messages from Gmail. Returns the subset of `ids` that
   * already have a handled Invocation and do not need to be fetched or dispatched again.
   */
  areHandled?: (ids: readonly string[]) => Promise<ReadonlySet<string>>
  /**
   * Optional pre-check run before fetching a message from Gmail. Returns `true` when the message already has a handled
   * Invocation and does not need to be fetched or dispatched again.
   */
  isHandled?: (id: string) => Promise<boolean>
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
): Promise<GmailMailboxRecord> {
  const record = stored ? stored.record : await state.get<GmailMailboxRecord>(keys.mailbox)
  if (!record) return {}
  return mailbox && record.mailbox && record.mailbox !== mailbox ? {} : record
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
  const values = await getManyCacheValues(state, [keys.mailbox, keys.skipped])
  // SAFETY: Only this module writes the mailbox and skipped keys, with GmailMailboxRecord and AgentChannelSkippedMessage[].
  const [record, skipped] = values as [GmailMailboxRecord | null, AgentChannelSkippedMessage[] | null]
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
  const needsSeen = (next: GmailSyncProgress) => next.nextPageToken !== undefined || next.pageToken !== undefined
  const ensureSyncStarted = async (): Promise<void> => {
    if (!lease.record.syncStartedAt) await lease.write({ ...lease.record, syncStartedAt: new Date().toISOString() })
  }
  const save = async (next: GmailSyncProgress, saveSeen = false): Promise<void> => {
    const syncStartedAt = lease.record.syncStartedAt ?? new Date().toISOString()
    const persistSeen = (saveSeen || !seenStored) && (seenStored || needsSeen(next))
    await lease.write({ ...lease.record, progress: next, syncStartedAt }, persistSeen ? [{ key: keys.seen, type: "set", value: [...seen] }] : [])
    if (persistSeen) seenStored = true
    progress = next
  }
  const stop = async (): Promise<MailboxSyncOutcome> => {
    const persistSeen = !seenStored && needsSeen(progress)
    await lease.write({ ...finishedRecord(lease.record), progress }, persistSeen ? [{ key: keys.seen, type: "set", value: [...seen] }] : [])
    if (persistSeen) seenStored = true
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

  interface SettlementEntry {
    dispatched: boolean
    failure: string | undefined
    id: string
  }

  const settleBatch = async (entries: readonly SettlementEntry[], persist = true): Promise<void> => {
    if (!entries.length) return
    const nextAttempts = new Map<string, { attempts: number, error: string }>(Object.entries(progress.attempts ?? {}))
    const removePending = new Set<string>()
    const addRetry = new Set<string>()
    const removeRetry = new Set<string>()
    const newlySkipped: AgentChannelSkippedMessage[] = []
    for (const { dispatched, failure, id } of entries) {
      const previous = nextAttempts.get(id)
      nextAttempts.delete(id)
      const count = (previous?.attempts ?? 0) + 1
      const retry = failure !== undefined && count < maxAttempts
      if (failure !== undefined && !retry) {
        const skippedAt = new Date().toISOString()
        newlySkipped.push({ attempts: count, error: failure, id, skippedAt })
        log("message.skipped", { attempts: count, error: failure, id })
      }
      if (retry) nextAttempts.set(id, { attempts: count, error: failure })
      const keepPending = retry && !dispatched
      if (!keepPending) removePending.add(id)
      if (retry && dispatched) {
        addRetry.add(id)
        removeRetry.delete(id)
      }
      else if (!retry) {
        removeRetry.add(id)
        addRetry.delete(id)
      }
    }
    if (newlySkipped.length) {
      lease.assertOwner()
      const skippedIds = new Set(newlySkipped.map(message => message.id))
      await updateSkippedMessages(state, sync.state.keyPrefix, skipped =>
        [...newlySkipped.toReversed(), ...skipped.filter(message => !skippedIds.has(message.id))].slice(0, maxSkippedMessages))
    }
    const nextPendingIds = removePending.size ? progress.pendingIds.filter(pendingId => !removePending.has(pendingId)) : progress.pendingIds
    let nextRetryIds = removeRetry.size ? progress.retryIds.filter(retryId => !removeRetry.has(retryId)) : progress.retryIds
    if (addRetry.size) nextRetryIds = [...new Set([...nextRetryIds, ...addRetry])]
    const nextProgress: GmailSyncProgress = {
      ...progress,
      attempts: Object.fromEntries(nextAttempts),
      pendingIds: nextPendingIds,
      retryIds: nextRetryIds,
    }
    if (persist) await save(nextProgress)
    else progress = nextProgress
  }

  let historyInboxIds = new Set<string>()
  const dispatchMessageIds = async (ids: readonly string[], retrying = false): Promise<boolean> => {
    if (!ids.length) return true
    const prechecked = Boolean(sync.areHandled || sync.isHandled)
    const deferredSettlements: SettlementEntry[] = []
    let lastCheckpointAt = Date.now()
    const handleFetchFailure = async (id: string, reason: unknown, batchSettlements: SettlementEntry[]): Promise<void> => {
      if (!isMessageFailure(reason)) {
        if (deferredSettlements.length) await settleBatch(deferredSettlements)
        throw reason
      }
      const previousAttempt = progress.attempts ? new Map(Object.entries(progress.attempts)).get(id) : undefined
      const count = (previousAttempt?.attempts ?? 0) + 1
      const retry = count < maxAttempts
      batchSettlements.push({ dispatched: false, failure: failureText(reason), id })
      if (retry) {
        await settleBatch([...deferredSettlements, ...batchSettlements])
        deferredSettlements.length = 0
        throw reason
      }
    }
    let unhandledIds: readonly string[] = ids
    if (sync.areHandled) {
      if (lease.pastDeadline()) return false
      lease.assertOwner()
      const handledIds = await sync.areHandled(ids)
      const remaining: string[] = []
      for (const id of ids) {
        if (handledIds.has(id)) deferredSettlements.push({ dispatched: true, failure: undefined, id })
        else remaining.push(id)
      }
      unhandledIds = remaining
    }
    for (let windowStart = 0; windowStart < unhandledIds.length; windowStart += minimalBatchSize) {
      if (lease.pastDeadline()) {
        if (deferredSettlements.length) await settleBatch(deferredSettlements)
        return false
      }
      lease.assertOwner()
      let windowIds = unhandledIds.slice(windowStart, windowStart + minimalBatchSize)
      if (!sync.areHandled && sync.isHandled) {
        const remaining: string[] = []
        for (let start = 0; start < windowIds.length; start += messageFetchConcurrency) {
          const slice = windowIds.slice(start, start + messageFetchConcurrency)
          const handledFlags = await Promise.all(slice.map(id => sync.isHandled!(id)))
          for (const [index, id] of slice.entries()) {
            if (handledFlags[index]) deferredSettlements.push({ dispatched: true, failure: undefined, id })
            else remaining.push(id)
          }
        }
        windowIds = remaining
      }
      if (!windowIds.length) continue
      let fullIds: string[] = windowIds
      if (!retrying) {
        const needMinimal = windowIds.filter(id => !historyInboxIds.has(id))
        if (needMinimal.length) {
          const labelResults = await getGmailMessageLabelsSettled(client, needMinimal)
          const minimalById = new Map<string, PromiseSettledResult<string[] | undefined>>(
            needMinimal.map((id, index) => [id, labelResults[index]!]),
          )
          const inboxIds: string[] = []
          const minimalSettlements: SettlementEntry[] = []
          for (const id of windowIds) {
            if (historyInboxIds.has(id)) {
              inboxIds.push(id)
              continue
            }
            const result = minimalById.get(id)!
            if (result.status === "rejected") {
              await handleFetchFailure(id, result.reason, minimalSettlements)
              continue
            }
            if (result.value?.includes("INBOX")) inboxIds.push(id)
            else minimalSettlements.push({ dispatched: true, failure: undefined, id })
          }
          if (minimalSettlements.some(entry => entry.failure !== undefined)) {
            await settleBatch([...deferredSettlements, ...minimalSettlements])
            deferredSettlements.length = 0
          }
          else if (minimalSettlements.length) {
            deferredSettlements.push(...minimalSettlements)
          }
          fullIds = inboxIds
        }
      }
      for (let fetchStart = 0; fetchStart < fullIds.length; fetchStart += fullBatchSize) {
        if (lease.pastDeadline()) {
          if (deferredSettlements.length) await settleBatch(deferredSettlements)
          return false
        }
        lease.assertOwner()
        const fetchChunk = fullIds.slice(fetchStart, fetchStart + fullBatchSize)
        const fetched = await getGmailMessagesSettled(client, fetchChunk, sync.bodyLimit)
        const batchSettlements: SettlementEntry[] = []
        const toDispatch: { id: string, message: GmailMessage }[] = []
        for (const [index, id] of fetchChunk.entries()) {
          const result = fetched[index]!
          if (result.status === "rejected") {
            await handleFetchFailure(id, result.reason, batchSettlements)
            continue
          }
          const message = result.value
          if (message && (retrying || message.labelIds.includes("INBOX"))) toDispatch.push({ id, message })
          else batchSettlements.push({ dispatched: true, failure: undefined, id })
        }
        if (!toDispatch.length && !batchSettlements.some(entry => entry.failure !== undefined)) {
          deferredSettlements.push(...batchSettlements)
          continue
        }
        if (!toDispatch.length) {
          await settleBatch([...deferredSettlements, ...batchSettlements])
          deferredSettlements.length = 0
          continue
        }
        let nextIndex = 0
        let stoppedByDeadline = false
        let firstDispatchError: unknown
        let hasDispatchError = false
        let checkpointError: unknown
        let checkpointInFlight = false
        let checkpointTask: Promise<void> = Promise.resolve()
        const workerCount = Math.min(messageFetchConcurrency, toDispatch.length)
        await Promise.all(Array.from({ length: workerCount }, async () => {
          while (nextIndex < toDispatch.length) {
            if (hasDispatchError || checkpointError !== undefined) return
            if (lease.pastDeadline()) {
              stoppedByDeadline = true
              return
            }
            const entry = toDispatch[nextIndex++]!
            try {
              lease.assertOwner()
              const result = prechecked
                ? await sync.dispatch([entry.message], { prechecked: true, gmailRetries: maxAttempts - (progress.attempts?.[entry.id]?.attempts ?? 0) - 1 })
                : await sync.dispatch([entry.message])
              const failed = result.failed > 0 || result.items.some(item => item.reason === "existing" && item.invocationStatus === "failed")
              batchSettlements.push({ dispatched: true, failure: failed ? "The Invocation failed." : undefined, id: entry.id })
              if (!checkpointInFlight && !hasDispatchError && checkpointError === undefined && !lease.pastDeadline() && Date.now() - lastCheckpointAt >= checkpointIntervalMs) {
                const snapshot = [...deferredSettlements, ...batchSettlements]
                if (snapshot.length) {
                  deferredSettlements.length = 0
                  batchSettlements.length = 0
                  lastCheckpointAt = Date.now()
                  checkpointInFlight = true
                  checkpointTask = settleBatch(snapshot, true).catch((error: unknown) => {
                    checkpointError ??= error
                  }).finally(() => {
                    checkpointInFlight = false
                  })
                }
              }
            }
            catch (error) {
              if (!hasDispatchError) {
                hasDispatchError = true
                firstDispatchError = error
              }
            }
          }
        }))
        await checkpointTask
        const allSettlements = [...deferredSettlements, ...batchSettlements]
        deferredSettlements.length = 0
        batchSettlements.length = 0
        if (checkpointError !== undefined) throw checkpointError
        if (allSettlements.length) {
          const isLast = !stoppedByDeadline
            && windowStart + minimalBatchSize >= unhandledIds.length
            && fetchStart + fullBatchSize >= fullIds.length
          const finishesImmediately = isLast
            && !retrying
            && !progress.nextPageToken
            && !hasDispatchError
            && !progress.retryIds.length
            && !allSettlements.some(entry => entry.failure !== undefined)
          const persist = !finishesImmediately && (!stoppedByDeadline || hasDispatchError)
          await settleBatch(allSettlements, persist)
          if (persist) lastCheckpointAt = Date.now()
        }
        if (hasDispatchError) throw firstDispatchError
        if (stoppedByDeadline) return false
      }
    }
    if (deferredSettlements.length) {
      const finishesImmediately = !retrying
        && !progress.nextPageToken
        && !progress.retryIds.length
        && !deferredSettlements.some(entry => entry.failure !== undefined)
      await settleBatch(deferredSettlements, !finishesImmediately)
    }
    return true
  }
  if (progress.retryIds.length || progress.pendingIds.length) await ensureSyncStarted()
  if (!await dispatchMessageIds(progress.retryIds, true)) return await stop()
  while (!progress.done) {
    if (!progress.pageLoaded) {
      if (lease.pastDeadline()) return await stop()
      lease.assertOwner()
      let ids: string[]
      let nextPageToken: string | undefined
      let historyId = progress.historyId
      historyInboxIds = new Set()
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
        historyInboxIds = new Set(page.inboxIds)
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
  if (sync.didWrite?.() && !lease.pastDeadline()) {
    try {
      const sweep = await listGmailHistory(client, { startHistoryId: progress.historyId })
      if (!sweep.ids.length && !sweep.nextPageToken && isNewerHistoryId(sweep.historyId, progress.historyId)) {
        progress = { ...progress, historyId: sweep.historyId }
      }
    }
    catch (error) {
      log("cursor.sweep_failed", { error: failureText(error) })
    }
  }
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
      known = (await readMailboxRecord(state, keys, sync.mailbox)).historyId
      if (known) sync.cursors?.set(cacheKey, known)
    }
    if (known && !isNewerHistoryId(notification, known)) return { finished: true }
  }
  const acquire = async (clear: boolean, onContention?: readonly AgentStateCacheMutation[]) => {
    const { contentionApplied, lock, values } = await acquireLockWith(
      state,
      keys.lock,
      syncLockTtlMs,
      clear ? [{ key: keys.pending, type: "delete" }] : [],
      [keys.mailbox],
      onContention,
    )
    // SAFETY: Only this sync writes the mailbox key, always with a GmailMailboxRecord.
    return { acquired: lock ? { lock, stored: { record: (values[0] ?? null) as GmailMailboxRecord | null } } : undefined, contentionApplied: contentionApplied === true }
  }
  const initialAcquire = await acquire(false, [{ key: keys.pending, type: "set", value: true }])
  let acquired = initialAcquire.acquired
  let clearPending = false
  if (!acquired) {
    if (!initialAcquire.contentionApplied) {
      await state.set(keys.pending, true)
      acquired = (await acquire(true)).acquired
    }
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
    let finishing: { record: GmailMailboxRecord, mutations: readonly AgentStateCacheMutation[] } | undefined
    const recordWrite = (next: GmailMailboxRecord, mutations: readonly AgentStateCacheMutation[]) => {
      const record: GmailMailboxRecord = { ...next, ...(sync.mailbox ? { mailbox: sync.mailbox } : {}) }
      return { mutations: [{ key: keys.mailbox, type: "set" as const, value: record }, ...mutations], record }
    }
    const written = (record: GmailMailboxRecord) => {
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
      lease.record = await readMailboxRecord(state, keys, sync.mailbox, stored)
      recordRead = true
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
            lease.record = await readMailboxRecord(state, keys, sync.mailbox, stored)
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
    acquired = (await acquire(true)).acquired
    if (!acquired) {
      unfinished = true
      break
    }
    clearPending = true
  }
  if (failures.length === 1) throw failures[0]
  if (failures.length > 1) throw new AggregateError(failures, "Gmail mailbox synchronization failed while draining pending notifications.")
  if (watchFailure !== undefined) throw watchFailure
  return { finished: !unfinished }
}
