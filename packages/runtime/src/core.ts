/*
 * Owns runtime contexts, execution authority descriptors, capability handles, waitUntil controllers,
 * trace event logs, and OpenTelemetry span/log projections.
 *
 * Trace attribute projection lives in `internal/trace-attributes.ts`, and trace activity/payload
 * snapshotting lives in `internal/trace-payload.ts`.
 */
import { isRuntimeObject } from "./internal/runtime-type.ts"
import { ViteHubError } from "./errors.ts"
import { runtimeErrorDiagnostics } from "./error-diagnostics.ts"
import { normalizeTraceAttributes } from "./internal/trace-attributes.ts"
import { normalizedTraceActivity, normalizedTracePayload } from "./internal/trace-payload.ts"

import type { ViteHubContext } from "./standard-context.ts"

export type MaybePromise<T> = T | Promise<T>

declare global {
  namespace ViteHub {
    interface AuthRegistry {}
  }
}

type AccessUser<TRegistry> = TRegistry extends { sessionResult: { user: infer TUser extends { id: string } } } ? TUser : Record<string, unknown> & { id: string }
type AccessSession<TRegistry> = TRegistry extends { sessionResult: { session: infer TSession extends object } } ? TSession : Record<string, unknown>

interface AccessContext<TEvent, TSession, TUser> {
  event: TEvent
  request: Pick<Request, "body" | "headers" | "method" | "signal" | "url">
  session: TSession
  user: TUser
}

/** `TEvent` is the guard input. `TRegistered: false` avoids reading the app registry while inferring its Auth Definition. */
export type AccessAuthorizationContext<TEvent = ViteHubContext, TRegistered extends boolean = true> = AccessContext<
  TEvent,
  AccessSession<TRegistered extends true ? ViteHub.AuthRegistry : unknown>,
  AccessUser<TRegistered extends true ? ViteHub.AuthRegistry : unknown>
>

export type AccessAuthorizeResult = boolean | Response

type Authorize<TContext> = (context: TContext) => MaybePromise<AccessAuthorizeResult>

/** Decides whether a signed-in user can access one request. Return `false` for `403` or a custom `Response`. */
export type AccessAuthorize<TEvent = ViteHubContext, TRegistered extends boolean = true> = TRegistered extends true
  ? Authorize<AccessAuthorizationContext<TEvent>>
  : Authorize<AccessAuthorizationContext<TEvent, false>>

/** `true` requires a signed-in session. A callback also decides each request after sign-in. */
export type AccessAuthorizeOption<TEvent = ViteHubContext, TRegistered extends boolean = true> = true | AccessAuthorize<TEvent, TRegistered>

/** A signed-out caller. `session` and `user` are `null`. */
export interface AnonymousAccessAuthorizationContext<TEvent = ViteHubContext> {
  event: TEvent
  request: AccessAuthorizationContext["request"]
  session: null
  user: null
}

/**
 * Decides whether a signed-in or signed-out caller can access one request.
 * Check `user` before you read it. Return `false` for `403` (`401` when signed out) or a custom `Response`.
 */
export type AnonymousAccessAuthorize<TEvent = ViteHubContext, TRegistered extends boolean = true> = TRegistered extends true
  ? Authorize<AccessAuthorizationContext<TEvent> | AnonymousAccessAuthorizationContext<TEvent>>
  : Authorize<AccessAuthorizationContext<TEvent, false> | AnonymousAccessAuthorizationContext<TEvent>>

export interface ExecutionAuthority {
  readonly credentials: "ambient" | "none" | "provisioned" | "unknown"
  readonly environment: "ambient" | "none" | "selected" | "unknown"
  readonly filesystem: {
    readonly access: "none" | "read-only" | "read-write" | "unknown"
    readonly scope: "host" | "none" | "sandbox" | "unknown" | "workspace"
  }
  readonly isolation: "container" | "microvm" | "none" | "process" | "unknown"
  readonly network: "none" | "restricted" | "unrestricted" | "unknown"
  readonly processes: "arbitrary" | "none" | "restricted" | "unknown"
}

export const noExecutionAuthority: ExecutionAuthority = /* @__PURE__ */ Object.freeze({
  credentials: "none",
  environment: "none",
  filesystem: /* @__PURE__ */ Object.freeze({ access: "none", scope: "none" }),
  isolation: "none",
  network: "none",
  processes: "none",
}) satisfies ExecutionAuthority

export const unknownExecutionAuthority: ExecutionAuthority = /* @__PURE__ */ Object.freeze({
  credentials: "unknown",
  environment: "unknown",
  filesystem: /* @__PURE__ */ Object.freeze({ access: "unknown", scope: "unknown" }),
  isolation: "unknown",
  network: "unknown",
  processes: "unknown",
}) satisfies ExecutionAuthority

export function isExecutionAuthority(value: unknown): value is ExecutionAuthority {
  return inspectExecutionAuthority(value) !== undefined
}

interface InspectedExecutionAuthority {
  authority: ExecutionAuthority
  filesystem: object
}

function inspectExecutionAuthority(value: unknown): InspectedExecutionAuthority | undefined {
  try {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
    // SAFETY: Runtime Capability normalization establishes the asserted host contract.
    const authority = value as Record<string, unknown>
    const filesystem = authority.filesystem
    if (!filesystem || typeof filesystem !== "object" || Array.isArray(filesystem)) return undefined
    // SAFETY: Guarding non-null non-array filesystem narrows it to a string-keyed record for capability inspection.
    const files = filesystem as Record<string, unknown>
    const credentials = authority.credentials
    const environment = authority.environment
    const access = files.access
    const scope = files.scope
    const isolation = authority.isolation
    const network = authority.network
    const processes = authority.processes
    if (!(typeof credentials === "string" && ["ambient", "none", "provisioned", "unknown"].includes(credentials)
      && typeof environment === "string" && ["ambient", "none", "selected", "unknown"].includes(environment)
      && typeof access === "string" && ["none", "read-only", "read-write", "unknown"].includes(access)
      && typeof scope === "string" && ["host", "none", "sandbox", "unknown", "workspace"].includes(scope)
      && typeof isolation === "string" && ["container", "microvm", "none", "process", "unknown"].includes(isolation)
      && typeof network === "string" && ["none", "restricted", "unrestricted", "unknown"].includes(network)
      && typeof processes === "string" && ["arbitrary", "none", "restricted", "unknown"].includes(processes))) return undefined
    return {
      authority: { credentials, environment, filesystem: { access, scope }, isolation, network, processes } as ExecutionAuthority,
      filesystem,
    }
  }
  catch {
    return undefined
  }
}

const canonicalExecutionAuthorities = /* @__PURE__ */ new WeakSet<object>([noExecutionAuthority, unknownExecutionAuthority])

export function normalizeExecutionAuthority(value: unknown): ExecutionAuthority {
  if (isRuntimeObject(value) && canonicalExecutionAuthorities.has(value)) {
    // SAFETY: Only module-owned frozen authority snapshots enter this registry.
    return value as ExecutionAuthority
  }
  const inspected = inspectExecutionAuthority(value)
  if (!inspected) {
    throw runtimeErrorDiagnostics.RUNTIME_R0007({ message: "[vitehub] Invalid execution authority descriptor." })
  }
  const authority = Object.freeze({ ...inspected.authority, filesystem: Object.freeze({ ...inspected.authority.filesystem }) })
  canonicalExecutionAuthorities.add(authority)
  return authority
}

export type RuntimeWaitUntil = (task: Promise<unknown>) => void

export interface RuntimeWaitUntilController {
  /**
   * Drain registered work, including tasks added during the flush.
   * Call from the operation owner. A registered task must not await its own
   * controller's flush, because the flush waits for that task to finish.
   */
  flushWaitUntil(): Promise<void>
  waitUntil: RuntimeWaitUntil
}

export interface TraceContext {
  id: string
  parentId?: string
  sampled?: boolean
}

export type TraceActivityOwner = "agent" | "vitehub"
export type TraceActivityPhase = "delivery" | "execution" | "setup" | "teardown"

export interface TraceActivityContext {
  owner: TraceActivityOwner
  phase: TraceActivityPhase
}

export type TracePayloadVisibility = "private" | "public" | "redacted" | "summary"

export type TraceEventPayload =
  | { value: unknown, visibility: "public" }
  | { summary: string, visibility: "summary" }
  | { visibility: "redacted" }
  | { visibility: "private" }

export type TraceEventContentPolicy = "content" | "metadata"
export type TraceRunStatus = "cancelled" | "completed" | "failed" | "running"
export type TraceStepStatus = "completed" | "failed" | "running"

export interface TraceEvent {
  activity?: TraceActivityContext
  attributes?: Record<string, unknown>
  name: string
  payload?: TraceEventPayload
  timestamp?: Date | string
  trace?: TraceContext
  type: "approval" | "capability" | "error" | "lifecycle" | "policy" | "run"
}

export interface TraceEventLogEntry extends TraceEvent {
  sequence: number
  timestamp: string
}

export interface TraceEventLog {
  append(event: TraceEvent): MaybePromise<TraceEventLogEntry>
  entries(): readonly TraceEventLogEntry[]
}

export interface TraceEventLogOptions {
  content?: TraceEventContentPolicy
  onEntry?: (entry: TraceEventLogEntry) => MaybePromise<void>
}

export interface TraceStepView {
  attributes?: Record<string, unknown>
  durationMs?: number
  endTime?: string
  events: TraceEventLogEntry[]
  id: string
  name: string
  startTime: string
  status: TraceStepStatus
  type: TraceEvent["type"]
}

export interface TraceRunView {
  durationMs?: number
  endTime?: string
  events: TraceEventLogEntry[]
  id: string
  startTime: string
  status: TraceRunStatus
  steps: TraceStepView[]
}

export interface OpenTelemetrySpanView {
  attributes?: Record<string, unknown>
  endTime?: string
  events?: OpenTelemetrySpanEventView[]
  name: string
  parentSpanId?: string
  spanId: string
  startTime: string
  status: { code: "ERROR" | "OK" | "UNSET", message?: string }
  traceId: string
}

export interface OpenTelemetrySpanEventView {
  attributes?: Record<string, unknown>
  name: string
  time: string
}

export interface OpenTelemetryLogRecordView {
  attributes?: Record<string, unknown>
  eventName: string
  severityNumber?: number
  severityText?: string
  spanId: string
  time: string
  traceId: string
}

export interface OpenTelemetrySpanViewOptions {
  content?: TraceEventContentPolicy
}

export interface RuntimeHostContext<TRuntimeConfig = Record<string, unknown>> {
  capabilities?: RuntimeCapabilities
  cloudflare?: {
    context?: unknown
    durableObjectStateName?: string
    env?: Record<string, unknown>
  }
  event?: unknown
  memo<T>(key: string, create: () => T): T
  platform?: string
  request?: Request
  runtime: string
  runtimeConfig?: TRuntimeConfig
  trace?: TraceContext
  traceLog?: TraceEventLog
  vercel?: {
    waitUntil?: RuntimeWaitUntil
  }
  /** Drain from the operation owner, never from work registered with this context. */
  flushWaitUntil?: () => Promise<void>
  waitUntil: RuntimeWaitUntil
}

export type ExecutionContext<TRuntimeConfig = Record<string, unknown>> =
  RuntimeHostContext<TRuntimeConfig> & {
    capabilities: RuntimeCapabilities
    runtimeConfig: TRuntimeConfig
  }

export interface CapabilityHandle<TKind extends string = string, TValue = unknown> {
  kind: TKind
  name?: string
  value: TValue
}

export type RuntimeCapabilityHandle<TKind extends string = string, TValue = unknown> =
  CapabilityHandle<TKind, TValue>

export type RuntimeCapabilities = Record<string, CapabilityHandle | unknown>

export interface CapabilityDefinition<TKind extends string = string, TValue = unknown> {
  handle: CapabilityHandle<TKind, TValue>
  resolve(context: ExecutionContext): MaybePromise<CapabilityHandle<TKind, TValue>>
}

export interface Resolvable<T, TContext extends RuntimeHostContext<any> = RuntimeHostContext> {
  resolve(context: TContext): MaybePromise<T>
}

export type MaybeResolvable<T, TContext extends RuntimeHostContext<any> = RuntimeHostContext> =
  | T
  | Resolvable<T, TContext>
  | ((context: TContext) => MaybePromise<T>)

export interface PolicyContext {
  capability?: string
  input?: unknown
  operation?: string
  runtime?: string
  subject?: unknown
  trace?: TraceContext
}

export type PolicyDecision = "allow" | "deny" | "require-approval" | "retryable-failure"

export type CapabilityPolicy = PolicyDecision | ((context: PolicyContext) => MaybePromise<PolicyDecision>)

export type ApprovalState = "proposed" | "awaiting-approval" | "approved" | "denied" | "executing" | "completed" | "failed"

export interface ApprovalRequest<TInput = unknown> {
  id: string
  capability?: string
  input?: TInput
  reason?: string
  state: Extract<ApprovalState, "awaiting-approval" | "proposed">
  trace?: TraceContext
}

export interface ApprovalDecision {
  approved: boolean
  decidedAt?: Date | string
  reason?: string
  requestId: string
  state: Extract<ApprovalState, "approved" | "denied">
}

export interface RunLifecycleHooks<TContext extends RuntimeHostContext<any> = RuntimeHostContext> {
  approval?: (request: ApprovalRequest, context: TContext) => MaybePromise<void>
  error?: (error: unknown, context: TContext) => MaybePromise<void>
  finish?: (context: TContext) => MaybePromise<void>
  request?: (context: TContext) => MaybePromise<void>
  trace?: (event: TraceEvent, context: TContext) => MaybePromise<void>
}

function timestamp(value: Date | string | undefined): string {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === "string") return value
  if (isRuntimeObject(value)) {
    try {
      return Reflect.apply(Date.prototype.toISOString, value, [])
    }
    catch (error) {
      if (!(error instanceof TypeError)) throw error
    }
  }
  return new Date().toISOString()
}

function traceEventAttributes(
  event: Pick<TraceEvent, "activity" | "attributes" | "payload">,
  content: TraceEventContentPolicy,
  normalized = false,
): Record<string, unknown> | undefined {
  const activity = normalized ? event.activity : normalizedTraceActivity(event.activity)
  const payload = normalized ? event.payload : normalizedTracePayload(event.payload)
  const base = normalizeTraceAttributes(event.attributes, content)
  if (!activity && !payload) return base
  const next: Record<string, unknown> = base ?? {}
  if (activity) {
    next["vitehub.activity.owner"] = activity.owner
    next["vitehub.activity.phase"] = activity.phase
  }
  if (payload) {
    next["vitehub.payload.visibility"] = payload.visibility
    if (payload.visibility === "public") next["vitehub.payload.value"] = payload.value
    if (payload.visibility === "summary") next["vitehub.payload.summary"] = payload.summary
  }
  return next
}

function aggregateTraceAttributes(attributes: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!attributes) return undefined
  let next: Record<string, unknown> | undefined
  for (const key in attributes) {
    if (!Object.hasOwn(attributes, key) || isExcludedAggregateAttributeKey(key)) continue
    next ??= {}
    if (key === "__proto__") Object.defineProperty(next, key, { configurable: true, enumerable: true, value: attributes[key], writable: true })
    else next[key] = attributes[key]
  }
  return next
}

function stepTraceAttributes(attributes: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!attributes) return undefined
  let next: Record<string, unknown> | undefined
  for (const key in attributes) {
    if (!Object.hasOwn(attributes, key) || key === "vitehub.activity.owner" || key === "vitehub.activity.phase") continue
    next ??= {}
    if (key === "__proto__") Object.defineProperty(next, key, { configurable: true, enumerable: true, value: attributes[key], writable: true })
    else next[key] = attributes[key]
  }
  return next
}

function snapshotTraceContext({ id, parentId, sampled }: TraceContext): TraceContext {
  const trace: TraceContext = { id }
  if (parentId !== undefined) trace.parentId = parentId
  if (sampled !== undefined) trace.sampled = sampled
  return trace
}

/** Normalize one trace event into a log entry without allocating a TraceEventLog. */
export function normalizeTraceEvent(
  event: TraceEvent,
  sequence = 1,
  content: TraceEventContentPolicy = "metadata",
): TraceEventLogEntry {
  const { activity: rawActivity, attributes: _attributes, payload: rawPayload, ...rest } = event
  const activity = normalizedTraceActivity(rawActivity)
  const payload = normalizedTracePayload(rawPayload)
  const attributes = traceEventAttributes({ activity, attributes: event.attributes, payload }, content, true)
  return {
    ...rest,
    ...(rest.trace ? { trace: snapshotTraceContext(rest.trace) } : {}),
    ...(activity ? { activity } : {}),
    ...(attributes ? { attributes } : {}),
    ...(payload ? { payload } : {}),
    sequence,
    timestamp: timestamp(event.timestamp),
  }
}

export async function emitTraceEvent<TContext extends RuntimeHostContext<any>>(
  context: TContext,
  event: TraceEvent,
): Promise<TraceEventLogEntry | undefined> {
  return await context.traceLog?.append({
    ...event,
    trace: event.trace || context.trace,
  })
}

const fallbackCloneSentinel: unique symbol = Symbol("fallback-clone")

function tryClonePlainValue(value: unknown, seen: Set<object>, depth: number): unknown {
  if (value === null || typeof value !== "object") return value
  if (depth > 32 || seen.has(value)) return fallbackCloneSentinel
  seen.add(value)
  if (Array.isArray(value)) {
    if (Object.keys(value).length !== value.length) return fallbackCloneSentinel
    const out: unknown[] = []
    for (let index = 0; index < value.length; index += 1) {
      if (!Object.hasOwn(value, index)) return fallbackCloneSentinel
      const cloned = tryClonePlainValue(value[index], seen, depth + 1)
      if (cloned === fallbackCloneSentinel) return fallbackCloneSentinel
      out.push(cloned)
    }
    return out
  }
  const proto: unknown = Object.getPrototypeOf(value)
  if (proto !== null && Object.getPrototypeOf(proto) !== null) return fallbackCloneSentinel
  const out: Record<string, unknown> = proto === null ? Object.create(null) : {}
  for (const [key, item] of Object.entries(value)) {
    const cloned = tryClonePlainValue(item, seen, depth + 1)
    if (cloned === fallbackCloneSentinel) return fallbackCloneSentinel
    if (key === "__proto__") Object.defineProperty(out, key, { configurable: true, enumerable: true, value: cloned, writable: true })
    else out[key] = cloned
  }
  return out
}

function clonePublicPayloadValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value
  const fast = tryClonePlainValue(value, new Set(), 0)
  return fast === fallbackCloneSentinel ? structuredClone(value) : fast
}

export function createTraceEventLog(options: TraceEventLogOptions = {}): TraceEventLog {
  const content = options.content || "metadata"
  const entries: TraceEventLogEntry[] = []
  const cloneEntry = (entry: TraceEventLogEntry): TraceEventLogEntry => {
    const copy = { ...entry }
    if (entry.trace) copy.trace = { ...entry.trace }
    if (entry.activity) copy.activity = { ...entry.activity }
    if (entry.attributes) copy.attributes = { ...entry.attributes }
    if (entry.payload) {
      copy.payload = entry.payload.visibility === "public"
        ? { value: clonePublicPayloadValue(entry.payload.value), visibility: "public" }
        : { ...entry.payload }
      if (copy.payload.visibility === "public" && copy.attributes) {
        copy.attributes["vitehub.payload.value"] = copy.payload.value
      }
    }
    return copy
  }
  return {
    async append(event) {
      const entry = normalizeTraceEvent(event, entries.length + 1, content)
      entries.push(entry)
      if (options.onEntry) await options.onEntry(cloneEntry(entry))
      return cloneEntry(entry)
    },
    entries() {
      return entries.map(cloneEntry)
    },
  }
}

function millis(value: string): number {
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function durationMs(startTime: string, endTime: string | undefined): number | undefined {
  if (!endTime) return undefined
  const duration = millis(endTime) - millis(startTime)
  return Number.isFinite(duration) && duration >= 0 ? duration : undefined
}

function firstString(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === "string" && value.length > 0)
}

function runId(event: TraceEventLogEntry): string {
  return firstString(event.attributes?.["agent.run.id"], event.attributes?.["run.id"], event.attributes?.runId, event.trace?.id) || "default"
}

function stepId(event: TraceEventLogEntry): string | undefined {
  return firstString(
    event.attributes?.["step.id"],
    event.attributes?.["tool.id"],
    event.attributes?.["approval.id"],
    event.attributes?.["model.call.id"],
  )
}

function stepStatus(event: TraceEventLogEntry): TraceStepStatus {
  return event.type === "error" || /\.(?:cancelled|error|failed)$/.test(event.name)
    ? "failed"
    : /\.(?:output|progress|request|start|started|summary|updated)$/.test(event.name)
      ? "running"
      : "completed"
}

function isTraceRunFinish(event: TraceEventLogEntry): boolean {
  return event.name === "agent.invocation.cancelled" || event.name === "agent.invocation.finish" || event.name === "run.finish"
}

function isTraceRunError(event: TraceEventLogEntry): boolean {
  return event.name === "agent.invocation.error"
    || (event.name === "agent.stream.error" && event.attributes?.["error.recoverable"] !== true)
    || event.name === "run.error"
}

function isTraceRunTerminal(event: TraceEventLogEntry): boolean {
  return isTraceRunFinish(event) || isTraceRunError(event)
}

function isTraceRunFailureEvidence(event: TraceEventLogEntry): boolean {
  return event.name === "run.error"
    || (event.name === "agent.stream.error" && event.attributes?.["error.recoverable"] !== true)
}

export function deriveTraceRuns(events: Iterable<TraceEventLogEntry>): TraceRunView[] {
  const groups = new Map<string, { entries: TraceEventLogEntry[], lastSequence: number, sorted: boolean }>()
  for (const event of events) {
    const id = runId(event)
    const group = groups.get(id)
    if (group) {
      if (event.sequence < group.lastSequence) group.sorted = false
      group.lastSequence = event.sequence
      group.entries.push(event)
    }
    else {
      groups.set(id, { entries: [event], lastSequence: event.sequence, sorted: true })
    }
  }

  return [...groups.entries()].map(([id, group]) => {
    const sorted = group.sorted ? group.entries : group.entries.sort((a, b) => a.sequence - b.sequence)
    const first = sorted[0]!
    const steps = new Map<string, TraceStepView>()
    const stepStartMs = new Map<string, number>()
    for (const event of sorted) {
      const id = stepId(event)
      if (!id) continue
      const existing = steps.get(id)
      const status = stepStatus(event)
      if (!existing) {
        steps.set(id, {
          attributes: stepTraceAttributes(event.attributes),
          endTime: status === "running" ? undefined : event.timestamp,
          events: [event],
          id,
          name: event.name.replace(/\.(start|started|progress|finish|completed|failed|cancelled|end|error|request|decision|recorded)$/, ""),
          startTime: event.timestamp,
          status,
          type: event.type,
        })
        continue
      }
      existing.events.push(event)
      const eventAttributes = event.attributes
      if (eventAttributes) {
        const attributes = existing.attributes
        if (attributes && eventAttributes["vitehub.payload.visibility"] !== undefined) {
          delete attributes["vitehub.payload.summary"]
          delete attributes["vitehub.payload.value"]
          delete attributes["vitehub.payload.visibility"]
        }
        for (const key in eventAttributes) {
          if (!Object.hasOwn(eventAttributes, key) || key === "vitehub.activity.owner" || key === "vitehub.activity.phase") continue
          existing.attributes ??= {}
          existing.attributes[key] = eventAttributes[key]
        }
      }
      if (status !== "running") {
        existing.endTime = event.timestamp
        existing.status = status
        let startMs = stepStartMs.get(id)
        if (startMs === undefined) {
          startMs = millis(existing.startTime)
          stepStartMs.set(id, startMs)
        }
        const diff = millis(existing.endTime) - startMs
        existing.durationMs = Number.isFinite(diff) && diff >= 0 ? diff : undefined
      }
    }

    const terminal = sorted.findLast(isTraceRunTerminal)
    const failed = sorted.some(isTraceRunFailureEvidence)
    const status: TraceRunStatus = failed || (terminal && isTraceRunError(terminal))
      ? "failed"
      : terminal?.name === "agent.invocation.cancelled"
        ? "cancelled"
      : terminal
        ? "completed"
      : "running"
    const endTime = status === "running" ? undefined : terminal?.timestamp
    return {
      durationMs: durationMs(first.timestamp, endTime),
      endTime,
      events: sorted,
      id,
      startTime: first.timestamp,
      status,
      steps: [...steps.values()],
    }
  })
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function isExcludedAggregateAttributeKey(key: string): boolean {
  return key === "vitehub.activity.owner"
    || key === "vitehub.activity.phase"
    || key === "vitehub.payload.summary"
    || key === "vitehub.payload.value"
    || key === "vitehub.payload.visibility"
}

function traceRunTraceId(run: TraceRunView): string {
  for (const event of run.events) {
    const id = nonEmptyString(event.trace?.id)
    if (id) return id
  }
  return run.id
}

function traceRunSpanId(run: TraceRunView): string {
  for (const event of run.events) {
    const id = nonEmptyString(event.attributes?.["agent.invocation.id"])
    if (id) return id
  }
  return run.id
}

function stepSpanId(runSpanId: string, stepId: string): string {
  return openTelemetryId(`${runSpanId}:${stepId}`, 16)
}

function stepSpanName(step: TraceStepView): string {
  const operation = step.attributes?.["gen_ai.operation.name"]
  const target = operation === "chat"
    ? step.attributes?.["gen_ai.request.model"]
    : operation === "execute_tool"
      ? step.attributes?.["gen_ai.tool.name"] ?? step.attributes?.["tool.name"]
      : undefined
  return operation === "chat" || operation === "execute_tool"
    ? typeof target === "string" && target ? `${operation} ${target}` : operation
    : step.name
}

function isOpenTelemetryId(value: string, length: number): boolean {
  return value.length === length && /^[0-9a-f]+$/.test(value) && !/^0+$/.test(value)
}

function openTelemetryId(value: string, length: 16 | 32): string {
  const normalized = value.toLowerCase()
  if (isOpenTelemetryId(normalized, length)) return normalized
  let output = ""
  for (let seed = 0; output.length < length; seed += 1) {
    let hash = 2166136261
    const input = `${value}:${seed}`
    for (let index = 0; index < input.length; index += 1) {
      hash ^= input.charCodeAt(index)
      hash = Math.imul(hash, 16777619)
    }
    output += (hash >>> 0).toString(16).padStart(8, "0")
  }
  const id = output.slice(0, length)
  return /^0+$/.test(id) ? `1${id.slice(1)}` : id
}

export function traceEventsToOpenTelemetryLogRecords(events: Iterable<TraceEventLogEntry>, options: OpenTelemetrySpanViewOptions = {}): OpenTelemetryLogRecordView[] {
  const content = options.content === "metadata" ? "metadata" : "content"
  return deriveTraceRuns(events).flatMap((run) => {
    const spanId = openTelemetryId(traceRunSpanId(run), 16)
    const traceId = openTelemetryId(traceRunTraceId(run), 32)
    const stepSpanIds = new Map<string, string>()
    return run.events.map((event) => {
      const id = stepId(event)
      let eventSpanId = spanId
      if (id) {
        let cached = stepSpanIds.get(id)
        if (!cached) {
          cached = stepSpanId(spanId, id)
          stepSpanIds.set(id, cached)
        }
        eventSpanId = cached
      }
      const attributes = traceEventAttributes(event, content) ?? {}
      attributes["vitehub.event.sequence"] = event.sequence
      attributes["vitehub.event.type"] = event.type
      attributes["vitehub.run.id"] = run.id
      if (id) attributes["vitehub.step.id"] = id
      const warning = event.name === "agent.stream.error" && event.attributes?.["error.recoverable"] === true
      const error = !warning && (event.type === "error" || /\.(?:cancelled|error|failed)$/.test(event.name))
      return {
        attributes,
        eventName: event.name,
        ...(warning
          ? { severityNumber: 13, severityText: "WARN" }
          : error
            ? { severityNumber: 17, severityText: "ERROR" }
            : {}),
        spanId: eventSpanId,
        time: event.timestamp,
        traceId,
      }
    })
  })
}

export function traceEventsToOpenTelemetrySpans(events: Iterable<TraceEventLogEntry>, options: OpenTelemetrySpanViewOptions = {}): OpenTelemetrySpanView[] {
  const maxEntries = 1024
  const firstEntries = maxEntries / 2
  const tailEntries = maxEntries / 2
  const entriesByRun = new Map<string, {
    count: number
    first: Array<{ entry: TraceEventLogEntry, index: number }>
    tail: Array<{ entry: TraceEventLogEntry, index: number }>
    failure?: { entry: TraceEventLogEntry, index: number }
    terminal?: { entry: TraceEventLogEntry, index: number }
  }>()
  for (const entry of events) {
    const id = runId(entry)
    let run = entriesByRun.get(id)
    if (!run) {
      run = { count: 0, first: [], tail: [] }
      entriesByRun.set(id, run)
    }
    const indexed = { entry, index: run.count }
    if (run.count < firstEntries) run.first.push(indexed)
    else run.tail[(run.count - firstEntries) % tailEntries] = indexed
    if (isTraceRunFailureEvidence(entry)) run.failure = indexed
    if (isTraceRunTerminal(entry)) run.terminal = indexed
    run.count += 1
  }
  const boundedEntries = [...entriesByRun.values()].flatMap((run) => {
    if (run.count <= maxEntries) return run.first.concat(run.tail).map(value => value.entry)
    const tail = run.tail.sort((left, right) => left.index - right.index)
    const evidence = [run.failure, run.terminal].filter(entry => entry !== undefined)
    const indexed = [...run.first, ...tail.slice(evidence.length), ...evidence]
    const entries = [...new Map(indexed.map(value => [value.index, value])).values()]
      .sort((left, right) => left.index - right.index)
      .map(value => value.entry)
    return entries.map((entry, index) => index === 0
      ? { ...entry, attributes: { ...entry.attributes, "vitehub.trace.originalEventCount": run.count, "vitehub.trace.truncated": true } }
      : entry)
  })
  const entries = boundedEntries.map(entry => ({
    ...entry,
    attributes: traceEventAttributes(entry, options.content === "metadata" ? "metadata" : "content"),
  }))
  return deriveTraceRuns(entries).flatMap((run) => {
    let rawParentInvocationId: string | undefined
    let rawTraceParentId: string | undefined
    let rawTraceId: string | undefined
    let parentToolId: string | undefined
    let rawRunSpanId: string | undefined
    let errorMessage: string | undefined
    let runAttrs: Record<string, unknown> | undefined
    const runSpanEvents: OpenTelemetrySpanEventView[] = []

    for (const event of run.events) {
      const attrs = event.attributes
      if (rawParentInvocationId === undefined && attrs) rawParentInvocationId = nonEmptyString(attrs["agent.invocation.parent.invocation.id"])
      if (rawTraceParentId === undefined) rawTraceParentId = nonEmptyString(event.trace?.parentId)
      if (rawTraceId === undefined) rawTraceId = nonEmptyString(event.trace?.id)
      if (parentToolId === undefined && attrs) parentToolId = nonEmptyString(attrs["agent.invocation.parent.tool.id"])
      if (rawRunSpanId === undefined && attrs) rawRunSpanId = nonEmptyString(attrs["agent.invocation.id"])
      if (attrs) {
        const message = nonEmptyString(attrs["error.message"])
        if (message !== undefined) errorMessage = message
      }
      if (!stepId(event)) {
        if (attrs) {
          for (const key in attrs) {
            if (!Object.hasOwn(attrs, key) || isExcludedAggregateAttributeKey(key)) continue
            runAttrs ??= {}
            runAttrs[key] = attrs[key]
          }
        }
        runSpanEvents.push({
          ...(attrs ? { attributes: attrs } : {}),
          name: event.name,
          time: event.timestamp,
        })
      }
    }

    const rawParentSpanId = rawParentInvocationId ?? rawTraceParentId
    const resolvedTraceId = rawTraceId ?? run.id
    const parentRunSpanId = rawParentSpanId ? openTelemetryId(rawParentSpanId, 16) : undefined
    const parentSpanId = parentRunSpanId && parentToolId ? stepSpanId(parentRunSpanId, parentToolId) : parentRunSpanId
    const spanId = openTelemetryId(rawRunSpanId ?? run.id, 16)
    const traceId = openTelemetryId(resolvedTraceId, 32)
    const spanEvents = (stepEvents: TraceEventLogEntry[]): OpenTelemetrySpanEventView[] => stepEvents.map(event => ({
      ...(event.attributes ? { attributes: event.attributes } : {}),
      name: event.name,
      time: event.timestamp,
    }))
    return [
      {
        attributes: {
          ...runAttrs,
          "vitehub.run.id": run.id,
          ...(rawParentSpanId ? { "vitehub.trace.parentId": rawParentSpanId } : {}),
          "vitehub.trace.id": resolvedTraceId,
        },
        endTime: run.endTime,
        events: runSpanEvents,
        name: "vitehub.run",
        ...(parentSpanId ? { parentSpanId } : {}),
        spanId,
        startTime: run.startTime,
        status: {
          code: run.status === "failed" ? "ERROR" : run.status === "completed" ? "OK" : "UNSET",
          ...(run.status === "failed" && errorMessage ? { message: errorMessage } : {}),
        },
        traceId,
      } satisfies OpenTelemetrySpanView,
      ...run.steps.map(step => ({
        attributes: {
          ...aggregateTraceAttributes(step.attributes),
          "vitehub.run.id": run.id,
          "vitehub.step.id": step.id,
        },
        endTime: step.endTime || run.endTime,
        events: spanEvents(step.events),
        name: stepSpanName(step),
        parentSpanId: spanId,
        spanId: stepSpanId(spanId, step.id),
        startTime: step.startTime,
        status: {
          code: step.status === "failed" || (!step.endTime && run.status === "failed")
            ? "ERROR"
            : step.endTime || run.status === "completed"
              ? "OK"
              : "UNSET",
          ...(typeof step.attributes?.["error.message"] === "string" ? { message: step.attributes["error.message"] } : {}),
        } as const,
        traceId,
      })),
    ]
  })
}

type NormalizedRuntimeConfig<TConfig> = Exclude<TConfig, null | undefined> extends Record<string, unknown>
  ? Record<string, unknown>
  : Exclude<TConfig, null | undefined> | Record<string, unknown>

type RuntimeConfigOf<TContext extends RuntimeHostContext<any>> = "runtimeConfig" extends keyof TContext
  ? undefined extends TContext["runtimeConfig"]
    ? NormalizedRuntimeConfig<TContext["runtimeConfig"]>
    : null extends TContext["runtimeConfig"]
      ? NormalizedRuntimeConfig<TContext["runtimeConfig"]>
    : TContext["runtimeConfig"]
  : Record<string, unknown>

type RuntimeCapabilitiesOf<TContext extends RuntimeHostContext<any>> = "capabilities" extends keyof TContext
  ? undefined extends TContext["capabilities"]
    ? RuntimeCapabilities
    : TContext["capabilities"]
  : RuntimeCapabilities

type CreatedExecutionContext<TContext extends RuntimeHostContext<any>> = TContext extends unknown
  ? Omit<TContext, "capabilities" | "runtimeConfig"> & {
      capabilities: RuntimeCapabilitiesOf<TContext>
      runtimeConfig: RuntimeConfigOf<TContext>
    }
  : never

export function createExecutionContext<TContext extends RuntimeHostContext<any>>(
  context: TContext,
): CreatedExecutionContext<TContext> {
  // SAFETY: The nullish fallbacks match the conditional field types in CreatedExecutionContext.
  const capabilities = (context.capabilities ?? {}) as RuntimeCapabilitiesOf<TContext>
  // SAFETY: The nullish runtimeConfig fallback matches RuntimeConfigOf<TContext>.
  const runtimeConfig = (context.runtimeConfig ?? {}) as RuntimeConfigOf<TContext>

  // SAFETY: Each union variant is reconstructed with the normalized fields described by CreatedExecutionContext.
  return {
    ...context,
    capabilities,
    runtimeConfig,
  } as CreatedExecutionContext<TContext>
}

export type RuntimeContextInput = Omit<RuntimeHostContext<unknown>, "flushWaitUntil" | "memo" | "waitUntil"> & {
  memo?: RuntimeHostContext["memo"]
  waitUntil?: RuntimeWaitUntil
}

export type CreatedRuntimeContext<TContext extends RuntimeContextInput> = CreatedExecutionContext<
  TContext & RuntimeWaitUntilController & { memo: RuntimeHostContext["memo"] }
>

/** Create one operation's context. Without a host waitUntil, drain work before returning. */
export function createRuntimeContext<const TContext extends RuntimeContextInput>(input: TContext): CreatedRuntimeContext<TContext> {
  const values = new Map<string, unknown>()
  const memo: RuntimeHostContext["memo"] = input.memo ?? ((key, create) => {
    if (!values.has(key)) values.set(key, create())
    // SAFETY: The creator and returned value share the type associated with this memo key.
    return values.get(key) as never
  })
  const controller = createRuntimeWaitUntilController({ forward: input.waitUntil?.bind(input) })
  return createExecutionContext({ ...input, ...controller, memo })
}

export function defineCapability<TKind extends string, TValue>(
  kind: TKind,
  value: TValue,
  options: { name?: string } = {},
): CapabilityHandle<TKind, TValue> {
  const handle = {
    kind,
    name: options.name,
    value,
  }
  capabilityHandles.add(handle)
  return handle
}

export function createRuntimeWaitUntilController(options: {
  forward?: RuntimeWaitUntil
} = {}): RuntimeWaitUntilController {
  const pending: Promise<unknown>[] = []
  let flushing: Promise<void> | undefined
  return {
    flushWaitUntil() {
      flushing ??= Promise.resolve().then(async () => {
        try {
          let error: unknown
          let failed = false
          while (pending.length > 0) {
            await Promise.all(pending.splice(0).map(async task => {
              try {
                await task
              }
              catch (reason) {
                if (failed) return
                error = reason
                failed = true
              }
            }))
          }
          if (failed) throw error
        }
        finally {
          flushing = undefined
        }
      })
      return flushing
    },
    waitUntil(task) {
      void task.catch(() => {})
      pending.push(task)
      options.forward?.(task)
    },
  }
}

const capabilityHandles = new WeakSet<object>()

function isCapabilityHandle(value: unknown): value is CapabilityHandle {
  if (typeof value !== "object" || value === null) return false
  if (capabilityHandles.has(value)) return true
  const kind = Object.getOwnPropertyDescriptor(value, "kind")
  const implementation = Object.getOwnPropertyDescriptor(value, "value")
  return !!kind && "value" in kind && typeof kind.value === "string" && !!implementation && "value" in implementation
}

export function hasCapability(context: RuntimeHostContext, name: string): boolean {
  return !!context.capabilities && Object.hasOwn(context.capabilities, name)
}

export function getCapability(
  context: RuntimeHostContext<any>,
  name: string,
): CapabilityHandle {
  const value = hasCapability(context, name) ? context.capabilities?.[name] : undefined
  if (value === undefined) {
    throw new ViteHubError("CAPABILITY_NOT_FOUND", `[vitehub:runtime] Capability "${name}" was not found.`, {
      details: { capability: name },
    })
  }
  if (isCapabilityHandle(value)) {
    return value
  }
  return defineCapability(name, value, { name })
}

export function isResolvable<T, TContext extends RuntimeHostContext<any>>(
  value: MaybeResolvable<T, TContext>,
): value is Resolvable<T, TContext> {
  return typeof value === "object"
    && value !== null
    && "resolve" in value
    && typeof value.resolve === "function"
}

export async function resolveRuntimeValue<T, TContext extends RuntimeHostContext<any>>(
  value: MaybeResolvable<T, TContext>,
  context: TContext,
): Promise<T> {
  if (isResolvable(value)) {
    return await value.resolve(context)
  }

  if (typeof value === "function") {
    // SAFETY: Narrowing value to a function yields the MaybeResolvable factory for TContext.
    return await (value as (context: TContext) => MaybePromise<T>)(context)
  }

  return value
}

export async function resolveCapabilityPolicy(
  policy: CapabilityPolicy | undefined,
  context: PolicyContext,
): Promise<PolicyDecision> {
  if (!policy) return "allow"
  return typeof policy === "function" ? await policy(context) : policy
}
