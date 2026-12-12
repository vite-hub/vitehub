/**
 * Traces the events of an Agent stream and of a UI message stream while the caller reads them.
 * Each wrapper yields every source event unchanged and in order. Tracing writes to the trace log and the Invocation
 * Activity only when the context has one. A stream without a trace log or Activity comes back as it is.
 * This module does not change Agent output.
 */
import type { AgentRuntimeConfig } from "../types.ts"
import type { StreamEvent, AgentMessagePhase } from "../messages.ts"
import { toTraceContext } from "./context.ts"
import type { InvocationRunContext } from "./context.ts"
import { agentToolStreamDefaults, toAgentStreamEvent, isAsyncIterable, hasTraceableStreamResult, streamAgentOutputToEvents } from "../agent-output.ts"
import { createAgentStreamEventTracer } from "../trace.ts"
import { cloneWithPropertyDescriptors } from "../internal/stream-result.ts"
import { normalizeUiMessageStream, isUIMessageStreamResult } from "../stream-output.ts"

export function maybeTraceAgentStream<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(stream: AsyncIterable<StreamEvent>, context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>): AsyncIterable<StreamEvent> {
  if (!context.runtimeContext.traceLog && !context.activity) return stream
  const toolNames = new Map<string, string>()
  const toolTitles = new Map<string, string>()
  const toolDefaults = agentToolStreamDefaults(context.tools)
  const textPhases = new Map<string, AgentMessagePhase | "hidden">()
  const messageState: { messageId?: string } = {}
  const tracer = context.runtimeContext.traceLog ? createAgentStreamEventTracer(toTraceContext(context)) : undefined
  return (async function* () {
    try {
      for await (const event of stream) {
        const normalized = toAgentStreamEvent(event, toolNames, textPhases, toolDefaults, messageState, toolTitles)
        if (normalized) {
          await tracer?.write(normalized)
          await context.activity?.event(normalized)
        }
        yield event
      }
    }
    finally {
      await tracer?.flush()
    }
  })()
}

export function traceUiMessageStream<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(stream: ReadableStream<unknown>, context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>): ReadableStream<unknown> {
  const reader = stream.getReader()
  const toolNames = new Map<string, string>()
  const toolTitles = new Map<string, string>()
  const toolDefaults = agentToolStreamDefaults(context.tools)
  const textPhases = new Map<string, AgentMessagePhase | "hidden">()
  const messageState: { messageId?: string } = {}
  const tracer = context.runtimeContext.traceLog ? createAgentStreamEventTracer(toTraceContext(context)) : undefined
  let finished = false
  let released = false
  const release = () => {
    if (released) return
    released = true
    reader.releaseLock()
  }
  return new ReadableStream<unknown>({
    async pull(controller) {
      try {
        const result = await reader.read()
        if (result.done) {
          if (!finished) await tracer?.write({ type: "finish" })
          await tracer?.flush()
          release()
          controller.close()
          return
        }
        const event = toAgentStreamEvent(result.value, toolNames, textPhases, toolDefaults, messageState, toolTitles)
        if (event) {
          if (event.type === "finish") finished = true
          await tracer?.write(event)
          await context.activity?.event(event)
        }
        controller.enqueue(result.value)
      }
      catch (error) {
        await tracer?.flush()
        release()
        controller.error(error)
      }
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason)
      }
      finally {
        await tracer?.flush()
        release()
      }
    },
  })
}

function maybeTraceUiMessageStreamResult<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(rendered: { toUIMessageStream: () => ReadableStream<unknown> }, context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>) {
  // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
  const toUIMessageStream = rendered.toUIMessageStream as (...args: unknown[]) => ReadableStream<unknown>
  return cloneWithPropertyDescriptors(rendered, {
    toUIMessageStream: {
      configurable: true,
      enumerable: false,
      value: (...args: unknown[]) => traceUiMessageStream(normalizeUiMessageStream(toUIMessageStream.apply(rendered, args)), context),
    },
  })
}

function maybeTraceAsyncIterableStream<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(rendered: AsyncIterable<unknown>, context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>) {
  // SAFETY: Async iterable stream outputs yield normalized Agent StreamEvent values.
  return maybeTraceAgentStream(rendered as AsyncIterable<StreamEvent>, context)
}

export function maybeTraceUiMessageStreamOutput<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(rendered: unknown, context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>): unknown {
  if (context.runtimeContext.traceLog || context.activity) {
    if (isUIMessageStreamResult(rendered)) return maybeTraceUiMessageStreamResult(rendered, context)
    if (isAsyncIterable(rendered)) return maybeTraceAsyncIterableStream(rendered, context)
    if (!hasTraceableStreamResult(rendered)) return rendered
    return maybeTraceAgentStream(streamAgentOutputToEvents(rendered), context)
  }
  return isAsyncIterable(rendered) ? maybeTraceAsyncIterableStream(rendered, context) : rendered
}
