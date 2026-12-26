import { invariant } from "@vite-hub/internal/invariant"
import { isAsyncIterable } from "./internal/stream-result.ts"
import { isRuntimeRecord } from "./internal/runtime-type.ts"
import { hasNonAssistantContent, isNonAssistantText } from "./internal/output-content.ts"
import { streamUsageAfterChunk } from "./internal/auxiliary-usage.ts"
import { toAgentRunResult, usageRecordFromStreamChunk } from "./agent-output.ts"
import { aiGatewayAuthenticationDiagnostic, chatgptGatewayDiagnostic, diagnosticErrorText, readAgentErrorProperty } from "./agent-error.ts"
import { hostReadableStream, isResponse } from "./internal/response.ts"

import type { AgentUIMessageStreamProjection, AgentUsageRecord, MaybePromise } from "./types.ts"
import type { InferUIMessageChunk, UIMessage, UIMessageChunk, UIMessageStreamOnEndCallback, UIMessageStreamOutcome, UIMessageStreamWriterWithOutcome } from "ai"
import { agentDiagnostics } from "./runtime-diagnostics.ts"

interface FinalizedStreamOutput<T> {
  deferFinish: boolean
  finishResult: unknown
  value: ReadableStream<T>
}

interface AgentUIMessageStreamWriter {
  write(event: unknown): void
}

type StreamCleanupOutcome =
  | { completed?: boolean, failed: false, reason?: unknown }
  | { error: unknown, failed: true }

const uiMessageStreamHeaders = {
  "cache-control": "no-cache",
  connection: "keep-alive",
  "content-type": "text/event-stream",
  "x-accel-buffering": "no",
  "x-vercel-ai-ui-message-stream": "v1",
} as const

export function asUIMessageStreamMethod(result: { toUIMessageStream: () => ReadableStream<unknown> }): (...args: unknown[]) => ReadableStream<unknown> {
  // SAFETY: isUIMessageStreamResult guarantees toUIMessageStream accepts forwarded stream options.
  return result.toUIMessageStream as (...args: unknown[]) => ReadableStream<unknown>
}

export function isReadableStreamWithReader(value: unknown): boolean {
  return typeof value === "object" && value !== null && "getReader" in value && typeof value.getReader === "function"
}

export function isUIMessageStreamResult(value: unknown): value is { toUIMessageStream: (options?: { onError?: (error: unknown) => string }) => ReadableStream<unknown> } {
  return isRuntimeRecord(value) && typeof value.toUIMessageStream === "function"
}

export function isUIMessageStreamResponse(value: unknown): value is Response & { body: ReadableStream<Uint8Array> } {
  return isResponse(value) && !!value.body && value.headers.get("x-vercel-ai-ui-message-stream") === "v1"
}

export function normalizeUIMessageStreamResponse(value: unknown): (Response & { body: ReadableStream<Uint8Array> }) | undefined {
  if (!isUIMessageStreamResponse(value) || value.status < 200 || value.status > 599) return
  return value
}

export function uiMessageStreamFromResponse(response: Response & { body: ReadableStream<Uint8Array> }): ReadableStream<unknown> {
  const normalized = normalizeUIMessageStreamResponse(response)
  invariant(normalized, "callers pass a Response that isUIMessageStreamResponse() accepted, and a Response status is 200 to 599")
  const streamBody = hostReadableStream(normalized.body)
  const decoder = new TextDecoder()
  const separator = /\r?\n\r?\n/
  const pending: string[] = []
  let pendingLength = 0
  let tail = ""
  const enqueueFrames = (controller: TransformStreamDefaultController<unknown>, text: string, flush: boolean) => {
    if (!flush && pendingLength > 0) {
      if (!separator.test(tail + text.slice(0, 3)) && !separator.test(text)) {
        pending.push(text)
        pendingLength += text.length
        tail = text.length >= 3 ? text.slice(-3) : (tail + text).slice(-3)
        return
      }
    }
    const joined = pendingLength > 0 ? pending.join("") + text : text
    const frames = joined.split(separator)
    const rest = flush ? "" : frames.pop() || ""
    pending.length = 0
    if (rest) {
      pending.push(rest)
      pendingLength = rest.length
      tail = rest.slice(-3)
    } else {
      pendingLength = 0
      tail = ""
    }
    for (const frame of frames) {
      const data = frame.split(/\r?\n/)
        .filter(line => line.startsWith("data:"))
        .map(line => line.slice(5).trimStart())
        .join("\n")
      if (!data || data === "[DONE]") continue
      controller.enqueue(JSON.parse(data))
    }
  }
  return streamBody.pipeThrough(new TransformStream<Uint8Array, unknown>({
    flush(controller) {
      let text = decoder.decode()
      const combined = pendingLength > 0 ? pending.join("") + text : text
      pending.length = 0
      pendingLength = 0
      tail = ""
      if (combined.trim()) text = combined + "\n\n"
      else text = combined
      enqueueFrames(controller, text, true)
    },
    transform(chunk, controller) {
      enqueueFrames(controller, decoder.decode(chunk, { stream: true }), false)
    },
  }))
}

const relayedErrorCodes = new Set(["AGENT_R0784", "AGENT_R0785", "AGENT_R0786", "AGENT_R0789", "AGENT_R0800", "AGENT_R0856", "AGENT_R0857"])

function uiMessageStreamErrorText(error: unknown): string {
  if (!(error instanceof Error)) return "Agent stream failed."
  const code: unknown = Reflect.get(error, "code")
  const fix: unknown = Reflect.get(error, "fix")
  return typeof code === "string" && typeof fix === "string" && !relayedErrorCodes.has(code) ? diagnosticErrorText(code, error.message) : error.message
}

const publicDiagnosticCodes = new Set(["AGENT_R1016", "AGENT_R1017", "AGENT_R1018", "AGENT_R1019", "AGENT_R1020", "AGENT_R1026"])

function uiMessageStreamOnErrorText(thrown: unknown): string {
  const gateway = chatgptGatewayDiagnostic(thrown) ?? aiGatewayAuthenticationDiagnostic(thrown)
  if (gateway) return gateway
  const error = readAgentErrorProperty(thrown, "code") === "AGENT_R0009" ? readAgentErrorProperty(thrown, "cause") : thrown
  const code = readAgentErrorProperty(error, "code")
  const fix = readAgentErrorProperty(error, "fix")
  const message = readAgentErrorProperty(error, "message")
  if (typeof code !== "string" || !/^[A-Z][A-Z\d_]*$/.test(code) || typeof fix !== "string" || !fix || relayedErrorCodes.has(code)) return "An error occurred."
  if (!publicDiagnosticCodes.has(code) || typeof message !== "string") return `${code}: The operation failed. The server error with this code has the message and fix.`
  return `${diagnosticErrorText(code, message)}\nFix: ${fix}`
}

function createAgentUIMessageStream(options: {
  execute: (context: { writer: AgentUIMessageStreamWriter }) => MaybePromise<void>
}): ReadableStream<unknown> {
  return new ReadableStream<unknown>({
    start(controller) {
      const writer: AgentUIMessageStreamWriter = {
        write(event) {
          try {
            controller.enqueue(event)
          }
          catch {
            // The consumer may cancel the response before the agent finishes.
          }
        },
      }
      void Promise.resolve(options.execute({ writer }))
        .catch((error) => {
          try {
            controller.enqueue({ errorText: uiMessageStreamErrorText(error), type: "error" })
          }
          catch {
            return
          }
        })
        .finally(() => {
          try {
            controller.close()
          }
          catch {
            // Stream controller may already be closed.
          }
        })
    },
  })
}

const maxCoalescedDeltas = 8
const maxCoalescedChars = 512
const readyReadMicrotaskHops = 12
const readPending = Symbol("readPending")

interface CoalescableDeltaChunk {
  delta: string
  id: string
  type: "reasoning-delta" | "text-delta"
}

function asCoalescableDelta(chunk: unknown): CoalescableDeltaChunk | undefined {
  if (!isRuntimeRecord(chunk)) return undefined
  if (chunk.type !== "text-delta" && chunk.type !== "reasoning-delta") return undefined
  if (typeof chunk.id !== "string" || typeof chunk.delta !== "string") return undefined
  if (Object.keys(chunk).length !== 3) return undefined
  return { delta: chunk.delta, id: chunk.id, type: chunk.type }
}

type StreamReadResult = Awaited<ReturnType<ReadableStreamDefaultReader<unknown>["read"]>>

async function waitForReadyRead(
  read: Promise<StreamReadResult>,
  microtaskHops: number,
): Promise<StreamReadResult | typeof readPending> {
  let settled: StreamReadResult | typeof readPending = readPending
  let failed = false
  let failure: unknown
  void read.then(
    (result) => {
      settled = result
    },
    (error) => {
      failed = true
      failure = error
    },
  )
  for (let hop = 0; hop < microtaskHops; hop++) {
    await Promise.resolve()
    if (failed) throw failure
    if (settled !== readPending) return settled
  }
  return readPending
}

/**
 * Encodes UI message parts as SSE frames that end with `[DONE]`. When the parts fail, the body ends with an error frame
 * instead of failing, so the client reads the error and the response always ends.
 */
export function encodeUIMessageStream(parts: ReadableStream<unknown>): ReadableStream<string> {
  const reader = parts.getReader()
  const activeTextIds = new Map<string, string>()
  const firstDeltaEmitted = new Set<string>()
  let nextPartId = 0
  let lastPartIsError = false
  let pendingRead: Promise<StreamReadResult> | undefined
  let bufferedChunk: unknown
  let hasBufferedChunk = false
  let sourceDone = false
  let hasPendingError = false
  let pendingError: unknown

  const compactChunk = (chunk: unknown): unknown => {
    if (!isRuntimeRecord(chunk) || typeof chunk.type !== "string" || typeof chunk.id !== "string") return chunk
    switch (chunk.type) {
      case "text-start": {
        const compactId = String(nextPartId++)
        activeTextIds.set(chunk.id, compactId)
        return chunk.id === compactId ? chunk : { ...chunk, id: compactId }
      }
      case "text-delta": {
        const compactId = activeTextIds.get(chunk.id)
        return compactId !== undefined && compactId !== chunk.id ? { ...chunk, id: compactId } : chunk
      }
      case "text-end": {
        const compactId = activeTextIds.get(chunk.id)
        activeTextIds.delete(chunk.id)
        firstDeltaEmitted.delete(`text-delta:${compactId ?? chunk.id}`)
        return compactId !== undefined && compactId !== chunk.id ? { ...chunk, id: compactId } : chunk
      }
      case "reasoning-end":
        firstDeltaEmitted.delete(`reasoning-delta:${chunk.id}`)
        return chunk
      default:
        return chunk
    }
  }

  return new ReadableStream<string>({
    async pull(controller) {
      if (hasPendingError) {
        const error = pendingError
        hasPendingError = false
        pendingError = undefined
        await reader.cancel(error).catch(() => {})
        if (!lastPartIsError) controller.enqueue(`data: ${JSON.stringify({ errorText: uiMessageStreamErrorText(error), type: "error" })}\n\n`)
        controller.enqueue("data: [DONE]\n\n")
        controller.close()
        return
      }
      if (sourceDone) {
        controller.enqueue("data: [DONE]\n\n")
        controller.close()
        return
      }
      try {
        let chunk: unknown
        if (hasBufferedChunk) {
          chunk = bufferedChunk
          bufferedChunk = undefined
          hasBufferedChunk = false
        }
        else {
          const read = pendingRead ?? reader.read()
          pendingRead = undefined
          const result = await read
          if (result.done) {
            controller.enqueue("data: [DONE]\n\n")
            controller.close()
            return
          }
          chunk = compactChunk(result.value)
        }
        const delta = asCoalescableDelta(chunk)
        if (delta) {
          const partKey = `${delta.type}:${delta.id}`
          if (!firstDeltaEmitted.has(partKey)) {
            firstDeltaEmitted.add(partKey)
            controller.enqueue(`data: ${JSON.stringify(chunk)}\n\n`)
            lastPartIsError = false
            return
          }
          let combinedDelta = delta.delta
          let coalesced = 1
          while (coalesced < maxCoalescedDeltas && combinedDelta.length < maxCoalescedChars) {
            const nextRead = reader.read()
            try {
              const ready = await waitForReadyRead(nextRead, readyReadMicrotaskHops)
              if (ready === readPending) {
                pendingRead = nextRead
                break
              }
              if (ready.done) {
                sourceDone = true
                break
              }
              const nextChunk = compactChunk(ready.value)
              const nextDelta = asCoalescableDelta(nextChunk)
              if (nextDelta && nextDelta.type === delta.type && nextDelta.id === delta.id
                && combinedDelta.length + nextDelta.delta.length <= maxCoalescedChars) {
                combinedDelta += nextDelta.delta
                coalesced++
                continue
              }
              bufferedChunk = nextChunk
              hasBufferedChunk = true
              break
            }
            catch (error) {
              hasPendingError = true
              pendingError = error
              break
            }
          }
          controller.enqueue(`data: ${JSON.stringify(coalesced === 1 ? chunk : { type: delta.type, id: delta.id, delta: combinedDelta })}\n\n`)
          lastPartIsError = false
          return
        }
        controller.enqueue(`data: ${JSON.stringify(chunk)}\n\n`)
        lastPartIsError = isRuntimeRecord(chunk) && chunk.type === "error"
        return
      }
      catch (error) {
        await reader.cancel(error).catch(() => {})
        if (!lastPartIsError) controller.enqueue(`data: ${JSON.stringify({ errorText: uiMessageStreamErrorText(error), type: "error" })}\n\n`)
      }
      controller.enqueue("data: [DONE]\n\n")
      controller.close()
    },
    async cancel(reason) {
      pendingRead = undefined
      bufferedChunk = undefined
      hasBufferedChunk = false
      await reader.cancel(reason)
    },
  })
}

export function createAgentUIMessageStreamResponse(options: {
  headers?: ConstructorParameters<typeof Headers>[0]
  status?: number
  statusText?: string
  stream: ReadableStream<unknown>
}): Response & { body: ReadableStream<Uint8Array> } {
  const headers = new Headers(options.headers)
  for (const [key, value] of Object.entries(uiMessageStreamHeaders)) {
    if (!headers.has(key)) headers.set(key, value)
  }
  // SAFETY: Constructing a Response with a ReadableStream always creates a non-null body.
  return new Response(encodeUIMessageStream(options.stream).pipeThrough(new TextEncoderStream()), {
    headers,
    status: options.status,
    statusText: options.statusText,
  }) as Response & { body: ReadableStream<Uint8Array> }
}

export async function trackUIMessageStreamFinish<TMessage extends UIMessage>(
  stream: ReadableStream<unknown>,
  originalMessages: TMessage[] | undefined,
  onFinish: UIMessageStreamOnEndCallback<TMessage>,
  signal: AbortSignal | undefined,
): Promise<ReadableStream<UIMessageChunk>> {
  const { createUIMessageStream } = await import("./internal/ai-sdk-bindings.ts")
  const source = stream.getReader()
  let resolveDone!: () => void
  const done = new Promise<void>(resolve => resolveDone = resolve)
  const lastMessage = originalMessages?.at(-1)
  let writer: UIMessageStreamWriterWithOutcome<TMessage>
  let outcome: UIMessageStreamOutcome = { status: "unknown" }
  let sourceEnded = false
  let cancelled = false
  const processed = createUIMessageStream<TMessage>({
    originalMessages,
    execute(context) {
      writer = context.writer
      return done
    },
    async onEnd(event) {
      try {
        await onFinish(event)
      }
      catch (error) {
        console.error("[vitehub] Agent stream onFinish callback failed.", error)
      }
    },
  }).getReader()
  const abort = () => { void source.cancel(signal?.reason).catch(() => {}) }
  if (signal?.aborted) abort()
  else signal?.addEventListener("abort", abort, { once: true })

  const endSource = () => {
    sourceEnded = true
    signal?.removeEventListener("abort", abort)
    source.releaseLock()
    writer.setOutcome(outcome)
    resolveDone()
  }

  return new ReadableStream<UIMessageChunk>({
    async pull(controller) {
      if (!sourceEnded) {
        let chunk: UIMessageChunk | undefined
        try {
          const result = await source.read()
          if (!result.done) chunk = result.value as UIMessageChunk
        }
        catch (error) {
          if (!signal?.aborted && !(outcome.status === "failed" && outcome.error)) {
            outcome = { status: "failed", error }
            chunk = { type: "error", errorText: uiMessageStreamErrorText(error) }
          }
        }
        if (cancelled) return
        if (chunk) {
          if (chunk.type === "start" && lastMessage?.role === "assistant") {
            chunk = { ...chunk, messageId: lastMessage.id }
          }
          if (chunk.type === "error") outcome = { status: "failed", error: outcome.status === "failed" ? outcome.error : uiMessageStreamError(chunk) }
          else if (chunk.type === "abort") outcome = { status: "aborted" }
          else if (chunk.type === "finish" && outcome.status === "unknown") {
            outcome = chunk.finishReason === "error" ? { status: "failed" } : { status: "completed" }
          }
          writer.write(chunk as InferUIMessageChunk<TMessage>)
        }
        else {
          if (signal?.aborted && outcome.status === "unknown") {
            outcome = { status: "aborted" }
            writer.write({ type: "abort" } as InferUIMessageChunk<TMessage>)
          }
          endSource()
        }
      }
      try {
        const result = await processed.read()
        if (cancelled) return
        if (result.done) {
          processed.releaseLock()
          controller.close()
        }
        else controller.enqueue(result.value)
      }
      catch (error) {
        if (!cancelled) {
          if (!sourceEnded) {
            const stopping = source.cancel(error)
            endSource()
            await stopping.catch(() => {})
          }
          processed.releaseLock()
          throw error
        }
      }
    },
    async cancel(reason) {
      cancelled = true
      const stopping = sourceEnded ? undefined : source.cancel(reason)
      if (!sourceEnded) {
        if (signal?.aborted && outcome.status === "unknown") outcome = { status: "aborted" }
        endSource()
      }
      try {
        await Promise.all([stopping, processed.cancel(reason)])
      }
      finally {
        processed.releaseLock()
      }
    },
  })
}

export function cancellableAsyncIterableSource(stream: AsyncIterable<unknown>): {
  cancel: (reason?: unknown) => Promise<void>
  readonly completed: boolean
  stream: AsyncIterable<unknown>
} {
  const readableReader = isReadableAsyncIterable(stream)
    ? stream.getReader()
    : undefined
  const iterator: AsyncIterator<unknown> = readableReader
    ? {
        next: () => readableReader.read(),
        async return(reason) {
          try {
            await readableReader.cancel(reason)
          }
          finally {
            readableReader.releaseLock()
          }
          return { done: true, value: undefined }
        },
      }
    : stream[Symbol.asyncIterator]()
  let cancelTask: Promise<void> | undefined
  let completed = false
  const cancel = async (reason?: unknown) => {
    if (completed) return
    cancelTask ||= Promise.resolve(iterator.return?.(reason)).then(() => {})
    await cancelTask
  }
  return {
    cancel,
    get completed() {
      return completed
    },
    stream: (async function* () {
      try {
        for (;;) {
          const chunk = await iterator.next()
          if (chunk.done) {
            completed = true
            return
          }
          yield chunk.value
        }
      }
      finally {
        if (!completed) await cancel()
        else readableReader?.releaseLock()
      }
    })(),
  }
}

function isReadableAsyncIterable(stream: AsyncIterable<unknown>): stream is AsyncIterable<unknown> & ReadableStream<unknown> {
  return isRuntimeRecord(stream) && typeof stream.getReader === "function"
}

export function withReadableStreamCleanup<T>(
  stream: ReadableStream<T>,
  cleanup: (outcome: StreamCleanupOutcome) => Promise<void>,
  options: { abortSignal?: AbortSignal, cancelOnAbort?: (reason: unknown) => Promise<void>, detachPendingReaderCancellation?: boolean, onChunk?: (chunk: T) => void } = {},
): ReadableStream<T> {
  const reader = stream.getReader()
  let cleaned = false
  let cleanupTask: Promise<void> | undefined
  let pendingCleanupOutcome: StreamCleanupOutcome | undefined
  let pendingError: unknown
  let wrappedController: ReadableStreamDefaultController<T> | undefined
  const runCleanup = async (outcome: StreamCleanupOutcome = pendingCleanupOutcome ?? { completed: true, failed: false }) => {
    if (cleanupTask) return await cleanupTask
    cleaned = true
    options.abortSignal?.removeEventListener("abort", onAbort)
    cleanupTask = Promise.resolve(cleanup(outcome))
    await cleanupTask
  }
  const onAbort = () => {
    const reason = options.abortSignal?.reason ?? new DOMException("[vitehub] Agent Invocation stream aborted.", "AbortError")
    if (cleaned) return
    pendingCleanupOutcome = { error: reason, failed: true }
    cleaned = true
    options.abortSignal?.removeEventListener("abort", onAbort)
    wrappedController?.error(reason)
    void (async () => {
      let outcome: StreamCleanupOutcome = { error: reason, failed: true }
      try {
        await options.cancelOnAbort?.(reason)
        await reader.cancel(reason)
      }
      catch (error) {
        outcome = { error, failed: true }
      }
      await cleanup(outcome)
    })().catch(() => {})
  }
  const wrapped = new ReadableStream<T>({
    start(controller) {
      wrappedController = controller
    },
    async pull(controller) {
      if (pendingError !== undefined) {
        controller.error(pendingError)
        return
      }
      try {
        const result = await reader.read()
        if (result.done) {
          await runCleanup()
          controller.close()
          return
        }
        const error = uiMessageStreamError(result.value)
        options.onChunk?.(result.value)
        controller.enqueue(result.value)
        if (error) {
          await Promise.allSettled([
            options.cancelOnAbort?.(error),
            reader.cancel(error),
          ].filter((task): task is Promise<void> => task !== undefined))
          await runCleanup({ error, failed: true })
          pendingError = error
        }
      }
      catch (error) {
        await Promise.allSettled([
          options.cancelOnAbort?.(error),
          reader.cancel(error),
        ].filter((task): task is Promise<void> => task !== undefined))
        await runCleanup({ error, failed: true })
        controller.error(error)
      }
    },
    async cancel(reason) {
      let outcome: StreamCleanupOutcome = { completed: false, failed: false, reason }
      pendingCleanupOutcome = outcome
      let detachedReaderSettlement: Promise<true> | undefined
      try {
        await options.cancelOnAbort?.(reason)
        const readerCancellation = reader.cancel(reason)
        if (options.detachPendingReaderCancellation) {
          detachedReaderSettlement = readerCancellation.then(() => true, () => true)
          void readerCancellation.catch(() => {})
        }
        else await readerCancellation
      }
      catch (error) {
        outcome = { error, failed: true }
        pendingCleanupOutcome = outcome
        throw error
      }
      finally {
        const cleanup = runCleanup(outcome)
        if (detachedReaderSettlement) {
          const settled = await Promise.race([
            detachedReaderSettlement,
            new Promise<false>(resolve => setTimeout(() => resolve(false), 0)),
          ])
          if (settled) await cleanup
          else void cleanup.catch(() => {})
        }
        else await cleanup
      }
    },
  })
  if (options.abortSignal?.aborted) onAbort()
  else options.abortSignal?.addEventListener("abort", onAbort, { once: true })
  return wrapped
}

function textFromRenderedOutput(rendered: unknown): string | undefined {
  if (typeof rendered === "string") return rendered
  if (!isRuntimeRecord(rendered)) return undefined
  if (hasNonAssistantContent(rendered)) return toAgentRunResult(rendered).text ?? ""
  return typeof rendered.text === "string" ? rendered.text : undefined
}

function streamEventType(event: unknown): string | undefined {
  return isRuntimeRecord(event) && typeof event.type === "string" ? event.type : undefined
}

export function uiMessageTextDelta(event: unknown): string | undefined {
  const type = streamEventType(event)
  if ((type !== "text" && type !== "text-delta") || !isRuntimeRecord(event)) return
  if ((event.role ?? "assistant") !== "assistant") return
  const text = event.text ?? event.textDelta ?? event.delta
  return typeof text === "string" ? text : undefined
}

function uiMessageStreamError(event: unknown): Error | undefined {
  if (streamEventType(event) !== "error" || !isRuntimeRecord(event)) return
  if (event.recoverable === true) return
  if (event.error instanceof Error) return event.error
  const message = event.errorText ?? event.message ?? event.error
  return agentDiagnostics.AGENT_R0856({ message: typeof message === "string" && message ? message : "Agent stream failed." })
}

function isCapabilityCliInput(input: unknown): input is { argv: string[], input?: unknown, json?: boolean } {
  if (!isRuntimeRecord(input) || Array.isArray(input)) return false
  const argv = input.argv
  return Object.keys(input).every(key => key === "argv" || key === "input" || key === "json")
    && Array.isArray(argv)
    && argv.every(arg => typeof arg === "string")
    && (input.json === undefined || typeof input.json === "boolean")
}

export function normalizeUiMessageStreamChunk(chunk: unknown): unknown {
  if (!isRuntimeRecord(chunk)) return chunk
  const record = chunk
  if (record.type === "error" && record.recoverable === true) {
    const error = record.errorText ?? record.message ?? record.error
    return {
      data: {
        error: error instanceof Error ? error.message : String(error || "Agent stream encountered a recoverable error."),
        recoverable: true,
        type: "error",
      },
      type: "data-error",
    }
  }
  if (record.type !== "tool-input-error") return chunk
  const metadata = isRuntimeRecord(record.toolMetadata) ? record.toolMetadata : undefined
  if (metadata?.vitehubCapabilityCli !== true || !isCapabilityCliInput(record.input)) return chunk

  const { errorText: _errorText, ...available } = record
  return { ...available, type: "tool-input-available" }
}

export function normalizeUiMessageStream(
  stream: ReadableStream<unknown>,
  options: {
    omitUsageEvents?: boolean
    onChunk?: (chunk: unknown) => void
    onUsageRecord?: (usageRecord: AgentUsageRecord, chunk: unknown) => void
  } = {},
): ReadableStream<unknown> {
  return stream.pipeThrough(new TransformStream<unknown, unknown>({
    transform(chunk, controller) {
      const usageRecord = usageRecordFromStreamChunk(chunk, stream)
      if (usageRecord) options.onUsageRecord?.(usageRecord, chunk)
      if (options.omitUsageEvents && streamEventType(chunk) === "usage" && usageRecord) return
      const normalized = normalizeUiMessageStreamChunk(chunk)
      options.onChunk?.(normalized)
      if (!isNonAssistantText(normalized)) controller.enqueue(normalized)
    },
  }))
}

function projectUiMessageStream(
  stream: ReadableStream<unknown>,
  projection: AgentUIMessageStreamProjection | undefined,
): ReadableStream<unknown> {
  if (!projection) return stream
  const pendingTextStarts = new Map<string, unknown>()
  const hiddenTextIds = new Set<string>()
  return stream.pipeThrough(new TransformStream<unknown, unknown>({
    flush(controller) {
      for (const start of pendingTextStarts.values()) controller.enqueue(start)
    },
    transform(chunk, controller) {
      const type = streamEventType(chunk)
      if (projection.reasoning === "hidden" || projection.commentary === "hidden") {
        if (projection.reasoning === "hidden" && type?.startsWith("reasoning-")) return
        const text = isRuntimeRecord(chunk) ? chunk : {}
        const id = typeof text.id === "string" ? text.id : undefined
        if (type === "text-start" && id) {
          hiddenTextIds.delete(id)
          pendingTextStarts.delete(id)
          if (isHiddenTextPhase(projection, text.phase)) {
            hiddenTextIds.add(id)
            return
          }
          pendingTextStarts.set(id, chunk)
          return
        }
        if (text.phase !== undefined && id) {
          if (isHiddenTextPhase(projection, text.phase)) {
            hiddenTextIds.add(id)
          }
          else {
            hiddenTextIds.delete(id)
          }
        }
        const hidden = isHiddenTextPhase(projection, text.phase) || Boolean(id && hiddenTextIds.has(id))
        if (type === "text-end" && id) hiddenTextIds.delete(id)
        if (hidden) {
          if (type === "text-end" && id) pendingTextStarts.delete(id)
          return
        }
        if (id && pendingTextStarts.has(id)) {
          controller.enqueue(pendingTextStarts.get(id))
          pendingTextStarts.delete(id)
        }
      }
      if (projection.tools === "hidden" && type?.startsWith("tool-")) return
      controller.enqueue(chunk)
    },
  }))
}

function isHiddenTextPhase(projection: AgentUIMessageStreamProjection, phase: unknown): boolean {
  return (projection.reasoning === "hidden" && phase === "reasoning")
    || (projection.commentary === "hidden" && phase === "commentary")
}

function uiDataType(data: unknown): `data-${string}` {
  const rawType = isRuntimeRecord(data) && typeof data.type === "string"
    ? data.type
    : "event"
  const type = rawType.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "")
  return `data-${type || "event"}`
}

async function* uiMessageChunksFromEvents(
  events: AsyncIterable<unknown>,
  options: {
    onFilteredText?: (chunk: unknown) => void
    onUsageRecord?: (usageRecord: AgentUsageRecord, chunk: unknown) => void
    projection?: AgentUIMessageStreamProjection
  } = {},
) {
  const messageId = crypto.randomUUID()
  let textId: string | undefined
  let textSource: unknown
  let textParts = 0
  let finished = false
  const hiddenTextIds = new Set<string>()
  const endText = () => {
    const id = textId
    textId = undefined
    return { type: "text-end", id }
  }
  yield { type: "start", messageId }
  for await (const event of events) {
    const usageRecord = usageRecordFromStreamChunk(event, events)
    if (usageRecord) options.onUsageRecord?.(usageRecord, event)
    const type = streamEventType(event)
    if (!type || !isRuntimeRecord(event)) continue
    if (type === "usage" && usageRecord) continue
    if (isNonAssistantText(event)) {
      options.onFilteredText?.(event)
      continue
    }
    if (options.projection?.reasoning === "hidden" || options.projection?.commentary === "hidden") {
      const id = typeof event.id === "string" ? event.id : undefined
      if (type === "text-start" && id) {
        hiddenTextIds.delete(id)
      }
      if (event.phase !== undefined && id) {
        if (isHiddenTextPhase(options.projection, event.phase)) hiddenTextIds.add(id)
        else hiddenTextIds.delete(id)
      }
      const hidden = (options.projection.reasoning === "hidden" && type.startsWith("reasoning-"))
        || isHiddenTextPhase(options.projection, event.phase)
        || Boolean(id && hiddenTextIds.has(id))
      if (type === "text-end" && id) hiddenTextIds.delete(id)
      if (hidden) continue
    }
    if (type === "text-delta") {
      const text = uiMessageTextDelta(event)
      if (!text) continue
      const source = event.messageId ?? event.id
      if (textId && source !== textSource) yield endText()
      if (!textId) {
        textId = String(textParts++)
        textSource = source
        yield { type: "text-start", id: textId }
      }
      yield { type: "text-delta", id: textId, delta: text }
      continue
    }
    if (type === "tool-call") {
      if (textId) yield endText()
      yield { type: "tool-input-available", toolCallId: event.id, toolName: event.name, input: event.input, ...(typeof event.title === "string" ? { title: event.title } : {}) }
      continue
    }
    if (type === "tool-result") {
      if (typeof event.error === "string") {
        yield { type: "tool-output-error", toolCallId: event.id, toolName: event.name, errorText: event.error }
        continue
      }
      yield { type: "tool-output-available", toolCallId: event.id, toolName: event.name, output: event.output }
      continue
    }
    if (type === "data" || type.startsWith("data-")) {
      yield { type: type === "data" ? uiDataType(event.data) : type, data: event.data, id: event.id, ...(typeof event.transient === "boolean" ? { transient: event.transient } : {}) }
      continue
    }
    if (type === "finish") {
      finished = true
      break
    }
    if (type === "error") {
      if (event.recoverable === true) {
        yield normalizeUiMessageStreamChunk(event)
        continue
      }
      throw event.error instanceof Error
        ? event.error
        : agentDiagnostics.AGENT_R0857({ message: typeof event.error === "string" ? event.error : typeof event.message === "string" ? event.message : "Agent stream failed." })
    }
  }
  if (textId) yield endText()
  yield { type: "finish", finishReason: finished ? "stop" : "unknown" }
}

async function* withUIMessageStreamErrors(chunks: AsyncIterable<unknown>) {
  try {
    yield* chunks
  }
  catch (error) {
    yield { type: "error", errorText: uiMessageStreamErrorText(error) }
  }
}

export async function finalizeUiMessageStreamOutput(
  rendered: unknown,
  shouldWrapOutput: boolean,
  finish: (outcome: StreamCleanupOutcome, streamedText?: string, streamedUsageRecord?: AgentUsageRecord) => MaybePromise<void>,
  options: {
    abortSignal?: AbortSignal
    cancelOnAbort?: (reason: unknown) => Promise<void>
    detachPendingReaderCancellation?: boolean
    onNormalizedChunk?: (chunk: unknown) => void
    projection?: AgentUIMessageStreamProjection
  } = {},
): Promise<FinalizedStreamOutput<unknown>> {
  const { abortSignal, cancelOnAbort, detachPendingReaderCancellation, onNormalizedChunk, projection } = options
  const hasUiMessageStream = isUIMessageStreamResult(rendered)
  const hasAsyncIterable = isAsyncIterable(rendered)
  const text = hasUiMessageStream || hasAsyncIterable ? undefined : textFromRenderedOutput(rendered)
  if (!hasUiMessageStream && !hasAsyncIterable && text === undefined) {
    throw agentDiagnostics.AGENT_R0858({ message: "[vitehub] Agent stream output \"ui-message-stream\" requires a result with toUIMessageStream()." })
  }
  let streamedUsageRecord: AgentUsageRecord | undefined
  const onUsageRecord = (record: AgentUsageRecord, chunk: unknown) => {
    streamedUsageRecord = streamUsageAfterChunk(chunk, streamedUsageRecord, record)
  }
  const stream = projectUiMessageStream(normalizeUiMessageStream(hasUiMessageStream
    ? rendered.toUIMessageStream({ onError: uiMessageStreamOnErrorText })
    : hasAsyncIterable
      ? ReadableStream.from(withUIMessageStreamErrors(uiMessageChunksFromEvents(rendered, {
          onFilteredText: onNormalizedChunk,
          onUsageRecord,
          projection,
        })))
      : createAgentUIMessageStream({
        execute({ writer }) {
          const messageId = crypto.randomUUID()
          writer.write({ type: "start", messageId })
          writer.write({ type: "text-start", id: "0" })
          writer.write({ type: "text-delta", id: "0", delta: text || "" })
          writer.write({ type: "text-end", id: "0" })
          writer.write({ type: "finish", finishReason: "stop" })
        },
  }), {
    omitUsageEvents: true,
    onChunk: onNormalizedChunk,
    onUsageRecord: hasUiMessageStream ? onUsageRecord : undefined,
  }), projection)
  let streamedText = ""
  return {
    deferFinish: shouldWrapOutput,
    finishResult: rendered,
    value: shouldWrapOutput
      ? withReadableStreamCleanup(stream, outcome => Promise.resolve(finish(outcome, streamedText, streamedUsageRecord)), {
          abortSignal,
          cancelOnAbort,
          detachPendingReaderCancellation,
          onChunk(chunk) {
            streamedText += uiMessageTextDelta(chunk) || ""
          },
        })
      : stream,
  }
}
