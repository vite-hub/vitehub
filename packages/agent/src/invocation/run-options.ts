/**
 * The options of `runAgent()` and `streamAgent()`, and the helpers that turn them into the Invocation runtime context.
 * A Schedule run becomes `context.schedule`. Invocation tools and Capabilities hold functions, so an Invocation with
 * them runs inline and never as a Workflow.
 */
import { agentHostCapabilities } from "../internal/host-capabilities.ts"
import { createRuntimeContext } from "@vite-hub/runtime"
import { isAsyncIterable, streamAgentOutputToEvents } from "../agent-output.ts"
import { copyAgentInvocationCallerAbortSignal } from "../internal/invocation-input.ts"
import type { StreamEvent } from "../messages.ts"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import { isResponse } from "../internal/response.ts"
import { createAgentUIMessageStreamResponse } from "../stream-output.ts"
import type {
  AgentToolDefinition,
  AgentCapabilityDefinition,
  AgentRuntimeContextInput,
  AgentToolSchema,
  AgentToolExecutionContext,
  MaybePromise,
  AgentRuntimeConfig,
  AgentRuntimeContext,
  AgentRunInput,
  AgentRunInputContextValues,
} from "../types.ts"
import type { StandardSchemaV1 } from "@standard-schema/spec"
import { createTraceId } from "./runtime-context.ts"

export interface ScheduleRunContextLike {
  attemptId?: string
  id: string
  runId?: string
  scheduleId?: string
  scheduledAt: Date
  target?: string
  waitUntil?: (promise: PromiseLike<unknown>) => void
}

/** Options supplied by trusted invocation code; callable tools are never persisted as input. */
export interface RunAgentOptions<TTools extends Record<string, AgentToolDefinition<any, any>> = Record<string, AgentToolDefinition<any, any>>> {
  tools?: TTools
  /**
   * Agent Capabilities for this Invocation only. They follow the Agent's own Capabilities and do not change the
   * Agent Definition. They are not the host values in `runtimeContext.capabilities`.
   */
  capabilities?: readonly AgentCapabilityDefinition[]
  /**
   * Host Runtime Context for this Invocation, such as `getRuntimeContext(event)` in a route. It is not
   * `input.context`, which holds the Invocation context values that instructions and hooks read.
   * Inside a running host, an Invocation already gets the runtime capabilities that the generated routes give
   * Agents; `runtimeContext.capabilities` overrides them key by key. When `runtimeContext.waitUntil` is set, the
   * host keeps background work alive. Otherwise `runAgent()` waits for background work before it returns.
   */
  runtimeContext?: Partial<AgentRuntimeContextInput>
  schedule?: ScheduleRunContextLike
}

/** Options of `streamAgent()`. */
export interface StreamAgentOptions {
  /** `"events"` (default) returns typed Agent events. `"ui-message-stream"` returns an AI SDK UI message stream `Response`. */
  output?: "events" | "ui-message-stream"
  /**
   * Host Runtime Context for this Invocation, such as `getRuntimeContext(event)` in a route. Set its `waitUntil`
   * so that the host keeps background work alive while the caller reads the stream.
   */
  runtimeContext?: Partial<AgentRuntimeContextInput>
}

type InvocationToolSchemaOutput<TSchema> = TSchema extends StandardSchemaV1<unknown, infer TOutput> ? TOutput : unknown
export type SchemaOwnedInvocationTools<TSchemas extends Record<string, AgentToolSchema>> = {
  [Key in keyof TSchemas]: Omit<AgentToolDefinition<any, any>, "execute" | "inputSchema"> & {
    inputSchema: TSchemas[Key]
    execute?: (input: InvocationToolSchemaOutput<TSchemas[Key]>, context?: AgentToolExecutionContext) => MaybePromise<unknown>
  }
}
export type CheckedInvocationTools<TTools> = {
  [Key in keyof TTools]: TTools[Key] extends { inputSchema: infer TSchema }
    ? TSchema extends StandardSchemaV1<unknown, infer TInput>
      ? { execute?: (input: TInput, context?: AgentToolExecutionContext) => MaybePromise<unknown> }
      : unknown
    : unknown
}

/**
 * Creates the Runtime Context of a `runAgent()` or `streamAgent()` Invocation from the caller's host values.
 * Without a caller `waitUntil`, the Invocation owns its background work and `flushWaitUntil()` waits for it.
 */
// doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- runAgent() and streamAgent() pass the runtime config type of the Agent that they run.
export function createInvocationRuntimeContext<TRuntimeConfig extends AgentRuntimeConfig>(
  callerContext: Partial<AgentRuntimeContextInput> | undefined,
  schedule?: ScheduleRunContextLike,
): { context: AgentRuntimeContext<TRuntimeConfig>, flushWaitUntil: () => Promise<void> } {
  // Inside a running host, an Invocation, such as one a Schedule starts, gets the runtime capabilities
  // that the generated routes give Agents. Capabilities from the caller override them key by key.
  const hostCapabilities = agentHostCapabilities()
  const capabilities = hostCapabilities
    ? { ...hostCapabilities, ...callerContext?.capabilities }
    : callerContext?.capabilities
  // The Schedule owns Invocation work even when the caller also provides a host lifetime.
  const hostWaitUntil = schedule?.waitUntil ?? callerContext?.waitUntil
  const runtime = createRuntimeContext({
    ...callerContext,
    ...(capabilities ? { capabilities } : {}),
    // SAFETY: The caller's Runtime Context carries the runtime config of the Agent it runs.
    runtimeConfig: callerContext?.runtimeConfig as TRuntimeConfig | undefined,
    runtime: callerContext?.runtime || "unknown",
    run: {
      ...callerContext?.run,
      runId: schedule?.runId || schedule?.id || callerContext?.run?.runId || createTraceId(),
    },
    waitUntil: hostWaitUntil,
  })
  return {
    context: {
      ...callerContext,
      ...(capabilities ? { capabilities } : {}),
      // SAFETY: The caller's Runtime Context carries the runtime config of the Agent it runs.
      runtimeConfig: callerContext?.runtimeConfig as TRuntimeConfig | undefined,
      memo: runtime.memo,
      run: runtime.run,
      runtime: runtime.runtime,
      waitUntil: runtime.waitUntil,
    },
    flushWaitUntil: hostWaitUntil ? async () => {} : async () => await runtime.flushWaitUntil(),
  }
}

/** Adds the Schedule run to the Invocation context, where hooks and instructions read `context.schedule`. */
export function withScheduleInput<CALL_OPTIONS, TData>(
  input: AgentRunInput<CALL_OPTIONS, AgentRunInputContextValues, TData>,
  schedule: ScheduleRunContextLike,
): AgentRunInput<CALL_OPTIONS, AgentRunInputContextValues, TData> {
  return copyAgentInvocationCallerAbortSignal(input, {
    ...input,
    context: {
      ...input.context,
      schedule: {
        id: schedule.id,
        kind: "schedule",
        runId: schedule.runId || schedule.id,
        scheduleId: schedule.scheduleId,
        scheduledAt: schedule.scheduledAt,
        target: schedule.target,
      },
    },
  })
}

export function toAgentEventStream(output: unknown): AsyncIterable<StreamEvent> {
  // SAFETY: The events output mode emits normalized Agent stream events.
  return isAsyncIterable(output) ? output as AsyncIterable<StreamEvent> : streamAgentOutputToEvents(output)
}

export function toUIMessageStreamResponse(output: unknown): Response {
  if (isResponse(output)) return output
  if (output instanceof ReadableStream) return createAgentUIMessageStreamResponse({ stream: output })
  if (isAsyncIterable(output)) return createAgentUIMessageStreamResponse({ stream: ReadableStream.from(output) })
  throw agentDiagnostics.AGENT_UI_STREAM_MISSING()
}

/** Invocation tools and Capabilities hold functions that a Workflow cannot serialize, so they need an inline run. */
export function requiresInlineInvocation(options: RunAgentOptions | undefined): boolean {
  return Object.keys(options?.tools || {}).length > 0 || Boolean(options?.capabilities?.length)
}
