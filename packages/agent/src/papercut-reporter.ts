/**
 * Sends papercut reports and replays the ones that an earlier send left without an acknowledgement.
 *
 * The first replay pass after start lists the whole journal. Later passes list only the Invocations that changed since
 * the pass before, one interval earlier to allow for another instance's clock, and read again the Invocations whose
 * send failed in this process. Replay reads only the papercut events of a record and gives the event loop a turn
 * after each Invocation: a record can hold megabytes of other observations, and a local SQLite journal reads them on
 * the main thread.
 *
 * A store that ignores `updatedSince` lists the whole journal on every pass.
 */
import { agentDiagnostics } from "./agent-diagnostics.ts"
import * as v from "valibot"
import { agentInvocationId, type AgentInvocations } from "./invocations.ts"
import { withExportDeadline } from "./internal/export-deadline.ts"
import { sanitizeAgentLog } from "./evlog/privacy.ts"
import { createPapercutIndex, type MemoryPapercutIndex } from "./capabilities/papercut-index.ts"
import type { PapercutReportEvent } from "./capabilities/papercuts.ts"

export interface PapercutDelivery {
  uuid: string
  timestamp: string
  properties: Record<string, unknown> & { invocation_id: string, papercut_id: string, message: string }
}

export interface PapercutReporterOptions {
  invocations: () => AgentInvocations | Promise<AgentInvocations>
  send: (delivery: PapercutDelivery, signal: AbortSignal) => Promise<void>
  eventPrefix?: string
  intervalMs?: number
  deliveryTimeoutMs?: number
  uuidNamespace?: string
  sessionUrl?: (invocation: { agentName: string, id: string }) => string | undefined
  onError?: (error: unknown) => void
}

/** In-process counters since start. Undelivered reports stay in the invocation journal for replay. */
export interface PapercutReporterStatus {
  running: boolean
  pending: number
  delivered: number
  failed: number
  /** Distinct papercuts that `index` knows. */
  known: number
  /** Reports that `index` counted as repeats instead of new reports. */
  repeats: number
}

export interface PapercutReporter {
  /** Pass it as `papercuts({ dedupe })`. `index.list()` gives per-papercut counts for a digest. */
  index: MemoryPapercutIndex
  report(input: PapercutReportEvent | PapercutDelivery): Promise<void>
  start(): void
  status(): PapercutReporterStatus
  stop(): Promise<void>
}

/** Durable, at-least-once delivery. The destination must deduplicate the stable UUID. */
export function createPapercutReporter(options: PapercutReporterOptions): PapercutReporter {
  const prefix = options.eventPrefix || "agent.papercut"
  const intervalMs = options.intervalMs ?? 60_000
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1 || intervalMs > 2_147_483_647) throw agentDiagnostics.AGENT_TIMER_DURATION_INVALID({ option: "Papercut replay interval" })
  const timeoutMs = options.deliveryTimeoutMs ?? 10_000
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) throw agentDiagnostics.AGENT_TIMER_DURATION_INVALID({ option: "Papercut deliveryTimeoutMs" })
  let closing = false
  const reports = new Set<Promise<void>>()
  const pendingEvent = `${prefix}.pending`
  const deliveredEvent = `${prefix}.delivered`
  const active = new Map<string, Promise<void>>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let replay: Promise<void> | undefined
  let cursor: string | undefined
  let passStartedAt = 0
  let lastCompletePassStartedAt: number | undefined
  const invocationsWithFailedSend = new Set<string>()
  let running = false
  const counts = { delivered: 0, failed: 0 }
  const index = createPapercutIndex()

  function reportError(error: unknown) {
    try { options.onError?.(error) }
    catch { /* Reporting errors must not stop replay. */ }
  }

  const envelopeSchema = v.object({
    uuid: v.pipe(v.string(), v.uuid()),
    timestamp: v.pipe(v.string(), v.check(value => Number.isFinite(Date.parse(value)))),
    properties: v.looseObject({ invocation_id: v.pipe(v.string(), v.nonEmpty()), papercut_id: v.pipe(v.string(), v.nonEmpty()), message: v.pipe(v.string(), v.nonEmpty()) }),
  })
  function parse(value: unknown): PapercutDelivery | undefined {
    if (!v.is(v.string(), value)) return
    try {
      const result = v.safeParse(envelopeSchema, JSON.parse(value))
      return result.success ? result.output : undefined
    }
    catch { return }
  }

  function deliver(delivery: PapercutDelivery, journal: AgentInvocations): Promise<void> {
    const current = active.get(delivery.uuid)
    if (current) return current
    const sending = (async () => {
      const invocationId = delivery.properties.invocation_id
      const record = await journal.get(invocationId, { observationNames: [deliveredEvent] })
      if (record?.observations.some(item => item.name === deliveredEvent && item.attributes?.["papercut.uuid"] === delivery.uuid)) return
      await withExportDeadline(timeoutMs, signal => options.send(delivery, signal))
      const acknowledged = await journal.appendObservation(invocationId, {
        name: deliveredEvent, type: "capability",
        attributes: { "capability.id": "papercuts", "papercut.uuid": delivery.uuid },
      }, { id: `papercut-delivered:${delivery.uuid}` })
      if (!acknowledged?.observations.some(item => item.name === deliveredEvent && item.attributes?.["papercut.uuid"] === delivery.uuid)) {
        throw agentDiagnostics.AGENT_PAPERCUT_NOT_PERSISTED({ step: "acknowledgement" })
      }
      counts.delivered++
    })().catch((error: unknown) => { counts.failed++; invocationsWithFailedSend.add(delivery.properties.invocation_id); throw error }).finally(() => active.delete(delivery.uuid))
    active.set(delivery.uuid, sending)
    return sending
  }

  async function persist(delivery: PapercutDelivery) {
    if (!parse(JSON.stringify(delivery))) throw agentDiagnostics.AGENT_PAPERCUT_DELIVERY_INVALID()
    const journal = await options.invocations()
    const record = await journal.appendObservation(delivery.properties.invocation_id, {
      name: pendingEvent, type: "capability", timestamp: delivery.timestamp,
      attributes: { "capability.id": "papercuts", "papercut.uuid": delivery.uuid },
      payload: { visibility: "public", value: JSON.stringify(delivery) },
    }, { id: `papercut-pending:${delivery.uuid}` })
    if (!record?.observations.some(item => item.name === pendingEvent
      && parse(item.payload?.visibility === "public" ? item.payload.value : item.attributes?.["papercut.envelope"])?.uuid === delivery.uuid)) {
      throw agentDiagnostics.AGENT_PAPERCUT_NOT_PERSISTED({ step: "report" })
    }
    return deliver(delivery, journal)
  }

  async function replayInvocation(journal: AgentInvocations, id: string) {
    const invocation = await journal.get(id, { observationNames: [pendingEvent, deliveredEvent] })
    if (invocation?.status === "running" || invocation?.status === "pending") return
    invocationsWithFailedSend.delete(id)
    const acknowledged = new Set(invocation?.observations.filter(item => item.name === deliveredEvent).map(item => item.attributes?.["papercut.uuid"]))
    for (const observation of invocation?.observations || []) {
      if (closing) return
      if (observation.name !== pendingEvent) continue
      const delivery = parse(observation.payload?.visibility === "public" ? observation.payload.value : observation.attributes?.["papercut.envelope"])
      if (delivery && delivery.properties.invocation_id === invocation?.id && !acknowledged.has(delivery.uuid)) {
        try {
          await deliver(delivery, journal)
          acknowledged.add(delivery.uuid)
        }
        catch (error) { reportError(error) }
      }
    }
  }

  const eventLoopTurn = () => new Promise<void>(resolve => setImmediate(resolve))

  async function replayPage() {
    const journal = await options.invocations()
    if (cursor === undefined) {
      passStartedAt = Date.now()
      for (const id of new Set(invocationsWithFailedSend)) {
        if (closing) return
        await replayInvocation(journal, id)
        await eventLoopTurn()
      }
    }
    const changedSince = lastCompletePassStartedAt === undefined ? {} : { updatedSince: new Date(lastCompletePassStartedAt - intervalMs).toISOString() }
    const page = await journal.list({ cursor, limit: 100, ...changedSince })
    for (const summary of page.invocations) {
      if (closing) return
      if (summary.status === "running" || summary.status === "pending") continue
      if (summary.capabilityIds && !summary.capabilityIds.includes("papercuts")) continue
      await replayInvocation(journal, summary.id)
      await eventLoopTurn()
    }
    cursor = page.cursor
    if (cursor === undefined) lastCompletePassStartedAt = passStartedAt
  }

  function schedule(delay: number) {
    if (!running) return
    timer = setTimeout(() => {
      replay = replayPage().catch(reportError).finally(() => {
        replay = undefined
        schedule(cursor ? 1000 : intervalMs)
      })
    }, delay)
    timer.unref?.()
  }

  return {
    index,
    report(input: PapercutReportEvent | PapercutDelivery) {
      if (closing) return Promise.reject(new Error("[vitehub] Papercut reporter is closed."))
      const task = (async () => persist("papercut" in input ? await createPapercutDelivery(input, options) : input))()
      reports.add(task)
      void task.finally(() => reports.delete(task)).catch(() => {})
      return task
    },
    start() { if (closing) throw agentDiagnostics.AGENT_PAPERCUT_REPORTER_CLOSED(); if (!running) { running = true; schedule(0) } },
    status() {
      const known = index.list()
      return { running, pending: active.size, ...counts, known: known.length, repeats: known.reduce((total, item) => total + item.count - 1, 0) }
    },
    async stop() {
      closing = true
      running = false
      clearTimeout(timer)
      await withExportDeadline(timeoutMs, async () => { await Promise.allSettled([replay, ...reports, ...active.values()]) })
    },
  }
}

async function sha256(value: string) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))
}

/** Preserve the original report ID, timestamp and invocation across export retries. */
export async function createPapercutDelivery(event: PapercutReportEvent, options: Pick<PapercutReporterOptions, "uuidNamespace" | "sessionUrl"> = {}): Promise<PapercutDelivery> {
  const { papercut, context } = event
  const message = papercut.message?.trim()
  if (!papercut.id?.trim() || !message || message.length > 1000 || !Number.isFinite(Date.parse(papercut.createdAt))) {
    throw agentDiagnostics.AGENT_PAPERCUT_INVALID()
  }
  const agentName = papercut.agent?.name || context.agentIdentity?.name
  const run = papercut.run || context.run
  if (!agentName || !run?.runId) throw agentDiagnostics.AGENT_PAPERCUT_IDENTITY_MISSING()
  const invocationId = await agentInvocationId(run.runId, agentName)
  const bytes = (await sha256(`${options.uuidNamespace || "agent.papercut.v1"}:${papercut.id}`)).slice(0, 16)
  bytes[6] = (bytes[6]! & 0x0f) | 0x50
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("")
  const sessionUrl = options.sessionUrl?.({ agentName, id: invocationId })
  const trace = papercut.trace || context.trace
  const properties = sanitizeAgentLog({
    schema_version: 1, created_at: papercut.createdAt,
    agent_name: agentName, run_id: run.runId, thread_id: run.threadId,
    source: papercut.source, capability: "papercuts", tool: "report_papercut",
    trace_id: trace?.id, parent_trace_context_id: trace?.parentId,
    session_url: sessionUrl, session_link_available: Boolean(sessionUrl),
    grouping_fingerprint: Array.from(await sha256(message.toLowerCase().replace(/\s+/g, " ")), byte => byte.toString(16).padStart(2, "0")).join(""),
    message, invocation_id: invocationId, papercut_id: papercut.id,
  })
  return {
    uuid: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`,
    timestamp: new Date(papercut.createdAt).toISOString(),
    properties: { ...properties, invocation_id: invocationId, papercut_id: String(properties.papercut_id), message: String(properties.message) },
  }
}
