/**
 * Public result of an Agent run: drains a stream or `Response` output into an `AgentRunResult` and keeps a
 * result that the inline run already rendered as it is.
 * This module does not trace streams or run finish hooks.
 */
import type { AgentRunResult } from "../types.ts"
import { hasTraceableStreamResult, isAsyncIterable, streamAgentOutputToEvents, toAgentRunResult } from "../agent-output.ts"
import { isResponse } from "../internal/response.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { isUIMessageStreamResult } from "../internal/stream-result.ts"
import { withStreamedResult } from "./stream-results.ts"

const renderedAgentRunResults = new WeakSet<AgentRunResult>()

export function renderedAgentRunResult(result: AgentRunResult): AgentRunResult {
  renderedAgentRunResults.add(result)
  return result
}

function isDrainableAgentOutput(result: unknown): boolean {
  return isResponse(result) || isAsyncIterable(result) || hasTraceableStreamResult(result) || isUIMessageStreamResult(result)
}

export async function drainAgentRunOutput(result: unknown): Promise<unknown> {
  if (isResponse(result)) {
    return { raw: result, text: await result.text() }
  }
  if (isAsyncIterable(result) || hasTraceableStreamResult(result) || isUIMessageStreamResult(result)) {
    const stream = isAsyncIterable(result)
      ? result
      : !hasTraceableStreamResult(result) && isUIMessageStreamResult(result)
          ? result.toUIMessageStream()
          : streamAgentOutputToEvents(result)
    const collected = withStreamedResult(stream, result)
    for await (const _event of collected.stream) {  }
    return await collected.finishResult()
  }
  return result
}

// doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- runAgent() passes the output type of the Agent that produced the value.
export async function toPublicAgentRunResult<TOutput>(value: unknown): Promise<AgentRunResult<TOutput>> {
  if (isDrainableAgentOutput(value)) {
    // SAFETY: Draining collects the run result while preserving the Driver's output value.
    const result = await drainAgentRunOutput(value) as AgentRunResult<TOutput>
    if (isRuntimeRecord(value) && renderedAgentRunResults.has(value)) return result
    // SAFETY: The drained value is the output that the Agent declared as TOutput.
    return { ...result, output: value as TOutput }
  }
  if (isRuntimeRecord(value) && renderedAgentRunResults.has(value)) return value
  // SAFETY: A rendered inline Invocation that is not a stream or a Response returns the Agent's TOutput value.
  return { ...toAgentRunResult(value), output: value as TOutput }
}
