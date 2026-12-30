import type {
  AgentInvocationRecord,
  AgentInvocations,
  AgentInvocationStep,
  AgentInvocationStore,
  AgentInvocationSummary,
} from "../invocations.ts"
import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { getInstanceId } from "@vite-hub/runtime"
import { emitRunFailed } from "@vite-hub/runtime/internal/run-failed"

import { isPendingGmailRetry, pendingGmailRetry } from "../internal/channel-item-reservation.ts"
import { invocationDiagnostics } from "../invocation-diagnostics.ts"
import { reportAgentRecoveryFailure } from "./recovery-sweep.ts"

/** A claim id that starts with `getInstanceId()`, so the journal shows which instance holds an Invocation. */
export function createInvocationClaimId(prefix = ""): string {
  return `${getInstanceId().slice(0, 200)}/${prefix}${globalThis.crypto.randomUUID()}`
}

export async function failInterruptedAgentInvocations(
  store: AgentInvocationStore,
  options: {
    before?: number
    target?: AgentInvocationSummary
    claimLeaseMs?: number
    limit?: number
    message?: string
    failureCode?: string
    agentName?: string
    recoveryTimeoutMs?: number
    /** Waits `recoveryTimeoutMs` and retries Invocations that a claim blocked. The periodic sweep turns it off. */
    waitForBlocked?: boolean
    canRecover?: () => boolean
    /** Runs with each Invocation that recovery failed. */
    onFailed?: (invocation: AgentInvocationSummary) => void
    recover: (invocation: AgentInvocationSummary) => boolean | Promise<boolean>
    /** Gets the steps of each Invocation that has a step log, before the `failed` status deletes them. */
    interruptedSteps?: (id: string, steps: AgentInvocationStep[]) => Promise<void>
  },
): Promise<number> {
  const before = options.before ?? Date.now()
  const claimLeaseMs = options.claimLeaseMs ?? 30_000
  const recoveryTimeoutMs = options.recoveryTimeoutMs ?? claimLeaseMs
  const limit = options.limit ?? 100
  let cursor: string | undefined
  let failed = 0
  const blocked: (AgentInvocationSummary & { blockedClaimToken: string })[] = []
  const seenCursors = new Set<string>()
  let paginationError: Error | undefined
  const canRecover = options.canRecover ?? (() => true)
  const fail = async (invocation: AgentInvocationSummary, replaceClaimToken?: string): Promise<boolean> => {
    if (!canRecover()) return false
    const claimId = createInvocationClaimId("recovery_")
    if (!await store.claim(invocation.id, claimId, claimLeaseMs,
      replaceClaimToken === undefined ? undefined : { replaceClaimToken })) return false
    const message = options.message || "The host stopped before this Agent Invocation finished."
    const timestamp = new Date().toISOString()
    let updated: Awaited<ReturnType<AgentInvocationStore["update"]>>
    try {
      if (!canRecover()) return false
      const current = await store.getSummary(invocation.id)
      if (!canRecover() || (current?.status !== "pending" && current?.status !== "running")) return false
      if (!await options.recover(current) || !canRecover()) return false
      if (store.getSteps && store.putStep && current.executionMode !== "workflow" && !current.workflow && current.origin === "gmail" && !current.cancelRequestedAt) {
        if (isPendingGmailRetry(current)) return false
        const retry = pendingGmailRetry(current.annotations)
        if (retry) {
          await store.update(current.id, { ...retry, timestamp }, claimId)
          return false
        }
      }
      if (options.interruptedSteps) {
        try {
          const steps = await store.getSteps?.(invocation.id)
          if (steps?.length) await options.interruptedSteps(invocation.id, steps)
        }
        catch (error) {
          reportAgentRecoveryFailure("[vitehub] Interrupted Invocation steps could not be saved for the chat retry.", error)
        }
      }
      updated = await store.update(invocation.id, { error: { message, ...(options.failureCode ? { code: options.failureCode } : {}) }, status: "failed", timestamp }, claimId)
    }
    finally {
      await store.release(invocation.id, claimId)
    }
    if (updated?.status !== "failed") return false
    options.onFailed?.(updated)
    await emitRunFailed({ event: "invocation.failed", agent: invocation.agentName ?? null, invocationId: invocation.id, error: { message }, failedAt: timestamp })
    return true
  }
  if (options.target) return await fail(options.target) ? 1 : 0
  do {
    if (!canRecover()) return failed
    const records = await store.list({ cursor, limit, status: ["pending", "running"], ...(options.agentName ? { agentName: options.agentName } : {}) })
    if (records.cursor && seenCursors.has(records.cursor)) {
      paginationError = new Error("[vitehub] Agent Invocation listing returned a repeated pagination cursor.")
      break
    }
    if (records.cursor) seenCursors.add(records.cursor)
    const eligible = records.invocations.filter((invocation) => {
      const startedAt = Date.parse(invocation.startedAt || invocation.createdAt)
      return Number.isFinite(startedAt) && startedAt < before
    })
    await mapWithLimit(eligible, 8, async (invocation) => {
      if (!canRecover()) return
      if (!await options.recover(invocation) || !canRecover()) return
      if (await fail(invocation)) {
        failed += 1
        return
      }
      if (options.waitForBlocked === false || !canRecover()) return
      const blockedClaimToken = await store.getClaimToken(invocation.id)
      if (blockedClaimToken !== undefined) blocked.push({ ...invocation, blockedClaimToken })
    })
    if (!canRecover()) return failed
    cursor = records.cursor
  } while (cursor)
  if (blocked.length > 0) {
    await new Promise(resolve => setTimeout(resolve, recoveryTimeoutMs))
    if (!canRecover()) return failed
    await mapWithLimit(blocked, 8, async (invocation) => {
      if (!canRecover()) return
      const current = await store.getSummary(invocation.id)
      if (!canRecover()) return
      if (current && (current.status === "pending" || current.status === "running")
        && await options.recover(current) && await fail(current, invocation.blockedClaimToken)) failed += 1
    })
  }
  if (paginationError) throw paginationError
  return failed
}

export function summarizeAgentInvocationWorkload(
  recent: readonly Pick<AgentInvocationRecord, "createdAt" | "startedAt" | "status">[],
  processStartedAt: number,
): { active: number, completed: number, failed: number, stale: number, total: number } {
  const counts = { active: 0, completed: 0, failed: 0, stale: 0, total: recent.length }
  for (const invocation of recent) {
    if (invocation.status === "pending" || invocation.status === "running") {
      const startedAt = Date.parse(invocation.startedAt || invocation.createdAt)
      if (Number.isFinite(startedAt) && startedAt < processStartedAt) counts.stale += 1
      else counts.active += 1
    }
    else if (invocation.status === "completed") counts.completed += 1
    else if (invocation.status === "failed") counts.failed += 1
  }
  return counts
}

export async function readAgentInvocationWorkload(
  invocations: Pick<AgentInvocations, "list">,
  processStartedAt: number,
  options: { agentName?: string } = {},
): Promise<{ active: number, completed: number, failed: number, stale: number, total: number }> {
  const recent = await invocations.list({ limit: 100, ...(options.agentName ? { agentName: options.agentName } : {}) })
  const records = new Map(recent.invocations.map(invocation => [invocation.id, invocation]))
  let cursor: string | undefined
  const seenCursors = new Set<string>()
  do {
    const active = await invocations.list({ cursor, limit: 100, status: ["pending", "running"], ...(options.agentName ? { agentName: options.agentName } : {}) })
    for (const invocation of active.invocations) records.set(invocation.id, invocation)
    if (active.cursor && seenCursors.has(active.cursor)) {
      throw invocationDiagnostics.AGENT_INVOCATION_CURSOR_REPEATED()
    }
    if (active.cursor) seenCursors.add(active.cursor)
    cursor = active.cursor
  } while (cursor)
  return summarizeAgentInvocationWorkload([...records.values()], processStartedAt)
}
