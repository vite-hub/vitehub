/*
 * Channel delivery evidence: the events that a Channel delivery records for the Console and the CLI.
 *
 * This module owns:
 * - the error text of a delivery event.
 * - the `invocation.*` and terminal events of a delivery, and the terminal type of a response.
 * - the observed stream and response that record the outcome when the body ends.
 * - the Invocation ID of each delivery in an inspection list.
 *
 * Callers rely on these invariants:
 * - Evidence is best effort. A failed event write does not fail the delivery.
 * - The error text of an event is at most 2,000 characters.
 * - A 2xx response completes, a 5xx response fails, and any other response is rejected.
 * - An observed stream records one outcome. It fails when the stream fails, is cancelled, or has a chunk that the
 *   `failure` callback reports.
 *
 * This module does not open or resume a delivery, start Invocations, or post to a chat provider.
 */
import { agentInvocationId } from "../invocations.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import type { AgentChannelDeliveryEventInput, AgentChannelDeliveryInspection } from "../types.ts"
import type { AgentChannelDeliveryTracker } from "../internal/channel-delivery.ts"
import { agentDiagnostics } from "../agent-diagnostics.ts"

export function channelDeliveryError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 2_000)
}

export async function recordChannelDeliveryEvidence(delivery: AgentChannelDeliveryTracker, input: AgentChannelDeliveryEventInput): Promise<void> {
  try {
    await delivery.event(input)
  } catch {
    console.warn("[vitehub] Could not record Channel delivery evidence.")
  }
}

export async function settleChannelDeliveryInvocation(
  delivery: AgentChannelDeliveryTracker,
  invocation: "completed" | "failed" | undefined,
  terminal: "completed" | "failed" | "rejected",
  input: Omit<AgentChannelDeliveryEventInput, "type"> = {},
): Promise<void> {
  if (invocation) await recordChannelDeliveryEvidence(delivery, { ...input, type: `invocation.${invocation}` })
  await recordChannelDeliveryEvidence(delivery, { ...input, type: terminal })
}

/** The `reason` of a `retryLater()` or `rejected()` answer, when the body has one. */
export async function handledResponseReason(response: Response): Promise<string | undefined> {
  if (!response.headers.get("content-type")?.includes("json")) return undefined
  const body: unknown = await response.clone().json().catch(() => undefined)
  return isRuntimeRecord(body) && typeof body.reason === "string" ? body.reason : undefined
}

/** Adds the Invocation that each delivery started or steered, from the run of its latest `invocation.started` event. */
export async function withDeliveryInvocationIds(deliveries: AgentChannelDeliveryInspection[], agentName: string | undefined): Promise<AgentChannelDeliveryInspection[]> {
  return await Promise.all(deliveries.map(async (delivery) => {
    const runId = delivery.events.findLast(event => event.type === "invocation.started" && event.runId)?.runId
    return runId ? { ...delivery, invocationId: await agentInvocationId(runId, agentName) } : delivery
  }))
}

export function channelDeliveryTerminalType(response: Pick<Response, "ok" | "status">): "completed" | "failed" | "rejected" {
  return response.ok ? "completed" : response.status >= 500 ? "failed" : "rejected"
}

/**
 * Records the delivery's outcome when `stream` ends. A delivery fails when the stream fails, is cancelled, or has a
 * chunk that `failure` reports.
 */
export function observeChannelDeliveryStream<T>(
  stream: ReadableStream<T>,
  delivery: AgentChannelDeliveryTracker,
  terminalType: "completed" | "failed" | "rejected",
  runId?: string,
  failure?: (chunk: T) => string | undefined,
): ReadableStream<T> {
  const reader = stream.getReader()
  let finished = false
  let reported: string | undefined
  const complete = async () => {
    if (finished) return
    finished = true
    await settleChannelDeliveryInvocation(delivery, "completed", terminalType, { runId })
  }
  const fail = async (error: unknown) => {
    if (finished) return
    finished = true
    await settleChannelDeliveryInvocation(delivery, "failed", "failed", {
      error: channelDeliveryError(error),
      runId,
    })
  }
  return new ReadableStream<T>({
    async pull(controller) {
      try {
        const next = await reader.read()
        if (next.done) {
          await (reported === undefined ? complete() : fail(reported))
          controller.close()
        } else {
          reported ??= failure?.(next.value)
          controller.enqueue(next.value)
        }
      } catch (error) {
        await fail(error)
        controller.error(error)
      }
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason)
      } finally {
        await fail(reason || agentDiagnostics.AGENT_R0771({ message: "Channel response stream was cancelled." }))
      }
    },
  })
}

export async function observeChannelDeliveryResponse(response: Response, delivery: AgentChannelDeliveryTracker, runId?: string): Promise<Response> {
  const terminalType = channelDeliveryTerminalType(response)
  if (!response.body) {
    await settleChannelDeliveryInvocation(delivery, "completed", terminalType, { runId })
    return response
  }
  return new Response(observeChannelDeliveryStream(response.body, delivery, terminalType, runId), response)
}
