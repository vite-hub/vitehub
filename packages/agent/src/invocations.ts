import { reconcileOtlpMetadata } from "./otlp/metadata.ts"
import type { OtlpHarness } from "./otlp/dialects.ts"
import { regExpFlags, regExpLastIndex } from "./internal/regexp-value.ts"
import { chatStreamSqlSource, registerChatStreamSql } from "./internal/chat-stream-sql.ts"
import { registerAgentInvocationsStore } from "./internal/invocation-store.ts"
import { collectTriggerLabels } from "./invocations/trigger-labels.ts"
import { maxAgentInvocationListLimit as MAX_LIST_LIMIT, normalizeAgentInvocationListOptions } from "./invocations/list-options.ts"
import { isRuntimeRecord } from "./internal/runtime-type.ts"
import { arrayBufferByteLength, isAggregateErrorValue, isArray, isArrayBufferView, isDateValue, isRegExpValue, reflectedMapEntries, reflectedSetValues } from "./internal/intrinsic-values.ts"
import { appendObservationBatch, createObservationBatchIndex, insertObservation, type ObservationBatchIndex } from "./invocations/observation-batch.ts"
import {
  AGENT_INVOCATION_OBSERVATION_ID_ATTRIBUTE,
  APPENDED_OBSERVATION_ATTRIBUTE,
  cloneObservation,
  invocationCapabilityIds,
  isAppendedObservation,
  MAX_CAPABILITY_IDS,
  normalizedCapabilityId,
  observationCapabilityId,
  observationIdentity,
  observationPersistenceKey,
  observationTitle,
  outcomeObservationPriority,
  prioritizePendingOutcomes,
  recoverableOutcomeObservation,
  retainedPriorityOutcomes,
  sameObservation,
  truncatedObservation,
} from "./invocations/observation-priority.ts"
import {
  canUseStoreCreateAndClaim,
  confirmPendingOnRunningSymbol,
  markAtomicTerminalReleaseStore,
  markBatchObservationUpdatesStore,
  registerCreateAndClaimOwner,
  storeSupportsAtomicTerminalRelease,
  storeSupportsBatchObservationUpdates,
} from "./invocations/store-capabilities.ts"
import { collectBoundedObservationBuiltIns, type BoundedObservationBuiltIn } from "./invocations/bounded-builtins.ts"
export { AGENT_INVOCATION_OBSERVATION_ID_ATTRIBUTE, confirmPendingOnRunningSymbol, invocationCapabilityIds, isAppendedObservation, markAtomicTerminalReleaseStore, markBatchObservationUpdatesStore, MAX_CAPABILITY_IDS, storeSupportsAtomicTerminalRelease, storeSupportsBatchObservationUpdates }
import { searchableAgentInvocationText } from "./invocations/search.ts"
import { createTraceEventLog, isRuntimeDiagnostic, normalizeRuntimeDiagnosticError, resolvePublicUrl } from "@vite-hub/runtime"
import { consoleInvocationUrl } from "@vite-hub/runtime/internal/console"
import { isTraceContentAttributeKey, normalizeTraceEvent } from "@vite-hub/runtime/internal/trace"
import { isNativeError } from "@vite-hub/runtime/internal/runtime-type"
import { emitRunFailed, toRunFailedError } from "@vite-hub/runtime/internal/run-failed"
import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { logStartedWork } from "@vite-hub/internal/runtime/request-log"
import { registerAgentInvocationRecovery } from "./internal/invocation-recovery.ts"
import { parentInvocationTrace } from "./internal/invocation-scope.ts"
import { abortDeletedAgentInvocations, abortLocalAgentInvocation, createAgentInvocationCancellationError, registerAgentInvocationCancellation } from "./internal/invocation-cancellation.ts"
import { AGENT_INVOCATION_OBSERVATION_TRUNCATED_ATTRIBUTE, AGENT_INVOCATION_TRUNCATED_ATTRIBUTES_ATTRIBUTE, createInvocationObservationStream } from "./internal/invocation-observation-stream.ts"
import { namedTruncationAttributes, serializedObservationsByteLength, utf8ByteLength } from "./internal/invocation-observation-bytes.ts"
import { agentInvocationJournalContentTraceLogSymbol, agentInvocationJournalTraceLogSymbol } from "./trace.ts"
import { createInvocationClaimId, failInterruptedAgentInvocations } from "./server/invocation-health.ts"
import { gmailRetriesAnnotation, pendingAgentInvocationAnnotation, pendingGmailRetry } from "./internal/channel-item-reservation.ts"
import { type AgentStepLog, createAgentStepLog, createGmailResultStep } from "./internal/step-log.ts"

import type { AgentInvocationCancellationDriver } from "./internal/invocation-cancellation.ts"
import type { InlineChatTurn } from "./internal/inline-chat-step-log.ts"
import type { AgentInvocationStatus } from "./agent-invocation.ts"
import type { AgentInvocationReference, AgentRunMetadata, AgentRuntimeConfig, AgentRuntimeContext, MaybePromise } from "./types.ts"
import type { RuntimeDiagnosticError, TraceEvent, TraceEventContentPolicy, TraceEventLog, TraceEventLogEntry, TraceEventPayload } from "@vite-hub/runtime"
import { agentDiagnostics } from "./runtime-diagnostics.ts"
import { agentInvocationId, assertInvocationId, boundedIdentity } from "./invocations/identity.ts"
import { invocationDiagnostics } from "./invocation-diagnostics.ts"
import { summaryUsageFields, type AgentInvocationUsage } from "./usage-summary.ts"
import { isWebhookQueueStop } from "@vite-hub/channels/server/internal"

const bindAgentInvocationsSymbol = Symbol.for("vitehub.bindAgentInvocations")
const recoverInterruptedAgentInvocationsSymbol = Symbol.for("vitehub.recoverInterruptedAgentInvocations")
const agentInvocationClaimStateSymbol = Symbol.for("vitehub.agentInvocationClaimState")
const agentInvocationsBrand: unique symbol = Symbol.for("vitehub.agentInvocations")
const instanceLocalSymbol = Symbol.for("vitehub.agentInvocationsInstanceLocal")

const MAX_ANNOTATIONS = 32
const MAX_ANNOTATION_KEY_LENGTH = 64
const MAX_ANNOTATION_STRING_LENGTH = 512
const MAX_METADATA_STRING_LENGTH = 512
const MAX_OBSERVATION_CONTENT_STRING_LENGTH = 64 * 1024
const MAX_OBSERVATIONS = 32 * 1024
const DEFAULT_OBSERVATION_BYTES = 16 * 1024 * 1024
const MAX_OBSERVATION_ATTRIBUTES = 32
const MAX_OBSERVATION_COLLECTION_ITEMS = 32
const MAX_USAGE_RECORD_DEPTH = 16
const MAX_USAGE_RECORD_ITEMS = 65_536
const MAX_USAGE_RECORD_CALLS = 4_096
const MAX_OBSERVATION_DEPTH = 4
const MAX_AGENT_CONFIGURATION_DEPTH = 64
const MAX_OBSERVATION_VALUE_ITEMS = 256
const MAX_INPUT_MESSAGES = 256
const MAX_INPUT_MESSAGE_ITEMS = 16_384
const MAX_INPUT_MESSAGE_DEPTH = 8
const INPUT_MESSAGES_STRING_LENGTH_FACTOR = 4
const MAX_AGENT_CONFIGURATION_ITEMS = 32 * 1024
const MAX_AGENT_CONFIGURATION_COLLECTION_ITEMS = 8 * 1024
export { AGENT_INVOCATION_OBSERVATION_TRUNCATED_ATTRIBUTE, AGENT_INVOCATION_TRUNCATED_ATTRIBUTES_ATTRIBUTE } from "./internal/invocation-observation-stream.ts"
export { agentInvocationId, boundedIdentity } from "./invocations/identity.ts"
export { serializedObservationsByteLength } from "./internal/invocation-observation-bytes.ts"
export const AGENT_INVOCATION_INPUT_REDACTED_ATTRIBUTE = "vitehub.input.redacted"
export const PROMPT_TRUNCATED_ATTRIBUTE = "input.prompt.truncated"
export const INVOKER_PROFILE_TRUNCATED_ATTRIBUTE = "agent.invoker.profile.id.truncated"
const CANONICAL_TRACE_ATTRIBUTE_KEYS = new Set([
  "input.replay.version",
  "input.promptChanged",
  "input.hasInvoker",
  "input.hasResolvedInvoker",
  "input.hasContext",
  "input.hasRunMetadata",
  "input.hasTimeout",
  "input.hasAbortSignal",
  "input.hasDryRun",
  "input.hasData",
  "input.hasOptions",
  "input.hasMessages",
  AGENT_INVOCATION_INPUT_REDACTED_ATTRIBUTE,
  AGENT_INVOCATION_OBSERVATION_ID_ATTRIBUTE,
  APPENDED_OBSERVATION_ATTRIBUTE,
  PROMPT_TRUNCATED_ATTRIBUTE,
  INVOKER_PROFILE_TRUNCATED_ATTRIBUTE,
  "vitehub.activity.owner",
  "vitehub.activity.phase",
  "vitehub.payload.summary",
  "vitehub.payload.value",
  "vitehub.payload.visibility",
])
const CLAIM_LEASE_MS = 30_000
const CLAIM_RENEW_INTERVAL_MS = 10_000
const TERMINAL_RETRY_INTERVAL_MS = 1_000
const TERMINAL_RETRY_TIMEOUT_MS = 60_000
const CANCELLATION_VERIFICATION_TIMEOUT_MS = 5_000
const CANCELLATION_VERIFICATION_INTERVAL_MS = 100
const STORE_OPERATION_TIMEOUT_MS = 1_000
const STORE_OPEN_TIMEOUT_MS = 10_000
const storeOperationTimedOut = Symbol("vitehub.storeOperationTimedOut")

export type AgentInvocationAnnotationValue = boolean | number | string | null
export type AgentInvocationRecordStatus = AgentInvocationStatus

export interface AgentInvocationWorkflowBinding {
  name: string
  provider: string
  /** Absent while provider acknowledgement is unknown. */
  id?: string
}

export interface AgentInvocationRecord {
  /** Durable provider dispatch intent and acknowledged physical identity. */
  workflow?: AgentInvocationWorkflowBinding
  executionMode?: "inline" | "workflow"
  agentName?: string
  annotations?: Record<string, AgentInvocationAnnotationValue>
  /**
   * The Auth user that the Invoker stands for: `invoker.meta.authUserId`, or the `id` of an `authUser` Invoker.
   * Auth `deleteAccount` deletes the records of this user with `deleteUser()`.
   */
  authUserId?: string
  /** Capability IDs observed during this Invocation, including uses omitted from a truncated trace. */
  capabilityIds?: readonly string[]
  cancelledAt?: string
  /** Driver that received this Invocation but cannot enforce a cancellation request. */
  cancelNotEnforcedBy?: string
  /** True while the custom Driver dispatch state has not been durably verified. */
  cancelWarningPending?: boolean
  /** Execution owner whose custom Driver dispatch is unverified. */
  cancelWarningOwnerId?: string
  /** Time of the first cancellation request. The run that holds the Invocation reads it within the claim renewal interval. */
  cancelRequestedAt?: string
  channelId?: string
  completedAt?: string
  createdAt: string
  cursor: string
  error?: RuntimeDiagnosticError
  failedAt?: string
  /** A failed queued attempt has another retry and can still be cancelled. */
  retryPending?: boolean
  id: string
  /**
   * What the Invocation did, in order. Every Driver records `agent.invocation.start` (with `input.prompt`,
   * `input.messages` or `input.data`) and `agent.invocation.finish` (with `result.text`, or `result.output` for a
   * structured result such as `driver.ask` answers). `driver.ask` adds `agent.tool.*` per question and
   * `agent.usage.recorded` per Jev request; see `AgentAskDriver`.
   *
   * An Invocation started while another one runs its Driver or an outcome hook, such as `runAgent()` in
   * `agent:finish`, is its child. The parent records `agent.invocation.child.start` and `agent.invocation.child.finish`
   * with `agent.invocation.child.id` (the child's record `id`), `.run.id` and `.agent.name`, and on finish `.status`
   * and `.durationMs`. The child's `agent.invocation.start` carries the same `agent.invocation.parent.*` attributes.
   */
  observations: readonly TraceEventLogEntry[]
  /** Resolved retention limits for this durable Invocation. */
  observationLimits?: Required<AgentInvocationObservationOptions>
  /** True when the journal dropped one or more observations. */
  observationsTruncated?: boolean
  origin?: string
  startedAt?: string
  status: AgentInvocationRecordStatus
  threadId?: string
  /** A bounded title projected from retained public title observations. */
  title?: string
  /** Sequence of the projected title, preserved when its observation is evicted. */
  titleSequence?: number
  /**
   * Shared by an Invocation and the children it starts without a trace of their own.
   * The observations of a child carry `trace.parentId`, the record `id` of its parent.
   */
  traceId: string
  updatedAt: string
}

export interface AgentInvocationListOptions {
  conversation?: { origin: string, threadId: string }
  agentName?: string
  capabilityId?: string
  cursor?: string
  limit?: number
  search?: string
  status?: AgentInvocationRecordStatus | readonly AgentInvocationRecordStatus[]
  triggeredBy?: string
  /** ISO timestamp; keeps invocations whose `updatedAt` is at or after it. Stores without an index for it may ignore it. */
  updatedSince?: string
  /** Ask supporting stores to project peak input token usage without loading observations into the caller. */
  includeInputTokens?: boolean
}

/** Read options of `get()`. The record fields stay the same; only `observations` changes. */
export interface AgentInvocationGetOptions {
  /**
   * Returns only observations with a sequence greater than this value. Pass the sequence of the last observation
   * that you read to read only new observations. `0` returns all observations. It must be a non-negative safe integer.
   */
  afterSequence?: number
  /** Returns only observations with these exact names. An empty list returns no observations. */
  observationNames?: readonly string[]
}

export type AgentInvocationSummary = Omit<AgentInvocationRecord, "observations"> & {
  inputTokens?: number
  usage?: AgentInvocationUsage
  usageIncomplete?: boolean
}

export interface AgentInvocationListResult {
  cursor?: string
  invocations: readonly AgentInvocationSummary[]
  remainingStatuses?: readonly AgentInvocationRecordStatus[]
}

export type AgentInvocationStoreCreateInput = Omit<AgentInvocationRecord, "cursor">

export interface AgentInvocationStoreCreateResult {
  created: boolean
  record: AgentInvocationRecord
}

export interface AgentInvocationStoreCreateAndClaimResult extends AgentInvocationStoreCreateResult {
  claimed: boolean
}

export interface AgentInvocationStoreUpdateInput {
  otlpAgentName?: string
  otlpHarness?: OtlpHarness
  workflow?: AgentInvocationWorkflowBinding
  /** Append with a stable observation identity and a sequence assigned atomically by the store. */
  appendObservation?: Omit<TraceEventLogEntry, "sequence">
  /** Appends these in order in one write. The first that does not fit ends the write without an error, and is missing from the returned record. */
  appendObservations?: readonly Omit<TraceEventLogEntry, "sequence">[]
  annotations?: AgentInvocationRecord["annotations"]
  authUserId?: string
  /** Current Driver that cannot enforce cancellation. `null` clears a previous Driver's marker. */
  cancelNotEnforcedBy?: string | null
  /** Whether custom Driver dispatch is unverified. `false` clears the pending state. */
  cancelWarningPending?: boolean
  /** Execution owner for the pending custom Driver marker. */
  cancelWarningOwnerId?: string
  /** Requests cancellation. A failed record with retryPending becomes cancelled; other terminal records ignore it. */
  cancelRequestedAt?: string
  capabilityIds?: readonly string[]
  channelId?: string
  origin?: string
  threadId?: string
  error?: AgentInvocationRecord["error"]
  observation?: TraceEventLogEntry
  observations?: readonly TraceEventLogEntry[]
  observationsTruncated?: boolean
  releaseClaim?: boolean
  /** Returns a `failed` record to `pending` for another attempt of the same run. Other records ignore it. */
  reopen?: true | "retry-pending"
  /** Whether a failed queued attempt has another retry. Cleared when the record is reopened. */
  retryPending?: boolean
  status?: AgentInvocationRecordStatus
  timestamp: string
}

/** One entry of the step log that the model Driver keeps for a Workflow turn or an inline Chat turn. */
export interface AgentInvocationStep {
  key: string
  value: string
}

export interface AgentInvocationStore {
  /**
   * Prepares a store that connects on first use, such as one that loads its database client and runs migrations.
   * The journal calls it once before its first operation and waits up to 10 seconds, outside `storeTimeoutMs`.
   * Concurrent callers share the underlying open, even after a wait times out. Only a rejected open is retried.
   */
  open?(): MaybePromise<void>
  claim(id: string, claimId: string, leaseMs: number, options?: {
    /** Atomically rotate only an absent claim or one of these owned generations, unless replaceExisting is true. */
    expectedClaimIds?: readonly string[]
    replaceClaimToken?: string
    /** Requires the claimed record to have this stable identity. */
    expectedTraceId?: string
    /** Requires the claimed record to be the observed store generation. */
    expectedCursor?: string
    replaceExisting?: boolean
  }): MaybePromise<boolean>
  create(input: AgentInvocationStoreCreateInput): MaybePromise<AgentInvocationStoreCreateResult>
  /** Atomically creates a new Invocation and acquires its execution claim, or falls back to reading and claiming an existing record. */
  createAndClaim?(
    input: AgentInvocationStoreCreateInput,
    claimId: string,
    leaseMs: number,
    options?: Parameters<AgentInvocationStore["claim"]>[3],
  ): MaybePromise<AgentInvocationStoreCreateAndClaimResult>
  get(id: string, options?: AgentInvocationGetOptions): MaybePromise<AgentInvocationRecord | undefined>
  /** Reads multiple invocations in one store round-trip, preserving input order and omitting missing IDs. */
  getMany?(ids: readonly string[], options?: AgentInvocationGetOptions): MaybePromise<readonly AgentInvocationRecord[]>
  /** Reads invocation metadata without observation payloads. */
  getSummary(id: string): MaybePromise<AgentInvocationSummary | undefined>
  /** Reads multiple invocation summaries in one store round-trip, preserving input order and omitting missing IDs. */
  getSummaries?(ids: readonly string[]): MaybePromise<readonly AgentInvocationSummary[]>
  getClaimToken(id: string): MaybePromise<string | undefined>
  list(options?: AgentInvocationListOptions): MaybePromise<AgentInvocationListResult>
  listAgentNames?(): MaybePromise<readonly string[]>
  listCapabilityIds?(agentName?: string): MaybePromise<readonly string[]>
  listTriggeredBy?(agentName?: string): MaybePromise<readonly string[]>
  release(id: string, claimId: string): MaybePromise<void>
  /** Deletes one terminal record and the claim the store keeps for it. Pending and running records remain. */
  delete?(id: string): MaybePromise<AgentInvocationDeleteOutcome>
  /**
   * Deletes every record of one Auth user (`authUserId`), also pending and running records, with their claims and
   * steps. Returns the deleted record IDs. A user without records is not an error.
   */
  deleteUser?(userId: string): MaybePromise<readonly string[]>
  /** Deletes terminal records selected by `updatedBefore`, or by the store's configured retention when it is omitted. */
  prune?(options: AgentInvocationStorePruneOptions): MaybePromise<AgentInvocationPruneResult>
  /**
   * Adds one step to the step log of an Invocation, and returns whether it did. The store adds the step only
   * when `claimId` holds the Invocation and no step has this key. It drops the steps of an Invocation when the
   * status becomes terminal and when the record is deleted. A store without `putStep` and `getSteps` keeps no step log.
   * Return false for a refusal. Throw if the write could have succeeded but its result is unknown.
   */
  putStep?(id: string, claimId: string, step: AgentInvocationStep): MaybePromise<boolean>
  getSteps?(id: string): MaybePromise<AgentInvocationStep[]>
  /** Updates are idempotent for observations carrying the ViteHub observation identity attribute. */
  update(id: string, input: AgentInvocationStoreUpdateInput, claimId?: string): MaybePromise<AgentInvocationRecord | undefined>
}

/** `not-terminal` means the record is pending or running and was kept. */
export type AgentInvocationDeleteOutcome = "deleted" | "not-found" | "not-terminal"

interface AgentInvocationStorePruneOptions {
  dryRun?: boolean
  updatedBefore?: string
}

export interface AgentInvocationPruneOptions {
  /** Report the selected record IDs without deleting them. */
  dryRun?: boolean
  /** Selects terminal records last updated more than this many milliseconds ago. Omit it to apply the store's configured retention. */
  olderThanMs?: number
}

export interface AgentInvocationPruneResult {
  /** True when the store reported the selection without deleting it. */
  dryRun: boolean
  /** Deleted record IDs, or the IDs a dry run selected. */
  ids: readonly string[]
  /**
   * Set when the store applies a maxSize limit. Bytes are the live data of the database, without free pages.
   * `afterBytes` above `budgetBytes` means that only pending or running records remain to delete.
   */
  size?: { beforeBytes: number, afterBytes: number, budgetBytes: number }
}

export interface AgentInvocationObservationOptions {
  /** Retained observations, including lifecycle outcomes. Default 32768; maximum 32768. */
  maxCount?: number
  /** Maximum content string length in UTF-16 code units. Default 65536; maximum 1048576. */
  maxStringLength?: number
  /** Maximum UTF-8 bytes of the serialized observations array. Default 16 MiB; maximum 64 MiB. Updates fail if configuration truncation evidence cannot fit. */
  maxBytes?: number
  /** Time to drain queued observations before terminal recovery. Default 1000 ms; maximum 60000 ms. */
  flushTimeoutMs?: number
}

const defaultObservationLimits = {
  maxCount: MAX_OBSERVATIONS,
  maxStringLength: MAX_OBSERVATION_CONTENT_STRING_LENGTH,
  maxBytes: DEFAULT_OBSERVATION_BYTES,
  flushTimeoutMs: STORE_OPERATION_TIMEOUT_MS,
} satisfies Required<AgentInvocationObservationOptions>

export function observationLimits(options: AgentInvocationObservationOptions = {}): Required<AgentInvocationObservationOptions> {
  const limits = { ...defaultObservationLimits }
  const maximum = { maxCount: 32 * 1024, maxStringLength: 1024 * 1024, maxBytes: 64 * 1024 * 1024, flushTimeoutMs: 60_000 }
  for (const key of ["maxCount", "maxStringLength", "maxBytes", "flushTimeoutMs"] as const) {
    const value = options[key]
    if (value === undefined) continue
    const minimum = key === "maxBytes" ? 2 : 1
    if (!Number.isSafeInteger(value) || value < minimum || value > maximum[key]) {
      throw agentDiagnostics.AGENT_R0907({ message: `[vitehub] Agent Invocation observations.${key} must be an integer between ${minimum} and ${maximum[key]}.` })
    }
    limits[key] = value
  }
  return limits
}

export interface AgentInvocationsOptions {
  /** Retain resolved instructions and tool contracts independently of other trace content. Defaults to metadata. */
  configuration?: TraceEventContentPolicy
  content?: TraceEventContentPolicy
  /**
   * How journal storage failures affect a run. Defaults to `"best-effort"`.
   * `"best-effort"`: a run starts when the store does not confirm its claim, running state, or first cancellation check. It stops only when the store reports another owner or a cancellation request.
   * `"strict"`: a run does not start until the store confirms these writes and reads.
   * Channel replay is always strict, because the journal claim is its duplicate protection.
   */
  enforcement?: "best-effort" | "strict"
  metadataContent?: readonly string[]
  observations?: AgentInvocationObservationOptions
  /** Rewrite an observation after the content policy and before the store receives it. Return undefined to drop it. A throwing hook drops the observation. */
  redact?: (observation: AgentInvocationRecord["observations"][number]) => AgentInvocationRecord["observations"][number] | undefined
  /** Rewrite the error stored on a failed invocation. Return undefined to store no error details. A throwing hook stores no error details. */
  redactError?: (error: NonNullable<AgentInvocationRecord["error"]>) => AgentInvocationRecord["error"]
  /**
   * Keep a step log for each Workflow turn and each inline Chat turn of a model Driver, so that a retry of an
   * interrupted turn continues from its last finished step. While the turn runs, the store holds its model responses and tool
   * results as the Driver received them: `content` and `redact` do not apply. The store drops them when the
   * Invocation ends. Defaults to false.
   */
  stepLog?: boolean
  store: AgentInvocationStore
  /** Time to wait for one store operation before the journal treats it as unconfirmed. Default 1000 ms; maximum 60000 ms. Raise it for a store in a distant region. */
  storeTimeoutMs?: number
}

export interface AgentInvocationCancelResult {
  /**
   * Where the request was sent or recorded; this does not confirm execution stopped.
   * `local`: a run in this process received an aborted signal.
   * `journal`: the store retained the request for a current or future execution owner.
   */
  delivery?: "journal" | "local"
  id: string
  /** Driver that cannot enforce an abort request. This does not confirm that its execution owner received the request. */
  notEnforcedBy?: string
  /**
   * `requested`: the request was recorded or sent locally; owner observation is unconfirmed.
   * `terminal`: the journal has a final state; a stale local Driver may still be active.
   * `not-found`: the journal has no Invocation with this id and no local run received the request.
   * `unavailable`: the store did not keep the request and no run in this process holds the Invocation.
   */
  outcome: "not-found" | "requested" | "terminal" | "unavailable"
  status?: AgentInvocationRecordStatus
}

export interface AgentInvocations {
  /** Durably append evidence to a live or terminal invocation. Repeated IDs return the existing observation. */
  appendObservation(id: string, event: TraceEvent, options: { id: string }): Promise<AgentInvocationRecord | undefined>
  readonly [agentInvocationsBrand]: true
  /**
   * Requests cancellation of a pending or running Invocation. A run in this process aborts at once.
   * A run in another process reads the journal flag at its next claim renewal.
   */
  cancel(id: string): Promise<AgentInvocationCancelResult>
  readonly supportsDelete: boolean
  /** Deletes a terminal record. Rejects when the store does not implement deletion. */
  delete(id: string): Promise<AgentInvocationDeleteOutcome>
  /**
   * Deletes all records of one Auth user and requests cancellation locally or at the next claim renewal in another
   * process. Custom run Drivers must honor the abort signal to stop. Rejects when the store does not implement `deleteUser()`.
   */
  deleteUser(userId: string): Promise<readonly string[]>
  get(id: string, options?: AgentInvocationGetOptions): Promise<AgentInvocationRecord | undefined>
  /** Reads multiple invocations in one store round-trip, preserving input order and omitting missing IDs. */
  getMany(ids: readonly string[], options?: AgentInvocationGetOptions): Promise<readonly AgentInvocationRecord[]>
  getByRunId(runId: string, agentName?: string): Promise<AgentInvocationRecord | undefined>
  /** Reads invocation metadata without observation payloads. */
  getSummary(id: string): Promise<AgentInvocationSummary | undefined>
  /** Reads multiple invocation summaries in one store round-trip, preserving input order and omitting missing IDs. */
  getSummaries(ids: readonly string[]): Promise<readonly AgentInvocationSummary[]>
  list(options?: AgentInvocationListOptions): Promise<AgentInvocationListResult>
  listAgentNames(): Promise<readonly string[]>
  listCapabilityIds(agentName?: string): Promise<readonly string[]>
  listTriggeredBy(agentName?: string): Promise<readonly string[]>
  /** Deletes terminal records. Rejects when the store does not implement pruning. */
  prune(options?: AgentInvocationPruneOptions): Promise<AgentInvocationPruneResult>
}

interface AgentInvocationBindOptions {
  agentName?: string
  cancellationDriver?: AgentInvocationCancellationDriver
  deferClaim?: boolean
  hasCapacity?: boolean
  executionMode?: AgentInvocationRecord["executionMode"]
  driverAtMostOnce?: boolean
  enforcement?: AgentInvocationsOptions["enforcement"]
  terminalTakeover?: boolean
  reopenFailed?: boolean | "retry-pending"
  retryPending?: boolean | ((error: unknown) => boolean)
  requireNew?: boolean
  existingOnly?: boolean
  replaceClaimToken?: string
  expectedTraceId?: string
  expectedCursor?: string
  recoverPending?: boolean
  inlineChatTurn?: InlineChatTurn
}

interface BoundAgentInvocations extends AgentInvocations {
  [bindAgentInvocationsSymbol]<TRuntimeConfig extends AgentRuntimeConfig>(
    context: AgentRuntimeContext<TRuntimeConfig>,
    options?: AgentInvocationBindOptions,
  ): Promise<AgentInvocationJournal<TRuntimeConfig>>
  [recoverInterruptedAgentInvocationsSymbol](options: Parameters<typeof failInterruptedAgentInvocations>[1]): Promise<number>
  [agentInvocationClaimStateSymbol](id: string): Promise<AgentInvocationClaimState>
  readonly [instanceLocalSymbol]: Promise<boolean>
}

type AgentInvocationClaimState = "free" | "held" | "missing"

export const sharedChatInvocation: unique symbol = Symbol("vitehub.sharedChatInvocation")
export const exclusiveAgentInvocation: unique symbol = Symbol("vitehub.exclusiveAgentInvocation")
/** Marks a queued attempt and whether earlier/later attempts can reuse this Invocation. */
export const queuedAgentInvocation: unique symbol = Symbol("vitehub.queuedAgentInvocation")
export const inheritedAgentInvocationClaim: unique symbol = Symbol("vitehub.inheritedAgentInvocationClaim")
export { pendingAgentInvocationAnnotation }
export const workflowDispatchAttemptedAnnotation = "vitehub.invocation.workflowDispatchAttempted"

export function pendingAgentInvocationAnnotations(input: AgentRunMetadata["annotations"]): NonNullable<AgentRunMetadata["annotations"]> {
  const annotations: NonNullable<AgentRunMetadata["annotations"]> = { [pendingAgentInvocationAnnotation]: true, [workflowDispatchAttemptedAnnotation]: false }
  for (const [key, value] of Object.entries(input || {})) {
    if (key !== pendingAgentInvocationAnnotation && key !== workflowDispatchAttemptedAnnotation) annotations[key] = value
  }
  return annotations
}

export interface AgentInvocationJournal<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> {
  /** Aborts when a user requests cancellation of this Invocation. */
  abortSignal: AbortSignal
  /** The Agent name that the record ID is derived from. */
  readonly agentName?: string
  configuration?: TraceEventContentPolicy
  /** Whether this journal holds the store execution claim, lost it, or could not reach the store. */
  readonly createdNew: boolean
  readonly reusedTerminal: boolean
  /**
   * An earlier attempt of this turn reached `running`, so its Driver may have started, even if the record is now `failed`.
   * An expired claim does not prove that the Driver stopped. The Driver must not start when `driverAtMostOnce` guards an interrupted attempt or an inline Chat retry cannot resume its supplied steps.
   */
  readonly driverInterrupted: boolean
  readonly claimStatus?: "owned" | "conflict" | "unavailable"
  /** The step log of this Workflow turn or inline Chat turn. Absent unless the journal sets `stepLog` and the store keeps steps. */
  readonly stepLog?: AgentStepLog
  readonly gmailResult?: ReturnType<typeof createGmailResultStep>
  /**
   * Loads the step log of the interrupted attempt and clears {@link driverInterrupted}, so the Driver continues from it.
   * Returns false, and changes nothing, unless this journal holds the claim of a record that is still `running`
   * and its step log is complete up to a point inside the model loop.
   */
  resumeInterruptedDriver(): Promise<boolean>
  context: AgentRuntimeContext<TRuntimeConfig>
  /** The record `id` of this Invocation. */
  readonly id: string
  /** The stored `traceId`, available after creation confirms the record identity. */
  traceId: string | undefined
  /** Wait for an asynchronous create attempt to resolve its stored identity. */
  ready(): Promise<void>
  /**
   * Persists the outcome and releases the claim. A cancellation caused by a webhook queue stop
   * leaves the record open, because the queue runs the delivery again under the same run ID.
   * A cancellation by the shutdown drain leaves the record of an inline Chat turn with steps open too,
   * so the retry in the next process can continue from the steps.
   */
  finish(status: Extract<AgentInvocationRecordStatus, "completed" | "failed" | "cancelled">, error?: unknown): Promise<void>
  getWorkflowDispatchAttempted(): Promise<boolean | undefined>
  handoffClaim(options?: { workflowDispatch?: boolean }): Promise<string | undefined>
  prepareWorkflowDispatch(binding: AgentInvocationWorkflowBinding): Promise<boolean>
  confirmWorkflowDispatch(binding?: AgentInvocationWorkflowBinding): Promise<boolean>
  releaseClaim(): Promise<void>
  /** Persists the running state. Returns false when the store did not confirm it; a retry continues in the background. */
  running(): Promise<boolean>
  /**
   * Whether the run may start after {@link running} returned false.
   * Best-effort journals allow it unless the store reported another owner or a cancellation request, and log one warning.
   */
  startsUnconfirmed(): boolean
  /** Whether the invocation still has a safe claim state at the dispatch boundary. */
  dispatchAllowed(): boolean
  /** Records the Driver dispatch boundary without delaying execution. */
  driverStarted(): boolean
  setAnnotations(annotations: AgentRunMetadata["annotations"]): Promise<void>
  /** Records the Auth user of the resolved Invoker, so that `deleteUser()` finds the record. */
  setAuthUserId(userId: string): Promise<void>
  /** Persist resolved run metadata while this journal owns the execution claim. */
  setRunMetadata(run: AgentRunMetadata): Promise<boolean>
  /** Registers this run and checks durable cancellation before setup or dispatch consumes {@link abortSignal}. */
  watchCancellation(driver: AgentInvocationCancellationDriver, options?: { deferPoll?: boolean }): Promise<void>
}



function cloneRecordMetadata(record: AgentInvocationRecord): Omit<AgentInvocationRecord, "observations"> {
  const { observations: _observations, ...summary } = record
  return {
    ...summary,
    ...(record.workflow ? { workflow: { ...record.workflow } } : {}),
    ...(record.annotations ? { annotations: { ...record.annotations } } : {}),
    ...(record.capabilityIds ? { capabilityIds: [...record.capabilityIds] } : {}),
    ...(record.observationLimits ? { observationLimits: { ...record.observationLimits } } : {}),
    ...(record.error ? { error: structuredClone(record.error) } : {}),
  }
}

function cloneSummary(record: AgentInvocationRecord): AgentInvocationSummary {
  return {
    ...cloneRecordMetadata(record),
    ...summaryUsageFields(record),
  }
}

function cloneRecord(record: AgentInvocationRecord): AgentInvocationRecord {
  return {
    ...cloneRecordMetadata(record),
    observations: record.observations.map(cloneObservation),
  }
}



async function boundedStoreOperation<T>(
  operation: () => MaybePromise<T>,
  timeoutMs = STORE_OPERATION_TIMEOUT_MS,
  propagateErrors = false,
): Promise<T | undefined | typeof storeOperationTimedOut> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise<typeof storeOperationTimedOut>((resolve) => {
        timer = setTimeout(() => resolve(storeOperationTimedOut), timeoutMs)
      }),
    ])
  }
  catch (error) {
    if (propagateErrors) throw error
    return undefined
  }
  finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

function annotationKey(key: string): boolean {
  return key.length <= MAX_ANNOTATION_KEY_LENGTH && /^[A-Za-z][A-Za-z0-9_.-]*$/.test(key)
}

function isStringRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function normalizeAnnotations(input: AgentRunMetadata["annotations"]): Record<string, AgentInvocationAnnotationValue> | undefined {
  if (!input || typeof input !== "object") return
  const annotations: Record<string, AgentInvocationAnnotationValue> = {}
  const reserved = new Set([pendingAgentInvocationAnnotation, workflowDispatchAttemptedAnnotation, gmailRetriesAnnotation, "vitehub.channel.key", "vitehub.channel.thread", "triggeredBy"])
  const entries = Object.entries(input)
  for (const [key, value] of [...entries.filter(([key]) => reserved.has(key)), ...entries.filter(([key]) => !reserved.has(key))]) {
    if (Object.keys(annotations).length >= MAX_ANNOTATIONS) break
    if (!annotationKey(key)) continue
    if (typeof value === "string") annotations[key] = value.slice(0, MAX_ANNOTATION_STRING_LENGTH)
    else if (typeof value === "number" && Number.isFinite(value)) annotations[key] = value
    else if (typeof value === "boolean" || value === null) annotations[key] = value
  }
  return Object.keys(annotations).length ? annotations : undefined
}

function configurationAnnotations(
  observation: TraceEventLogEntry,
): Record<string, AgentInvocationAnnotationValue> | undefined {
  if (observation.name !== "vitehub.agent.configured") return
  const configuration = observation.attributes?.["vitehub.agent.configuration"]
  if (!isStringRecord(configuration)) return
  const driver = configuration.driver
  if (!isStringRecord(driver)) return
  const modelRecord = isStringRecord(driver.model) ? driver.model : undefined
  const provider = typeof modelRecord?.provider === "string"
    ? modelRecord.provider
    : typeof driver.provider === "string"
      ? driver.provider
      : undefined
  const modelId = typeof modelRecord?.id === "string"
    ? modelRecord.id
    : undefined
  const annotations: AgentRunMetadata["annotations"] = {}
  if (modelId) annotations["agent.model.id"] = modelId
  if (provider) annotations["agent.model.provider"] = provider
  return normalizeAnnotations(annotations)
}

function mergeConfigurationAnnotations(
  annotations: AgentInvocationRecord["annotations"],
  configured: Record<string, AgentInvocationAnnotationValue>,
): Record<string, AgentInvocationAnnotationValue> | undefined {
  const merged: Record<string, AgentInvocationAnnotationValue> = { ...configured }
  for (const [key, value] of Object.entries(annotations || {})) {
    if (!Object.hasOwn(configured, key)) merged[key] = value
  }
  return normalizeAnnotations(merged)
}

function matchesInvocationSearch(record: AgentInvocationRecord, search: string | undefined): boolean {
  if (!search) return true
  return searchableAgentInvocationText(record).includes(search.toLowerCase())
}

function boundedString(value: string | undefined): string | undefined {
  return value === undefined ? undefined : value.slice(0, MAX_METADATA_STRING_LENGTH)
}

function normalizedTimestamp(value: Date | string): string {
  const timestamp = isDateValue(value)
    ? new Date(Date.prototype.getTime.call(value))
    : new Date(value)
  return Number.isFinite(timestamp.getTime()) ? timestamp.toISOString() : new Date().toISOString()
}

interface ObservationBudget {
  collectionItems?: number
  exhausted?: boolean
  items: number
  maxDepth?: number
  stringLength: number
  truncated: boolean
}

function boundedObservationValue(
  value: unknown,
  budget: ObservationBudget,
  depth = 0,
  maxStringLength = MAX_METADATA_STRING_LENGTH,
  builtIns?: ReadonlyMap<object, BoundedObservationBuiltIn>,
): unknown {
  const collectionItems = budget.collectionItems ?? MAX_OBSERVATION_COLLECTION_ITEMS
  if (value && typeof value === "object") {
    const builtIn = builtIns?.get(value)
    if (builtIn) {
      if (builtIn.truncated) budget.truncated = true
      value = builtIn.value
    }
  }
  if (budget.items <= 0) {
    budget.truncated = true
    budget.exhausted = true
    return "[truncated]"
  }
  budget.items--
  if (value === undefined) {
    budget.truncated = true
    return null
  }
  if (typeof value === "string") {
    if (budget.stringLength <= 0 && value.length) {
      budget.truncated = true
      budget.exhausted = true
      return "[truncated]"
    }
    const length = Math.min(value.length, maxStringLength, budget.stringLength)
    if (length < value.length) budget.truncated = true
    if (budget.stringLength < Math.min(value.length, maxStringLength)) budget.exhausted = true
    budget.stringLength -= length
    return value.slice(0, length)
  }
  if (value === null || typeof value === "boolean") return value
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Object.is(value, -0)) budget.truncated = true
    return Number.isFinite(value) ? value : null
  }
  if (typeof value === "bigint") {
    budget.truncated = true
    const string = String(value)
    if (string.length > MAX_METADATA_STRING_LENGTH) budget.truncated = true
    return boundedString(string)
  }
  if (depth >= (budget.maxDepth ?? MAX_OBSERVATION_DEPTH)) {
    budget.truncated = true
    return "[truncated]"
  }
  if (isArray(value)) {
    const length = Math.min(value.length, collectionItems, budget.items)
    if (length < value.length) budget.truncated = true
    if (budget.items < Math.min(value.length, collectionItems)) budget.exhausted = true
    return Array.from({ length }, (_, index) => {
      if (!Object.hasOwn(value, index)) {
        budget.truncated = true
        return boundedObservationValue(undefined, budget, depth + 1, maxStringLength, builtIns)
      }
      return boundedObservationValue(value[index], budget, depth + 1, maxStringLength, builtIns)
    })
  }
  if (isDateValue(value)) {
    budget.truncated = true
    const timestamp = Date.prototype.getTime.call(value)
    return {
      type: "Date",
      value: boundedObservationValue(
        Number.isFinite(timestamp) ? Date.prototype.toISOString.call(value) : Date.prototype.toString.call(value),
        budget,
        depth + 1,
        maxStringLength,
        builtIns,
      ),
    }
  }
  const mapEntries = reflectedMapEntries(value)
  if (mapEntries) {
    budget.truncated = true
    const entries: [unknown, unknown][] = []
    const limit = Math.min(collectionItems, budget.items)
    for (const entry of mapEntries) {
      if (entries.length >= limit) break
      entries.push(entry)
    }
    return entries.map(([key, child]) => [
      boundedObservationValue(key, budget, depth + 1, maxStringLength, builtIns),
      boundedObservationValue(child, budget, depth + 1, maxStringLength, builtIns),
    ])
  }
  const setValues = reflectedSetValues(value)
  if (setValues) {
    budget.truncated = true
    const entries: unknown[] = []
    const limit = Math.min(collectionItems, budget.items)
    while (entries.length < limit) {
      const next = setValues.next()
      if (next.done) break
      entries.push(next.value)
    }
    return entries.map(child => boundedObservationValue(child, budget, depth + 1, maxStringLength, builtIns))
  }
  const arrayBufferLength = arrayBufferByteLength(value)
  if (arrayBufferLength !== undefined) {
    budget.truncated = true
    const length = Math.min(arrayBufferLength, collectionItems, budget.items)
    try {
      // SAFETY: The intrinsic byteLength getter validated the ArrayBuffer internal slot above.
      return boundedObservationValue(Array.from(new Uint8Array(value as ArrayBuffer, 0, length)), budget, depth + 1, maxStringLength, builtIns)
    }
    catch {
      return []
    }
  }
  if (isArrayBufferView(value)) {
    budget.truncated = true
    const length = Math.min(value.byteLength, collectionItems, budget.items)
    return {
      bytes: boundedObservationValue(
        Array.from(new Uint8Array(value.buffer, value.byteOffset, length)),
        budget,
        depth + 1,
        maxStringLength,
        builtIns,
      ),
      type: value.constructor.name,
    }
  }
  if (isRegExpValue(value)) {
    budget.truncated = true
    const source = Object.getOwnPropertyDescriptor(RegExp.prototype, "source")!.get!.call(value)
    return {
      flags: boundedObservationValue(regExpFlags(value), budget, depth + 1, maxStringLength, builtIns),
      lastIndex: boundedObservationValue(regExpLastIndex(value), budget, depth + 1, maxStringLength, builtIns),
      source: boundedObservationValue(source, budget, depth + 1, maxStringLength, builtIns),
    }
  }
  if (isNativeError(value)) {
    budget.truncated = true
    const read = (key: string): unknown => {
      try { return (value as unknown as Record<string, unknown>)[key] }
      catch { budget.truncated = true; return undefined }
    }
    const details: Array<[string, unknown]> = [["name", read("name")], ["message", read("message")]]
    if (isAggregateErrorValue(value)) details.push(["errors", read("errors")])
    if (Object.hasOwn(value, "cause")) details.push(["cause", read("cause")])
    try {
      let steps = 0
      for (const key of Object.keys(value)) {
        if (steps++ >= collectionItems || details.length >= collectionItems) break
        if (key === "cause" || key === "errors") continue
        details.push([key, read(key)])
      }
    }
    catch {
      budget.truncated = true
    }
    const length = Math.min(details.length, collectionItems)
    if (length < details.length) budget.truncated = true
    return Object.fromEntries(details.slice(0, length).map(([key, child]) => [
      boundedString(key),
      boundedObservationValue(child, budget, depth + 1, maxStringLength, builtIns),
    ]))
  }
  if (!value || typeof value !== "object") {
    const string = String(value)
    if (string.length > MAX_METADATA_STRING_LENGTH) budget.truncated = true
    return boundedString(string)
  }
  let prototype: object | null
  try {
    prototype = Object.getPrototypeOf(value)
  }
  catch {
    budget.truncated = true
    return "[unsupported object]"
  }
  if (prototype !== null && prototype !== Object.prototype) {
    budget.truncated = true
    try {
      return `[unsupported ${Object.prototype.toString.call(value).slice(8, -1)}]`
    }
    catch {
      return "[unsupported object]"
    }
  }
  // SAFETY: Invocation event normalization establishes the asserted invocation contract.
  // Match JSON object semantics: optional undefined properties are absent data, not truncated data.
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, child]) => child !== undefined)
  const length = Math.min(entries.length, collectionItems, budget.items)
  if (length < entries.length) budget.truncated = true
  if (budget.items < Math.min(entries.length, collectionItems)) budget.exhausted = true
  return Object.fromEntries(entries
    .slice(0, length)
    .map(([key, child]) => {
      if (key.length > MAX_METADATA_STRING_LENGTH) budget.truncated = true
      return [boundedString(key), boundedObservationValue(child, budget, depth + 1, maxStringLength, builtIns)]
    }))
}

function boundedInputMessages(
  messages: readonly unknown[],
  maxStringLength: number,
  builtIns?: ReadonlyMap<object, BoundedObservationBuiltIn>,
): { messages: unknown[], omitted: number, truncated: boolean } {
  const budget: ObservationBudget = {
    items: MAX_INPUT_MESSAGE_ITEMS,
    collectionItems: MAX_INPUT_MESSAGE_ITEMS,
    maxDepth: MAX_INPUT_MESSAGE_DEPTH,
    stringLength: maxStringLength * INPUT_MESSAGES_STRING_LENGTH_FACTOR,
    truncated: false,
  }
  const kept: unknown[] = []
  for (let index = messages.length - 1; index >= 0 && kept.length < MAX_INPUT_MESSAGES; index--) {
    const trial: ObservationBudget = { ...budget, exhausted: false, truncated: false }
    const message = Object.hasOwn(messages, index) ? messages[index] : undefined
    const bounded = boundedObservationValue(message, trial, 1, maxStringLength, builtIns)
    if (trial.exhausted && kept.length) break
    kept.push(bounded)
    budget.items = trial.items
    budget.stringLength = trial.stringLength
    budget.truncated ||= trial.truncated
  }
  const omitted = messages.length - kept.length
  return { messages: kept.reverse(), omitted, truncated: budget.truncated || omitted > 0 }
}

function boundedObservationPayload(
  payload: TraceEventPayload | undefined,
  budget: ObservationBudget,
  builtIns?: ReadonlyMap<object, BoundedObservationBuiltIn>,
): TraceEventPayload | undefined {
  if (payload?.visibility === "public") {
    return { value: boundedObservationValue(payload.value, budget, 0, budget.stringLength, builtIns), visibility: "public" }
  }
  if (payload?.visibility === "summary") {
    if (payload.summary.length > MAX_METADATA_STRING_LENGTH) budget.truncated = true
    return { summary: boundedString(payload.summary)!, visibility: "summary" }
  }
  if (payload?.visibility === "redacted") return { visibility: "redacted" }
  if (payload?.visibility === "private") return { visibility: "private" }
}

function boundedObservationAttributeValue(
  key: string,
  value: unknown,
  budget: ObservationBudget,
  maxStringLength: number,
  builtIns?: ReadonlyMap<object, BoundedObservationBuiltIn>,
): unknown {
  if (key === "input.trigger.message") {
    const triggerBudget: ObservationBudget = {
      items: MAX_INPUT_MESSAGE_ITEMS,
      collectionItems: MAX_INPUT_MESSAGE_ITEMS,
      maxDepth: MAX_INPUT_MESSAGE_DEPTH,
      stringLength: maxStringLength,
      truncated: false,
    }
    const message = boundedObservationValue(value, triggerBudget, 0, maxStringLength, builtIns)
    budget.truncated ||= triggerBudget.truncated
    return message
  }
  if (key === "message.content") {
    const contentBudget = { ...budget, stringLength: maxStringLength }
    const content = boundedObservationValue(value, contentBudget, 0, maxStringLength, builtIns)
    budget.items = contentBudget.items
    budget.truncated ||= contentBudget.truncated
    return content
  }
  if (key === "usage.record") {
    const usageBudget: ObservationBudget = {
      items: MAX_USAGE_RECORD_ITEMS,
      collectionItems: MAX_USAGE_RECORD_CALLS,
      maxDepth: MAX_USAGE_RECORD_DEPTH,
      stringLength: MAX_OBSERVATION_CONTENT_STRING_LENGTH,
      truncated: false,
    }
    const usage = boundedObservationValue(value, usageBudget, 0, maxStringLength, builtIns)
    budget.truncated ||= usageBudget.truncated
    return usage
  }
  if (key !== "vitehub.agent.configuration") return boundedObservationValue(value, budget, 0, maxStringLength, builtIns)
  const configurationBudget: ObservationBudget = {
    items: 65_536,
    collectionItems: 65_536,
    maxDepth: MAX_AGENT_CONFIGURATION_DEPTH,
    stringLength: maxStringLength,
    truncated: false,
  }
  const configuration = boundedObservationValue(value, configurationBudget, 0, maxStringLength, builtIns)
  budget.truncated ||= configurationBudget.truncated
  return configuration
}

function sameVisibleMessageText(value: unknown, bounded: unknown): boolean {
  try {
    if (!Array.isArray(value) || !Array.isArray(bounded) || value.length !== bounded.length) return false
    const stringField = (record: unknown, key: string) => isRuntimeRecord(record) && typeof record[key] === "string" ? record[key] : undefined
    return bounded.every((message: unknown, index) => {
      const original: unknown = value[index]
      const content = stringField(original, "content")
      const boundedContent = stringField(message, "content")
      if (content !== undefined || boundedContent !== undefined) return content === boundedContent
      const parts = isRuntimeRecord(original) && Array.isArray(original.parts) ? original.parts : undefined
      const boundedParts = isRuntimeRecord(message) && Array.isArray(message.parts) ? message.parts : undefined
      if (!parts || !boundedParts) return parts === boundedParts
      if (parts.length !== boundedParts.length) return false
      return boundedParts.every((part: unknown, partIndex) => {
        const originalPart: unknown = parts[partIndex]
        if (!isRuntimeRecord(originalPart) || !isRuntimeRecord(part)) return isRuntimeRecord(originalPart) === isRuntimeRecord(part)
        return stringField(originalPart, "text") === stringField(part, "text")
          && stringField(originalPart, "url") === stringField(part, "url")
      })
    })
  }
  catch {
    return false
  }
}

function boundedObservation(
  observation: TraceEventLogEntry,
  builtIns?: ReadonlyMap<object, BoundedObservationBuiltIn>,
  limits = defaultObservationLimits,
): TraceEventLogEntry {
  const agentConfiguration = observation.name === "vitehub.agent.configured"
  const budget: ObservationBudget = {
    ...(agentConfiguration ? { collectionItems: MAX_AGENT_CONFIGURATION_COLLECTION_ITEMS } : {}),
    items: agentConfiguration ? MAX_AGENT_CONFIGURATION_ITEMS : MAX_OBSERVATION_VALUE_ITEMS,
    ...(agentConfiguration ? { maxDepth: MAX_AGENT_CONFIGURATION_DEPTH } : {}),
    stringLength: limits.maxStringLength,
    truncated: false,
  }
  const identity = observationIdentity(observation)
  const payloadBudget: ObservationBudget = {
    items: MAX_OBSERVATION_VALUE_ITEMS,
    stringLength: limits.maxStringLength,
    truncated: false,
  }
  const payload = boundedObservationPayload(observation.payload, payloadBudget, builtIns)
  const canonicalAttributes: Record<string, unknown> = {}
  if (observation.name === "agent.invocation.start") {
    if (observation.attributes?.["input.replay.version"] === 5) canonicalAttributes["input.replay.version"] = 5
    for (const key of ["input.promptChanged", "input.hasInvoker", "input.hasResolvedInvoker", "input.hasData", "input.hasOptions", "input.hasMessages", "input.hasContext", "input.hasRunMetadata", "input.hasTimeout", "input.hasAbortSignal", "input.hasDryRun"]) {
      const value = observation.attributes?.[key]
      if (typeof value === "boolean") canonicalAttributes[key] = value
    }
  }
  if (observation.attributes?.[AGENT_INVOCATION_INPUT_REDACTED_ATTRIBUTE] === true) canonicalAttributes[AGENT_INVOCATION_INPUT_REDACTED_ATTRIBUTE] = true
  if (observation.name === "agent.invocation.start" && observation.attributes?.["input.prompt"] !== undefined) {
    canonicalAttributes[PROMPT_TRUNCATED_ATTRIBUTE] = observation.attributes[PROMPT_TRUNCATED_ATTRIBUTE] === true
  }
  if (observation.name === "agent.invocation.start" && observation.attributes?.["agent.invoker.profile.id"] !== undefined) {
    canonicalAttributes[INVOKER_PROFILE_TRUNCATED_ATTRIBUTE] = observation.attributes[INVOKER_PROFILE_TRUNCATED_ATTRIBUTE] === true
  }
  if (identity !== undefined) canonicalAttributes[AGENT_INVOCATION_OBSERVATION_ID_ATTRIBUTE] = identity
  if (observation.attributes?.[APPENDED_OBSERVATION_ATTRIBUTE] === true) canonicalAttributes[APPENDED_OBSERVATION_ATTRIBUTE] = true
  if (observation.activity) {
    canonicalAttributes["vitehub.activity.owner"] = observation.activity.owner
    canonicalAttributes["vitehub.activity.phase"] = observation.activity.phase
  }
  if (payload) {
    canonicalAttributes["vitehub.payload.visibility"] = payload.visibility
    if (payload.visibility === "public") canonicalAttributes["vitehub.payload.value"] = payload.value
    if (payload.visibility === "summary") canonicalAttributes["vitehub.payload.summary"] = payload.summary
  }
  const recordedTruncation = observation.attributes?.[AGENT_INVOCATION_OBSERVATION_TRUNCATED_ATTRIBUTE] === true
  const recordedAttributes = observation.attributes?.[AGENT_INVOCATION_TRUNCATED_ATTRIBUTES_ATTRIBUTE]
  const unnamedTruncation = recordedTruncation && !Array.isArray(recordedAttributes)
  const truncatedAttributes = new Set<string>(Array.isArray(recordedAttributes)
    ? recordedAttributes.filter(key => typeof key === "string").map(key => boundedString(key)!)
    : [])
  const ordinaryAttributes = Object.entries(observation.attributes || {})
    .filter(([key]) => !CANONICAL_TRACE_ATTRIBUTE_KEYS.has(key)
      && key !== AGENT_INVOCATION_OBSERVATION_TRUNCATED_ATTRIBUTE
      && key !== AGENT_INVOCATION_TRUNCATED_ATTRIBUTES_ATTRIBUTE)
  const ordinaryAttributeLimit = MAX_OBSERVATION_ATTRIBUTES - Object.keys(canonicalAttributes).length
  for (const [key] of ordinaryAttributes.slice(ordinaryAttributeLimit)) truncatedAttributes.add(boundedString(key)!)
  let attributes = observation.attributes || Object.keys(canonicalAttributes).length
    ? {
        ...Object.fromEntries(ordinaryAttributes
          .slice(0, ordinaryAttributeLimit)
        .flatMap(([key, value]): Array<[string, unknown]> => {
          const maxStringLength = key === "vitehub.agent.configuration" || key === "agent.run.id" || isTraceContentAttributeKey(key) ? limits.maxStringLength : MAX_METADATA_STRING_LENGTH
          if ((key === "input.messages" || key === "input.prompt") && Array.isArray(value)) {
            const history = boundedInputMessages(value, maxStringLength, builtIns)
            if (history.truncated) truncatedAttributes.add(sameVisibleMessageText(value, history.messages) ? `${key}.parts` : key)
            return [
              [key, history.messages],
              ...history.omitted ? [[`${key}.omitted`, history.omitted], [`${key}.total`, value.length]] satisfies Array<[string, number]> : [],
            ]
          }
          const truncatedBefore = budget.truncated
          budget.truncated = key.length > MAX_METADATA_STRING_LENGTH
          const bounded = value === undefined ? undefined : boundedObservationAttributeValue(key, value, budget, maxStringLength, builtIns)
          if (budget.truncated) truncatedAttributes.add(boundedString(key)!)
          budget.truncated ||= truncatedBefore
          return value === undefined ? [] : [[boundedString(key)!, bounded]]
        })),
        ...canonicalAttributes,
      }
    : undefined
  if (payloadBudget.truncated) truncatedAttributes.add("vitehub.payload.value")
  if (recordedTruncation || truncatedAttributes.size) budget.truncated = true
  if (budget.truncated) {
    attributes ||= {}
    const flag = observation.name === "vitehub.agent.configured" ? "vitehub.agent.configurationTruncated" : AGENT_INVOCATION_OBSERVATION_TRUNCATED_ATTRIBUTE
    const markers = () => Number(!(flag in attributes!)) + Number(!unnamedTruncation)
    while (Object.keys(attributes).length + markers() > MAX_OBSERVATION_ATTRIBUTES) {
      const lastOrdinaryAttribute = Object.keys(attributes)
        .filter(key => !CANONICAL_TRACE_ATTRIBUTE_KEYS.has(key) && key !== flag)
        .at(-1)
      if (!lastOrdinaryAttribute) break
      truncatedAttributes.add(lastOrdinaryAttribute)
      delete attributes[lastOrdinaryAttribute]
    }
    attributes[flag] = true
    if (!unnamedTruncation) attributes[AGENT_INVOCATION_TRUNCATED_ATTRIBUTES_ATTRIBUTE] = [...truncatedAttributes].slice(0, MAX_OBSERVATION_ATTRIBUTES)
  }
  if (observation.name === "agent.invocation.start" && observation.attributes?.["input.prompt"] !== undefined && attributes) {
    attributes[PROMPT_TRUNCATED_ATTRIBUTE] = attributes[PROMPT_TRUNCATED_ATTRIBUTE] === true
      || attributes["input.prompt"] !== observation.attributes["input.prompt"]
  }
  if (observation.name === "agent.invocation.start" && observation.attributes?.["agent.invoker.profile.id"] !== undefined && attributes) {
    attributes[INVOKER_PROFILE_TRUNCATED_ATTRIBUTE] = attributes[INVOKER_PROFILE_TRUNCATED_ATTRIBUTE] === true
      || attributes["agent.invoker.profile.id"] !== observation.attributes["agent.invoker.profile.id"]
  }
  return {
    ...observation,
    name: boundedString(observation.name)!,
    timestamp: normalizedTimestamp(observation.timestamp),
    ...(attributes ? { attributes } : {}),
    ...(payload ? { payload } : {}),
    ...(observation.trace
      ? { trace: {
          ...observation.trace,
          id: boundedString(observation.trace.id)!,
          ...(observation.trace.parentId ? { parentId: boundedString(observation.trace.parentId) } : {}),
        } }
      : {}),
  }
}

async function boundedJournalObservation(observation: TraceEventLogEntry, limits = defaultObservationLimits): Promise<TraceEventLogEntry> {
  const builtIns = new Map<object, BoundedObservationBuiltIn>()
  await collectBoundedObservationBuiltIns(observation.attributes, builtIns, { items: MAX_OBSERVATION_VALUE_ITEMS })
  await collectBoundedObservationBuiltIns(observation.payload, builtIns, { items: MAX_OBSERVATION_VALUE_ITEMS })
  return boundedObservation(observation, builtIns, limits)
}

function assertAfterSequence(afterSequence: unknown): void {
  if (afterSequence === undefined || (typeof afterSequence === "number" && Number.isSafeInteger(afterSequence) && afterSequence >= 0)) return
  throw agentDiagnostics.AGENT_R1039({ value: afterSequence })
}

function observationFilter(options?: AgentInvocationGetOptions): ((observation: TraceEventLogEntry) => boolean) | undefined {
  const names = options?.observationNames && new Set(options.observationNames)
  const afterSequence = options?.afterSequence
  if (!names && afterSequence === undefined) return
  return observation => (!names || names.has(observation.name)) && (afterSequence === undefined || observation.sequence > afterSequence)
}

/** The Invocation ID and Console URL of a run. */
export async function runInvocationReference(agentName: string | undefined, run: AgentRunMetadata | undefined): Promise<AgentInvocationReference | undefined> {
  if (!run?.runId) return
  try {
    const id = await agentInvocationId(run.runId, agentName)
    const origin = agentName ? resolvePublicUrl({ agentName }) : undefined
    return { id, ...(origin && agentName ? { consoleUrl: consoleInvocationUrl(origin, agentName, id) } : {}) }
  }
  catch {
    return undefined
  }
}

/** Why a journaled Invocation cannot be started again with the same input. */
export type AgentInvocationRerunUnavailableReason =
  /** The Invocation has not reached a terminal state. */
  | "invocation-not-terminal"
  /** The journal has no start observation with a text prompt. */
  | "input-not-captured"
  /** The record predates the replay schema or lacks its required metadata. */
  | "replay-metadata-unavailable"
  /** The Invocation supplied an invoker identity, which the journal does not replay. */
  | "input-has-invoker"
  /** The Invocation received structured input, which the journal does not replay. */
  | "input-has-data"
  /** The Invocation received call options, which the journal does not replay. */
  | "input-has-options"
  /** The journal redactor changed the captured input or replay metadata. */
  | "input-redacted"
  /** The journal bounded the captured prompt or selected Invoker Profile. */
  | "input-truncated"
  /** The Invocation received messages or attachments, which the journal does not keep for replay. */
  | "input-has-messages"
  /** Trusted input context cannot be reconstructed from the captured prompt and profile. */
  | "input-has-context"
  /** Semantic run metadata is not retained by the rerun input. */
  | "input-has-run-metadata"
  /** The original Invocation set a timeout. */
  | "input-has-timeout"
  /** The caller supplied cancellation or a deadline through a direct abort signal. */
  | "input-has-abort-signal"
  /** The original Invocation suppressed writes through dry-run mode. */
  | "input-has-dry-run"
  /** Input preparation changed the prompt before execution. */
  | "input-prompt-changed"

export type AgentInvocationRerunInput =
  | {
    available: true
    /** Invoker Profile selected at start, independent of the resolved invoker identity. */
    invokerProfileId?: string
    prompt: string
  }
  | { available: false, reason: AgentInvocationRerunUnavailableReason }

function assertStore(store: AgentInvocationStore | undefined): asserts store is AgentInvocationStore {
  if (!store
    || typeof store.claim !== "function"
    || typeof store.create !== "function"
    || typeof store.get !== "function"
    || typeof store.getSummary !== "function"
    || typeof store.getClaimToken !== "function"
    || typeof store.list !== "function"
    || typeof store.release !== "function"
    || typeof store.update !== "function") {
    throw agentDiagnostics.AGENT_R0623({ message: "[vitehub] Agent Invocations require a store with claim(), create(), get(), getSummary(), getClaimToken(), list(), release(), and update()." })
  }
}

function errorDetails(error: unknown): AgentInvocationRecord["error"] | undefined {
  if (error === undefined) return
  return normalizeRuntimeDiagnosticError(error, { maxDepth: 4, maxErrors: 8, maxStringLength: MAX_METADATA_STRING_LENGTH })
}

export function terminalStatus(status: AgentInvocationRecordStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled"
}

/** The final text of an Invocation. It is undefined when the journal does not keep `result.text`. */
export function agentInvocationResultText(record: { observations: readonly { name: string, attributes?: Record<string, unknown> }[] }): string | undefined {
  const finish = record.observations.findLast(observation => observation.name === "agent.invocation.finish")
  return typeof finish?.attributes?.["result.text"] === "string" ? finish.attributes["result.text"] : undefined
}



function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  // SAFETY: Node timers expose optional unref; browser timers are numbers and therefore have no method.
  const unref = (timer as { unref?: () => void }).unref
  if (unref) unref.call(timer)
}

export interface AgentInvocationObservationBudgetState {
  bytes?: number
  serialized?: Map<TraceEventLogEntry, string>
}

export function byteBoundedObservations(values: readonly TraceEventLogEntry[], limits: Required<AgentInvocationObservationOptions>): { observations: readonly TraceEventLogEntry[], truncated: boolean } {
  const maxBytes = limits.maxBytes
  let observations = values
  let serialized: string
  try {
    serialized = JSON.stringify(observations)
  }
  catch {
    observations = values.map((observation) => {
      try { JSON.stringify(observation); return observation }
      catch { return boundedObservation(observation, undefined, limits) }
    })
    serialized = JSON.stringify(observations)
  }
  if (utf8ByteLength(serialized) <= maxBytes) return { observations, truncated: false }
  const sizes = new Map(observations.map(observation => [observation, utf8ByteLength(JSON.stringify(observation))]))

  const priority = [...retainedPriorityOutcomes(observations, observations.length)]
    .sort((left, right) => outcomeObservationPriority(left)! - outcomeObservationPriority(right)! || right.sequence - left.sequence)
  const outcomes = new Set(priority)
  const candidates = [...priority, ...observations.filter(observation => !outcomes.has(observation))]
  const retained: TraceEventLogEntry[] = []
  let bytes = 2
  for (const observation of candidates) {
    let candidate = observation
    let size = sizes.get(observation)!
    if (bytes + size + (retained.length ? 1 : 0) > maxBytes && isAppendedObservation(observation)) {
      throw agentDiagnostics.AGENT_R0908({ message: "[vitehub] Agent Invocation observation byte capacity reached; appended evidence was not changed." })
    }
    if (bytes + size + (retained.length ? 1 : 0) > maxBytes && observation.name === "vitehub.agent.configured") {
      const dropped = Object.keys(observation.attributes || {}).filter(key => isTraceContentAttributeKey(key) || key === "vitehub.agent.configuration")
      candidate = {
        ...observation,
        attributes: {
          ...Object.fromEntries(Object.entries(observation.attributes || {}).filter(([key]) => !dropped.includes(key))),
          "vitehub.agent.configurationTruncated": true,
          ...namedTruncationAttributes(observation.attributes, dropped),
        },
      }
      size = utf8ByteLength(JSON.stringify(candidate))
      if (size + 2 > maxBytes) {
        throw agentDiagnostics.AGENT_R0908({ message: "[vitehub] Agent Invocation observation byte capacity reached; increase observations.maxBytes to retain configuration truncation evidence." })
      }
      while (bytes + size + (retained.length ? 1 : 0) > maxBytes && retained.length > 0) {
        const removed = retained.pop()!
        bytes -= utf8ByteLength(JSON.stringify(removed)) + (retained.length ? 1 : 0)
      }
    }
    else if (bytes + size + (retained.length ? 1 : 0) > maxBytes && outcomes.has(observation)) {
      const dropped = Object.keys(observation.attributes || {}).filter(key => isTraceContentAttributeKey(key) || key === "vitehub.payload.value")
      candidate = {
        ...observation,
        attributes: {
          ...Object.fromEntries(Object.entries(observation.attributes || {}).filter(([key]) => !dropped.includes(key))),
          [observation.name === "vitehub.agent.configured" ? "vitehub.agent.configurationTruncated" : AGENT_INVOCATION_OBSERVATION_TRUNCATED_ATTRIBUTE]: true,
          ...namedTruncationAttributes(observation.attributes, dropped),
          ...(observation.payload?.visibility === "public" ? { "vitehub.payload.visibility": "redacted" } : {}),
        },
        ...(observation.payload?.visibility === "public" ? { payload: { visibility: "redacted" as const } } : {}),
      }
      size = utf8ByteLength(JSON.stringify(candidate))
      const usageRecord = candidate.attributes?.["usage.record"]
      if (bytes + size + (retained.length ? 1 : 0) > maxBytes && isRuntimeRecord(usageRecord)) {
        const { calls: _calls, raw: _raw, ...summary } = usageRecord
        candidate = { ...candidate, attributes: {
          ...candidate.attributes,
          ...namedTruncationAttributes(candidate.attributes, ["usage.record"]),
          "usage.record": summary,
        } }
        size = utf8ByteLength(JSON.stringify(candidate))
        if (bytes + size + (retained.length ? 1 : 0) > maxBytes) {
          const usage = summary.usage
          const cost = summary.cost
          const scalarUsage = isRuntimeRecord(usage)
            ? Object.fromEntries(["inputTokens", "outputTokens", "totalTokens"].flatMap(key =>
                typeof usage[key] === "number" ? [[key, usage[key]]] : []))
            : undefined
          const scalarCost = isRuntimeRecord(cost)
            ? Object.fromEntries(["usd", "estimated"].flatMap(key =>
                typeof cost[key] === "string" || typeof cost[key] === "boolean" ? [[key, cost[key]]] : []))
            : undefined
          candidate = { ...candidate, attributes: { ...candidate.attributes, "usage.record": {
            ...(scalarUsage ? { usage: scalarUsage } : {}),
            ...(scalarCost ? { cost: scalarCost } : {}),
          } } }
          size = utf8ByteLength(JSON.stringify(candidate))
        }
        if (bytes + size + (retained.length ? 1 : 0) > maxBytes) {
          const { "usage.record": _usage, ...attributes } = candidate.attributes!
          candidate = { ...candidate, attributes }
          size = utf8ByteLength(JSON.stringify(candidate))
        }
      }
    }
    if (bytes + size + (retained.length ? 1 : 0) > maxBytes) continue
    bytes += size + (retained.length ? 1 : 0)
    retained.push(candidate)
  }
  return { observations: retained.sort((left, right) => left.sequence - right.sequence), truncated: true }
}

export function applyAgentInvocationStoreUpdate(
  record: AgentInvocationRecord,
  input: AgentInvocationStoreUpdateInput,
): AgentInvocationRecord {
  return applyAgentInvocationStoreUpdateWithBudget(record, input)
}

export function applyAgentInvocationStoreUpdateWithBudget(
  record: AgentInvocationRecord, input: AgentInvocationStoreUpdateInput, budgetState?: AgentInvocationObservationBudgetState,
): AgentInvocationRecord {
  return applyStoreUpdate(record, input, budgetState)
}

function applyStoreUpdate(
  record: AgentInvocationRecord,
  input: AgentInvocationStoreUpdateInput,
  budgetState?: AgentInvocationObservationBudgetState,
  appendIdentities?: Set<string | undefined>,
  batchIndex?: ObservationBatchIndex,
): AgentInvocationRecord {
  if (input.observations?.length) {
    if (input.observation || input.appendObservation || input.appendObservations) {
      throw agentDiagnostics.AGENT_R0898({ message: "[vitehub] Append and update observations cannot be combined." })
    }
    const { observations: batch, ...rest } = input
    const budget = batch.length > 1 && budgetState?.bytes === undefined && !record.observationsTruncated
      ? { bytes: serializedObservationsByteLength(record.observations) }
      : budgetState
    let lookup = batch.length >= 32 && budget?.bytes !== undefined ? createObservationBatchIndex(record) : undefined
    let updated = record
    for (let index = 0; index < batch.length; index++) {
      const observation = batch[index]!
      const isLast = index === batch.length - 1
      updated = applyStoreUpdate(
        updated,
        isLast ? { ...rest, observation } : { observation, timestamp: observation.timestamp },
        budget,
        undefined,
        lookup,
      )
      if (budget?.bytes === undefined) lookup = undefined
    }
    return updated
  }
  if (input.appendObservations) return appendObservationBatch(record, input, budgetState, applyStoreUpdate)
  const { appendObservation: appended, otlpAgentName } = input
  const otlpHarness = record.origin === "otlp" && input.appendObservation ? input.otlpHarness : undefined
  const isAppend = input.appendObservation !== undefined
  const limits = observationLimits(record.observationLimits)
  if (!isAppend && input.observation?.attributes?.[APPENDED_OBSERVATION_ATTRIBUTE] === true) {
    const attributes = { ...input.observation.attributes }
    delete attributes[APPENDED_OBSERVATION_ATTRIBUTE]
    input = { ...input, observation: { ...input.observation, attributes } }
  }
  if (input.appendObservation) {
    if (input.observation) throw agentDiagnostics.AGENT_R0898({ message: "[vitehub] Append and update observations cannot be combined." })
    const identity = observationIdentity({ ...input.appendObservation, sequence: 0 })
    if (!identity) throw agentDiagnostics.AGENT_R0899({ message: "[vitehub] Appended observations require a stable identity." })
    if (appendIdentities?.has(identity) ?? record.observations.some(observation => observationIdentity(observation) === identity)) {
      if (!otlpHarness) return record
      const updated = { ...record }
      reconcileOtlpMetadata(updated, input.appendObservation, otlpHarness, otlpAgentName)
      if (updated.agentName === record.agentName && updated.threadId === record.threadId && updated.status === record.status
        && updated.annotations?.["otlp.harness"] === record.annotations?.["otlp.harness"]
        && updated.createdAt === record.createdAt && updated.startedAt === record.startedAt
        && updated.updatedAt === record.updatedAt && updated.completedAt === record.completedAt
        && updated.failedAt === record.failedAt) return record
      return updated
    }
    if (record.observations.length >= limits.maxCount) {
      throw agentDiagnostics.AGENT_R0900({ message: "[vitehub] Agent Invocation observation capacity reached; evidence was not appended." })
    }
    input = {
      observation: {
        ...input.appendObservation,
        attributes: { ...input.appendObservation.attributes, [APPENDED_OBSERVATION_ATTRIBUTE]: true },
        sequence: record.observations.reduce((maximum, observation) => Math.max(maximum, observation.sequence), record.titleSequence ?? 0) + 1,
      },
      timestamp: input.timestamp,
    }
  }
  if (input.cancelRequestedAt && record.status === "failed" && record.retryPending) {
    const { error: _error, failedAt: _failedAt, retryPending: _retryPending, cancelNotEnforcedBy: _cancelNotEnforcedBy, ...cancelled } = record
    return {
      ...cancelled,
      status: "cancelled",
      cancelRequestedAt: record.cancelRequestedAt ?? input.cancelRequestedAt,
      cancelledAt: input.timestamp,
      updatedAt: input.timestamp > record.updatedAt ? input.timestamp : record.updatedAt,
    }
  }
  if (input.reopen) {
    if (record.status !== "failed" || (input.reopen === "retry-pending" && !record.retryPending)) return record
    const { error: _error, failedAt: _failedAt, retryPending: _retryPending, ...reopened } = record
    return { ...reopened, ...(input.annotations ? { annotations: input.annotations } : {}), status: "pending", updatedAt: input.timestamp > record.updatedAt ? input.timestamp : record.updatedAt }
  }
  if (terminalStatus(record.status) && input.observation && !recoverableOutcomeObservation(input.observation)) return record
  if (terminalStatus(record.status) && !input.observation && !input.observationsTruncated) return record
  const incomingObservation = input.observation
  const identity = batchIndex && incomingObservation && observationIdentity(incomingObservation)
  const duplicateObservation = !isAppend && incomingObservation !== undefined
    && (batchIndex
      ? identity === undefined ? batchIndex.references.has(incomingObservation) : batchIndex.identities.has(identity)
      : record.observations.some(observation => sameObservation(observation, incomingObservation)))
  const status = input.status && (!terminalStatus(record.status) || input.status === record.status)
    ? input.status
    : record.status
  const configuredAnnotations = input.observation
    ? configurationAnnotations(input.observation)
    : undefined
  const incomingTitle = observationTitle(input.observation)
  const latestTitleSequence = incomingTitle
    ? (record.titleSequence ?? record.observations.reduce((latest, observation) =>
        observationTitle(observation) ? Math.max(latest, observation.sequence) : latest, -1))
    : -1
  const titleUpdated = Boolean(incomingTitle && input.observation && !duplicateObservation && input.observation.sequence > latestTitleSequence)
  const title = titleUpdated
    ? incomingTitle
    : record.title
  const capabilityIds = batchIndex?.capabilityIds ?? invocationCapabilityIds(record)
  for (const value of [...(input.capabilityIds || []), observationCapabilityId(input.observation)]) {
    const incomingCapabilityId = normalizedCapabilityId(value)
    if (incomingCapabilityId && capabilityIds.length < MAX_CAPABILITY_IDS && !capabilityIds.includes(incomingCapabilityId)) {
      capabilityIds.push(incomingCapabilityId)
    }
  }
  const incoming = input.observation && !duplicateObservation
    ? cloneObservation(boundedObservation(input.observation, undefined, limits))
    : undefined
  if (incoming && (batchIndex && !Number.isNaN(incoming.sequence)
    ? batchIndex.sequences.has(incoming.sequence)
    : record.observations.some(candidate => candidate.sequence === incoming.sequence))) {
    incoming.sequence = record.observations.reduce((maximum, candidate) => Math.max(maximum, candidate.sequence), record.titleSequence ?? 0) + 1
  }
  const previousCount = record.observations.length
  const observations = incoming
    ? previousCount < limits.maxCount
      ? insertObservation(record.observations, incoming, batchIndex)
      : (() => {
          const outcomes = retainedPriorityOutcomes([...record.observations, incoming], limits.maxCount)
          if (outcomes.length === 0) outcomes.push(record.observations.at(-1)!)
          const retainedOutcomeIdentities = new Set(outcomes.map(observationIdentity).filter(identity => identity !== undefined))
          const retained = record.observations.filter((observation) => {
            const identity = observationIdentity(observation)
            return identity === undefined ? !outcomes.includes(observation) : !retainedOutcomeIdentities.has(identity)
          })
          return [
            ...retained.slice(0, limits.maxCount - outcomes.length),
            ...outcomes.map(observation => isAppendedObservation(observation)
              ? cloneObservation(observation)
              : cloneObservation(boundedObservation(truncatedObservation(observation), undefined, limits))),
          ].sort((left, right) => left.sequence - right.sequence)
        })()
    : record.observations
  let retained: { observations: readonly TraceEventLogEntry[], truncated: boolean } | undefined
  if (budgetState?.bytes !== undefined) {
    let nextBytes: number | undefined
    if (!incoming) nextBytes = budgetState.bytes
    else if (previousCount < limits.maxCount) {
      try {
        const incomingSerialized = JSON.stringify(incoming)
        nextBytes = budgetState.bytes + (previousCount > 0 ? 1 : 0) + utf8ByteLength(incomingSerialized)
        if (nextBytes <= limits.maxBytes) budgetState.serialized?.set(incoming, incomingSerialized)
      }
      catch {
        nextBytes = undefined
      }
    }
    if (nextBytes !== undefined && nextBytes <= limits.maxBytes) {
      budgetState.bytes = nextBytes
      retained = { observations, truncated: false }
    }
    else budgetState.bytes = undefined
  }
  retained ??= byteBoundedObservations(observations, limits)
  if (isAppend && retained.truncated) {
    throw agentDiagnostics.AGENT_R0909({ message: "[vitehub] Agent Invocation observation byte capacity reached; evidence was not appended." })
  }
  const updated: AgentInvocationRecord = {
    ...record,
    ...(input.workflow ? { workflow: { ...input.workflow } } : {}),
    ...(configuredAnnotations
      ? { annotations: mergeConfigurationAnnotations(record.annotations, configuredAnnotations) }
      : {}),
    ...(capabilityIds.length ? { capabilityIds } : {}),
    ...(input.cancelRequestedAt && !record.cancelRequestedAt ? { cancelRequestedAt: input.cancelRequestedAt } : {}),
    ...(input.error ? { error: input.error } : {}),
    ...(title ? { title } : {}),
    ...(titleUpdated ? { titleSequence: input.observation!.sequence } : {}),
    observations: retained.observations,
    ...(retained.truncated || input.observationsTruncated || (input.observation && !duplicateObservation && previousCount >= limits.maxCount)
      ? { observationsTruncated: true }
      : {}),
    ...(status === "running" && !isAppend && !record.startedAt ? { startedAt: input.timestamp } : {}),
    ...(status === "completed" && !isAppend && !record.completedAt ? { completedAt: input.timestamp } : {}),
    ...(status === "failed" && !isAppend && !record.failedAt ? { failedAt: input.timestamp } : {}),
    ...(status === "cancelled" && !isAppend && !record.cancelledAt ? { cancelledAt: input.timestamp } : {}),
    status,
    updatedAt: input.timestamp > record.updatedAt ? input.timestamp : record.updatedAt,
  }
  if (batchIndex && incoming && observationCapabilityId(incoming) !== observationCapabilityId(input.observation)) {
    batchIndex.capabilityIds = invocationCapabilityIds(updated)
  }
  if (appended && record.origin === "otlp" && (otlpHarness || appended.attributes?.["otlp.span.id"])) {
    reconcileOtlpMetadata(updated, appended, otlpHarness, otlpAgentName)
  }
  if (record.error && input.status && !input.error && typeof record.annotations?.[gmailRetriesAnnotation] === "number") delete updated.error
  if (input.retryPending && status === "failed") updated.retryPending = true
  else if (input.status || Object.hasOwn(input, "retryPending")) delete updated.retryPending
  for (const field of ["authUserId", "channelId", "origin", "threadId"] as const) {
    if (!Object.hasOwn(input, field)) continue
    const value = input[field]
    if (value) updated[field] = field === "authUserId" ? value : boundedString(value)
    else delete updated[field]
  }
  if (Object.hasOwn(input, "annotations")) {
    const annotations = normalizeAnnotations(input.annotations)
    if (annotations) updated.annotations = annotations
    else delete updated.annotations
  }
  if (Object.hasOwn(input, "cancelNotEnforcedBy")) {
    const driver = input.cancelNotEnforcedBy ? boundedString(input.cancelNotEnforcedBy) : undefined
    if (driver) updated.cancelNotEnforcedBy = driver
    else delete updated.cancelNotEnforcedBy
  }
  if (input.cancelWarningPending) {
    if (input.cancelWarningOwnerId) updated.cancelWarningOwnerId = boundedString(input.cancelWarningOwnerId)
    else delete updated.cancelWarningOwnerId
  }
  if (Object.hasOwn(input, "cancelWarningPending")) {
    if (input.cancelWarningPending) updated.cancelWarningPending = true
    else {
      delete updated.cancelWarningPending
      delete updated.cancelWarningOwnerId
    }
  }
  return updated
}

/**
 * Marks a store whose records only one server instance can read, such as process memory or a local file. A turn that
 * another instance must continue or inspect cannot use such a store. A store without the mark counts as shared.
 */
export function markInstanceLocalAgentInvocationStore<T extends AgentInvocationStore>(store: T, local: () => boolean | Promise<boolean> = () => true): T {
  return Object.defineProperty(store, instanceLocalSymbol, { get: local })
}

/** True when the store of the journal has the mark of {@link markInstanceLocalAgentInvocationStore}. */
export async function agentInvocationsAreInstanceLocal(invocations: AgentInvocations | AgentInvocationStore): Promise<boolean> {
  return await Reflect.get(invocations, instanceLocalSymbol) === true
}



export function createMemoryAgentInvocationStore(): AgentInvocationStore & Required<Omit<AgentInvocationStore, "open">> {
  const claims = new Map<string, { claimId: string, expiresAt: number, token: string }>()
  const supersededClaims = new Map<string, Set<string>>()
  const records = new Map<string, AgentInvocationRecord>()
  const observationBytes = new WeakMap<readonly TraceEventLogEntry[], number>()
  const steps = new Map<string, Map<string, string>>()
  let order: string[] = []
  let cursor = 0
  const indexBefore = (before: number): number => {
    let low = 0
    let high = order.length
    while (low < high) {
      const middle = (low + high) >>> 1
      if (Number(records.get(order[middle]!)!.cursor) < before) low = middle + 1
      else high = middle
    }
    return low - 1
  }
  const remove = (id: string): void => {
    records.delete(id)
    claims.delete(id)
    supersededClaims.delete(id)
    steps.delete(id)
  }
  const removeMany = (ids: string[]): void => {
    if (!ids.length) return
    for (const id of ids) remove(id)
    order = [...records.keys()]
  }
  const claimRecord: AgentInvocationStore["claim"] = (id, claimId, leaseMs, options) => {
    const claim = claims.get(id)
    const now = Date.now()
    const record = records.get(id)
    if (options?.expectedTraceId && record?.traceId !== options.expectedTraceId) return false
    if (options?.expectedCursor !== undefined && record?.cursor !== options.expectedCursor) return false
    if (supersededClaims.get(id)?.has(claimId)) return false
    const expected = options?.expectedClaimIds
    const expectedMismatch = expected !== undefined && claim !== undefined && !expected.includes(claim.claimId)
    if (expectedMismatch) return false
    const replace = options?.replaceExisting
      || (expected === undefined && options?.replaceClaimToken !== undefined && claim?.token === options.replaceClaimToken)
    const claimConflict = claim !== undefined && claim.claimId !== claimId
    const activeConflict = expected === undefined && claimConflict && claim.expiresAt > now
    if (!records.has(id) || (!replace && activeConflict)) return false
    if (claim && claim.claimId !== claimId) {
      let superseded = supersededClaims.get(id)
      if (!superseded) supersededClaims.set(id, superseded = new Set())
      superseded.add(claim.claimId)
    }
    claims.set(id, { claimId, expiresAt: now + leaseMs, token: globalThis.crypto.randomUUID() })
    return true
  }
  return markAtomicTerminalReleaseStore(markBatchObservationUpdatesStore(registerCreateAndClaimOwner(markInstanceLocalAgentInvocationStore({
    claim: claimRecord,
    create(input) {
      const existing = records.get(input.id)
      if (existing) return { created: false, record: cloneRecord(existing) }
      const record = { ...input, cursor: String(++cursor) }
      records.set(record.id, cloneRecord(record))
      order.push(record.id)
      return { created: true, record: cloneRecord(record) }
    },
    createAndClaim(input, claimId, leaseMs, options) {
      const existing = records.get(input.id)
      if (existing) {
        const claimed = claimRecord(input.id, claimId, leaseMs, options) === true
        return { claimed, created: false, record: cloneRecord(existing) }
      }
      const record = { ...input, cursor: String(++cursor) }
      records.set(record.id, cloneRecord(record))
      order.push(record.id)
      const claimed = claimRecord(record.id, claimId, leaseMs, options) === true
      return { claimed, created: true, record: cloneRecord(record) }
    },
    get(id, options) {
      const record = records.get(id)
      if (!record) return undefined
      const filter = observationFilter(options)
      if (!filter) return cloneRecord(record)
      return cloneRecord({ ...record, observations: record.observations.filter(filter) })
    },
    getMany(ids, options) {
      const filter = observationFilter(options)
      return ids.flatMap((id) => {
        const record = records.get(id)
        if (!record) return []
        return [filter ? cloneRecord({ ...record, observations: record.observations.filter(filter) }) : cloneRecord(record)]
      })
    },
    getSummary(id) {
      const record = records.get(id)
      if (!record) return
      return cloneSummary(record)
    },
    getSummaries(ids) {
      return ids.flatMap((id) => {
        const record = records.get(id)
        return record ? [cloneSummary(record)] : []
      })
    },
    getClaimToken(id) {
      return claims.get(id)?.token
    },
    list(input = {}) {
      const options = normalizeAgentInvocationListOptions(input, { sequenceCursor: true })
      const { limit, cursor, search } = options
      const agentName = options.agentName?.trim()
      const capabilityId = options.capabilityId?.trim()
      const triggeredBy = options.triggeredBy?.trim()
      const statuses = options.status === undefined
        ? undefined
        : new Set(Array.isArray(options.status) ? options.status : [options.status])
      const before = cursor === undefined ? Number.POSITIVE_INFINITY : Number(cursor)
      const candidates: AgentInvocationRecord[] = []
      for (let index = indexBefore(before); index >= 0 && candidates.length <= limit; index--) {
        const record = records.get(order[index]!)!
        if ((!agentName || record.agentName === agentName)
          && (!options.conversation || (record.origin === options.conversation.origin && record.threadId === options.conversation.threadId))
          && (!capabilityId || invocationCapabilityIds(record).includes(capabilityId))
          && (!triggeredBy || (typeof record.annotations?.triggeredBy === "string" && record.annotations.triggeredBy.trim() === triggeredBy))
          && (!statuses || statuses.has(record.status))
          && matchesInvocationSearch(record, search)) candidates.push(record)
      }
      const page = candidates.slice(0, limit)
      return {
        ...(candidates.length > limit && page.length ? { cursor: page.at(-1)!.cursor } : {}),
        invocations: page.map(cloneSummary),
      }
    },
    listAgentNames() {
      return [...new Set([...records.values()].flatMap(record => record.agentName?.trim() || []))]
        .sort()
    },
    listTriggeredBy(agentName) {
      const labels = new Set<string>()
      collectTriggerLabels(labels, records.values(), agentName?.trim())
      return [...labels].sort()
    },
    listCapabilityIds(agentName) {
      const selectedAgent = agentName?.trim()
      return [...new Set([...records.values()]
        .filter(record => !selectedAgent || record.agentName === selectedAgent)
        .flatMap(record => invocationCapabilityIds(record)))]
        .sort()
    },
    release(id, claimId) {
      if (claims.get(id)?.claimId === claimId) claims.delete(id)
    },
    delete(id) {
      const record = records.get(id)
      if (!record) return "not-found"
      if (!terminalStatus(record.status)) return "not-terminal"
      order.splice(indexBefore(Number(record.cursor)) + 1, 1)
      remove(id)
      return "deleted"
    },
    deleteUser(userId) {
      const ids = [...records.values()].flatMap(record => record.authUserId === userId ? [record.id] : [])
      removeMany(ids)
      return ids
    },
    prune(options) {
      const ids = options.updatedBefore === undefined
        ? []
        : [...records.values()]
            .filter(record => terminalStatus(record.status) && record.updatedAt < options.updatedBefore!)
            .map(record => record.id)
      if (!options.dryRun) removeMany(ids)
      return { dryRun: options.dryRun === true, ids }
    },
    update(id, input, claimId) {
      const record = records.get(id)
      if (!record || (claimId && claims.get(id)?.claimId !== claimId)) return
      const budget = {
        bytes: observationBytes.get(record.observations)
          ?? (record.observationsTruncated ? undefined : serializedObservationsByteLength(record.observations)),
      }
      const updated = applyAgentInvocationStoreUpdateWithBudget(record, input, budget)
      records.set(id, { ...cloneRecordMetadata(updated), observations: updated.observations })
      if (budget.bytes !== undefined) observationBytes.set(updated.observations, budget.bytes)
      if (terminalStatus(updated.status)) {
        steps.delete(id)
        if (input.releaseClaim && claimId !== undefined && claims.get(id)?.claimId === claimId) claims.delete(id)
      }
      return cloneRecord(updated)
    },
    putStep(id, claimId, step) {
      const record = records.get(id)
      if (!record || terminalStatus(record.status) || claims.get(id)?.claimId !== claimId || steps.get(id)?.has(step.key)) return false
      if (!steps.has(id)) steps.set(id, new Map())
      steps.get(id)!.set(step.key, step.value)
      return true
    },
    getSteps(id) {
      return Array.from(steps.get(id) ?? [], ([key, value]) => ({ key, value }))
    },
  }))))
}

function createInvocationId(): string {
  return `ainv_${globalThis.crypto?.randomUUID?.() || `${Date.now()}_${Math.random().toString(36).slice(2)}`}`
}

function captureMetadataContentValues(event: TraceEvent, keys: ReadonlySet<string>): Map<string, unknown> {
  const values = new Map<string, unknown>()
  for (const key of keys) {
    try {
      const attributes = event.attributes
      if (!attributes) continue
      const descriptor = Object.getOwnPropertyDescriptor(attributes, key)
      if (descriptor && "value" in descriptor) {
        const snapshot = structuredClone(descriptor.value)
        if (snapshot !== undefined) values.set(key, snapshot)
      }
    }
    catch {
      continue
    }
  }
  return values
}

function restoreMetadataContentValues(entry: TraceEventLogEntry, values: ReadonlyMap<string, unknown>): void {
  if (!entry.attributes) return
  const omitted = Array.isArray(entry.attributes["content.omitted"])
    ? entry.attributes["content.omitted"].filter(key => !values.has(String(key)))
    : undefined
  for (const [key, value] of values) entry.attributes[key] = value
  if (omitted?.length) entry.attributes["content.omitted"] = omitted
  else delete entry.attributes["content.omitted"]
}

function journalTraceLog(
  traceLog: TraceEventLog,
  observe: (entry: TraceEventLogEntry) => void,
  nextSequence: () => number,
  content: TraceEventContentPolicy,
  metadataContent: ReadonlySet<string>,
  maxMessageDeltaCharacters: number,
  maxMessageDeltaKeys: number,
): TraceEventLog {
  const journalId = globalThis.crypto?.randomUUID?.() || `${Date.now()}_${Math.random().toString(36).slice(2)}`
  const emit = (entry: TraceEventLogEntry) => {
    const sequence = nextSequence()
    const identity = outcomeObservationPriority(entry) !== undefined
      ? { [AGENT_INVOCATION_OBSERVATION_ID_ATTRIBUTE]: `${journalId}:${sequence}` }
      : undefined
    void observe({
      ...entry,
      ...((entry.attributes || identity) ? { attributes: { ...entry.attributes, ...identity } } : {}),
      sequence,
    })
  }
  const observations = createInvocationObservationStream({ emit, maxMessageDeltaCharacters, maxMessageDeltaKeys })
  // SAFETY: Invocation event normalization establishes the asserted invocation contract.
  const journal = {
    [agentInvocationJournalTraceLogSymbol]: true,
    async append(event: TraceEvent) {
      const auxiliaryTitle = event.attributes?.["vitehub.auxiliary.kind"] === "title"
      let safeEntry: TraceEventLogEntry | undefined
      let safeEntryError: unknown
      let hasSafeEntryError = false
      try {
        safeEntry = normalizeTraceEvent(event, 1, auxiliaryTitle ? "metadata" : content)
      }
      catch (error) {
        safeEntryError = error
        hasSafeEntryError = true
      }
      const metadataContentValues = captureMetadataContentValues(event, metadataContent)
      let entry: TraceEventLogEntry
      try {
        entry = await traceLog.append(event)
      }
      catch {
        if (hasSafeEntryError) throw safeEntryError
        entry = safeEntry!
      }
      try {
        if (hasSafeEntryError) throw safeEntryError
        const bufferedEntry = safeEntry!
        bufferedEntry.timestamp = entry.timestamp
        if (content === "metadata" && !auxiliaryTitle) restoreMetadataContentValues(bufferedEntry, metadataContentValues)
        observations.append(bufferedEntry)
      }
      catch {
        console.warn("[vitehub] Could not buffer an Agent Invocation observation. The trace append is not affected.")
      }
      return entry
    },
    entries() {
      observations.flush()
      return traceLog.entries()
    },
  } as TraceEventLog
  if (content === "content") {
    Object.defineProperty(journal, agentInvocationJournalContentTraceLogSymbol, { value: true })
  }
  return journal
}

export function defineAgentInvocations(options: AgentInvocationsOptions): AgentInvocations {
  assertStore(options?.store)
  if (options.configuration !== undefined && options.configuration !== "content" && options.configuration !== "metadata") {
    throw agentDiagnostics.AGENT_R0624({ message: '[vitehub] Agent Invocations configuration must be "content" or "metadata".' })
  }
  if (options.content !== undefined && options.content !== "content" && options.content !== "metadata") {
    throw agentDiagnostics.AGENT_R0624({ message: '[vitehub] Agent Invocations content must be "content" or "metadata".' })
  }
  if (options.metadataContent?.some(key => CANONICAL_TRACE_ATTRIBUTE_KEYS.has(key))) {
    throw agentDiagnostics.AGENT_R0625({ message: "[vitehub] Agent Invocations metadataContent cannot include reserved trace attributes." })
  }
  if (options.metadataContent?.some(key => !isTraceContentAttributeKey(key))) {
    throw agentDiagnostics.AGENT_R0626({ message: "[vitehub] Agent Invocations metadataContent entries must name content attributes." })
  }
  if (options.redact !== undefined && typeof options.redact !== "function") {
    throw agentDiagnostics.AGENT_R0624({ message: "[vitehub] Agent Invocations redact must be a function." })
  }
  if (options.redactError !== undefined && typeof options.redactError !== "function") {
    throw agentDiagnostics.AGENT_R0624({ message: "[vitehub] Agent Invocations redactError must be a function." })
  }
  if (options.enforcement !== undefined && options.enforcement !== "best-effort" && options.enforcement !== "strict") {
    throw agentDiagnostics.AGENT_R0624({ message: '[vitehub] Agent Invocations enforcement must be "best-effort" or "strict".' })
  }
  if (options.stepLog && !(options.store.putStep && options.store.getSteps)) throw invocationDiagnostics.AGENT_INVOCATION_STEP_LOG_UNSUPPORTED()
  const storeTimeoutMs = options.storeTimeoutMs ?? STORE_OPERATION_TIMEOUT_MS
  if (!Number.isSafeInteger(storeTimeoutMs) || storeTimeoutMs < 1 || storeTimeoutMs > 60_000) {
    throw agentDiagnostics.AGENT_R0624({ message: "[vitehub] Agent Invocations storeTimeoutMs must be an integer between 1 and 60000." })
  }
  let opening: Promise<void> | undefined
  let storeReady = false
  const storeOpen = options.store.open
  const startStoreOpen = storeOpen && (() => opening ??= Promise.resolve().then(() => storeOpen.call(options.store))
    .then(() => {
      storeReady = true
    })
    .catch((error: unknown) => {
      opening = undefined
      throw error
    }))
  const openStore = startStoreOpen && (async () => {
    const result = await boundedStoreOperation(startStoreOpen, STORE_OPEN_TIMEOUT_MS, true)
    if (result === storeOperationTimedOut) throw agentDiagnostics.AGENT_INVOCATION_STORE_TIMEOUT({ step: "store open", ms: STORE_OPEN_TIMEOUT_MS })
  })
  const storeOperation = async <T>(operation: () => MaybePromise<T>, timeoutMs: number, propagateErrors = false): Promise<T | undefined | typeof storeOperationTimedOut> => {
    if (openStore) {
      try {
        await openStore()
      }
      catch (error) {
        if (propagateErrors) throw error
        return undefined
      }
    }
    return boundedStoreOperation(operation, timeoutMs, propagateErrors)
  }
  const publicStore = async <T>(operation: () => MaybePromise<T>): Promise<T> => {
    const result = await storeOperation(operation, storeTimeoutMs, true)
    if (result === storeOperationTimedOut) {
      throw agentDiagnostics.AGENT_INVOCATION_STORE_TIMEOUT({ step: "store operation", ms: storeTimeoutMs })
    }
    return result as T
  }
  const redact = (observation: TraceEventLogEntry): TraceEventLogEntry | undefined => {
    if (!options.redact) return observation
    try {
      const redacted = options.redact(cloneObservation(observation))
      const identity = observationIdentity(observation)
      if (!redacted) return
      const inputRedacted = observation.name === "agent.invocation.start"
        && ["input.prompt", "input.replay.version", "input.promptChanged", "input.hasInvoker", "input.hasResolvedInvoker", "agent.invoker.profile.id", "input.hasData", "input.hasOptions", "input.hasMessages", "input.hasPrompt", "input.hasContext", "input.hasRunMetadata", "input.hasTimeout", "input.hasAbortSignal", "input.hasDryRun"]
          .some(key => observation.attributes?.[key] !== redacted.attributes?.[key])
      return {
        ...redacted,
        attributes: {
          ...redacted.attributes,
          ...(identity !== undefined ? { [AGENT_INVOCATION_OBSERVATION_ID_ATTRIBUTE]: identity } : {}),
          ...(inputRedacted || observation.attributes?.[AGENT_INVOCATION_INPUT_REDACTED_ATTRIBUTE] === true ? { [AGENT_INVOCATION_INPUT_REDACTED_ATTRIBUTE]: true } : {}),
        },
      }
    }
    catch { return undefined }
  }
  const redactedError = (error: unknown): AgentInvocationRecord["error"] => {
    const details = errorDetails(error)
    if (!details || !options.redactError) return details
    try { return options.redactError(structuredClone(details)) }
    catch { return undefined }
  }
  const configuredObservationLimits = observationLimits(options.observations)
  const content = options.content || "metadata"
  const metadataContent = new Set(options.metadataContent || [])
  if (options.configuration === "content") metadataContent.add("vitehub.agent.configuration")
  const store = options.store
  const invocations: BoundAgentInvocations = {
    [agentInvocationsBrand]: true,
    get [instanceLocalSymbol]() { return agentInvocationsAreInstanceLocal(store) },
    get supportsDelete() { return typeof store.delete === "function" },
    async [recoverInterruptedAgentInvocationsSymbol](recoveryOptions) {
      if (openStore) await openStore()
      return await failInterruptedAgentInvocations(store, recoveryOptions)
    },
    async [agentInvocationClaimStateSymbol](id) {
      if (!await publicStore(() => store.getSummary(id))) return "missing"
      const claimId = `probe_${globalThis.crypto.randomUUID()}`
      const claimTask = Promise.resolve().then(() => store.claim(id, claimId, CLAIM_LEASE_MS))
      try {
        if (!await publicStore(() => claimTask)) return "held"
      }
      catch (error) {
        void claimTask.then(owned => owned ? publicStore(() => store.release(id, claimId)) : undefined).catch(() => undefined)
        throw error
      }
      await publicStore(() => store.release(id, claimId))
      return "free"
    },
    async [bindAgentInvocationsSymbol]<TRuntimeConfig extends AgentRuntimeConfig>(
      context: AgentRuntimeContext<TRuntimeConfig>,
      bindOptions: AgentInvocationBindOptions = {},
    ): Promise<AgentInvocationJournal<TRuntimeConfig>> {
      const parentTrace = context.trace ? undefined : parentInvocationTrace()
      if (parentTrace) context = { ...context, trace: parentTrace }
      const runId = context.run?.runId || createInvocationId()
      const agentName = bindOptions.agentName || context.agentIdentity?.name
      const recordId = await agentInvocationId(runId, agentName)
      const strict = (bindOptions.enforcement ?? options.enforcement) === "strict"
      let unconfirmedWarned = false
      const warnUnconfirmed = (operation: string) => {
        if (unconfirmedWarned) return
        unconfirmedWarned = true
        console.warn(`[vitehub] Agent Invocation ${JSON.stringify(recordId)} continues without a confirmed ${operation}. Its journal record can be missing or stale until a retry succeeds.`)
      }
      let startedWithoutStore = false
      if (openStore) {
        try {
          await openStore()
        }
        catch (error) {
          if (strict || bindOptions.driverAtMostOnce) {
            if (agentDiagnostics.is(error) && error.code === "AGENT_INVOCATION_STORE_TIMEOUT") throw error
            throw agentDiagnostics.AGENT_INVOCATION_STORE_OPEN_FAILED({ cause: error })
          }
          startedWithoutStore = true
          warnUnconfirmed("store open")
        }
      }
      const boundedStore = <T>(operation: () => MaybePromise<T>, timeoutMs = storeTimeoutMs) =>
        !openStore || storeReady ? boundedStoreOperation(operation, timeoutMs) : Promise.resolve(undefined)
      const retryStoreOpen = () => {
        if (!opening) void startStoreOpen?.().catch(() => undefined)
      }
      const registerRecovery = (task: Promise<unknown>) => {
        if (startedWithoutStore) void task.catch(() => undefined)
        else registerAgentInvocationRecovery(context, task)
      }
      let claimId = createInvocationClaimId()
      let claimConfirmed = false
      let claimConfirmedAt = 0
      let claimUncertain = false
      let claimConflict = false
      let claimHandedOff = false
      let claimAttempt = 0
      let claimRenewals = Promise.resolve()
      const pendingClaimIds = new Set<string>()
      const cancellationOwnerId = createInvocationId()
      let traceId = await boundedIdentity(context.trace?.id || runId)
      let existingTraceId: string | undefined
      let existingCursor: string | undefined
      const annotations = normalizeAnnotations(context.run?.annotations)
      let latestAnnotations: AgentInvocationRecord["annotations"] = annotations
      let confirmPendingOnRunning = false
      let writes = Promise.resolve()
      let finished = false
      let boundToTerminalRecord = false
      let reopenFailed = false
      let reopenTask: Promise<AgentInvocationRecord | undefined> | undefined
      let finishing = false
      let terminalWriteCommitted = false
      let ownsRecord = false
      let claimUnavailable = true
      let limits = configuredObservationLimits
      let observationCount = 0
      let observationsTruncated = false
      let truncationPersisted = false
      let observationSequence = 0
      let created = false
      let heartbeatRenewal: Promise<unknown> = Promise.resolve()
      let workflowDispatchAllowed = false
      let createdNew = false
      let driverInterrupted = false
      let interruptedWhileRunning = false
      let creationTimedOut = false
      let creationTask: Promise<AgentInvocationStoreCreateResult | undefined> | undefined
      let runningPersisted = false
      let runningRequested = false
      let createInput: AgentInvocationStoreCreateInput
      let runningRetry: Promise<void> | undefined
      let terminalRetry: Promise<void> | undefined
      let heartbeat: ReturnType<typeof setInterval> | undefined
      let heartbeatGeneration = 0
      let observationWrite: Promise<void> | undefined
      let observationFlushScheduled = false
      let activeObservations: TraceEventLogEntry[] = []
      const pendingObservations: TraceEventLogEntry[] = []
      const terminalRetryObservations: TraceEventLogEntry[] = []
      const terminalObservationRecoveries: Array<() => Promise<void>> = []
      const ambiguouslyPersistingObservations = new Set<string | number>()
      const observedCapabilityIds = new Set<string>()
      const persistedObservations = new Set<string | number>()
      const retriedObservations = new WeakSet<TraceEventLogEntry>()
      const cancellation = new AbortController()
      let cancellationDriver = bindOptions.cancellationDriver
      let driverDispatched = false
      let cancelNotEnforcedBy: string | undefined
      let cancellationWarningPrepared = false
      let unregisterCancellation: (() => void) | undefined
      let cancellationPolling: ReturnType<typeof setInterval> | undefined
      let cancellationRegistration: Promise<void> | undefined
      const requestCancellation = (reason: unknown = createAgentInvocationCancellationError(recordId)) => {
        if (!cancellation.signal.aborted) cancellation.abort(reason)
      }
      const readCancellationRequest = (record: Pick<AgentInvocationRecord, "cancelRequestedAt"> | undefined) => {
        if (record?.cancelRequestedAt) requestCancellation()
      }
      const stopCancellationPolling = () => {
        if (cancellationPolling !== undefined) clearInterval(cancellationPolling)
        cancellationPolling = undefined
      }
      const stopWatchingCancellation = () => {
        stopCancellationPolling()
        unregisterCancellation?.()
        unregisterCancellation = undefined
      }
      const pollCancellationRequest = async (initial = false) => {
        if (!unregisterCancellation || finished || cancellation.signal.aborted) return
        const summary = await boundedStore(() => store.getSummary(recordId))
        if (initial && (summary === storeOperationTimedOut || summary === undefined)) {
          if (!strict) {
            warnUnconfirmed("cancellation check")
            return
          }
          throw agentDiagnostics.AGENT_R0973({ message: summary === storeOperationTimedOut
            ? "[vitehub] Initial Agent Invocation cancellation check timed out."
            : "[vitehub] Initial Agent Invocation cancellation check failed." })
        }
        if (summary && summary !== storeOperationTimedOut) readCancellationRequest(summary)
      }
      const stopHeartbeat = () => {
        if (heartbeat !== undefined) clearInterval(heartbeat)
        heartbeat = undefined
      }
      const startHeartbeat = () => {
        if (finished || claimHandedOff || !ownsRecord || heartbeat !== undefined) return
        const generation = heartbeatGeneration
        heartbeat = setInterval(() => {
          if (heartbeat === undefined || generation !== heartbeatGeneration || claimHandedOff || finished || !ownsRecord) return
          heartbeatRenewal = heartbeatRenewal.then(() => {
            if (generation !== heartbeatGeneration || claimHandedOff || finished || !ownsRecord) return
            return renew()
          }).catch(() => undefined)
        }, CLAIM_RENEW_INTERVAL_MS)
        unrefTimer(heartbeat)
      }
      const applyCreatedResult = (result: AgentInvocationStoreCreateResult) => {
        traceId = result.record.traceId
        if (bindOptions.existingOnly) existingTraceId = result.record.traceId
        if (bindOptions.existingOnly) existingCursor = result.record.cursor
        limits = observationLimits(result.record.observationLimits)
        observationCount = result.record.observations.length
        observationsTruncated = result.record.observationsTruncated === true
          || result.record.observations.some(observation => observation.attributes?.["vitehub.trace.truncated"] === true)
        truncationPersisted = result.record.observationsTruncated === true
        observationSequence = Math.max(observationSequence, ...result.record.observations.map(observation => observation.sequence))
        invocationCapabilityIds(result.record).forEach(capabilityId => observedCapabilityIds.add(capabilityId))
        reopenFailed = result.record.status === "failed"
          && (bindOptions.reopenFailed === true || (bindOptions.reopenFailed === "retry-pending" && result.record.retryPending === true))
        finished = terminalStatus(result.record.status) && !reopenFailed
        boundToTerminalRecord = finished
        workflowDispatchAllowed = result.created || reopenFailed || (result.record.status === "pending" && result.record.annotations?.[pendingAgentInvocationAnnotation] === true)
        createdNew = result.created
        driverInterrupted = bindOptions.driverAtMostOnce === true && !result.created
          && (result.record.status === "running" || (result.record.status === "failed" && result.record.startedAt !== undefined))
        interruptedWhileRunning = driverInterrupted && result.record.status === "running"
        created = true
        latestAnnotations = result.record.annotations
        cancellationWarningPrepared = (result.record.cancelWarningPending === true && result.record.cancelWarningOwnerId === cancellationOwnerId)
          || (result.record.cancelNotEnforcedBy !== undefined && result.record.cancelNotEnforcedBy === cancellationDriver?.name)
        readCancellationRequest(result.record)
      }
      const ensureCreated = async (timeoutMs = storeTimeoutMs): Promise<boolean> => {
        if (created || creationTimedOut) return created
        const result = await boundedStore(() => {
          if (!creationTask) {
            const task = Promise.resolve().then(async () => {
              if (!bindOptions.existingOnly) return await store.create(createInput)
              const record = await store.get(recordId)
              return record && (bindOptions.expectedCursor === undefined || record.cursor === bindOptions.expectedCursor)
                ? { created: false, record }
                : undefined
            }).then((result) => {
              if (result) applyCreatedResult(result)
              else if (creationTask === task) {
                creationTask = undefined
                creationTimedOut = false
              }
              return result
            }, () => {
              if (creationTask === task) {
                creationTask = undefined
                creationTimedOut = false
              }
              return undefined
            })
            creationTask = task
          }
          return creationTask!
        }, timeoutMs)
        if (result === storeOperationTimedOut) creationTimedOut = true
        return created
      }
      const finalizeClaimAttempt = async (attempt: number, attemptId: string, claim: boolean | typeof storeOperationTimedOut | undefined): Promise<boolean> => {
        if (attempt !== claimAttempt) {
          if (claim === true && attemptId !== claimId) await boundedStore(() => store.release(recordId, attemptId))
          return false
        }
        if (claim === true) {
          claimId = attemptId
          claimConfirmed = true
          claimConfirmedAt = Date.now()
          claimUncertain = false
        }
        else if (claim === false) {
          claimConflict = true
        }
        claimUnavailable = claim !== true && claim !== false
        ownsRecord = claim === true
        if (ownsRecord && reopenFailed) {
          reopenTask ??= Promise.resolve().then(() => store.update(recordId, {
            ...(bindOptions.recoverPending ? { annotations: pendingAgentInvocationAnnotations(context.run?.annotations) } : {}),
            reopen: bindOptions.reopenFailed === "retry-pending" ? "retry-pending" : true,
            timestamp: new Date().toISOString(),
          }, claimId))
          const reopened = await boundedStore(() => reopenTask!)
          if (!reopened || reopened === storeOperationTimedOut) {
            if (reopened !== storeOperationTimedOut) reopenTask = undefined
            startHeartbeat()
            return false
          }
          reopenTask = undefined
          reopenFailed = false
          latestAnnotations = reopened.annotations
          readCancellationRequest(reopened)
          if (terminalStatus(reopened.status)) {
            finished = true
            boundToTerminalRecord = true
            await boundedStore(() => store.release(recordId, claimId))
            ownsRecord = false
            stopHeartbeat()
            return false
          }
        }
        if (claim === false && driverDispatched && !finished) requestCancellation()
        if (ownsRecord && !(attempt === 1 && createdNew && !bindOptions.deferClaim && !bindOptions.hasCapacity)) {
          const latest = await boundedStore(() => store.getSummary(recordId))
          if (latest && latest !== storeOperationTimedOut) {
            readCancellationRequest(latest)
            if (terminalStatus(latest.status) && (!finishing || !terminalWriteCommitted)) {
              finished = true
              if (!terminalWriteCommitted) {
                boundToTerminalRecord = true
                requestCancellation()
                stopCancellationPolling()
                if (!cancelNotEnforcedBy) stopWatchingCancellation()
              }
            }
          }
        }
        if (ownsRecord && finished) {
          if (!cancelNotEnforcedBy) stopWatchingCancellation()
          await boundedStore(() => store.release(recordId, attemptId))
          ownsRecord = false
          stopHeartbeat()
          return false
        }
        if (ownsRecord) startHeartbeat()
        else stopHeartbeat()
        return ownsRecord
      }
      const renewClaim = async (force: boolean, rotate: boolean): Promise<boolean> => {
        if (!await ensureCreated() || (finished && !runningRequested) || (claimHandedOff && !rotate)) return false
        if ((bindOptions.requireNew && !createdNew) || (bindOptions.recoverPending && !workflowDispatchAllowed)) {
          claimUnavailable = false
          return false
        }
        if (!force && pendingClaimIds.size >= 2) {
          claimUnavailable = true
          ownsRecord = false
          stopHeartbeat()
          return false
        }
        const attempt = ++claimAttempt
        const attemptId = claimConfirmed && !claimUncertain && !rotate && pendingClaimIds.size === 0 ? claimId : createInvocationClaimId()
        const expectedClaimIds = [...pendingClaimIds, ...(claimConfirmed ? [claimId] : [])]
        pendingClaimIds.add(attemptId)
        const claimOptions: NonNullable<Parameters<AgentInvocationStore["claim"]>[3]> = force ? { replaceExisting: true }
          : expectedClaimIds.length ? { expectedClaimIds }
            : bindOptions.replaceClaimToken ? { replaceClaimToken: bindOptions.replaceClaimToken } : {}
        if (existingTraceId) claimOptions.expectedTraceId = existingTraceId
        if (existingCursor) claimOptions.expectedCursor = existingCursor
        const claimTask = Promise.resolve().then(() => store.claim(recordId, attemptId, CLAIM_LEASE_MS, claimOptions))
        const claim = await boundedStore(() => claimTask)
        if (claim !== true && claim !== false) {
          claimUncertain = true
          void claimTask.then(owned => owned ? store.release(recordId, attemptId) : undefined, () => store.release(recordId, attemptId)).catch(() => {}).finally(() => pendingClaimIds.delete(attemptId))
        } else {
          pendingClaimIds.delete(attemptId)
        }
        return await finalizeClaimAttempt(attempt, attemptId, claim)
      }
      const createAndClaimInitial = async (): Promise<void> => {
        if (!canUseStoreCreateAndClaim(store)) return
        const attempt = ++claimAttempt
        const attemptId = createInvocationClaimId()
        pendingClaimIds.add(attemptId)
        const claimOptions: NonNullable<Parameters<AgentInvocationStore["claim"]>[3]> = bindOptions.replaceClaimToken ? { replaceClaimToken: bindOptions.replaceClaimToken } : {}
        const rawTask = Promise.resolve().then(() => store.createAndClaim(createInput, attemptId, CLAIM_LEASE_MS, claimOptions))
        const task = rawTask.then((result) => {
          if (result) applyCreatedResult(result)
          else if (creationTask === task) {
            creationTask = undefined
            creationTimedOut = false
          }
          return result
        }, () => {
          if (creationTask === task) {
            creationTask = undefined
            creationTimedOut = false
          }
          return undefined
        })
        creationTask = task
        const outcome = await boundedStore(() => rawTask)
        if (outcome === storeOperationTimedOut) {
          creationTimedOut = true
          claimUncertain = true
          void rawTask.then(result => result?.claimed ? store.release(recordId, attemptId) : undefined, () => store.release(recordId, attemptId)).catch(() => {}).finally(() => pendingClaimIds.delete(attemptId))
          claimUnavailable = true
          ownsRecord = false
          stopHeartbeat()
          return
        }
        pendingClaimIds.delete(attemptId)
        if (!outcome) {
          claimUnavailable = true
          ownsRecord = false
          stopHeartbeat()
          return
        }
        applyCreatedResult(outcome)
        if ((finished && !runningRequested) || (bindOptions.requireNew && !createdNew) || (bindOptions.recoverPending && !workflowDispatchAllowed)) {
          if (outcome.claimed) await boundedStore(() => store.release(recordId, attemptId))
          if ((bindOptions.requireNew && !createdNew) || (bindOptions.recoverPending && !workflowDispatchAllowed)) claimUnavailable = false
          ownsRecord = false
          stopHeartbeat()
          return
        }
        await finalizeClaimAttempt(attempt, attemptId, outcome.claimed)
      }
      const renew = (force = false, rotate = false): Promise<boolean> => {
        const task = claimRenewals.then(() => renewClaim(force, rotate))
        claimRenewals = task.then(() => {}, () => {})
        return task
      }
      const write = async (operation: () => MaybePromise<unknown>): Promise<void> => {
        writes = writes.then(async () => {
          try { await operation() }
          catch {
            warnUnconfirmed("journal write")
          }
        })
        await writes
      }
      const now = new Date().toISOString()
      createInput = {
          ...(agentName ? { agentName: boundedString(agentName) } : {}),
          ...(annotations ? { annotations } : {}),
          ...(context.run?.channelId ? { channelId: boundedString(context.run.channelId) } : {}),
          createdAt: now,
          ...(bindOptions.executionMode ? { executionMode: bindOptions.executionMode } : {}),
          id: recordId,
          observations: [],
          ...(options.observations ? { observationLimits: { ...limits } } : {}),
          ...(context.run?.origin ? { origin: boundedString(context.run.origin) } : {}),
          status: "pending",
          ...(context.run?.threadId ? { threadId: boundedString(context.run.threadId) } : {}),
          traceId,
          updatedAt: now,
      }
      if (bindOptions.cancellationDriver?.enforced === false) {
        createInput.cancelWarningPending = true
        createInput.cancelWarningOwnerId = cancellationOwnerId
      }
      if (!bindOptions.existingOnly && !bindOptions.deferClaim && canUseStoreCreateAndClaim(store)) {
        await createAndClaimInitial()
      }
      else {
        await ensureCreated()
        if (!bindOptions.deferClaim) await renew()
      }
      const baseTraceLog = context.traceLog || createTraceEventLog()
      const { getSteps, putStep } = store
      let stepsRecorded = false
      const recordStep = async ({ key, value }: AgentInvocationStep) => {
        const result = putStep === undefined || (openStore && !storeReady) ? false : await boundedStore(async () => {
          try {
            return await putStep.call(store, recordId, claimId, { key, value })
          }
          catch (error) {
            if (isRuntimeDiagnostic(error) && error.code === "AGENT_INVOCATION_POSTGRES_TABLES_MISSING") return false
            throw error
          }
        })
        stepsRecorded ||= result === true
        return result === storeOperationTimedOut ? undefined : result
      }
      const stepLog = options.stepLog && (bindOptions.driverAtMostOnce || bindOptions.inlineChatTurn) && getSteps && putStep
        ? createAgentStepLog(recordId, event => observe({
            name: `agent.replay.${event}`,
            sequence: ++observationSequence,
            timestamp: new Date().toISOString(),
            type: "lifecycle",
          }), (key, value) => recordStep({ key, value }))
        : undefined
      const gmailRetries = latestAnnotations?.[gmailRetriesAnnotation]
      const gmailResult = bindOptions.executionMode === "inline" && typeof gmailRetries === "number" && getSteps && putStep
        ? createGmailResultStep(gmailRetries, async () => createdNew ? [] : await boundedStore(() => getSteps.call(store, recordId)), recordStep,
            () => update({ annotations: { ...latestAnnotations, [gmailRetriesAnnotation]: 0 }, timestamp: new Date().toISOString() }))
        : undefined
      const owner: { authUserId?: string } = {}
      const supportsBatchObservations = () => storeSupportsBatchObservationUpdates(store)
      const supportsAtomicRelease = () => storeSupportsAtomicTerminalRelease(store)
      const hasFreshClaim = () => ownsRecord && claimConfirmed && !claimUncertain && !claimHandedOff && !reopenFailed && pendingClaimIds.size === 0 && (Date.now() - claimConfirmedAt) < CLAIM_RENEW_INTERVAL_MS / 2
      const observeWriteResult = (result: AgentInvocationRecord, expectedStatus?: AgentInvocationRecordStatus) => {
        readCancellationRequest(result)
        latestAnnotations = result.annotations
        if (terminalStatus(result.status) && (!expectedStatus || !terminalStatus(expectedStatus) || !terminalWriteCommitted)) {
          finished = true
          if (!terminalWriteCommitted) {
            boundToTerminalRecord = true
            requestCancellation()
            stopCancellationPolling()
            if (!cancelNotEnforcedBy) stopWatchingCancellation()
          }
        }
      }
      const update = async (input: AgentInvocationStoreUpdateInput, force = false, verifyClaim = false): Promise<boolean> => {
        let updated = false
        await write(async () => {
          const skippedRenew = !force && !verifyClaim && hasFreshClaim()
          if (!skippedRenew && !await renew(force)) return
          const operation = Promise.resolve().then(() => store.update(recordId, { ...input, ...owner }, claimId)).then(result => {
            if (result && input.status && terminalStatus(input.status) && result.status === input.status) terminalWriteCommitted = true
            return result
          })
          const result = await boundedStore(() => operation)
          if (result === undefined && skippedRenew) await renew(force)
          updated = result !== undefined && result !== storeOperationTimedOut
          if (result !== undefined && result !== storeOperationTimedOut) observeWriteResult(result, input.status)
          if (result === storeOperationTimedOut) {
            const timedOut = input.observations ?? (input.observation ? [input.observation] : [])
            for (const observation of timedOut) {
              if (!recoverableOutcomeObservation(observation)) continue
              const key = observationPersistenceKey(observation)
              ambiguouslyPersistingObservations.add(key)
              terminalObservationRecoveries.push(async () => {
                const record = await boundedStore(() => store.get(recordId))
                if (record && record !== storeOperationTimedOut
                  && record.observations.some(candidate => sameObservation(candidate, observation))) {
                  persistedObservations.add(key)
                  return
                }
                await persistLateObservation(observation)
              })
            }
          }
        })
        return updated
      }
      const markTruncated = async (force = false) => {
        if (truncationPersisted) return
        truncationPersisted = await update({ observationsTruncated: true, timestamp: new Date().toISOString() }, force)
      }
      const flushObservations = () => {
        if (finished || (finishing && supportsBatchObservations()) || observationWrite) return
        if (pendingObservations.length === 0) return
        const batch = supportsBatchObservations()
          ? pendingObservations.splice(0)
          : [pendingObservations.shift()!]
        activeObservations = batch
        const task = (async () => {
          let failed = false
          let persisted = false
          try {
            const skippedRenew = hasFreshClaim()
            if (finished || (!skippedRenew && !await renew())) return
            const preparedBatch = await Promise.all(batch.map(async (observation) => {
              const timestamp = normalizedTimestamp(observation.timestamp)
              return {
                observation,
                persisted: await boundedJournalObservation({
                  ...observation,
                  timestamp,
                  ...(observation.trace ? { trace: { ...observation.trace, id: traceId } } : {}),
                }, limits),
                timestamp,
              }
            }))
            const previousObservationCount = observationCount
            const last = preparedBatch.at(-1)!
            const updateInput: AgentInvocationStoreUpdateInput = preparedBatch.length === 1
              ? { ...owner, observation: last.persisted, timestamp: last.timestamp }
              : { ...owner, observations: preparedBatch.map(item => item.persisted), timestamp: last.timestamp }
            const persistence = Promise.resolve().then(() => store.update(recordId, updateInput, claimId)).then((updated) => {
              if (updated) {
                for (const { observation } of preparedBatch) {
                  if (observationIdentity(observation) === undefined
                    ? updated.observations.length > previousObservationCount
                    : updated.observations.some(candidate => sameObservation(candidate, observation))) {
                    persistedObservations.add(observationPersistenceKey(observation))
                  }
                }
              }
              return updated
            })
            const updated = await boundedStore(() => persistence)
            if (updated === undefined && skippedRenew) await renew()
            if (updated && updated !== storeOperationTimedOut) {
              observationCount = updated.observations.length
              activeObservations = []
              persisted = true
              observeWriteResult(updated)
            }
            else if (updated === undefined
              || (updated === storeOperationTimedOut && batch.some(recoverableOutcomeObservation))) failed = true
          }
          finally {
            if (failed && !finished) {
              observationsTruncated = true
              void markTruncated()
            }
            if (!persisted && !finished && !finishing) {
              for (const observation of batch) {
                if (outcomeObservationPriority(observation) === undefined) continue
                if (!retriedObservations.has(observation)) {
                  observationsTruncated = true
                  const retry = truncatedObservation(observation)
                  retriedObservations.add(retry)
                  prioritizePendingOutcomes(pendingObservations, retry, 0, limits.maxCount)
                }
                else if (failed) {
                  terminalRetryObservations.push(observation)
                }
              }
            }
          }
        })().catch(() => {})
        const settled = task.finally(() => {
          if (observationWrite === settled) {
            observationWrite = undefined
            activeObservations = []
            if (!finished && !(finishing && supportsBatchObservations())) writeNextObservation()
          }
        })
        observationWrite = settled
      }
      const writeNextObservation = () => {
        if (finished || (finishing && supportsBatchObservations()) || observationWrite || observationFlushScheduled || pendingObservations.length === 0) return
        if (!supportsBatchObservations()) {
          flushObservations()
          return
        }
        observationFlushScheduled = true
        queueMicrotask(() => {
          observationFlushScheduled = false
          flushObservations()
        })
      }
      let recoveryClaimSettled: Promise<void> | undefined
      const persistLateObservation = async (observation: TraceEventLogEntry): Promise<void> => {
        const deadline = Date.now() + TERMINAL_RETRY_TIMEOUT_MS
        let persisted = false
        while (!persisted && !boundToTerminalRecord && Date.now() < deadline) {
          await write(async () => {
            if (boundToTerminalRecord || Date.now() >= deadline || !await ensureCreated(Math.min(storeTimeoutMs, Math.max(0, deadline - Date.now())))) return
            const recoveryStore = <T>(operation: () => MaybePromise<T>) => boundedStore(operation, Math.min(storeTimeoutMs, Math.max(0, deadline - Date.now())))
            if (recoveryClaimSettled) {
              const remaining = Math.max(0, deadline - Date.now())
              if (remaining <= 0) return
              await Promise.race([
                recoveryClaimSettled,
                new Promise<void>(resolve => setTimeout(resolve, remaining)),
              ])
              if (Date.now() >= deadline) return
            }
            const recoveryClaimId = createInvocationClaimId("recovery_")
            const claimToken = await recoveryStore(() => store.getClaimToken(recordId))
            if (claimToken === storeOperationTimedOut) return
            const claimOptions: { replaceClaimToken?: string } = {}
            if (claimToken !== undefined) claimOptions.replaceClaimToken = claimToken
            const claimTask = Promise.resolve().then(() => store.claim(recordId, recoveryClaimId, CLAIM_LEASE_MS, {
              ...claimOptions,
            }))
            const claimed = await recoveryStore(() => claimTask)
            if (claimed === storeOperationTimedOut) {
              recoveryClaimSettled = claimTask
                .then(owned => owned ? store.release(recordId, recoveryClaimId) : undefined, () => undefined)
                .then(() => {}, () => {})
              return
            }
            if (claimed !== true) return
            try {
              const timestamp = normalizedTimestamp(observation.timestamp)
              const persistedObservation = { ...observation, timestamp }
              if (observation.trace) persistedObservation.trace = { ...observation.trace, id: traceId }
              const update = Promise.resolve().then(() => store.update(recordId, {
                ...owner,
                observation: boundedObservation(persistedObservation, undefined, limits),
                timestamp,
              }, recoveryClaimId))
              const remaining = Math.max(0, deadline - Date.now())
              const updated = remaining > 0
                ? await boundedStore(() => update, Math.min(storeTimeoutMs, remaining))
                : storeOperationTimedOut
              persisted = updated !== undefined && updated !== storeOperationTimedOut
            }
            finally {
              await recoveryStore(() => store.release(recordId, recoveryClaimId))
            }
          })
          if (!persisted && Date.now() < deadline) {
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, TERMINAL_RETRY_INTERVAL_MS)
              unrefTimer(timer)
            })
          }
        }
      }
      const observe = (entry: TraceEventLogEntry) => {
        if (entry.attributes?.["vitehub.auxiliary.kind"] === "title"
          && (entry.name === "agent.message.delta" || entry.name === "vitehub.agent.configured")) return
        const observation = redact(entry)
        if (!observation) return
        const capabilityId = observationCapabilityId(observation)
        if (capabilityId && observedCapabilityIds.size < MAX_CAPABILITY_IDS) observedCapabilityIds.add(capabilityId)
        if (finished) {
          if (!boundToTerminalRecord && recoverableOutcomeObservation(observation)) {
            registerRecovery(persistLateObservation(observation))
          }
          return
        }
        if (finishing) {
          if (recoverableOutcomeObservation(observation)) terminalRetryObservations.push(observation)
          return
        }
        const atCapacity = observationCount + pendingObservations.length + activeObservations.length >= limits.maxCount
        const priority = outcomeObservationPriority(observation)
        const queuedObservation = priority !== undefined && (atCapacity || observationsTruncated)
          ? truncatedObservation(observation)
          : observation
        if (atCapacity) {
          const persistTruncation = !observationsTruncated
          observationsTruncated = true
          if (persistTruncation) void markTruncated()
          if (priority === undefined) {
            if (capabilityId) {
              void update({ capabilityIds: [capabilityId], timestamp: normalizedTimestamp(observation.timestamp) })
            }
            return
          }
          const activeWrites = supportsBatchObservations() ? 0 : activeObservations.length
          prioritizePendingOutcomes(pendingObservations, queuedObservation, activeWrites, limits.maxCount)
          writeNextObservation()
          return
        }
        pendingObservations.push(queuedObservation)
        writeNextObservation()
      }
      const interruptedSteps = bindOptions.inlineChatTurn?.steps
      if (interruptedSteps && !stepLog?.resume(interruptedSteps)) {
        driverInterrupted = true
      }
      else if (interruptedSteps) {
        for (const step of interruptedSteps) await recordStep(step)
      }
      const releaseClaim = async () => {
        stopHeartbeat()
        if (ownsRecord) await write(() => boundedStore(() => store.release(recordId, claimId)))
        ownsRecord = false
      }
      return {
        [confirmPendingOnRunningSymbol]() {
          confirmPendingOnRunning = true
        },
        abortSignal: cancellation.signal,
        get createdNew() { return createdNew },
        get reusedTerminal() { return finished && !createdNew },
        get driverInterrupted() { return driverInterrupted },
        get claimStatus() { return ownsRecord ? "owned" : claimConflict ? "conflict" : claimUnavailable ? "unavailable" : "conflict" },
        ...(stepLog ? { stepLog } : {}),
        ...(gmailResult ? { gmailResult } : {}),
        async resumeInterruptedDriver() {
          if (!stepLog || !getSteps || !interruptedWhileRunning || !ownsRecord) return false
          const steps = await boundedStore(() => getSteps.call(store, recordId))
          if (!Array.isArray(steps)) {
            await releaseClaim()
            throw agentDiagnostics.AGENT_INVOCATION_STORE_UNCONFIRMED({ step: "read the interrupted Workflow steps" })
          }
          if (!stepLog.resume(steps)) return false
          driverInterrupted = false
          return true
        },
        async getWorkflowDispatchAttempted() {
          const record = await boundedStore(() => store.getSummary(recordId))
          if (!record || record === storeOperationTimedOut) return undefined
          const attempted = record.annotations?.[workflowDispatchAttemptedAnnotation]
          return attempted === true || attempted === false ? attempted : undefined
        },
        async handoffClaim(options = {}) {
          heartbeatGeneration++
          stopHeartbeat()
          await heartbeatRenewal
          const record = await boundedStore(() => store.get(recordId))
          if (!record || record === storeOperationTimedOut || terminalStatus(record.status)) return undefined
          if (!await renew(false, true)) return undefined
          claimHandedOff = true
          stopHeartbeat()
          if (options.workflowDispatch) {
            const current = await boundedStore(() => store.get(recordId))
            if (!current || current === storeOperationTimedOut || terminalStatus(current.status)) return undefined
            const annotations = { ...current.annotations, [workflowDispatchAttemptedAnnotation]: true }
            const updated = await boundedStore(() => store.update(recordId, { annotations, timestamp: new Date().toISOString() }, claimId))
            if (!updated || updated === storeOperationTimedOut || updated.annotations?.[workflowDispatchAttemptedAnnotation] !== true) return undefined
          }
          const token = await boundedStore(() => store.getClaimToken(recordId))
          return token === storeOperationTimedOut ? undefined : token
        },
        async prepareWorkflowDispatch(binding) {
          const updated = await boundedStore(() => store.update(recordId, { workflow: binding, timestamp: new Date().toISOString() }, claimId))
          return updated !== undefined && updated !== storeOperationTimedOut
        },
        async confirmWorkflowDispatch(binding) {
          let confirmed = false
          await write(async () => {
            let record = await boundedStore(() => store.get(recordId))
            if (!record || record === storeOperationTimedOut) return
            if (binding) {
              const associated = await boundedStore(() => store.update(recordId, { workflow: binding, timestamp: new Date().toISOString() }, claimId))
              if (!associated || associated === storeOperationTimedOut) return
              record = associated
            }
            const updated = await boundedStore(() => store.update(recordId, { annotations: { ...record.annotations, [pendingAgentInvocationAnnotation]: false }, timestamp: new Date().toISOString() }, claimId))
            confirmed = updated !== undefined && updated !== storeOperationTimedOut
          })
          return confirmed
        },
        releaseClaim,
        ...(agentName ? { agentName } : {}),
        configuration: options.configuration,
        id: recordId,
        get traceId() { return created ? traceId : undefined },
        async ready() {
          if (creationTask) await boundedStore(() => creationTask!)
        },
        context: {
          ...context,
          run: { ...context.run, runId },
          trace: context.trace || { id: runId },
          traceLog: journalTraceLog(baseTraceLog, observe, () => ++observationSequence, content, metadataContent, limits.maxStringLength, limits.maxCount),
        },
        async finish(status, error) {
          if (finished) {
            stopWatchingCancellation()
            return releaseClaim()
          }
          if (finishing) return
          finishing = true
          const finishingObservations = [...activeObservations, ...pendingObservations]
          const observationDeadline = Date.now() + limits.flushTimeoutMs
          while (observationWrite && Date.now() < observationDeadline) {
            await boundedStore(() => observationWrite!, Math.min(storeTimeoutMs, observationDeadline - Date.now()))
          }
          const seen = new Set<string | TraceEventLogEntry>()
          const unpersistedOutcomes: TraceEventLogEntry[] = []
          for (const observation of [...finishingObservations, ...activeObservations, ...pendingObservations]) {
            if (!observation || persistedObservations.has(observationPersistenceKey(observation))) continue
            const key = observationIdentity(observation) ?? observation
            if (seen.has(key)) continue
            seen.add(key)
            unpersistedOutcomes.push(observation)
          }
          const batchInFinish = supportsBatchObservations()
          const selectedObservations = (() => {
            const priority = retainedPriorityOutcomes(unpersistedOutcomes, limits.maxCount)
            if (!batchInFinish || observationWrite) return priority
            const remaining = Math.max(0, limits.maxCount - observationCount - priority.length)
            const ordinary = unpersistedOutcomes
              .filter(observation => outcomeObservationPriority(observation) === undefined)
              .slice(0, remaining)
            if (!ordinary.length) return priority
            return [...ordinary, ...priority].sort((left, right) => left.sequence - right.sequence)
          })()
          const pendingOutcomes = await Promise.all(selectedObservations
            .map(observation => boundedJournalObservation({
              ...observation,
              timestamp: normalizedTimestamp(observation.timestamp),
              ...(observation.trace ? { trace: { ...observation.trace, id: traceId } } : {}),
            }, limits)))
          const pendingOutcomeKeys = new Set(pendingOutcomes.map(observationPersistenceKey))
          const discardedObservationKeys = unpersistedOutcomes
            .filter(observation => !pendingOutcomeKeys.has(observationPersistenceKey(observation)))
            .map(observationPersistenceKey)
          pendingObservations.length = 0
          const stoppedBeforeDriver = bindOptions.driverAtMostOnce === true && runningRequested && !runningPersisted && !driverDispatched
          if (runningRequested && !runningPersisted && !stoppedBeforeDriver) {
            runningPersisted = await update({ cancelNotEnforcedBy: cancelNotEnforcedBy ?? null, cancelWarningPending: cancellationDriver?.enforced === false && !driverDispatched, cancelWarningOwnerId: cancellationOwnerId, status: "running", timestamp: new Date().toISOString() })
          }
          const retryPending = status === "failed" && (bindOptions.retryPending === true || (typeof bindOptions.retryPending === "function" && bindOptions.retryPending(error)))
          const gmailRetry = status === "failed" && gmailResult?.saved && !cancellation.signal.aborted ? pendingGmailRetry(latestAnnotations, retryPending) : undefined
          const outcome: Pick<AgentInvocationStoreUpdateInput, "status" | "annotations"> = (status === "cancelled" && !cancellation.signal.aborted && isWebhookQueueStop(error))
            || (status === "cancelled" && stepsRecorded && bindOptions.inlineChatTurn?.retryPending())
            || (status === "failed" && stoppedBeforeDriver)
            ? {}
            : gmailRetry ?? { status }
          const failure = outcome.status && (!gmailRetry || retryPending) ? redactedError(error) : undefined
          if (!batchInFinish) {
            for (const observation of pendingOutcomes.slice(0, -1)) {
              const persisted = await update({ observation, timestamp: observation.timestamp })
              if (!persisted && recoverableOutcomeObservation(observation)
                && !ambiguouslyPersistingObservations.has(observationPersistenceKey(observation))) {
                terminalRetryObservations.push(observation)
              }
            }
          }
          const terminalOutcomes = batchInFinish ? pendingOutcomes : pendingOutcomes.slice(-1)
          const hasDiscardedObservations = () => discardedObservationKeys.some(key => !persistedObservations.has(key))
          const finishOnce = async (verifyClaim = false) => {
            if (finished) return false
            const atomicRelease = Boolean(outcome.status && terminalStatus(outcome.status) && ownsRecord && supportsAtomicRelease())
            const baseFinishInput: AgentInvocationStoreUpdateInput = {
              ...(observedCapabilityIds.size ? { capabilityIds: [...observedCapabilityIds] } : {}),
              ...(failure ? { error: failure } : {}),
              ...(atomicRelease ? { releaseClaim: true } : {}),
              ...(atomicRelease && hasDiscardedObservations() ? { observationsTruncated: true } : {}),
              cancelNotEnforcedBy: cancelNotEnforcedBy ?? null,
              cancelWarningPending: false,
              retryPending: outcome.status === "failed" && retryPending,
              ...outcome,
              timestamp: new Date().toISOString(),
            }
            const finishInput: AgentInvocationStoreUpdateInput = {
              ...baseFinishInput,
              ...(terminalOutcomes.length === 1
                ? { observation: terminalOutcomes[0] }
                : terminalOutcomes.length > 1
                  ? { observations: terminalOutcomes }
                  : {}),
            }
            let updated = await update(finishInput, bindOptions.terminalTakeover, verifyClaim)
            let terminalOutcomePersisted = updated || terminalOutcomes.length === 0
            if (!updated && terminalOutcomes.length > 0) {
              updated = await update(baseFinishInput, bindOptions.terminalTakeover, verifyClaim)
              terminalOutcomePersisted = false
            }
            if (!updated) return false
            if (!terminalOutcomePersisted) {
              for (const observation of terminalOutcomes) {
                if (recoverableOutcomeObservation(observation)
                  && !ambiguouslyPersistingObservations.has(observationPersistenceKey(observation))) {
                  terminalRetryObservations.push(observation)
                }
              }
            }
            if (!atomicRelease && hasDiscardedObservations()) await markTruncated(bindOptions.terminalTakeover)
            finished = true
            stopWatchingCancellation()
            stopHeartbeat()
            if (atomicRelease && terminalWriteCommitted) ownsRecord = false
            if (ownsRecord) await write(() => boundedStore(() => store.release(recordId, claimId)))
            ownsRecord = false
            if (baseFinishInput.status === "failed" && !baseFinishInput.retryPending) {
              await emitRunFailed({ event: "invocation.failed", agent: agentName ?? null, invocationId: recordId, error: toRunFailedError(failure ?? "The Agent Invocation failed."), failedAt: baseFinishInput.timestamp })
            }
            const recoveries = terminalObservationRecoveries.splice(0)
            const observations = terminalRetryObservations.splice(0)
            if (recoveries.length > 0 || observations.length > 0) {
              registerRecovery(Promise.all([
                ...recoveries.map(recover => recover()),
                ...observations.map(persistLateObservation),
              ]).then(() => undefined))
            }
            return true
          }
          if (await finishOnce() || finished || terminalRetry) {
            if (finished) stopWatchingCancellation()
            return
          }
          const retryWork = (async () => {
            const deadline = Date.now() + TERMINAL_RETRY_TIMEOUT_MS
            while (!finished && Date.now() < deadline) {
              await new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, TERMINAL_RETRY_INTERVAL_MS)
                unrefTimer(timer)
              })
              retryStoreOpen()
              await finishOnce(true)
            }
            if (!finished) {
              stopWatchingCancellation()
              stopHeartbeat()
              if (ownsRecord) await write(() => boundedStore(() => store.release(recordId, claimId)))
              ownsRecord = false
            }
            else stopWatchingCancellation()
          })()
          const retry = retryWork.finally(async () => {
            if (!finished && terminalRetry === retry) {
              terminalRetry = undefined
              finishing = false
              const recoveries = terminalObservationRecoveries.splice(0)
              const observations = terminalRetryObservations.splice(0)
              await Promise.all([
                ...recoveries.map(recover => recover()),
                ...observations.map(persistLateObservation),
              ])
            }
          })
          terminalRetry = retry
          registerRecovery(retry)
        },
        async running() {
          if (finished) return false
          runningRequested = true
          const markRunning = async (verifyClaim = false) => {
            const runningAnnotations = confirmPendingOnRunning
              ? { ...latestAnnotations, [pendingAgentInvocationAnnotation]: false }
              : undefined
            runningPersisted = await update({
              ...(runningAnnotations ? { annotations: runningAnnotations } : {}),
              cancelNotEnforcedBy: cancelNotEnforcedBy ?? null,
              cancelWarningPending: cancellationDriver?.enforced === false && !driverDispatched,
              cancelWarningOwnerId: cancellationOwnerId,
              status: "running",
              timestamp: new Date().toISOString(),
            }, false, verifyClaim)
            if (runningPersisted) {
              if (runningAnnotations) {
                latestAnnotations = runningAnnotations
                confirmPendingOnRunning = false
              }
              if (cancellationDriver?.enforced === false) cancellationWarningPrepared = true
            }
            return runningPersisted
          }
          if (await markRunning()) return true
          if (claimConfirmed && !claimUnavailable) await renew()
          if (cancellation.signal.aborted) return false
          const latest = await boundedStore(() => store.getSummary(recordId))
          if (!strict && latest && latest !== storeOperationTimedOut) readCancellationRequest(latest)
          if (!reopenFailed && latest && latest !== storeOperationTimedOut && terminalStatus(latest.status) && !latest.cancelRequestedAt) return true
          if (strict && cancellationDriver?.enforced === false && !cancellationWarningPrepared && latest && latest !== storeOperationTimedOut && !terminalStatus(latest.status)) {
            throw agentDiagnostics.AGENT_R0973({ message: "[vitehub] Initial custom Driver cancellation state could not be persisted." })
          }
          if (runningRetry || bindOptions.driverAtMostOnce) return false
          runningRetry = (async () => {
            const deadline = Date.now() + TERMINAL_RETRY_TIMEOUT_MS
            while (!finished && Date.now() < deadline) {
              await new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, TERMINAL_RETRY_INTERVAL_MS)
                unrefTimer(timer)
              })
              if (finished) return
              retryStoreOpen()
              if (await markRunning(true)) return
            }
          })()
          registerRecovery(runningRetry)
          return false
        },
        startsUnconfirmed() {
          const conflict = claimConflict || (!ownsRecord && !claimUnavailable)
          if (reopenFailed || strict || conflict || cancellation.signal.aborted || bindOptions.driverAtMostOnce) return false
          warnUnconfirmed("running state")
          return true
        },
        dispatchAllowed() {
          if (driverInterrupted || reopenFailed || cancellation.signal.aborted || claimConflict) return false
          return !strict || ownsRecord
        },
        driverStarted() {
          if (driverInterrupted || reopenFailed || cancellation.signal.aborted || claimConflict) return false
          if (finished || finishing || driverDispatched) return true
          driverDispatched = true
          if (!cancellationDriver || cancellationDriver.enforced) return true
          cancelNotEnforcedBy = cancellationDriver.name
          const retry = (async () => {
            const deadline = Date.now() + TERMINAL_RETRY_TIMEOUT_MS
            while (!finished && !finishing) {
              if (await update({ cancelNotEnforcedBy, cancelWarningPending: false, status: "running", timestamp: new Date().toISOString() }, false, true)) return
              if (claimConfirmed && !claimUnavailable) await renew()
              if (cancellation.signal.aborted) return
              if (Date.now() >= deadline) return
              await new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, TERMINAL_RETRY_INTERVAL_MS)
                unrefTimer(timer)
              })
            }
          })()
          registerRecovery(retry)
          return true
        },
        async setAnnotations(annotations) {
          if (finished || finishing) return
          await update({ annotations: normalizeAnnotations(annotations), timestamp: new Date().toISOString() })
        },
        async setAuthUserId(userId) {
          if (finished || finishing) return
          owner.authUserId = userId
          await update({ timestamp: new Date().toISOString() })
        },
        async setRunMetadata(run) {
          if (finished || finishing) return false
          return await update({
            annotations: normalizeAnnotations(typeof gmailRetries === "number" ? { ...run.annotations, [gmailRetriesAnnotation]: gmailRetries } : run.annotations),
            channelId: run.channelId,
            origin: run.origin,
            threadId: run.threadId,
            timestamp: new Date().toISOString(),
          })
        },
        async watchCancellation(driver, watchOptions) {
          if (finished || finishing) return
          if (!unregisterCancellation) {
            cancellationDriver = driver
            unregisterCancellation = registerAgentInvocationCancellation(store, recordId, { abort: requestCancellation, driver: () => driverDispatched ? driver : undefined, ownerId: cancellationOwnerId })
            cancellationPolling = setInterval(() => { void pollCancellationRequest().catch(() => undefined) }, CLAIM_RENEW_INTERVAL_MS)
            unrefTimer(cancellationPolling)
          }
          if (!strict && watchOptions?.deferPoll) return
          if (cancellationRegistration) return cancellationRegistration.then(() => pollCancellationRequest())
          cancellationRegistration = pollCancellationRequest(true)
          return cancellationRegistration
        },
      }
    },
    async appendObservation(id, event, appendOptions) {
      assertInvocationId(id)
      assertInvocationId(appendOptions.id)
      if (appendOptions.id.length > MAX_METADATA_STRING_LENGTH) {
        throw agentDiagnostics.AGENT_R0901({ message: "[vitehub] Appended observation IDs must be at most 512 characters." })
      }
      const existing = await publicStore(() => store.get(id))
      if (!existing) return undefined
      const limits = observationLimits(existing.observationLimits)
      const metadataContentValues = captureMetadataContentValues(event, metadataContent)
      const entry = normalizeTraceEvent(event, 1, content)
      if (content === "metadata") restoreMetadataContentValues(entry, metadataContentValues)
      const observation = redact(entry)
      if (!observation) return existing
      const prepared = await boundedJournalObservation({
        ...observation,
        ...(observation.trace ? { trace: { ...observation.trace, id: existing.traceId } } : {}),
        attributes: { ...observation.attributes, [AGENT_INVOCATION_OBSERVATION_ID_ATTRIBUTE]: appendOptions.id },
      }, limits)
      const { sequence: _sequence, ...appendObservation } = prepared
      const updated = await publicStore(() => store.update(id, { appendObservation, timestamp: prepared.timestamp }))
      const persisted = updated || await publicStore(() => store.get(id))
      if (persisted && !persisted.observations.some(entry => observationIdentity(entry) === appendOptions.id)) {
        throw agentDiagnostics.AGENT_R0902({ message: "[vitehub] Invocation store did not persist appended observation." })
      }
      return persisted
    },
    async delete(id) {
      assertInvocationId(id)
      if (!store.delete) {
        throw agentDiagnostics.AGENT_R0932({ message: "[vitehub] This Agent Invocation store does not support deletion. Implement store.delete() or use a ViteHub store." })
      }
      return await publicStore(() => store.delete!(id))
    },
    async deleteUser(userId) {
      if (!store.deleteUser) {
        throw agentDiagnostics.AGENT_R0932({ message: "[vitehub] This Agent Invocation store cannot delete the records of a user. Implement store.deleteUser() or use a ViteHub store." })
      }
      const ids = await publicStore(() => store.deleteUser!(userId))
      abortDeletedAgentInvocations(store, ids)
      return ids
    },
    async prune(pruneOptions = {}) {
      if (!store.prune) {
        throw agentDiagnostics.AGENT_R0932({ message: "[vitehub] This Agent Invocation store does not support pruning. Implement store.prune() or use a ViteHub store." })
      }
      const { dryRun, olderThanMs } = pruneOptions
      if (olderThanMs !== undefined && (!Number.isSafeInteger(olderThanMs) || olderThanMs < 0)) {
        throw agentDiagnostics.AGENT_R0929({ message: "[vitehub] Agent Invocation prune olderThanMs must be a non-negative safe integer." })
      }
      const cutoff = olderThanMs === undefined ? undefined : new Date(Date.now() - olderThanMs)
      if (cutoff && Number.isNaN(cutoff.getTime())) {
        throw agentDiagnostics.AGENT_R0929({ message: "[vitehub] Agent Invocation prune olderThanMs must produce a cutoff within JavaScript's Date range." })
      }
      return await publicStore(() => store.prune!({
        ...(dryRun ? { dryRun: true } : {}),
        ...(cutoff === undefined ? {} : { updatedBefore: cutoff.toISOString() }),
      }))
    },
    async cancel(id) {
      assertInvocationId(id)
      const local = abortLocalAgentInvocation(store, id, createAgentInvocationCancellationError(id))
      const missingResult: AgentInvocationCancelResult = { id, outcome: local.aborted ? "requested" : "not-found" }
      if (local.aborted) missingResult.delivery = "local"
      if (local.notEnforcedBy) missingResult.notEnforcedBy = local.notEnforcedBy
      const terminalResult = (record: AgentInvocationSummary, local?: ReturnType<typeof abortLocalAgentInvocation>): AgentInvocationCancelResult => {
        const notEnforcedBy = local?.notEnforcedBy || record.cancelNotEnforcedBy
        const result: AgentInvocationCancelResult = {
          id,
          outcome: "terminal",
          status: record.status,
        }
        if (local?.aborted) result.delivery = "local"
        if (notEnforcedBy) result.notEnforcedBy = notEnforcedBy
        return result
      }
      const cancellationStore = async <T>(operation: () => MaybePromise<T>) => {
        const result = await storeOperation(operation, storeTimeoutMs, true)
        if (result === storeOperationTimedOut) throw agentDiagnostics.AGENT_INVOCATION_STORE_TIMEOUT({ step: "cancellation store operation", ms: storeTimeoutMs })
        return result
      }
      const timestamp = new Date().toISOString()
      const flagged = await cancellationStore(() => store.update(id, { cancelRequestedAt: timestamp, timestamp }))
      let current = await cancellationStore(() => store.getSummary(id)) ?? flagged
      if (!current) return missingResult
      if (terminalStatus(current.status)) return terminalResult(current, local)
      const warningOwnerId = current.cancelWarningOwnerId
      const ownerNotEnforcedBy = warningOwnerId === undefined
        ? undefined
        : local.notEnforcedByOwners?.find(entry => entry.ownerId === warningOwnerId)?.name
      const warningOwnerAborted = warningOwnerId !== undefined && local.ownerIds.includes(warningOwnerId)
      if (local.aborted && (!current.cancelWarningPending || current.cancelNotEnforcedBy || warningOwnerAborted)) {
        const notEnforcedBy = ownerNotEnforcedBy || current.cancelNotEnforcedBy || (!current.cancelWarningPending ? local.notEnforcedBy : undefined)
        return {
          delivery: "local",
          id,
          ...(notEnforcedBy ? { notEnforcedBy } : {}),
          outcome: "requested",
          status: current.status,
        }
      }
      current = await cancellationStore(() => store.getSummary(id))
      if (!current) return missingResult
      const verificationDeadline = Date.now() + CANCELLATION_VERIFICATION_TIMEOUT_MS
      while (!terminalStatus(current.status) && current.cancelWarningPending && !current.cancelNotEnforcedBy) {
        if (Date.now() >= verificationDeadline) {
          throw agentDiagnostics.AGENT_R0974({ message: `[vitehub] Cancellation was recorded for Agent Invocation ${JSON.stringify(id)}, but its Driver dispatch state could not be verified within five seconds.` })
        }
        await new Promise<void>(resolve => setTimeout(resolve, CANCELLATION_VERIFICATION_INTERVAL_MS))
        const summary = await storeOperation(() => store.getSummary(id), Math.min(storeTimeoutMs, Math.max(0, verificationDeadline - Date.now())))
        if (summary && summary !== storeOperationTimedOut) current = summary
      }
      if (!current) return missingResult
      if (terminalStatus(current.status)) return terminalResult(current, local)
      if (!current.cancelRequestedAt) return { id, outcome: "unavailable", status: current.status }
      const result: AgentInvocationCancelResult = {
        delivery: local.aborted ? "local" : "journal",
        id,
        outcome: "requested",
        status: current.status,
      }
      if (current.cancelNotEnforcedBy) result.notEnforcedBy = current.cancelNotEnforcedBy
      return result
    },
    async get(id, options) {
      assertInvocationId(id)
      assertAfterSequence(options?.afterSequence)
      const record = await publicStore(() => store.get(id, options))
      const filter = observationFilter(options)
      return record && filter ? { ...record, observations: record.observations.filter(filter) } : record
    },
    async getMany(ids, options) {
      for (const id of ids) assertInvocationId(id)
      assertAfterSequence(options?.afterSequence)
      if (ids.length === 0) return []
      const filter = observationFilter(options)
      const loaded = store.getMany
        ? await publicStore(() => store.getMany!(ids, options))
        : (await mapWithLimit(ids, 8, id => publicStore(() => store.get(id, options)))).filter(record => record !== undefined)
      return filter ? loaded.map(record => ({ ...record, observations: record.observations.filter(filter) })) : loaded
    },
    async getByRunId(runId, agentName) {
      const id = await agentInvocationId(runId, agentName)
      return await publicStore(() => store.get(id))
    },
    async getSummary(id) {
      assertInvocationId(id)
      return await publicStore(() => store.getSummary(id))
    },
    async getSummaries(ids) {
      for (const id of ids) assertInvocationId(id)
      if (ids.length === 0) return []
      return store.getSummaries
        ? await publicStore(() => store.getSummaries!(ids))
        : (await Promise.all(ids.map(id => publicStore(() => store.getSummary(id))))).filter(summary => summary !== undefined)
    },
    async list(options = {}) {
      const normalized = normalizeAgentInvocationListOptions(options)
      return await publicStore(() => store.list(normalized))
    },
    async listAgentNames() {
      if (store.listAgentNames) {
        return [...new Set((await publicStore(() => store.listAgentNames!())).map(name => name.trim()).filter(Boolean))]
          .sort()
      }
      const names = new Set<string>()
      let cursor: string | undefined
      const seenCursors = new Set<string>()
      do {
        const page = await publicStore(() => store.list({ cursor, limit: MAX_LIST_LIMIT }))
        if (page.cursor && seenCursors.has(page.cursor)) throw invocationDiagnostics.AGENT_INVOCATION_CURSOR_REPEATED()
        if (page.cursor) seenCursors.add(page.cursor)
        for (const invocation of page.invocations) {
          if (invocation.agentName?.trim()) names.add(invocation.agentName.trim())
        }
        cursor = page.cursor
      } while (cursor)
      return [...names].sort()
    },
    async listTriggeredBy(agentName) {
      const selectedAgent = agentName?.trim()
      if (store.listTriggeredBy) {
        return [...new Set((await publicStore(() => store.listTriggeredBy!(selectedAgent)))
          .map(triggeredBy => triggeredBy.trim())
          .filter(Boolean))]
          .sort()
      }
      const triggeredBy = new Set<string>()
      let cursor: string | undefined
      const seenCursors = new Set<string>()
      do {
        const page = await publicStore(() => store.list({ ...(selectedAgent ? { agentName: selectedAgent } : {}), cursor, limit: MAX_LIST_LIMIT }))
        if (page.cursor && seenCursors.has(page.cursor)) throw invocationDiagnostics.AGENT_INVOCATION_CURSOR_REPEATED()
        if (page.cursor) seenCursors.add(page.cursor)
        collectTriggerLabels(triggeredBy, page.invocations)
        cursor = page.cursor
      } while (cursor)
      return [...triggeredBy].sort()
    },
    async listCapabilityIds(agentName) {
      const selectedAgent = agentName?.trim()
      if (store.listCapabilityIds) {
        return [...new Set((await publicStore(() => store.listCapabilityIds!(selectedAgent)))
          .map(capabilityId => capabilityId.trim())
          .filter(Boolean))]
          .sort()
      }
      const capabilityIds = new Set<string>()
      let cursor: string | undefined
      const seenCursors = new Set<string>()
      do {
        const page = await publicStore(() => store.list({ ...(selectedAgent ? { agentName: selectedAgent } : {}), cursor, limit: MAX_LIST_LIMIT }))
        if (page.cursor && seenCursors.has(page.cursor)) throw invocationDiagnostics.AGENT_INVOCATION_CURSOR_REPEATED()
        if (page.cursor) seenCursors.add(page.cursor)
        const records = await Promise.all(page.invocations.map(invocation => publicStore(() => store.get(invocation.id))))
        for (const record of records) {
          if (record) invocationCapabilityIds(record).forEach(capabilityId => capabilityIds.add(capabilityId))
        }
        cursor = page.cursor
      } while (cursor)
      return [...capabilityIds].sort()
    },
  }
  const streamSql = chatStreamSqlSource(options.store)
  if (streamSql) registerChatStreamSql(invocations, streamSql)
  registerAgentInvocationsStore(invocations, options.store)
  return invocations
}

/** True for a journal created by {@link defineAgentInvocations}. */
export function isAgentInvocations(value: unknown): value is AgentInvocations {
  // SAFETY: Only the brand is read; the remaining members are validated by the brand owner.
  return isRuntimeRecord(value) && (value as Partial<AgentInvocations>)[agentInvocationsBrand] === true
}

function evlogHostRequest(request: Request | undefined): unknown {
  return request && "~standard" in request ? request["~standard"] : request
}

function asBoundAgentInvocations(invocations: AgentInvocations): Partial<BoundAgentInvocations> {
  // SAFETY: defineAgentInvocations attaches private binding and recovery symbols on the returned AgentInvocations instance.
  return invocations as Partial<BoundAgentInvocations>
}

export async function bindAgentInvocations<TRuntimeConfig extends AgentRuntimeConfig>(
  invocations: AgentInvocations | undefined,
  context: AgentRuntimeContext<TRuntimeConfig>,
  options?: AgentInvocationBindOptions,
): Promise<AgentInvocationJournal<TRuntimeConfig> | undefined> {
  if (!invocations) return
  const bind = asBoundAgentInvocations(invocations)[bindAgentInvocationsSymbol]
  if (typeof bind !== "function") {
    throw agentDiagnostics.AGENT_R0627({ message: "[vitehub] defineAgent({ invocations }) requires a definition created by defineAgentInvocations()." })
  }
  // SAFETY: bindAgentInvocationsSymbol returns a journal parameterized by the caller runtime config.
  const journal = await bind.call(invocations, context, options) as AgentInvocationJournal<TRuntimeConfig>
  if (journal) logStartedWork(evlogHostRequest(context.request), "agent", { count: "invocations", ids: "invocationIds" }, [journal.id])
  return journal
}

/**
 * Tells if a live run holds the journal claim of an Invocation. Processes that share one journal use it to tell an
 * interrupted record from a record that another process runs. The test takes the claim and releases it at once.
 */
export async function agentInvocationClaimState(invocations: AgentInvocations, id: string): Promise<AgentInvocationClaimState> {
  const read = asBoundAgentInvocations(invocations)[agentInvocationClaimStateSymbol]
  if (typeof read !== "function") {
    throw agentDiagnostics.AGENT_R0627({ message: "[vitehub] defineAgent({ invocations }) requires a definition created by defineAgentInvocations()." })
  }
  return await read.call(invocations, id)
}

/** Fails interrupted invocations in a journal created by defineAgentInvocations(). */
export async function recoverInterruptedAgentInvocations(
  invocations: AgentInvocations,
  options: Parameters<typeof failInterruptedAgentInvocations>[1],
): Promise<number> {
  const recover = asBoundAgentInvocations(invocations)[recoverInterruptedAgentInvocationsSymbol]
  if (typeof recover !== "function") {
    throw agentDiagnostics.AGENT_R0627({ message: "[vitehub] defineAgent({ invocations }) requires a definition created by defineAgentInvocations()." })
  }
  return await recover.call(invocations, options)
}
