import { agentDiagnostics } from "./agent-diagnostics.ts"
import { readAgentErrorProperty } from "./agent-error.ts"
import { createLogger, type DrainContext, type WideEvent } from "evlog"
import { createDrainPipeline } from "evlog/pipeline"
import { withExportDeadline } from "./internal/export-deadline.ts"
import { defineCapability, eagerFinishExtensionSymbol } from "./capability-runtime.ts"
import { createPapercutReporter, type PapercutReporterOptions } from "./papercut-reporter.ts"
import { papercuts } from "./capabilities/papercuts.ts"
import { diagnostics } from "./capabilities/diagnostics.ts"
import { sanitizeAgentLog } from "./evlog/privacy.ts"
import { agentInvocationId } from "./invocations.ts"
import { resolvePublicUrl } from "@vite-hub/runtime"
import { consoleInvocationUrl } from "@vite-hub/runtime/internal/console"
import type { AgentCapabilityDefinition, AgentFinishEvent, ResolvedAgentRuntimeContext } from "./types.ts"
import type { RuntimeDiagnosticReporter } from "@vite-hub/runtime"
import type { AgentEvlogStatus } from "./internal/observability-types.ts"

export { sanitizeAgentLog } from "./evlog/privacy.ts"

export interface AgentEvlogExporter {
  capture(event: string, properties: Record<string, unknown>, options?: { uuid?: string, timestamp?: Date, signal?: AbortSignal }): Promise<void>
  exception(error: Error, properties: Record<string, unknown>, signal?: AbortSignal): Promise<void>
  logs(events: WideEvent[], signal?: AbortSignal): Promise<void>
  flush(signal?: AbortSignal): Promise<void>
}

export interface AgentEvlogOptions {
  /** Service name defaults to the enclosing agent name when available. */
  service?: string
  /** Runtime environment defaults to NODE_ENV (or development). */
  environment?: string
  metadata?: Record<string, unknown>
  exporter?: AgentEvlogExporter
  maxPending?: number
  deliveryTimeoutMs?: number
  trustedErrorCodes?: readonly string[]
  level?: "minimal" | "standard" | "full"
  /** HTTP request logs sent through the exporter. Defaults to failures only. */
  logs?: "all" | "failures" | false
  /** Console link for an invocation. Defaults to `vitehub({ publicUrl })`. */
  sessionUrl?: (invocation: { agentName: string, id: string }) => string | undefined
  /** Enable resource diagnostics on the same drain. */
  resources?: NonNullable<Parameters<typeof diagnostics>[0]>["resources"]
  /** Durable papercut delivery shares the exporter and its shutdown lifecycle. */
  papercuts?: Omit<PapercutReporterOptions, "send" | "sessionUrl">
}

export type { AgentEvlogStatus }

export interface AgentEvlog {
  capability: AgentCapabilityDefinition
  plugin: (host: AgentEvlogHost, onClose?: () => void) => void
  capture(event: string, properties: Record<string, unknown>, delivery?: { uuid?: string, timestamp?: Date }): Promise<void>
  diagnostics: RuntimeDiagnosticReporter
  event(name: string, properties?: Record<string, unknown>): void
  exception(error: unknown, properties?: Record<string, unknown>): void
  drain(context: DrainContext): void
  status(): AgentEvlogStatus
  flush(): Promise<void>
}

const minimalKeys = /^(?:agent_name|environment|service|run_id|invocation_id|thread_id|trace_id|parent_trace_id|\$ai_trace_id|session_url|model|provider|provider_name|status_code|request_id|method|path|operation|status|level|severity|duration_ms|timestamp|started_at|ended_at|input_tokens|output_tokens|total_tokens|cost_usd|cost_estimated|cost_source|tool_steps|retry|attempt|reason|code|diagnostic_code|diagnostic_status|warning|error|message)$/i
const contentKeys = /(?:prompt|message|input|output|instruction|tool|argument|result|body|context|header|cookie|token|secret|credential)/i

/** Apply the configured observability level before exporter delivery. */
export function filterAgentObservability(level: NonNullable<AgentEvlogOptions["level"]>, properties: Record<string, unknown>): Record<string, unknown> {
  if (level !== "minimal") return properties
  const filtered: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(properties)) {
    if (!minimalKeys.test(key) || contentKeys.test(key)) continue
    filtered[key] = value
  }
  return filtered
}

/** One shared exporter per host. Capability invocations keep their metadata separate. */
export function createAgentEvlog(options: AgentEvlogOptions): AgentEvlog {
  const service = options.service?.trim() || "vitehub-agent"
  // SAFETY: The runtime may expose a partial process object; this narrows only the fields read below.
  // SAFETY: The runtime may expose a partial process object; this narrows only the fields read below.
  const runtimeProcess = (globalThis as { process?: { env?: { NODE_ENV?: string } } }).process
  const environment = options.environment?.trim() || runtimeProcess?.env?.NODE_ENV || "development"
  const maxPending = options.maxPending ?? 1000
  if (!Number.isSafeInteger(maxPending) || maxPending < 1) throw agentDiagnostics.AGENT_OBSERVABILITY_MAX_PENDING_INVALID()
  const timeoutMs = options.deliveryTimeoutMs ?? 10_000
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) throw agentDiagnostics.AGENT_TIMER_DURATION_INVALID({ option: "evlog deliveryTimeoutMs" })
  const sessionUrl = ({ agentName, id }: { agentName: string, id: string }, discoveredName = agentName) => {
    if (options.sessionUrl) return options.sessionUrl({ agentName, id })
    const origin = resolvePublicUrl({ agentName: discoveredName })
    return origin ? consoleInvocationUrl(origin, agentName, id) : undefined
  }
  const exporter = options.exporter
  const level = options.level ?? "standard"
  const exportedLogs = options.logs ?? "failures"
  const metadata = { ...options.metadata, service, environment }
  const pending = new Set<Promise<unknown>>()
  const counts = { accepted: 0, failed: 0, dropped: 0 }
  let closing = false
  let flush: Promise<void> | undefined
  const logs = createDrainPipeline<WideEvent>({
    batch: { size: 25, intervalMs: 1000 },
    retry: { maxAttempts: 1 },
    maxBufferSize: maxPending,
    onDropped(events) { counts.dropped += events.length },
  })(async events => {
    if (!exporter) return
    try { await withExportDeadline(timeoutMs, signal => exporter.logs(events, signal)); counts.accepted += events.length }
    catch (error) { counts.failed += events.length; throw error }
  })

  function track(task: Promise<void>) {
    const tracked = task.then(() => { counts.accepted++ }, () => { counts.failed++ }).finally(() => pending.delete(tracked))
    pending.add(tracked)
    return tracked
  }

  function safeError(error: unknown) {
    let original = error instanceof Error ? error : new Error("Operation failed")
    for (let i = 0; i < 5 && !("code" in original) && original.cause instanceof Error; i++) original = original.cause
    const code = "code" in original && typeof original.code === "string" && /^[a-z0-9_.-]{1,100}$/i.test(original.code) ? original.code : undefined
    const safe = new Error(code && options.trustedErrorCodes?.includes(code) ? String(sanitizeAgentLog({ message: original.message }).message) : "Operation failed")
    safe.name = code || "Error"
    if (original.stack) safe.stack = `${safe.name}: ${safe.message}\n${original.stack.split("\n").filter(line => /^\s+at /.test(line)).map(line => sanitizeAgentLog({ line }).line).join("\n")}`
    return { error: safe, properties: { diagnostic_code: code, diagnostic_fix: "fix" in original ? original.fix : undefined, diagnostic_docs: "docs" in original ? original.docs : undefined } }
  }

  function papercutErrorProperties(error: unknown) {
    const code = readAgentErrorProperty(error, "code")
    const message = error instanceof Error ? error.message : String(error)
    return {
      error_name: error instanceof Error ? error.name : typeof error,
      error_code: typeof code === "string" ? code : undefined,
      error_message: sanitizeAgentLog({ message }).message,
    }
  }

  function emit(event: string, properties: Record<string, unknown>, error?: Error) {
    const filtered = filterAgentObservability(level, { ...properties, ...metadata, event })
    const safe = sanitizeAgentLog(filtered, { allowContent: level === "full" })
    // Reuse the configured evlog drain unless this integration owns an explicit exporter.
    const logger = createLogger(safe, { _deferDrain: Boolean(exporter) })
    if (error) logger.error(error)
    else if (safe.level === "info" || safe.level === "warn" || safe.level === "error" || safe.level === "debug") logger.setLevel(safe.level)
    const emitted = logger.emit()
    if (emitted && exporter) logs(emitted)
    return safe
  }

  async function capture(event: string, properties: Record<string, unknown>, delivery?: { uuid?: string, timestamp?: Date }) {
    if (closing || !exporter) throw agentDiagnostics.AGENT_TELEMETRY_UNAVAILABLE()
    if (pending.size >= maxPending) { counts.dropped++; throw agentDiagnostics.AGENT_TELEMETRY_QUEUE_FULL() }
    const filtered = filterAgentObservability(level, { ...properties, ...metadata, event })
    const task = withExportDeadline(timeoutMs, signal => exporter.capture(event, sanitizeAgentLog(filtered, { allowContent: level === "full" }), { ...delivery, signal }))
    // Explicit reports await delivery and propagate failure to their durable reporter.
    void track(task)
    return task
  }

  function event(name: string, properties: Record<string, unknown> = {}) {
    if (closing) { counts.dropped++; return }
    let safe: Record<string, unknown>
    try { safe = emit(name, properties) }
    catch { counts.failed++; return }
    if (!exporter) return
    if (pending.size >= maxPending) { counts.dropped++; return }
    void track(withExportDeadline(timeoutMs, signal => exporter.capture(name, safe, { signal })))
  }

  function exception(error: unknown, properties: Record<string, unknown> = {}) {
    if (closing) { counts.dropped++; return }
    let safe: ReturnType<typeof safeError>
    let attributes: Record<string, unknown>
    try { safe = safeError(error); attributes = emit("operation.failed", { ...properties, ...safe.properties }, safe.error) }
    catch { counts.failed++; return }
    if (!exporter) return
    if (pending.size >= maxPending) { counts.dropped++; return }
    void track(withExportDeadline(timeoutMs, signal => exporter.exception(safe.error, attributes, signal)))
  }

  async function invocationMetadata(runtime: Pick<ResolvedAgentRuntimeContext, "agentIdentity" | "run" | "trace">, agentName: string | undefined, run = runtime.run) {
    const id = run?.runId
    return {
      agent_name: agentName, run_id: run?.runId, invocation_id: id, thread_id: run?.threadId,
      trace_id: runtime.trace?.id, parent_trace_id: runtime.trace?.parentId,
      $ai_trace_id: runtime.trace?.id || id,
      session_url: agentName && id ? sessionUrl({ agentName, id: await agentInvocationId(id, agentName) }, runtime.agentIdentity?.name) : undefined,
    }
  }

  const summaries = new WeakMap<object, { usage: AgentFinishEvent["invocation"]["usage"], error?: unknown, cancelled: boolean, toolSteps: number }>()
  const capability: AgentCapabilityDefinition = defineCapability({
    id: "observability",
    instructionCoverage: false,
    finish(result: AgentFinishEvent) {
      summaries.set(result.runtime, { usage: result.invocation.usage, error: result.error, cancelled: result.input.abortSignal?.aborted === true, toolSteps: result.toolResults.length })
    },
    telemetry: {
      async exporter(context) {
        if (context.signal !== "traces") return
        const span = context.spans[0]
        if (!span?.endTime) return
        const summary = summaries.get(context.runtime)
        summaries.delete(context.runtime)
        const attributes = await invocationMetadata(context.runtime, context.agent.name)
        const cancelled = summary?.cancelled === true || span.events?.some(event => event.name === "agent.invocation.cancelled") === true
        const failed = !cancelled && span.status.code === "ERROR"
        if (failed) exception(summary?.error || new Error("Agent invocation failed"), attributes)
        const usage = summary?.usage
        const durationMs = Date.parse(span.endTime) - Date.parse(span.startTime)
        event("$ai_trace", {
          ...attributes, model: usage?.model || span.attributes?.["gen_ai.request.model"],
          input_tokens: usage?.usage?.inputTokens, output_tokens: usage?.usage?.outputTokens, total_tokens: usage?.usage?.totalTokens,
          cost_usd: usage?.cost?.usd, cost_estimated: usage?.cost?.estimated, cost_source: usage?.cost?.source,
          $ai_span_name: "agent.run", $ai_latency: durationMs / 1000, $ai_is_error: failed,
          duration_ms: durationMs, tool_steps: summary?.toolSteps,
          status: cancelled ? "cancelled" : failed ? "failed" : "completed",
        })
        // Keep telemetry delivery off the response path, and retain it on serverless hosts.
        context.runtime.waitUntil?.(Promise.allSettled([...pending]))
      },
    },
  })
  // Collect usage even without a user finish hook. Only the terminal trace exports it.
  Object.defineProperty(capability, eagerFinishExtensionSymbol, { value: true })

  const reportDiagnostics: RuntimeDiagnosticReporter = (diagnostic) => {
    if (!["agent.resource.snapshot", "agent.resource.peak", "agent.resource.inspect.failed"].includes(diagnostic.name)) return
    event(diagnostic.name, {
      component: diagnostic.component, level: diagnostic.level, observed_at: diagnostic.timestamp,
      run_id: diagnostic.attributes?.run_id, reason: diagnostic.attributes?.reason,
      resource: diagnostic.attributes?.resource, peaks: diagnostic.attributes?.peaks,
      diagnostic_code: diagnostic.error?.code, diagnostic_status: diagnostic.error?.statusCode || diagnostic.error?.status,
    })
  }

  const reporter = options.papercuts ? createPapercutReporter({
    ...options.papercuts,
    sessionUrl,
    send: delivery => capture("papercut_reported", delivery.properties, { timestamp: new Date(delivery.timestamp), uuid: delivery.uuid }),
    onError: options.papercuts.onError ?? (error => event("papercut.replay.failed", { level: "warn", ...papercutErrorProperties(error) })),
  }) : undefined
  capability.capabilities = [
    ...(options.resources ? [diagnostics({ resources: options.resources, reporter: reportDiagnostics })] : []),
    ...(reporter ? [papercuts({ report: reporter.report, dedupe: reporter.index })] : []),
  ]
  const telemetry: AgentEvlog = {
    capability, capture, diagnostics: reportDiagnostics, event, exception,
    plugin: (host, onClose) => agentEvlogPlugin(telemetry, reporter ? [reporter] : [], onClose)(host),
    drain(context: DrainContext) {
      if (closing || !exporter) return
      const httpRequest = context.request !== undefined
      if (httpRequest && exportedLogs === false) return
      if (httpRequest && exportedLogs === "failures"
        && context.event.level !== "warn"
        && context.event.level !== "error"
        && !(typeof context.event.status === "number" && context.event.status >= 400)) return
      const safe = sanitizeAgentLog(filterAgentObservability(level, { ...context.event, ...metadata }), { allowContent: level === "full" })
      if (safe.error) safe.error = { message: "Request failed; inspect the correlated exception." }
      logs({ ...safe, timestamp: context.event.timestamp, level: context.event.level, service, environment })
    },
    status: () => ({ configured: Boolean(exporter), ...counts, pending: pending.size + logs.pending, closed: closing, papercuts: reporter?.status() }),
    flush() {
      if (!flush) {
        closing = true
        flush = Promise.allSettled([logs.flush(), ...pending]).then(async () => {
          if (exporter) await withExportDeadline(timeoutMs, signal => exporter.flush(signal))
        })
      }
      return flush
    },
  }
  return telemetry
}

/** Install shared telemetry on a Nitro host. Reporters stop before the exporter drains. */
export interface AgentEvlogHost {
  hooks: {
    hook(name: "request", callback: (event: { req: Request & { context?: { requestId?: string } } }) => void): unknown
    hook(name: "evlog:drain", callback: (context: DrainContext) => void): unknown
    hook(name: "error", callback: (error: unknown, context: { event?: { req: Request & { context?: { requestId?: string } } } }) => void): unknown
    hook(name: "close", callback: () => Promise<void>): unknown
    /** Remove a callback when the host hook API does not return a disposer. */
    removeHook(name: "request" | "evlog:drain" | "error" | "close", callback: unknown): unknown
  }
}

export function agentEvlogPlugin(telemetry: AgentEvlog, reporters: readonly { start(): void; stop(): Promise<void> }[] = [], onClose?: () => void): (host: AgentEvlogHost) => void {
  const statusCodeOf = (error: unknown) => {
    const value = readAgentErrorProperty(error, "statusCode") ?? readAgentErrorProperty(error, "status")
    return typeof value === "number" && Number.isInteger(value) ? value : undefined
  }
  return (host) => {
    const installed: ["request" | "evlog:drain" | "error" | "close", unknown, unknown][] = []
    const started: { stop(): Promise<void> }[] = []
    let cleanupPromise: Promise<void> | undefined
    const cleanup = () => cleanupPromise ??= (async () => {
      try {
        await Promise.allSettled(started.map(reporter => reporter.stop()))
      }
      finally {
        try { await telemetry.flush() }
        finally {
          for (const [name, callback, disposer] of installed) {
            if (typeof disposer === "function") disposer()
            else host.hooks.removeHook(name, callback)
          }
          onClose?.()
        }
      }
    })()
    const register = (name: "request" | "evlog:drain" | "error" | "close", callback: unknown) => {
      // SAFETY: Each call below pairs a hook name with its declared callback signature; the overloads cannot express their union here.
      const disposer = host.hooks.hook(name as never, callback as never)
      installed.push([name, callback, disposer])
    }
    try {
      register("request", (event: { req: Request & { context?: { requestId?: string } } }) => {
        event.req.context ||= {}
        event.req.context.requestId ||= crypto.randomUUID()
      })
      register("evlog:drain", telemetry.drain)
      register("error", (error: unknown, context: { event?: { req: Request & { context?: { requestId?: string } } } }) => {
        const request = context.event?.req
        const status = statusCodeOf(error)
        const properties = {
          operation: "http.request",
          method: request?.method,
          path: request ? new URL(request.url).pathname : undefined,
          request_id: request?.context?.requestId,
          status_code: status,
        }
        // Client errors are expected request outcomes. Keep them visible as warning
        // events without creating PostHog exception noise or fake failures.
        if (request && status !== undefined && status >= 400 && status < 500) {
          telemetry.event("http.request.failed", { ...properties, level: "warn" })
        } else telemetry.exception(error, properties)
      })
      if (telemetry.status().configured) {
        for (const reporter of reporters) {
          started.push(reporter)
          reporter.start()
        }
      }
      register("close", cleanup)
    }
    catch (error) {
      void cleanup().catch(() => {})
      throw error
    }
  }
}
