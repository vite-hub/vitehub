import { toAgentPublicError } from "./agent-error.ts"
import { isRuntimeRecord } from "./internal/runtime-type.ts"
import type { StreamEvent } from "./messages.ts"
import type { AgentPublicErrorCode, AgentPublicErrorDetails } from "./agent-error.ts"
import type { AgentChannelDeliveryEffectIntent, AgentInspectionMetadata, AgentRunMetadata } from "./types.ts"
import { agentDiagnostics } from "./runtime-diagnostics.ts"

export const agentInvocationStreamRoute = "/__vitehub/agent/invocation-stream"
export const agentInvocationStreamHeader = "x-vitehub-agent-dev-loop"
export const agentInvocationStreamHeaderValue = "1"
export const agentDevLoopTokenScopeHeader = "x-vitehub-agent-dev-token-scope"

export interface AgentDevLoopAgentSummary {
  aliases?: string[]
  name: string
  triggers: string[]
}

export interface AgentDevLoopDiscoveryResponse {
  agents: AgentDevLoopAgentSummary[]
  /** The AI emulator that answers Agent models, when `VITEHUB_MODELS=emulate` is set in the dev server. */
  emulator?: { url: string }
  inspection?: AgentInspectionMetadata
  root: string
  workspaceDevTokenServerId?: string
}

export interface AgentInvocationStreamErrorEvent {
  code?: AgentPublicErrorCode | (string & {})
  details?: AgentPublicErrorDetails
  error: string
  requestId?: string
  type: "error"
}

export type AgentInvocationStreamEvent =
  | StreamEvent
  | { channelId?: string, effect: AgentChannelDeliveryEffectIntent, run?: AgentRunMetadata, type: "delivery-preview" }
  | AgentInvocationStreamErrorEvent
  | { data?: Record<string, unknown>, durationMs?: number, id: string, label?: string, phase: "workspace.prepare" | (string & {}), status: "completed" | "failed" | "started" | "updating", type: "progress" }
  | { agent: string, metadata?: Record<string, unknown>, run?: unknown, trigger?: string, type: "start" }
  | { type: "done" }

function parseAgentInvocationStreamEvent(line: string): AgentInvocationStreamEvent {
  const event: unknown = JSON.parse(line)
  if (!isRuntimeRecord(event) || typeof event.type !== "string") {
    throw agentDiagnostics.AGENT_R0607({ message: "Invalid Agent Invocation Stream event." })
  }
  // SAFETY: The stream endpoint owns the event payloads; the reader validates their shared discriminated-union boundary.
  return event as AgentInvocationStreamEvent
}

export function readAgentInvocationStream(body: ReadableStream<Uint8Array>): AsyncGenerator<AgentInvocationStreamEvent> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let completed = false
  let error: unknown
  let pending = ""
  let cancellation: Promise<void> | undefined
  let interrupted = false
  let released = false

  function releaseReader(): void {
    if (released) return
    released = true
    reader.releaseLock()
  }

  const events = (async function* () {
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) {
          if (interrupted) break
          pending += decoder.decode()
          completed = true
          break
        }
        const chunk = decoder.decode(value, { stream: true })
        const end = chunk.lastIndexOf("\n")
        if (end === -1) {
          pending += chunk
          continue
        }
        const lines = (pending + chunk.slice(0, end)).split("\n")
        pending = chunk.slice(end + 1)
        for (const line of lines) {
          if (line.trim()) yield parseAgentInvocationStreamEvent(line)
        }
      }
      if (!interrupted && pending.trim()) yield parseAgentInvocationStreamEvent(pending)
    }
    catch (cause) {
      error = cause
      throw cause
    }
    finally {
      try {
        if (!completed) {
          cancellation ||= reader.cancel(error)
          if (error) await cancellation.catch(() => undefined)
          else await cancellation
        }
      }
      finally {
        releaseReader()
      }
    }
  })()

  return {
    async [Symbol.asyncDispose]() {
      await this.return(undefined)
    },
    [Symbol.asyncIterator]() {
      return this
    },
    next: events.next.bind(events),
    async return(value) {
      let cancellationError: unknown
      let cancellationFailed = false
      if (!completed) {
        interrupted = true
        try {
          cancellation ||= reader.cancel()
          await cancellation
        }
        catch (cause) {
          cancellationError = cause
          cancellationFailed = true
        }
      }
      const result = await events.return(value)
      releaseReader()
      if (cancellationFailed) throw cancellationError
      return result
    },
    async throw(cause) {
      if (!completed) {
        interrupted = true
        cancellation ||= reader.cancel(cause)
        await cancellation.catch(() => undefined)
      }
      try {
        return await events.throw(cause)
      }
      finally {
        releaseReader()
      }
    },
  }
}

export function createAgentInvocationStreamResponse(
  run: (emit: (event: AgentInvocationStreamEvent) => void, signal: AbortSignal) => Promise<void>,
  options: { timeout?: number } = {},
): Response {
  const encoder = new TextEncoder()
  const abortController = new AbortController()
  let closed = false
  let timeout: ReturnType<typeof setTimeout> | undefined

  function clearInactivityTimeout(): void {
    if (!timeout) return
    clearTimeout(timeout)
    timeout = undefined
  }

  function resetInactivityTimeout(controller: ReadableStreamDefaultController<Uint8Array>): void {
    clearInactivityTimeout()
    if (options.timeout && options.timeout > 0) {
      timeout = setTimeout(() => {
        const error = `Agent Invocation Stream timed out after ${options.timeout}ms of inactivity.`
        fail(controller, agentDiagnostics.AGENT_R0608({ message: error }), "invocation", { code: "INTERNAL", error })
      }, options.timeout)
    }
  }

  function close(controller: ReadableStreamDefaultController<Uint8Array>): void {
    clearInactivityTimeout()
    closed = true
    controller.close()
  }

  function write(controller: ReadableStreamDefaultController<Uint8Array>, event: AgentInvocationStreamEvent): void {
    controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`))
  }

  function closeFailed(controller: ReadableStreamDefaultController<Uint8Array>): void {
    if (closed) return
    try {
      write(controller, { type: "done" })
      close(controller)
    }
    catch (cause) {
      closed = true
      controller.error(cause)
    }
  }

  function fail(
    controller: ReadableStreamDefaultController<Uint8Array>,
    cause: unknown,
    context: "invocation" | "serialization" = "serialization",
    publicError?: Omit<AgentInvocationStreamErrorEvent, "type">,
  ): void {
    if (closed) return
    clearInactivityTimeout()
    abort(cause)
    try {
      write(controller, {
        ...(publicError ?? toAgentPublicError(cause, context)),
        type: "error",
      })
      closeFailed(controller)
    }
    catch {
      closed = true
      controller.error(cause)
    }
  }

  function abort(cause?: unknown): void {
    try {
      abortController.abort(cause)
    }
    catch (error) {
      if (!isAbortError(error)) throw error
    }
  }

  function emit(controller: ReadableStreamDefaultController<Uint8Array>, event: AgentInvocationStreamEvent): boolean {
    if (closed || abortController.signal.aborted) return false
    try {
      controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`))
      resetInactivityTimeout(controller)
      return true
    }
    catch (cause) {
      fail(controller, cause)
      return false
    }
  }

  return new Response(new ReadableStream({
    start(controller) {
      resetInactivityTimeout(controller)
      run(event => emit(controller, event), abortController.signal)
        .then(() => {
          if (closed || abortController.signal.aborted) return
          if (emit(controller, { type: "done" })) close(controller)
        })
        .catch((cause) => {
          if (closed || abortController.signal.aborted) return
          clearInactivityTimeout()
          emit(controller, {
            ...toAgentPublicError(cause, "invocation"),
            type: "error",
          })
          if (emit(controller, { type: "done" })) close(controller)
        })
    },
    cancel(reason) {
      clearInactivityTimeout()
      closed = true
      abort(reason)
    },
  }), {
    headers: { "content-type": "application/x-ndjson" },
  })
}

function isAbortError(error: unknown): error is Error {
  return error instanceof Error && error.name === "AbortError"
}
