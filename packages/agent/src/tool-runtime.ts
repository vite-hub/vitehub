import { pluginDiagnostics } from "./plugin-diagnostics.ts"
import { agentDiagnostics } from "./runtime-diagnostics.ts"
import { executionBudgetCharged, executionBudgetHandledBy, executionBudgetOverride, isExecutionBudgetHandled, markExecutionBudgetHandled } from "@vite-hub/runtime/internal/execution-budget"
import {
  formatRuntimeDiagnosticError,
  resolveCapabilityPolicy,
  ViteHubError,
} from "@vite-hub/runtime"
import type { ExecutionBudget } from "@vite-hub/runtime"
import { defineGrant, type Grant } from "@vite-hub/runtime/internal/grant"

import type { PluginHookTurn } from "./internal/plugin-hooks.ts"
import { isAsyncIterable } from "./internal/stream-result.ts"
import type { AgentStepLog } from "./internal/step-log.ts"
import { invocationDiagnostics } from "./invocation-diagnostics.ts"
import type {
  AgentRuntimeContext,
  AgentToolDefinition,
  AgentToolExecutionContext,
  AgentToolPolicyDecision,
  AgentToolSchema,
  AgentToolSet,
  AgentToolStepItem,
} from "./types.ts"

const approvalPreservingExecutorOwners = new WeakMap<Function, AgentToolPolicyOwner | null>()
const budgetWrappedExecutors = new WeakMap<object, (...args: unknown[]) => unknown>()
const maxModelRuntimeDecisions = 256

function wrapPropertyDescriptor(
  key: PropertyKey,
  descriptor: PropertyDescriptor,
  tool: unknown,
  bindExecute: boolean,
): PropertyDescriptor | undefined {
  const bindMethod = bindExecute && key === "execute"
  if (descriptor.get || descriptor.set) {
    return {
      ...descriptor,
      get: descriptor.get ? () => {
        const value: unknown = descriptor.get!.call(tool)
        return bindMethod && typeof value === "function" ? value.bind(tool) : value
      } : undefined,
      set: descriptor.set ? (value: unknown) => { descriptor.set!.call(tool, value) } : undefined,
    }
  }
  if (bindMethod && typeof descriptor.value === "function") {
    return { ...descriptor, value: descriptor.value.bind(tool) }
  }
}

function assignOwnProperty(
  target: Record<PropertyKey, unknown>,
  key: PropertyKey,
  descriptor: PropertyDescriptor,
  plainPrototype: boolean,
): void {
  if (plainPrototype
    && descriptor.configurable
    && descriptor.enumerable
    && descriptor.writable
    && !descriptor.get
    && !descriptor.set
    && key !== "__proto__") {
    target[key] = descriptor.value
    return
  }
  Object.defineProperty(target, key, descriptor)
}

function copyWithOverrides<T extends object, Overrides extends object>(tool: T, overrides: Overrides, bindExecute: boolean): Omit<T, keyof Overrides> & Overrides {
  const prototype: object | null = Object.getPrototypeOf(tool)
  const plainPrototype = prototype === Object.prototype || prototype === null
  // SAFETY: The copy receives every own descriptor and override before returning as the copied tool shape.
  const copied = (prototype === Object.prototype ? {} : Object.create(prototype)) as Record<PropertyKey, unknown>
  if (plainPrototype) {
    for (const key of Reflect.ownKeys(tool)) {
      if (Object.hasOwn(overrides, key)) continue
      const descriptor = Object.getOwnPropertyDescriptor(tool, key)
      if (!descriptor) continue
      assignOwnProperty(copied, key, wrapPropertyDescriptor(key, descriptor, tool, bindExecute) ?? descriptor, true)
    }
  }
  else {
    const seen = new Set<PropertyKey>()
    for (let owner: object | null = tool; owner && owner !== Object.prototype; owner = Object.getPrototypeOf(owner)) {
      const isOwn = owner === tool
      for (const key of Reflect.ownKeys(owner)) {
        if (seen.has(key)) continue
        seen.add(key)
        if (Object.hasOwn(overrides, key)) continue
        const descriptor = Object.getOwnPropertyDescriptor(owner, key)
        if (!descriptor) continue
        const wrapped = wrapPropertyDescriptor(key, descriptor, tool, bindExecute)
        if (wrapped) Object.defineProperty(copied, key, wrapped)
        else if (isOwn) Object.defineProperty(copied, key, descriptor)
      }
    }
  }
  for (const key of Reflect.ownKeys(overrides)) {
    const descriptor = Object.getOwnPropertyDescriptor(overrides, key)
    if (descriptor) assignOwnProperty(copied, key, descriptor, plainPrototype)
  }
  const handledBudget = executionBudgetHandledBy(tool)
  if (handledBudget) markExecutionBudgetHandled(copied, handledBudget)
  const policyOwner = agentToolPolicyOwners.get(tool)
  const overrideExecute = Object.getOwnPropertyDescriptor(overrides, "execute")?.value
  if (policyOwner && (!Object.hasOwn(overrides, "execute") || (typeof overrideExecute === "function" && approvalPreservingExecutorOwners.get(overrideExecute) === policyOwner))) {
    agentToolPolicyOwners.set(copied, policyOwner)
  }
  // SAFETY: The copy carries every own descriptor of the tool and every override, which is the Omit and Overrides intersection.
  return copied as Omit<T, keyof Overrides> & Overrides
}

export function copyToolWithOverrides<T extends object, Overrides extends object>(tool: T, overrides: Overrides): Omit<T, keyof Overrides> & Overrides {
  return copyWithOverrides(tool, overrides, true)
}

export function copyToolMetadataWithOverrides(metadata: Record<string, unknown>, overrides: Record<string, unknown>): Record<string, unknown> {
  return copyWithOverrides(metadata, overrides, false)
}

function isAgentToolDefinition(value: unknown): value is AgentToolDefinition {
  return typeof value === "object" && value !== null && "name" in value && typeof (value as { name?: unknown }).name === "string"
}

interface AgentToolPolicyOwner {
  readonly toolName: string
}

interface AgentToolApprovalBinding {
  input: unknown
  policy: AgentToolPolicyOwner
  requestId: string
  toolName: string
}

const pendingToolApproval = defineGrant("vitehub.agent.pending-tool-approval", (binding: AgentToolApprovalBinding) => binding)
const toolApproval = defineGrant("vitehub.agent.tool-approval", (binding: AgentToolApprovalBinding) => binding)

/** Proof that the user approved one tool call that a tool policy held for approval. */
export type AgentToolApprovalGrant = Grant<"vitehub.agent.tool-approval"> & { readonly requestId: string, readonly toolName: string }

const agentToolPolicyOwners = new WeakMap<object, AgentToolPolicyOwner>()
const toolApprovalGrantContextKey: unique symbol = Symbol("vitehub.agent.tool-approval-grant")

type AgentToolApprovalExecutionContext = AgentToolExecutionContext & { [toolApprovalGrantContextKey]?: AgentToolApprovalGrant }
const toolExecutionBudgetKey: unique symbol = Symbol("vitehub.agent.tool-execution-budget")
type BudgetedToolExecutionContext = AgentToolExecutionContext & { [toolExecutionBudgetKey]?: ExecutionBudget }
const toolCallStartKey: unique symbol = Symbol("vitehub.agent.tool-call-start")
type LoggedToolExecutionContext = AgentToolExecutionContext & { [toolCallStartKey]?: () => Promise<void> }

/**
 * Create a single-use grant for an approval request that a tool policy issued.
 * Returns `undefined` when the request was not issued by a policy or already has a grant.
 */
export function approveAgentToolRequest(request: unknown): AgentToolApprovalGrant | undefined {
  if (request === null || typeof request !== "object") return
  const pending = pendingToolApproval.attached(request)
  if (!pending) return
  const binding = pendingToolApproval.consume(pending)
  return toolApproval.issue(binding, { requestId: binding.requestId, toolName: binding.toolName })
}

/** Run the approved call once. The grant supplies the approved input, so the caller cannot change it. */
export async function executeApprovedAgentTool(
  tool: AgentToolDefinition,
  grant: AgentToolApprovalGrant,
  context: AgentToolExecutionContext = {},
): Promise<unknown> {
  const binding = toolApproval.check(grant)
  if (!binding || binding.toolName !== tool.name || agentToolPolicyOwners.get(tool) !== binding.policy || !tool.execute) {
    throw new ViteHubError("APPROVAL_REQUIRED", `[vitehub:runtime] Approval grant is not valid for "${tool.name}".`, {
      details: { capability: tool.name },
    })
  }
  const approvedContext: AgentToolApprovalExecutionContext = { ...context, [toolApprovalGrantContextKey]: grant }
  const execute = budgetWrappedExecutors.get(tool) ?? tool.execute
  return await execute.call(tool, binding.input, approvedContext)
}

function consumeToolApprovalGrant(policy: AgentToolPolicyOwner, toolName: string, input: unknown, context: AgentToolApprovalExecutionContext | undefined): boolean {
  const grant = context?.[toolApprovalGrantContextKey]
  const binding = toolApproval.check(grant)
  if (!grant || !binding || binding.policy !== policy || binding.toolName !== toolName || binding.input !== input) return false
  toolApproval.consume(grant)
  return true
}

function isPureJsonValue(value: unknown, ancestors: object[], budget: { remaining: number }): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true
  if (typeof value === "number") return Number.isFinite(value) && !Object.is(value, -0)
  if (typeof value !== "object") return false
  if (--budget.remaining < 0 || ancestors.includes(value)) return false
  let prototype: unknown
  try {
    prototype = Object.getPrototypeOf(value)
  }
  catch {
    return false
  }
  if (prototype === Array.prototype && Array.isArray(value)) {
    if ("toJSON" in value || Object.keys(value).length !== value.length) return false
    ancestors.push(value)
    for (let index = 0; index < value.length; index++) {
      if (!(index in value) || !isPureJsonValue(value[index], ancestors, budget)) {
        ancestors.pop()
        return false
      }
    }
    ancestors.pop()
    return true
  }
  if (prototype === Object.prototype) {
    if ("toJSON" in value) return false
    ancestors.push(value)
    // SAFETY: Plain objects with Object.prototype can be indexed by their own enumerable string keys.
    const record = value as Record<string, unknown>
    for (const key in record) {
      if (!Object.hasOwn(record, key)) continue
      if (!isPureJsonValue(record[key], ancestors, budget)) {
        ancestors.pop()
        return false
      }
    }
    ancestors.pop()
    return true
  }
  return false
}

export function toJsonCompatibleValue(value: unknown): unknown {
  if (value === undefined || value === null) return null
  if (typeof value === "string" || typeof value === "boolean") return value
  if (typeof value === "number") return Number.isFinite(value) ? (value === 0 ? 0 : value) : null
  if (typeof value === "bigint" || typeof value === "function" || typeof value === "symbol") return String(value)
  try {
    if (isPureJsonValue(value, [], { remaining: 10_000 })) return value
    return JSON.parse(JSON.stringify(value))
  }
  catch {
    return String(value)
  }
}

function createApprovalRequest(name: string, input: unknown, reason?: string) {
  return {
    capability: name,
    id: `approval_${name}_${Math.random().toString(36).slice(2, 10)}`,
    input,
    reason,
    state: "awaiting-approval" as const,
  }
}

function createToolPolicyBinding(tool: AgentToolDefinition, execute: NonNullable<AgentToolDefinition["execute"]>) {
  const policy = tool.policy!
  const policyOwner: AgentToolPolicyOwner = Object.freeze({ toolName: tool.name })
  const decide = async (input: unknown): Promise<AgentToolPolicyDecision> => typeof policy === "function"
    ? await policy({
        name: tool.name,
        input,
      })
    : await resolveCapabilityPolicy(policy, {
        capability: tool.name,
        input,
        operation: "tool.execute",
      })
  const modelRuntimeDecisions = new Map<string, { decision: AgentToolPolicyDecision, input: unknown }>()
  const toolNeedsApproval = (tool as { needsApproval?: unknown }).needsApproval
  const needsApproval = async (input: unknown, options?: { toolCallId?: string }): Promise<boolean> => {
    const decision = await decide(input)
    if (options?.toolCallId) {
      modelRuntimeDecisions.delete(options.toolCallId)
      modelRuntimeDecisions.set(options.toolCallId, { decision, input })
      if (modelRuntimeDecisions.size > maxModelRuntimeDecisions) modelRuntimeDecisions.delete(modelRuntimeDecisions.keys().next().value!)
    }
    if (decision === "require-approval") return true
    if (typeof toolNeedsApproval === "function") return Boolean(await toolNeedsApproval.call(tool, input, options))
    return toolNeedsApproval === true
  }
  const modelRuntimeDecision = (input: unknown, context?: AgentToolExecutionContext): AgentToolPolicyDecision | undefined => {
    const toolCallId = context?.toolCallId
    const decided = toolCallId ? modelRuntimeDecisions.get(toolCallId) : undefined
    if (!toolCallId || !decided || decided.input !== input) return
    modelRuntimeDecisions.delete(toolCallId)
    return decided.decision === "require-approval" ? "allow" : decided.decision
  }

  const approvalExecute = async (input: unknown, context?: AgentToolExecutionContext) => {
    if (!consumeToolApprovalGrant(policyOwner, tool.name, input, context)) {
      const decision = modelRuntimeDecision(input, context) ?? await decide(input)

      if (decision === "deny") {
        throw new ViteHubError("CAPABILITY_DENIED", `[vitehub:runtime] Capability "${tool.name}" was denied.`, {
          details: { capability: tool.name },
        })
      }
      if (decision === "require-approval") {
        const approvedInput = structuredClone(input)
        const approvalRequest = createApprovalRequest(tool.name, structuredClone(approvedInput))
        pendingToolApproval.attach(approvalRequest, pendingToolApproval.issue({ input: approvedInput, policy: policyOwner, requestId: approvalRequest.id, toolName: tool.name }))
        throw new ViteHubError("APPROVAL_REQUIRED", `[vitehub:runtime] Approval is required for "${tool.name}".`, {
          cause: approvalRequest,
          details: { capability: tool.name, requestId: approvalRequest.id },
          requestId: approvalRequest.id,
        })
      }
      if (decision === "retryable-failure") {
        throw agentDiagnostics.AGENT_R0003({ name: tool.name })
      }
    }

    context?.abortSignal?.throwIfAborted()
    // SAFETY: Only withAgentToolReplay() sets this key, to a function that records the start of the call.
    await (context as LoggedToolExecutionContext | undefined)?.[toolCallStartKey]?.()
    const budget = (context as BudgetedToolExecutionContext | undefined)?.[toolExecutionBudgetKey]
    if (budget) budget.recordToolCall()
    const chargedContext = executionBudgetHandledBy(tool) && budget
      ? { ...context, [executionBudgetCharged]: true }
      : context
    return await execute.call(tool, input, chargedContext)
  }
  approvalPreservingExecutorOwners.set(approvalExecute, policyOwner)
  return { execute: approvalExecute, needsApproval, policyOwner }
}

function withToolPolicy(tool: AgentToolDefinition): AgentToolDefinition {
  if (!tool.policy || typeof tool.execute !== "function" || agentToolPolicyOwners.has(tool)) {
    return tool
  }

  const binding = createToolPolicyBinding(tool, tool.execute)
  const wrapped = copyToolWithOverrides(tool, { execute: binding.execute, needsApproval: binding.needsApproval })
  agentToolPolicyOwners.set(wrapped, binding.policyOwner)
  return wrapped
}

export function applyAgentToolPolicies<TTools extends Record<string, unknown>>(tools: TTools | undefined): TTools | undefined {
  if (!tools || typeof tools !== "object") {
    return tools
  }

  let changed = false
  const next: Record<string, unknown> = {}
  for (const [name, tool] of Object.entries(tools)) {
    const resolved = isAgentToolDefinition(tool) ? withToolPolicy(tool) : tool
    if (resolved !== tool) changed = true
    next[name] = resolved
  }
  // SAFETY: Each policy-wrapped entry keeps the shape of its source tool, so the rebuilt record has the caller's tool set type.
  return changed ? next as TTools : tools
}

async function finalToolOutput(value: unknown): Promise<unknown> {
  if (!isAsyncIterable(value)) return value
  let final: unknown
  for await (const part of value) final = part
  return final
}

export function withJsonCompatibleToolOutputs<TTools extends AgentToolSet>(tools: TTools): TTools {
  if (!tools || typeof tools !== "object") return tools

  let changed = false
  const next: Record<string, AgentToolSet[string]> = {}
  for (const [name, tool] of Object.entries(tools)) {
    if (!tool || typeof tool !== "object" || typeof tool.execute !== "function") {
      next[name] = tool
      continue
    }

    const execute = tool.execute
    const wrappedExecute = async (input: unknown, ...args: unknown[]) => toJsonCompatibleValue(await finalToolOutput(await Reflect.apply(execute, tool, [input, ...args])))
    approvalPreservingExecutorOwners.set(wrappedExecute, agentToolPolicyOwners.get(tool) ?? null)
    next[name] = copyToolWithOverrides(tool, { execute: wrappedExecute })
    changed = true
  }
  // SAFETY: Each key and definition is preserved; execute retains its call signature while normalizing the output.
  return changed ? next as TTools : tools
}

/**
 * Spend the enclosing Invocation's tool-call budget at the final execution seam.
 *
 * Capability tools can be contributed by arbitrary packages, so they cannot all
 * be expected to remember to call the budget themselves. Workspace tools mark
 * their own implementation by object identity so a copied metadata field cannot
 * opt a tool out of the enclosing Invocation budget.
 */
export function withAgentToolExecutionBudget<TTools extends AgentToolSet>(tools: TTools, budget?: ExecutionBudget): TTools {
  if (!budget || !tools || typeof tools !== "object") return tools

  let changed = false
  const next: Record<string, AgentToolSet[string]> = {}
  for (const [name, tool] of Object.entries(tools)) {
    if (!tool || typeof tool !== "object" || typeof tool.execute !== "function" || isExecutionBudgetHandled(tool, budget)) {
      next[name] = tool
      continue
    }

    // SAFETY: The wrapper forwards the caller's arguments as they are, as the other tool wrappers do.
    const execute = budgetWrappedExecutors.get(tool) ?? (tool as { execute: (...args: unknown[]) => unknown }).execute
    const ownedBudget = executionBudgetHandledBy(tool)
    const policyOwner = agentToolPolicyOwners.get(tool)
    const wrappedExecute = async (input: unknown, ...args: unknown[]) => {
      // SAFETY: Tool executors receive the AI SDK execution options as their second argument.
      const executionContext = args[0] as AgentToolExecutionContext | undefined
      if (policyOwner) {
        const budgetContext = { ...executionContext, [toolExecutionBudgetKey]: budget, ...(ownedBudget && ownedBudget !== budget ? { [executionBudgetOverride]: budget } : {}) }
        return await execute.call(tool, input, budgetContext)
      }
      if (ownedBudget && ownedBudget !== budget) {
        return await execute.call(tool, input, { ...executionContext, [executionBudgetOverride]: budget })
      }
      budget.recordToolCall()
      return await execute.call(tool, input, ...args)
    }
    approvalPreservingExecutorOwners.set(wrappedExecute, policyOwner ?? null)
    const wrappedTool = copyToolWithOverrides(tool, { execute: wrappedExecute })
    budgetWrappedExecutors.set(wrappedTool, wrappedExecute)
    next[name] = wrappedTool
    changed = true
  }
  // SAFETY: Each budget-wrapped entry keeps the shape of its source tool, so the rebuilt record has the caller's tool set type.
  return changed ? next as TTools : tools
}

/**
 * Give the tools of a turn the results that its step log holds, and record the calls that run.
 *
 * A call with a recorded end returns that end and runs nothing. A call that an interrupted attempt started
 * runs again only when the tool sets `replay: "safe"`. The start is recorded after the tool policy allowed
 * the call, so a call that the policy stopped is not reported as interrupted. A call that fails after the
 * turn was aborted gets no recorded end, because the abort interrupted it. A tool with a `replay` that is
 * not `"safe"` or `"never"` stops the turn before the model runs, with or without a step log.
 */
export function withAgentToolReplay<TTools extends AgentToolSet>(tools: TTools, log?: AgentStepLog): TTools {
  for (const [name, tool] of Object.entries(tools)) {
    if (tool?.replay !== undefined && tool.replay !== "safe" && tool.replay !== "never") {
      throw agentDiagnostics.AGENT_R0696({ message: `[vitehub] replay of Agent tool "${name}" must be "safe" or "never".` })
    }
  }
  if (!log) return tools

  let changed = false
  const next: Record<string, AgentToolSet[string]> = {}
  for (const [name, tool] of Object.entries(tools)) {
    if (!tool || typeof tool !== "object" || typeof tool.execute !== "function") {
      next[name] = tool
      continue
    }

    const execute = tool.execute
    const safe = tool.replay === "safe"
    const policyOwner = agentToolPolicyOwners.get(tool)
    const wrappedExecute = async (input: unknown, context?: AgentToolExecutionContext) => {
      const call = context?.toolCallId ? log.toolCall(context.toolCallId, safe) : undefined
      if (!call) return await execute.call(tool, input, context)
      if (call.replay) return call.replay()
      if (call.blocked) throw invocationDiagnostics.AGENT_TOOL_CALL_INTERRUPTED({ name })
      let started = false
      const start = async () => {
        await call.start(!safe)
        started = true
      }
      const loggedContext: LoggedToolExecutionContext = { ...context, [toolCallStartKey]: start }
      try {
        if (!policyOwner) await start()
        const output = await finalToolOutput(await execute.call(tool, input, policyOwner ? loggedContext : context))
        await call.finish(output)
        return output
      }
      catch (error) {
        if (started && !context?.abortSignal?.aborted) await call.fail(error)
        throw error
      }
    }
    approvalPreservingExecutorOwners.set(wrappedExecute, policyOwner ?? null)
    next[name] = copyToolWithOverrides(tool, { execute: wrappedExecute })
    changed = true
  }
  // SAFETY: Every tool key and field is preserved; execute returns the output of the tool or its recorded output.
  return changed ? next as TTools : tools
}

/**
 * Run plugin `PreToolUse` before each call and `PostToolUse` after each completed call, both with one `tool_use_id`.
 * `before` throws to deny the call. A call that a tool policy stopped or held for approval, or that the turn aborted,
 * has no completed result, so it gets no `after`. `withContext` puts the `PostToolUse` context in the output, for a
 * Driver that cannot add it to the next step.
 */
export function withPluginToolHooks<TTools extends AgentToolSet | undefined>(
  tools: TTools,
  hooks: Pick<PluginHookTurn, "afterTool" | "beforeTool"> | undefined,
  signal?: AbortSignal,
  withContext?: (output: unknown, context: string[]) => unknown,
): TTools {
  if (!hooks || !tools) return tools

  // SAFETY: Every tool key and field is preserved; execute returns the output of the tool.
  return Object.fromEntries(Object.entries(tools).map(([name, tool]) => {
    if (!tool || typeof tool !== "object" || typeof tool.execute !== "function") {
      return [name, tool]
    }

    const pendingHookIds = new WeakMap<AgentToolApprovalBinding, string>()
    const execute = tool.execute
    const wrappedExecute = async (input: unknown, context?: AgentToolApprovalExecutionContext) => {
      const grant = context?.[toolApprovalGrantContextKey]
      const binding = toolApproval.check(grant)
      const approvedId = binding && pendingHookIds.get(binding)
      const call = { context, id: approvedId || context?.toolCallId || crypto.randomUUID(), input, name, tool }
      if (!approvedId) await hooks.beforeTool(call)
      signal?.throwIfAborted()
      context?.abortSignal?.throwIfAborted()
      let output: unknown
      try {
        output = await execute.call(tool, input, context)
      }
      catch (error) {
        const code = error instanceof ViteHubError ? error.code : undefined
        if (code === "APPROVAL_REQUIRED" && error instanceof Error && error.cause && typeof error.cause === "object") {
          const pending = pendingToolApproval.check(pendingToolApproval.attached(error.cause))
          if (pending) pendingHookIds.set(pending, call.id)
        }
        if (!context?.abortSignal?.aborted && code !== "APPROVAL_REQUIRED" && code !== "CAPABILITY_DENIED") {
          const added = await hooks.afterTool({ ...call, error })
          if (withContext && added.length) throw pluginDiagnostics.AGENT_PLUGIN_TOOL_FAILED({ cause: error, context: added })
        }
        throw error
      }
      const added = await hooks.afterTool({ ...call, output })
      return withContext && added.length ? withContext(output, added) : output
    }
    approvalPreservingExecutorOwners.set(wrappedExecute, agentToolPolicyOwners.get(tool) ?? null)
    return [name, copyToolWithOverrides(tool, { execute: wrappedExecute })]
  })) as TTools
}

type AgentToolStepReporter = AgentRuntimeContext["toolStepReporter"]

function createToolCallId(name: string): string {
  return `${name}-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

export function toolCallIdFromExecutionOptions(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return
  const toolCallId = (value as { toolCallId?: unknown }).toolCallId
  return typeof toolCallId === "string" && toolCallId ? toolCallId : undefined
}

function materializeSummary(output: unknown): unknown {
  if (!output || typeof output !== "object") return output
  const result = output as {
    bytes?: unknown
    directories?: unknown
    durationMs?: unknown
    files?: unknown
    path?: unknown
    sources?: unknown
  }
  const files = typeof result.files === "number" ? result.files : 0
  const sources = Array.isArray(result.sources)
    ? result.sources.map(source => typeof source === "object" && source && "source" in source ? String((source as { source: unknown }).source) : "").filter(Boolean)
    : []
  const target = sources.length ? sources.join(" and ") : "workspace sources"
  return {
    ...result,
    summary: `Materialized ${target}${files ? ` (${files.toLocaleString()} file${files === 1 ? "" : "s"})` : ""}.`,
  }
}

export async function reportWorkspaceMaterialization(
  tools: AgentToolSet | undefined,
  reportToolStep?: AgentToolStepReporter,
): Promise<void> {
  if (!tools || typeof tools !== "object") return
  const materializeTool = (tools as Record<string, unknown>).materialize_sources
  const execute = materializeTool && typeof materializeTool === "object" && typeof (materializeTool as { execute?: unknown }).execute === "function"
    ? (materializeTool as { execute: (input: unknown) => Promise<unknown> }).execute
    : undefined
  if (!execute) return

  const toolCall: AgentToolStepItem = {
    input: { path: "" },
    toolCallId: createToolCallId("materialize_sources"),
    toolName: "materialize_sources",
  }
  await reportToolStep?.({ toolCalls: [toolCall] })
  try {
    const output = await execute.call(materializeTool, toolCall.input)
    await reportToolStep?.({ toolResults: [{ ...toolCall, output: materializeSummary(output) }] })
  }
  catch (error) {
    await reportToolStep?.({ toolErrors: [{ ...toolCall, output: formatRuntimeDiagnosticError(error) }] })
  }
}

function wrapStepReportingExecute(
  name: string,
  tool: unknown,
  execute: NonNullable<AgentToolDefinition["execute"]>,
  reportToolStep: NonNullable<AgentToolStepReporter>,
): NonNullable<AgentToolDefinition["execute"]> {
  return async (input: unknown, ...args: unknown[]) => {
    const toolCall: AgentToolStepItem = {
      input,
      toolCallId: toolCallIdFromExecutionOptions(args[0]) ?? createToolCallId(name),
      toolName: name,
    }

    await reportToolStep({ toolCalls: [toolCall] })
    try {
      const execution = args[0] as { abortSignal?: AbortSignal } | undefined
      execution?.abortSignal?.throwIfAborted()
      const output = await Reflect.apply(execute, tool, [input, ...args])
      await reportToolStep({ toolResults: [{ ...toolCall, output }] })
      return output
    }
    catch (error) {
      await reportToolStep({ toolErrors: [{ ...toolCall, output: formatRuntimeDiagnosticError(error) }] })
      throw error
    }
  }
}

export function withAgentToolStepReporting<TTools extends AgentToolSet>(tools: TTools, reportToolStep?: AgentToolStepReporter): TTools {
  if (!reportToolStep || !tools || typeof tools !== "object") {
    return tools
  }

  let changed = false
  const next: Record<string, AgentToolSet[string]> = {}
  for (const [name, tool] of Object.entries(tools)) {
    if (!tool || typeof tool !== "object" || typeof tool.execute !== "function" || name === "materialize_sources") {
      next[name] = tool
      continue
    }

    const wrappedExecute = wrapStepReportingExecute(name, tool, tool.execute, reportToolStep)
    approvalPreservingExecutorOwners.set(wrappedExecute, agentToolPolicyOwners.get(tool) ?? null)
    next[name] = copyToolWithOverrides(tool, { execute: wrappedExecute })
    changed = true
  }
  // SAFETY: Every tool key and field is preserved; execute forwards its arguments and returns the original output.
  return changed ? next as TTools : tools
}

export interface PrepareAgentToolsOptions {
  normalizeSchema?: <TSchema extends AgentToolSchema>(schema: TSchema) => TSchema
  reportToolStep?: AgentToolStepReporter
}

/**
 * Apply tool policies, JSON-compatible output normalization, schema conversion,
 * and optional step reporting in one pass per tool.
 */
export function prepareAgentTools<TTools extends AgentToolSet>(tools: TTools, options: PrepareAgentToolsOptions = {}): TTools {
  if (!tools || typeof tools !== "object") return tools

  let changed = false
  const next: Record<string, AgentToolSet[string]> = Object.create(null)
  for (const [name, tool] of Object.entries(tools)) {
    if (!tool || typeof tool !== "object") {
      next[name] = tool
      continue
    }

    let policyOwner = agentToolPolicyOwners.get(tool)
    let addedPolicy = false
    let execute = typeof tool.execute === "function" ? tool.execute : undefined
    const overrides: Pick<AgentToolDefinition, "execute" | "inputSchema" | "outputSchema"> & {
      needsApproval?: (input: unknown, options?: { toolCallId?: string }) => Promise<boolean>
    } = {}
    let hasOverrides = false

    if (isAgentToolDefinition(tool) && tool.policy && execute && !policyOwner) {
      const binding = createToolPolicyBinding(tool, execute)
      policyOwner = binding.policyOwner
      addedPolicy = true
      execute = binding.execute
      overrides.needsApproval = binding.needsApproval
      hasOverrides = true
    }

    if (execute) {
      const innerExecute = execute
      const jsonExecute: NonNullable<AgentToolDefinition["execute"]> = async (input: unknown, ...args: unknown[]) => toJsonCompatibleValue(await finalToolOutput(await Reflect.apply(innerExecute, tool, [input, ...args])))
      const finalExecute = options.reportToolStep && name !== "materialize_sources"
        ? wrapStepReportingExecute(name, tool, jsonExecute, options.reportToolStep)
        : jsonExecute
      approvalPreservingExecutorOwners.set(finalExecute, policyOwner ?? null)
      overrides.execute = finalExecute
      hasOverrides = true
    }

    if (options.normalizeSchema) {
      const inputSchema = tool.inputSchema
      if (inputSchema) {
        const normalizedInput = options.normalizeSchema(inputSchema)
        if (normalizedInput !== inputSchema) {
          overrides.inputSchema = normalizedInput
          hasOverrides = true
        }
      }
      const outputSchema = tool.outputSchema
      if (outputSchema) {
        const normalizedOutput = options.normalizeSchema(outputSchema)
        if (normalizedOutput !== outputSchema) {
          overrides.outputSchema = normalizedOutput
          hasOverrides = true
        }
      }
    }

    if (hasOverrides) {
      const wrapped = copyToolWithOverrides(tool, overrides)
      if (addedPolicy && policyOwner) agentToolPolicyOwners.set(wrapped, policyOwner)
      next[name] = wrapped
      changed = true
    }
    else {
      next[name] = tool
    }
  }
  // SAFETY: Prepared tools preserve every key and contract while composing policy, output, schema, and reporting wrappers once.
  return changed ? next as TTools : tools
}
