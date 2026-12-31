/*
 * Interrupted chat: the inline chat Invocations of this process and their recovery after a host restart.
 *
 * This module owns:
 * - the set of running inline chat Invocations and the drain that interrupts them when the host stops.
 * - the interrupted chat index in Chat State, with one record for each running inline Invocation.
 * - the `HOST_RESTARTED` error, the restart notice, and the retry of one interrupted record.
 *
 * Callers rely on these invariants:
 * - Each index change holds a State lock and commits with that lock. A lock or commit failure throws
 *   `AGENT_CHAT_RECOVERY_INDEX_CONFLICT`.
 * - A record is retried at most once. The retry message ID ends with the retry suffix. After a second restart, the
 *   thread gets the `exhausted` notice and no retry.
 * - At start, a record is interrupted only when it started before this process and no live run holds its journal
 *   claim. When the journal check fails, the start time decides.
 * - A sweep retries newly failed Invocations and expired recovery claims. A live run releases
 *   its claim before it removes its record, so a free claim alone does not show an interrupted record.
 * - When the journal shows that the Invocation completed, the record gets no notice and no retry.
 * - The retry of a record gets the steps that recovery took from its Invocation. The steps stay in memory from the
 *   retry message until the retry turn takes them, and are dropped when no turn takes them.
 * - The drain waits `timeoutMs` (default 0), interrupts the rest, then waits `settleMs` (default 15 seconds).
 *
 * This module does not create the Chat instance or find the Channel registrations. `resumeInterruptedChatInvocations`
 * in `routes.ts` does that.
 */
import { type AgentStateCacheMutation, acquireLockWith, releaseLockWith, requireAtomicAgentStateLock } from "../internal/state-lock.ts"
import { ViteHubError } from "@vite-hub/runtime"
import { loadChatSdk } from "./chat-sdk.ts"
import { resolveChatErrorFallbackText } from "../chat-trigger.ts"
import { agentInvocationClaimState, agentInvocationId, isAgentInvocations } from "../invocations.ts"
import type { AgentInvocationStep } from "../invocations.ts"
import type { InlineChatTurn } from "../internal/inline-chat-step-log.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { interruptedChatRetrySuffix } from "../internal/chat-reply.ts"
import type { ViteAgentRouteRuntimeContext } from "./route-runtime.ts"
import type { AgentChatOptions, AgentInput, AgentWebhookRegistrationDefinition } from "../types.ts"
import { transcriptRecorders } from "./chat-transcripts.ts"
import { chatErrorHookArgs } from "./chat-delivery.ts"
import type { Adapter, Chat, Message as ChatSdkMessage, StateAdapter, Thread } from "chat"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import { agentRecoverySweepGraceMs, reportAgentRecoveryFailure } from "./recovery-sweep.ts"

export interface InlineChatInvocation extends InlineChatTurn {
  interrupted: boolean
  persisted: Promise<void>
  settled: Promise<void>
  interrupt(): void
  setPlaceholder(placeholder: unknown): void
  forget(): Promise<void>
  finish(): void
}

export interface InterruptedChatRecord {
  hasSteps?: true
  steps?: readonly AgentInvocationStep[]
  agentName: string
  channelId?: string
  message: ReturnType<ChatSdkMessage["toJSON"]>
  placeholderId?: string
  /** A failed retry dispatch must not deliver or record this recovery notice again. */
  recoveryNoticeId?: string
  /** The recovery owner renews this claim until the retry replaces the record. */
  recoveryToken?: string
  runId: string
  startedAt: string
  threadId: string
  /** Message.toJSON omits the resolved transcript identity. Null preserves an explicit opt-out. */
  transcriptUserKey: string | null
}

export interface DrainInlineChatInvocationsOptions {
  /** How long running inline chat invocations get to finish before they are interrupted. */
  timeoutMs?: number
  /** How long interrupted invocations get to persist their record and post their HOST_RESTARTED notice. */
  settleMs?: number
}

export interface DrainInlineChatInvocationsResult {
  active: number
  interrupted: number
  unsettled: number
}

const inlineChatInvocations = new Set<InlineChatInvocation>()

const retrySteps = new Map<string, readonly AgentInvocationStep[]>()
const retryStepsKey = (agentName: string, threadId: string, messageId: string) => JSON.stringify([agentName, threadId, messageId])

const interruptedChatRetryNote = "[Retry after interruption] A server restart interrupted the previous attempt at this request. Before creating branches, commits, pull requests, comments, or messages, check whether the previous attempt already did it and reuse its results. Files that the previous attempt changed can be missing."

export function hostRestartedError(retry: "pending" | "exhausted"): ViteHubError<"HOST_RESTARTED", { retry: "pending" | "exhausted" }> {
  return new ViteHubError("HOST_RESTARTED", retry === "exhausted"
    ? "The host restarted twice before this Agent Invocation finished."
    : "The host restarted before this Agent Invocation finished.", { details: { retry } })
}

export function interruptedChatIndexKey(keyPrefix: string): string {
  return `${keyPrefix}vitehub:interrupted-chat`
}

export function interruptedChatStepsKey(keyPrefix: string, runId: string): string {
  return `${interruptedChatIndexKey(keyPrefix)}:steps:${runId}`
}

export async function updateInterruptedChatIndex(
  state: StateAdapter,
  keyPrefix: string,
  update: (records: Record<string, InterruptedChatRecord>, mutations: AgentStateCacheMutation[]) => void | Promise<void>,
): Promise<void> {
  const atomic = requireAtomicAgentStateLock(state)
  const cache = atomic.forCacheLocks?.() ?? atomic
  const key = interruptedChatIndexKey(keyPrefix)
  for (let attempt = 0; attempt < 50; attempt++) {
    const acquired = await acquireLockWith(cache, `${key}:lock`, 10_000, [], [key]).catch(() => null)
    if (!acquired?.lock) {
      await new Promise(resolve => setTimeout(resolve, 100))
      continue
    }
    const [current] = acquired.values
    // SAFETY: This private index is written only with InterruptedChatRecord values below.
    const records = isRuntimeRecord(current) ? { ...current } as Record<string, InterruptedChatRecord> : {}
    const mutations: AgentStateCacheMutation[] = []
    const saved = Object.values(records).filter(record => record.hasSteps)
    let committed: boolean
    try {
      await update(records, mutations)
      for (const { runId } of saved) {
        if (!records[runId]?.hasSteps) mutations.push({ type: "delete", key: interruptedChatStepsKey(keyPrefix, runId) })
      }
      committed = (await releaseLockWith(cache, acquired.lock, [...mutations, Object.keys(records).length
        ? { type: "set", key, value: records }
        : { type: "delete", key }], [])).committed
    }
    catch (error) {
      await cache.releaseLock(acquired.lock).catch(() => undefined)
      throw error
    }
    if (!committed) throw agentDiagnostics.AGENT_CHAT_RECOVERY_INDEX_CONFLICT({ step: "commit" })
    return
  }
  throw agentDiagnostics.AGENT_CHAT_RECOVERY_INDEX_CONFLICT({ step: "acquire" })
}

export function interruptedChatRetryAttempt(messageId: unknown): number {
  return typeof messageId === "string" ? messageId.split(interruptedChatRetrySuffix).length - 1 : 0
}

export function registerInlineChatInvocation(options: {
  abort: AbortController
  agentName: string
  keyPrefix: string
  message: ChatSdkMessage
  registration: AgentWebhookRegistrationDefinition
  runId: string | undefined
  state: StateAdapter
}): InlineChatInvocation {
  const { abort, agentName, keyPrefix, message, registration, runId, state } = options
  let resolveSettled!: () => void
  const logError = (error: unknown) => console.error("[vitehub] Inline chat restart record could not be updated.", error)
  const serialize = Reflect.get(message, "toJSON")
  const retryable = Boolean(runId) && typeof serialize === "function" && interruptedChatRetryAttempt(message.id) === 0
  const stepsKey = retryStepsKey(agentName, message.threadId, message.id)
  const steps = retrySteps.get(stepsKey)
  retrySteps.delete(stepsKey)
  const entry: InlineChatInvocation = {
    ...(steps ? { steps } : {}),
    retryPending: () => entry.interrupted && retryable,
    interrupted: false,
    persisted: Promise.resolve(),
    settled: new Promise<void>((resolve) => { resolveSettled = resolve }),
    interrupt() {
      if (entry.interrupted) return
      entry.interrupted = true
      abort.abort(hostRestartedError("pending"))
    },
    setPlaceholder(placeholder) {
      const placeholderId = isRuntimeRecord(placeholder) ? placeholder.id : undefined
      if (!runId || typeof placeholderId !== "string") return
      entry.persisted = entry.persisted
        .then(() => updateInterruptedChatIndex(state, keyPrefix, (records) => {
          if (records[runId]) records[runId] = { ...records[runId], placeholderId }
        }))
        .catch(logError)
    },
    async forget() {
      if (!runId) return
      await entry.persisted
      await updateInterruptedChatIndex(state, keyPrefix, (records) => { delete records[runId] }).catch(logError)
    },
    finish() {
      void entry.persisted.finally(() => {
        inlineChatInvocations.delete(entry)
        resolveSettled()
      })
    },
  }
  if (runId && typeof serialize === "function") {
    entry.persisted = updateInterruptedChatIndex(state, keyPrefix, (records) => {
      if (interruptedChatRetryAttempt(message.id) > 0) {
        for (const [previousRunId, previous] of Object.entries(records)) {
          if (previous.agentName === agentName && previous.channelId === registration.channelId && previous.threadId === message.threadId && `${previous.message.id}${interruptedChatRetrySuffix}` === message.id) delete records[previousRunId]
        }
      }
      records[runId] = {
        agentName,
        channelId: registration.channelId,
        message: serialize.call(message),
        runId,
        startedAt: new Date().toISOString(),
        threadId: message.threadId,
        transcriptUserKey: message.userKey ?? null,
      }
    }).catch(logError)
  }
  inlineChatInvocations.add(entry)
  return entry
}

/**
 * Wait for inline chat invocations to finish, then interrupt the rest.
 * Interrupted invocations post the HOST_RESTARTED fallback and keep their
 * restart record, so the next process retries them once.
 */
export async function drainInlineChatInvocations(options: DrainInlineChatInvocationsOptions = {}): Promise<DrainInlineChatInvocationsResult> {
  const wait = async (entries: InlineChatInvocation[], ms: number) => {
    if (!entries.length || !(ms > 0)) return
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      Promise.allSettled(entries.map(async entry => {
        await entry.settled
        await entry.persisted
      })),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, ms) }),
    ])
    clearTimeout(timer)
  }
  const active = inlineChatInvocations.size
  await wait([...inlineChatInvocations], options.timeoutMs ?? 0)
  const remaining = [...inlineChatInvocations]
  for (const entry of remaining) entry.interrupt()
  await wait(remaining, options.settleMs ?? 15_000)
  return { active, interrupted: remaining.length, unsettled: inlineChatInvocations.size }
}

async function interruptedChatFallbackText(
  options: AgentChatOptions | undefined,
  thread: Thread,
  message: ChatSdkMessage,
  retry: "pending" | "exhausted",
): Promise<string | undefined> {
  return await resolveChatErrorFallbackText(options, chatErrorHookArgs(thread, message, undefined, undefined, hostRestartedError(retry), [], undefined, () => undefined))
    .catch(() => undefined)
}

export async function resumeInterruptedChatInvocation(options: {
  adapter: Adapter
  agent: AgentInput<ViteAgentRouteRuntimeContext>
  agentName: string
  chat: Chat
  chatOptions: AgentChatOptions | undefined
  record: InterruptedChatRecord
  renew: () => Promise<boolean>
  persistNotice: (messageId: string) => Promise<void>
  waitUntil: ViteAgentRouteRuntimeContext["waitUntil"]
}): Promise<boolean> {
  const { adapter, agent, agentName, chat, chatOptions, persistNotice, record, waitUntil } = options
  if (!isRuntimeRecord(record) || typeof record.threadId !== "string" || !isRuntimeRecord(record.message) || typeof record.message.id !== "string") return false
  // SAFETY: Agent Definitions expose the invocation journal; only its optional summary reader is used.
  const invocations = isRuntimeRecord(agent) && isRuntimeRecord(agent.invocations) ? agent.invocations as { getSummary?: (id: string) => unknown } : undefined
  const steps = record.steps
  const summary = await Promise.resolve()
    .then(async () => {
      const id = await agentInvocationId(record.runId, agentName)
      return await invocations?.getSummary?.(id)
    })
    .catch(() => undefined)
  if (isRuntimeRecord(summary) && summary.status === "completed") return true
  const { Message } = await loadChatSdk()
  const message = Message.fromJSON(record.message)
  const thread = chat.thread(record.threadId)
  const exhausted = interruptedChatRetryAttempt(record.message.id) >= 1
  const notice = await interruptedChatFallbackText(chatOptions, thread, message, exhausted ? "exhausted" : "pending")
  if (notice && !record.recoveryNoticeId) {
    if (!await options.renew()) return false
    const recorder = transcriptRecorders.get(chat)
    const editedId = typeof record.placeholderId === "string"
      ? await Promise.resolve(adapter.editMessage(record.threadId, record.placeholderId, notice)).then(() => record.placeholderId, () => undefined)
      : undefined
    const messageId = editedId ?? (await thread.post(notice)).id
    await recorder?.outbound(adapter, record.threadId, messageId, notice, record.transcriptUserKey)
    await persistNotice(messageId)
  }
  if (exhausted) return true
  const retry = Message.fromJSON({
    ...record.message,
    id: `${record.message.id}${interruptedChatRetrySuffix}`,
    text: `${interruptedChatRetryNote}\n\n${record.message.text ?? ""}`,
  })
  if (!await options.renew()) return false
  const stepsKey = retryStepsKey(agentName, record.threadId, retry.id)
  if (steps) retrySteps.set(stepsKey, steps)
  const heartbeat = setInterval(() => {
    options.renew().then((owned) => {
      if (!owned) clearInterval(heartbeat)
    }).catch(error => reportAgentRecoveryFailure("[vitehub] Chat retry claim renewal failed.", error))
  }, agentRecoverySweepGraceMs / 3)
  heartbeat.unref?.()
  try {
    await chat.processMessage(adapter, record.threadId, retry, { deduplicate: false, waitUntil })
    return true
  }
  catch (error) {
    console.error("[vitehub] Interrupted chat invocation retry failed.", error)
    return false
  }
  finally {
    clearInterval(heartbeat)
    retrySteps.delete(stepsKey)
  }
}

/**
 * A chat record is interrupted when it started before this process and no live run holds the journal claim of its
 * Invocation. Processes can share one journal and one State, so a record from before this process can belong to a
 * live run in another process. Without a journal record, only the start time is known.
 */
export async function isInterruptedChatRecord(
  invocations: unknown,
  agentName: string,
  record: InterruptedChatRecord,
  recoveryBefore: number,
): Promise<boolean> {
  if (typeof record.startedAt !== "string" || !(Date.parse(record.startedAt) < recoveryBefore)) return false
  if (!isAgentInvocations(invocations) || typeof record.runId !== "string") return true
  try {
    return await agentInvocationClaimState(invocations, await agentInvocationId(record.runId, agentName)) !== "held"
  }
  catch (error) {
    reportAgentRecoveryFailure("[vitehub] Interrupted chat invocation claim check failed. The start time decides.", error)
    return true
  }
}
