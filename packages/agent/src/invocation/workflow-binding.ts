/**
 * How an Agent runs as a durable Workflow: the `agentWorkflow()` binding, the Workflow name and payload, the Agent
 * identity that a Workflow run keeps, and the Invocation snapshot of a Workflow run.
 * A Workflow payload holds only portable values: messages and run ids that a Workflow can serialize.
 * `runAgentAsWorkflow()` and `getAgentWorkflowHandle()` stay in `index.ts`, because they call the Invocation engine.
 * The code that holds a Workflow handle also stays there. A `@vite-hub/workflow` type in this module adds an import of
 * that optional package to the published types.
 */
import { agentEnvIdentity, createAgentEnvIdentity } from "../internal/env-identity.ts"
import { agentInvocationName } from "../internal/agent-invocation-name.ts"
import { withForgeAccess } from "../internal/forge-access.ts"
import { readDiscoveredAgentIdentity, readDiscoveredAgentName } from "../internal/discovered-agent-name.ts"
import { agentParentNames } from "../internal/agent-definition-identity.ts"
import { isRuntimeObject } from "../internal/runtime-type.ts"
import { cloneWorkflowJsonValue, workflowBytesToBase64 } from "../internal/workflow-portability.ts"
import { agentChannelDeliveryWorkflowContextKey, isAgentChannelDeliveryWorkflowBinding } from "../internal/channel-delivery.ts"
import type { AgentInvocationSnapshot } from "../agent-invocation.ts"
import type { ParsedAgentMessageMetaState } from "../internal/message-meta.ts"
import { retainedUserMessages } from "../internal/input-attachments.ts"
import { type Message, materializeMessageAttachmentData, isAttachmentPart, isAttachmentBlob, isArrayBufferValue, isUint8ArrayValue } from "../messages.ts"
import { agentInvokerInputReplayProvenance, portableResolvedAgentInvokerInput } from "../invoker.ts"
import { requireAgentWorkflowContextKey } from "../internal/final-channel-output.ts"
import { agentDiagnostics } from "../agent-diagnostics.ts"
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
import { baseAgentDriverKind } from "../definition/base-agent-keys.ts"

export interface AgentWorkflowInvocationPayload<CALL_OPTIONS = unknown> {
  agentIdentity?: AgentRuntimeContext["agentIdentity"]
  journalAgentName?: string
  invocationClaimToken?: string
  capabilities?: Record<string, boolean>
  input?: AgentRunInput<CALL_OPTIONS>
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
  resolvedInvoker?: boolean
  resolvedInvokerReplay?: ReturnType<typeof agentInvokerInputReplayProvenance>
  run?: Partial<AgentRunMetadata>
  trace?: AgentRuntimeContext["trace"]
  runtime?: AgentRuntimeContext["runtime"]
  runtimeConfig?: AgentRuntimeConfig
}
export interface AgentWorkflowRun<TOutput = unknown> {
  error?: { code?: string, message: string, name?: string }
  id: string
  metadata?: unknown
  payload?: unknown
  provider: string
  result?: TOutput
  status: "cancelled" | "completed" | "failed" | "queued" | "running" | "unknown"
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
  // Every Invocation of an Agent with a github() Channel App gets its forge access. A caller's forge access stays.
  context = withForgeAccess(agent.channels, context)
  // Only reuse identity for the same Definition. An unnamed child cannot inherit its parent's grants.
  const owner = context[agentIdentityOwner]
  if (owner === agent) return context
  // A caller outside the host routes, such as a developer route, runs a discovered Agent with its host identity.
  const hostIdentity = owner || context.agentIdentity ? undefined : readDiscoveredAgentIdentity(agent)
  if (hostIdentity) context = { ...context, agentIdentity: hostIdentity }
  // Keep host discovery separate from the identity minted for Connection access.
  const discovered = hostDiscovered(context)
  context = { ...context, [agentWorkflowDiscovery]: discovered }
  const name = agent.name || readDiscoveredAgentName(agent)
  if (!name) return { ...context, agentIdentity: !owner ? context.agentIdentity : undefined, [agentIdentityOwner]: agent, [agentEnvIdentity]: undefined }
  const parents = agentParentNames(agent, name)
  const envIdentity = createAgentEnvIdentity({ ...(!owner ? context.agentIdentity : {}), name }, name, parents)
  return {
    ...context,
    // Host identity controls routing and attribution; Env authority belongs to the Definition.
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
  const generatedPrefix = "vitehub-invalid-"
  if (/^[a-zA-Z0-9_][a-zA-Z0-9-_]{0,99}$/.test(runId) && !runId.startsWith(generatedPrefix)) return runId
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(runId))
  return `${generatedPrefix}${Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")}`
}

async function portableWorkflowMessages(messages: Message[], optionalImage?: (message: Message) => boolean): Promise<Message[]> {
  const materialized = await materializeMessageAttachmentData(messages, optionalImage)
  return await Promise.all(materialized.map(async message => ({
    ...message,
    parts: await Promise.all(message.parts.map(async (part) => {
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      if (!isAttachmentPart(part)) return cloneWorkflowJsonValue(part) as typeof part
      let data = part.data
      if (isAttachmentBlob(data)) data = new Uint8Array(await data.arrayBuffer())
      if (isArrayBufferValue(data)) data = new Uint8Array(data)
      const portable = isUint8ArrayValue(data)
        ? { ...part, data: `data:${part.mediaType};base64,${workflowBytesToBase64(data)}` }
        : part
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      return cloneWorkflowJsonValue(portable) as typeof part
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
    // State adapters may return RPC objects; only the lock fields cross runtimes.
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
  // Validate and detach the complete payload before it crosses a durable State
  // or Workflow boundary. Materializing messages alone would still allow
  // context and call options to be silently coerced by JSON persistence.
  // SAFETY: cloneWorkflowJsonValue preserves the normalized AgentRunInput shape while rejecting non-JSON values.
  return cloneWorkflowJsonValue(workflowInput) as AgentRunInput<CALL_OPTIONS>
}

/** The Agent Dev Loop marks the copy of an Agent whose `run` runs a Workspace command instead of the Driver. */
const workspaceCommandRun = Symbol.for("vitehub.agentWorkspaceCommandRun")

/**
 * An Agent with `driver: "external"` runs outside the app. Fail before ViteHub writes an activity or a journal record.
 * A Dev Loop Workspace command (`vitehub agent dev "!cmd"`) does not start the Driver, so it can still use the Workspace.
 */
export function assertAgentRunsInApp(agent: unknown, context: Pick<AgentRuntimeContext, "agentIdentity">): void {
  if (!hasAgentDefinition(agent) || Reflect.get(agent, workspaceCommandRun) === true) return
  // SAFETY: defineBaseAgent sets this private Driver kind on every Agent Definition.
  if ((agent as { [baseAgentDriverKind]?: AgentDriverKind })[baseAgentDriverKind] !== "external") return
  throw agentDiagnostics.AGENT_EXTERNAL_DRIVER_RUN({ agent: agentInvocationName(agent, context) ?? "agent" })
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

export function agentInvocationSnapshotFromWorkflow<TOutput>(
  run: AgentWorkflowRun<TOutput>,
): AgentInvocationSnapshot<TOutput> | undefined {
  const status = run.status === "queued"
    ? "pending"
    : run.status === "unknown"
      ? undefined
      : run.status
  if (!status) return undefined
  return {
    ...(run.status === "failed" && run.error !== undefined ? { error: run.error } : {}),
    id: run.id,
    ...(run.result !== undefined ? { output: run.result } : {}),
    status,
  }
}

export function workflowOperationOutcome(error: unknown): "unsupported" | "unavailable" {
  return typeof error === "object"
    && error !== null
    && "code" in error
    // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
    && (error as { code?: unknown }).code === "WORKFLOW_OPERATION_UNSUPPORTED"
    ? "unsupported"
    : "unavailable"
}
