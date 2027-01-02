/**
 * How an Agent runs as a durable Workflow: the `agentWorkflow()` binding, the Workflow name and payload, the Agent
 * identity that a Workflow run keeps, and the Invocation snapshot of a Workflow run or of a journal record.
 * A Workflow payload holds only portable values: messages and run ids that a Workflow can serialize.
 * `runAgentAsWorkflow()` and `getAgentWorkflowHandle()` stay in `index.ts`, because they call the Invocation engine.
 * The code that holds a Workflow handle also stays there. A `@vite-hub/workflow` type in this module adds an import of
 * that optional package to the published types.
 */
import { agentEnvIdentity, createAgentEnvIdentity } from "../internal/env-identity.ts"
import { agentInvocationName } from "../internal/agent-invocation-name.ts"
import { withForgeAccess } from "../internal/forge-access-key.ts"
import { readDiscoveredAgentIdentity, readDiscoveredAgentName } from "../internal/discovered-agent-name.ts"
import { agentParentNames } from "../internal/agent-definition-identity.ts"
import { isRuntimeObject } from "../internal/runtime-type.ts"
import { bytesToBase64 } from "@vite-hub/internal/base64"
import { cloneWorkflowJsonValue } from "../internal/workflow-portability.ts"
import { agentChannelDeliveryWorkflowContextKey, isAgentChannelDeliveryWorkflowBinding } from "../internal/channel-delivery.ts"
import type { AgentInvocationSnapshot, AgentInvocationStatus } from "../agent-invocation.ts"
import { agentInvocationResultText, type AgentInvocationRecord } from "../invocations.ts"
import type { ParsedAgentMessageMetaState } from "../internal/message-meta.ts"
import { retainedUserMessages } from "../internal/input-attachments.ts"
import { type Message, materializeMessageAttachmentData, isAttachmentPart, isAttachmentBlob, isArrayBufferValue, isUint8ArrayValue } from "../messages.ts"
import { agentInvokerInputReplayProvenance, portableResolvedAgentInvokerInput } from "../invoker.ts"
import { requireAgentWorkflowContextKey } from "../internal/final-channel-output.ts"
import { agentDiagnostics } from "../runtime-diagnostics.ts"
import type {
  AgentRuntimeContext,
  AgentRunInput,
  AgentRunMetadata,
  AgentRuntimeConfig,
  AgentRunResult,
  AgentWorkflowRuntimeBinding,
  AgentInput,
  AgentDefinition,
  AgentDriverKind,
} from "../types.ts"
import { baseAgentDriver, baseAgentDriverKind } from "../definition/base-agent-keys.ts"

export interface AgentWorkflowPayloadFields<CALL_OPTIONS> {
  journalAgentName?: string
  invocationClaimToken?: string
  capabilities?: Record<string, boolean>
  input?: AgentRunInput<CALL_OPTIONS>
  /** Whether the caller passed an abortSignal. A recovery payload leaves it out. */
  callerAbortSignal?: boolean
  parsedInputData?: boolean
  invocationRecovery?: {
    agentName?: string
    runId: string
    sourceRunId: string
    workflowName: string
  }
  requestUrl?: string
  parsedMessageMeta?: ParsedAgentMessageMetaState
  /** Set when the input had a resolved Invoker. */
  resolvedInvokerReplay?: ReturnType<typeof agentInvokerInputReplayProvenance>
  run?: Partial<AgentRunMetadata>
  trace?: AgentRuntimeContext["trace"]
  runtimeConfig?: AgentRuntimeConfig
}

export interface AgentWorkflowInvocationPayload<CALL_OPTIONS = unknown> extends AgentWorkflowPayloadFields<CALL_OPTIONS> {
  agentIdentity?: AgentRuntimeContext["agentIdentity"]
  runtime?: AgentRuntimeContext["runtime"]
}

export interface AgentWorkflowRun<TOutput = unknown> {
  error?: { code?: string, message: string, name?: string }
  id: string
  metadata?: unknown
  payload?: unknown
  driver: string
  result?: TOutput
  status: "cancelled" | "completed" | "failed" | "paused" | "queued" | "running" | "unknown" | "waiting"
}
export type AgentWorkflowOutput<TOutput> = TOutput extends Response ? AgentRunResult : TOutput | AgentRunResult
export const agentWorkflowNames: Set<string> = new Set<string>()
export const agentIdentityOwner: unique symbol = Symbol("vitehub.agentIdentityOwner")
const agentWorkflowDiscovery: unique symbol = Symbol("vitehub.agentWorkflowDiscovery")
type IdentityRuntimeContext<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> = AgentRuntimeContext<TRuntimeConfig> & {
  [agentIdentityOwner]?: object
  [agentWorkflowDiscovery]?: boolean
  [agentEnvIdentity]?: AgentRuntimeContext["agentIdentity"]
}

interface DefaultAgentWorkflowRuntimeBinding extends AgentWorkflowRuntimeBinding {
  discoveryDefault: true
}

export function withAgentIdentityOwner<TRuntimeConfig extends AgentRuntimeConfig>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>>,
  context: IdentityRuntimeContext<TRuntimeConfig>,
): IdentityRuntimeContext<TRuntimeConfig> {
  context = withForgeAccess(agent.channels, context)
  const owner = context[agentIdentityOwner]
  if (owner === agent) return context
  const hostIdentity = owner || context.agentIdentity ? undefined : readDiscoveredAgentIdentity(agent)
  if (hostIdentity) context = { ...context, agentIdentity: hostIdentity }
  const discovered = hostDiscovered(context)
  context = { ...context, [agentWorkflowDiscovery]: discovered }
  const name = agent.name || readDiscoveredAgentName(agent)
  if (!name) return { ...context, agentIdentity: !owner ? context.agentIdentity : undefined, [agentIdentityOwner]: agent, [agentEnvIdentity]: undefined }
  const parents = agentParentNames(agent, name)
  const envIdentity = createAgentEnvIdentity({ ...(!owner ? context.agentIdentity : {}), name }, name, parents)
  return {
    ...context,
    agentIdentity: !owner && context.agentIdentity
      ? createAgentEnvIdentity(context.agentIdentity, name, parents)
      : agent.name ? envIdentity : undefined,
    [agentEnvIdentity]: envIdentity,
    [agentIdentityOwner]: agent,
  }
}

export function hasAgentDefinition(value: unknown): value is AgentDefinition {
  return typeof value === "object"
    && value !== null
    && "resolve" in value
    // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
    && typeof (value as { resolve?: unknown }).resolve === "function"
}

export function resolveAgentWorkflowRuntimeBinding<
  TRuntimeConfig extends AgentRuntimeConfig,
>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>>,
): AgentWorkflowRuntimeBinding | undefined {
  if (!hasAgentDefinition(agent)) return undefined
  return agent.runtime && agent.runtime.kind === "workflow" ? agent.runtime : undefined
}

/** Whether the host discovered the running Agent, so its Workflow name selects the discovered Workflow. */
export function hostDiscovered(context: IdentityRuntimeContext): boolean {
  return context[agentWorkflowDiscovery] ?? Boolean(context.agentIdentity)
}

export function canDispatchAgentWorkflow(
  binding: AgentWorkflowRuntimeBinding | undefined,
  context: IdentityRuntimeContext,
): binding is AgentWorkflowRuntimeBinding {
  return Boolean(binding && (!("discoveryDefault" in binding) || (hostDiscovered(context) && context.agentIdentity)))
}

export function resolveAgentWorkflowName<TRuntimeConfig extends AgentRuntimeConfig>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>>,
  binding: AgentWorkflowRuntimeBinding,
  context: AgentRuntimeContext<TRuntimeConfig>,
): string {
  const definition = hasAgentDefinition(agent) ? agent : undefined
  const name = binding.name || ("discoveryDefault" in binding ? context.agentIdentity?.name : definition?.name || context.agentIdentity?.name)
  if (name) return name
  throw agentDiagnostics.AGENT_R0421({ message: "[vitehub] Agent runtime agentWorkflow() requires a name when invoked directly. A stable Workflow Definition target requires agentWorkflow(\"name\")." })
}

export async function portableAgentWorkflowRunId(runId: string): Promise<string> {
  const generatedPrefix = "vitehub-run-"
  if (/^[a-zA-Z0-9_][a-zA-Z0-9-_]{0,99}$/.test(runId) && !runId.startsWith(generatedPrefix)) return runId
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(runId))
  return `${generatedPrefix}${Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")}`
}

function cloneWorkflowMessagePart<T>(part: T): T {
  // SAFETY: cloneWorkflowJsonValue preserves the normalized Message part structure after JSON cloning.
  return cloneWorkflowJsonValue(part) as T
}

async function portableWorkflowMessages(messages: Message[], optionalImage?: (message: Message) => boolean): Promise<Message[]> {
  const materialized = await materializeMessageAttachmentData(messages, optionalImage)
  return await Promise.all(materialized.map(async message => ({
    ...message,
    parts: await Promise.all(message.parts.map(async (part) => {
      if (!isAttachmentPart(part)) return cloneWorkflowMessagePart(part)
      let data = part.data
      if (isAttachmentBlob(data)) data = new Uint8Array(await data.arrayBuffer())
      if (isArrayBufferValue(data)) data = new Uint8Array(data)
      const portable = isUint8ArrayValue(data)
        ? { ...part, data: `data:${part.mediaType};base64,${bytesToBase64(data)}` }
        : part
      return cloneWorkflowMessagePart(portable)
    })),
  })))
}

export async function portableAgentWorkflowInput<CALL_OPTIONS>(input: AgentRunInput<CALL_OPTIONS>, messageId?: string): Promise<AgentRunInput<CALL_OPTIONS>> {
  const workflowInput = { ...portableResolvedAgentInvokerInput(input) }
  delete workflowInput.abortSignal
  if (input.context?.[requireAgentWorkflowContextKey] === true) delete workflowInput.timeout
  const delivery = workflowInput.context?.[agentChannelDeliveryWorkflowContextKey]
  if (workflowInput.messages) {
    const messages = workflowInput.messages
    const currentIndex = messageId ? messages.findIndex(message => message.id === messageId) : messages.findLastIndex(message => message.role === "user")
    const history = new Set<Message>()
    if (isAgentChannelDeliveryWorkflowBinding(delivery) && delivery.state === "chat" && currentIndex > 0) {
      const queued = new Set(retainedUserMessages(messages, messageId))
      for (const message of messages.slice(0, currentIndex)) {
        if (message.role === "user" && !queued.has(message)) history.add(message)
      }
    }
    workflowInput.messages = await portableWorkflowMessages(messages, message => history.has(message))
  }
  if (workflowInput.message && typeof workflowInput.message !== "string") [workflowInput.message] = await portableWorkflowMessages([workflowInput.message])
  if (Array.isArray(workflowInput.prompt)) workflowInput.prompt = await portableWorkflowMessages(workflowInput.prompt)
  if (isAgentChannelDeliveryWorkflowBinding(delivery) && isRuntimeObject(delivery.steer) && isRuntimeObject(delivery.steer.lock)) {
    const { lock } = delivery.steer
    workflowInput.context = {
      ...workflowInput.context,
      [agentChannelDeliveryWorkflowContextKey]: {
        ...delivery,
        steer: {
          ...delivery.steer,
          lock: { expiresAt: lock.expiresAt, threadId: lock.threadId, token: lock.token },
        },
      },
    }
  }
  // SAFETY: cloneWorkflowJsonValue preserves the normalized AgentRunInput shape while rejecting non-JSON values.
  return cloneWorkflowJsonValue(workflowInput) as AgentRunInput<CALL_OPTIONS>
}

const workspaceCommandRun = Symbol.for("vitehub.agentWorkspaceCommandRun")

/** The external Driver of an Agent that runs outside the app, with the `runner` that runs it. */
export function externalAgentDriver(agent: unknown): { runner?: string } | undefined {
  if (!hasAgentDefinition(agent)) return
  // SAFETY: defineBaseAgent sets these private Driver fields on every Agent Definition.
  const { [baseAgentDriver]: driver, [baseAgentDriverKind]: kind } = agent as { [baseAgentDriver]?: { runner?: string }, [baseAgentDriverKind]?: AgentDriverKind }
  return kind === "external" ? { runner: driver?.runner } : undefined
}

/**
 * An Agent with `driver: "external"` runs outside the app. Fail before ViteHub writes an activity or a journal record.
 * A Dev Loop Workspace command (`vitehub agent dev "!cmd"`) does not start the Driver, so it can still use the Workspace.
 */
export function assertAgentRunsInApp(agent: unknown, context: Pick<AgentRuntimeContext, "agentIdentity">): void {
  const driver = externalAgentDriver(agent)
  if (!driver || !hasAgentDefinition(agent) || Reflect.get(agent, workspaceCommandRun) === true) return
  const name = agentInvocationName(agent, context) ?? "agent"
  if (driver.runner) throw agentDiagnostics.AGENT_RUNNER_RUN({ agent: name, runner: driver.runner })
  throw agentDiagnostics.AGENT_EXTERNAL_DRIVER_RUN({ agent: name })
}

/** Run the Agent as a durable Workflow, optionally with a named Workflow definition. */
export function agentWorkflow(name?: string): AgentWorkflowRuntimeBinding {
  return {
    kind: "workflow",
    ...(name ? { name } : {}),
  }
}

export function defaultAgentWorkflowRuntime(): DefaultAgentWorkflowRuntimeBinding {
  return { discoveryDefault: true, kind: "workflow" }
}

function agentInvocationStatusFromWorkflow(status: AgentWorkflowRun["status"]): AgentInvocationStatus | undefined {
  switch (status) {
    case "queued": return "pending"
    case "paused":
    case "waiting": return "running"
    case "unknown": return undefined
    default: return status
  }
}

export function agentInvocationSnapshotFromWorkflow<TOutput>(
  run: AgentWorkflowRun<TOutput>,
): AgentInvocationSnapshot<TOutput> | undefined {
  const status = agentInvocationStatusFromWorkflow(run.status)
  if (!status) return undefined
  return {
    ...(run.status === "failed" && run.error !== undefined ? { error: run.error } : {}),
    id: run.id,
    ...(run.result !== undefined ? { output: run.result } : {}),
    status,
  }
}

/**
 * The snapshot of a turn that has a journal record and no Workflow run. The output has the final text and the
 * structured output of the `agent.invocation.finish` observation, when the journal keeps them.
 */
export function agentInvocationSnapshotFromJournal(
  id: string,
  record: Pick<AgentInvocationRecord, "error" | "observations" | "status">,
): AgentInvocationSnapshot<AgentRunResult> {
  const snapshot = {
    ...(record.error ? { error: record.error } : {}),
    id,
    status: record.status,
  }
  if (record.status !== "completed") return snapshot
  const text = agentInvocationResultText(record)
  const output = record.observations.findLast(observation => observation.name === "agent.invocation.finish")?.attributes?.["result.output"]
  if (text === undefined && output === undefined) return snapshot
  return {
    ...snapshot,
    output: { ...(output !== undefined ? { output } : {}), ...(text !== undefined ? { text } : {}) },
  }
}

export function workflowOperationOutcome(error: unknown): "unsupported" | "unavailable" {
  return typeof error === "object"
    && error !== null
    && "code" in error
    && error.code === "WORKFLOW_OPERATION_UNSUPPORTED"
    ? "unsupported"
    : "unavailable"
}
