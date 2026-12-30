/**
 * Step log of one Workflow turn or inline Chat turn of the model Driver.
 *
 * The log holds each finished model call and each tool call of the main loop under a key, so that a
 * retry of an interrupted turn gives the loop the recorded results and continues after them.
 * `put` adds a step only while this attempt holds the Invocation and the key is new. It resolves to
 * `undefined` when the write timed out or its result is unknown. When a model step
 * or the start of a tool call is not confirmed, the call fails, so a log never has a gap that a retry
 * could run a second time. When the store did not answer the write of the first step, the turn fails
 * before the model runs, because a late first step makes an attempt that ran without a log look like
 * one that a retry can continue. A streamed model call is one step, recorded when its stream ends, in the shape
 * of a generate result, so a retry can replay it as a stream or as a generate result. The AI SDK starts
 * the tools of a streamed call after the last part of its stream, so that step is in the log first. An
 * error part in a stream ends the log, because a replay cannot give that error back. The
 * first step holds a fingerprint of the model and of the name and input schema of each tool, because a
 * recorded step is valid only for them. A retry with another fingerprint
 * does not continue. Instructions are not in the fingerprint: they can be different in each attempt. The
 * log does not hold the calls after the loop, such as an output repair call. A retry of an attempt that
 * stopped after the loop replays the loop and makes those calls again.
 */
import { agentDiagnostics } from "../runtime-diagnostics.ts"
import { readAgentErrorProperty } from "../agent-error.ts"
import type { AgentInvocationStep } from "../invocations.ts"
import type { LanguageModelMiddleware } from "ai"
import { loadAiSdk } from "./ai-sdk-runtime.ts"
import { fromBase64 } from "./base64.ts"
import { bytesToBase64 } from "@vite-hub/internal/base64"

const formatVersion = "1"
const maxStepLength = 1_048_576
const bytesTag = "$vitehub.bytes"
const dateTag = "$vitehub.date"

type GenerateResult = Awaited<ReturnType<NonNullable<LanguageModelMiddleware["wrapGenerate"]>>>
type StreamResult = Awaited<ReturnType<NonNullable<LanguageModelMiddleware["wrapStream"]>>>
type StreamPart = StreamResult["stream"] extends ReadableStream<infer Part> ? Part : never
type Content = GenerateResult["content"][number]
type TextContent = Extract<Content, { type: "reasoning" | "text" }>
type ModelStep = Pick<GenerateResult, "content" | "finishReason" | "providerMetadata" | "usage" | "warnings"> & { response?: Pick<NonNullable<GenerateResult["response"]>, "id" | "modelId" | "timestamp"> }
type ToolCallOutcome = { output: unknown } | { error: { code?: unknown, message: string, name: string } }

export interface AgentStepToolCall {
  blocked: boolean
  /** Returns the recorded output or throws the recorded error. Absent when the call has no recorded end. */
  replay?: () => unknown
  /** Records the start. Throws when `required` and the store does not confirm it. */
  start(required: boolean): Promise<void>
  finish(output: unknown): Promise<void>
  fail(error: unknown): Promise<void>
}

export interface AgentStepLog {
  /**
   * Starts the log before the main loop. Returns false when the store is not open or refused the first step, and the turn runs without a log.
   * Throws `AGENT_INVOCATION_STORE_UNCONFIRMED` when the result of the first write is unknown.
   * Throws `AGENT_INVOCATION_DRIVER_INTERRUPTED` when the steps of an interrupted attempt have another `definition`.
   */
  begin(definition: string): Promise<boolean>
  repair<T>(toolCallId: string, run: () => Promise<T>): Promise<T>
  middleware: LanguageModelMiddleware
  /** Loads the steps of an interrupted attempt. Returns false when a retry cannot continue from them. */
  resume(steps: ReadonlyArray<{ key: string, value: string }>): boolean
  /** The log entry of one tool call of the current step. Undefined while the log is off. */
  toolCall(toolCallId: string, safe: boolean): AgentStepToolCall | undefined
}

function encodeStep(value: unknown): string {
  return JSON.stringify(value, function (this: Record<string, unknown>, key: string, item: unknown) {
    const raw = this[key]
    if (raw instanceof Date) return { [dateTag]: raw.toISOString() }
    if (raw instanceof Uint8Array) return { [bytesTag]: bytesToBase64(raw) }
    return item
  })
}

function encodeBoundedStep(value: unknown): string | undefined {
  const text = encodeStep(value)
  if (3 * text.length <= maxStepLength || (text.length <= maxStepLength && new TextEncoder().encode(text).byteLength <= maxStepLength)) return text
}

function decodeStep(text: string): unknown {
  if (!text.includes("$vitehub.") && !text.includes("\\u")) return JSON.parse(text)
  return JSON.parse(text, (_key, item: unknown) => {
    if (!item || typeof item !== "object") return item
    const date: unknown = Reflect.get(item, dateTag)
    if (typeof date === "string") return new Date(date)
    const bytes: unknown = Reflect.get(item, bytesTag)
    if (typeof bytes === "string") return fromBase64(bytes)
    return item
  })
}

export function createGmailResultStep(
  retries: number,
  load: () => Promise<AgentInvocationStep[] | symbol | undefined>,
  put: (step: AgentInvocationStep) => Promise<boolean | undefined>,
  disableRetry: () => Promise<boolean>,
): {
  readonly saved: boolean
  read(): Promise<{ value: unknown } | undefined>
  save(value: unknown): Promise<void>
} {
  const key = "gmail.result"
  let recorded = false
  return {
    get saved() { return recorded },
    async read() {
      const steps = await load()
      if (!Array.isArray(steps)) throw agentDiagnostics.AGENT_INVOCATION_STORE_UNCONFIRMED({ step: "read the Gmail answer" })
      const saved = steps.find(step => step.key === key)
      if (!saved) return
      recorded = true
      // SAFETY: save wraps the answer so even an undefined result has a step.
      return decodeStep(saved.value) as { value: unknown }
    },
    async save(value: unknown) {
      if (recorded || retries <= 0) return
      try {
        const encoded = encodeBoundedStep({ value })
        recorded = encoded !== undefined && await put({ key, value: encoded }) === true
      }
      catch {
        recorded = false
      }
      if (!recorded && !await disableRetry()) throw agentDiagnostics.AGENT_INVOCATION_STORE_UNCONFIRMED({ step: "disable the Gmail retry" })
    },
  }
}

function collectStreamedStep(): (part: StreamPart) => ModelStep | undefined {
  const content: Content[] = []
  const open = new Map<string, TextContent>()
  const step: Pick<ModelStep, "content" | "warnings"> & Partial<ModelStep> = { content, warnings: [] }
  const append = (type: "reasoning" | "text", part: { delta?: string, id: string, providerMetadata?: Content["providerMetadata"] }) => {
    const key = `${type}:${part.id}`
    const item: TextContent = open.get(key) ?? { text: "", type }
    if (!open.has(key)) {
      open.set(key, item)
      content.push(item)
    }
    item.text += part.delta ?? ""
    if (part.providerMetadata) item.providerMetadata = part.providerMetadata
    return item
  }
  return (part) => {
    switch (part.type) {
      case "text-start":
      case "text-delta":
        append("text", part)
        return
      case "text-end": {
        const item = append("text", part)
        if (item.type === "text" && part.citations) item.citations = part.citations
        return
      }
      case "reasoning-start":
      case "reasoning-delta":
      case "reasoning-end":
        append("reasoning", part)
        return
      case "tool-input-start":
      case "tool-input-delta":
      case "tool-input-end":
      case "ping":
      case "raw":
      case "error":
        return
      case "stream-start":
        step.warnings = part.warnings
        return
      case "response-metadata":
        step.response = { id: part.id, modelId: part.modelId, timestamp: part.timestamp }
        return
      case "finish":
        return { ...step, finishReason: part.finishReason, providerMetadata: part.providerMetadata, usage: part.usage }
      default:
        content.push(part)
    }
  }
}

type ReplayEvent = "oversized" | "resumed" | "model" | "repair" | "tool" | "blocked" | "retried" | "incomplete" | "missing"

export function createAgentStepLog(id: string, report: (event: ReplayEvent) => void, put: (key: string, value: string) => Promise<boolean | undefined>): AgentStepLog {
  let recorded = new Map<string, string>()
  let active = false
  let modelCalls = 0
  let streaming = false
  const unconfirmed = () => agentDiagnostics.AGENT_INVOCATION_STORE_UNCONFIRMED({ step: "record a step of the turn" })
  const stop = async (): Promise<boolean> => {
    if (!await put("incomplete", formatVersion)) return false
    active = false
    return true
  }
  const record = async (key: string, value: unknown): Promise<boolean> => {
    const text = encodeBoundedStep(value)
    if (text !== undefined) return await put(key, text) === true
    report("oversized")
    console.warn(`[vitehub] Invocation ${id} exceeded the ${maxStepLength} bytes per step limit. The turn continues, but it cannot resume from its step log.`)
    return await stop()
  }
  return {
    async begin(definition) {
      const begin = `${formatVersion}:${definition}`
      const interrupted = recorded.get("begin")
      if (interrupted !== undefined && interrupted !== formatVersion && interrupted !== begin) throw Object.assign(agentDiagnostics.AGENT_INVOCATION_DRIVER_INTERRUPTED({ id }), { isRetryable: false as const })
      const confirmed = interrupted !== undefined || await put("begin", begin)
      if (confirmed === undefined) throw unconfirmed()
      active = confirmed
      if (!active) console.warn("[vitehub] The Invocations store did not confirm the first step of this turn, so the turn runs without a step log, and a retry cannot continue it.")
      return active
    },
    middleware: {
      wrapGenerate: async ({ doGenerate }) => {
        if (!active) return await doGenerate()
        streaming = false
        const key = `model:${modelCalls}`
        const stored = recorded.get(key)
        if (stored !== undefined) {
          report("model")
          modelCalls++
          // SAFETY: Both middleware methods store model steps in the shape of a generate result.
          return decodeStep(stored) as GenerateResult
        }
        const result = await doGenerate()
        modelCalls++
        const { content, finishReason, providerMetadata, response, usage, warnings } = result
        const step: ModelStep = { content, finishReason, providerMetadata, response: response && { id: response.id, modelId: response.modelId, timestamp: response.timestamp }, usage, warnings }
        if (!await record(key, step)) throw unconfirmed()
        return result
      },
      wrapStream: async (options) => {
        if (!active) return await options.doStream()
        const key = `model:${modelCalls}`
        const stored = recorded.get(key)
        streaming = stored === undefined
        if (stored !== undefined) {
          report("model")
          modelCalls++
          const { simulateStreamingMiddleware } = await loadAiSdk()
          // SAFETY: wrapGenerate and wrapStream write each `model:` step as a ModelStep, which has the fields of a generate result that the simulated stream reads.
          return await simulateStreamingMiddleware().wrapStream!({ ...options, doGenerate: async () => decodeStep(stored) as GenerateResult })
        }
        const result = await options.doStream()
        modelCalls++
        const stepAtLastPart = collectStreamedStep()
        return {
          ...result,
          stream: result.stream.pipeThrough(new TransformStream<StreamPart, StreamPart>({
            async transform(part, controller) {
              if (active) {
                const ended = stepAtLastPart(part)
                const confirmed = part.type === "error" ? await stop() : !ended || await record(key, ended)
                if (!confirmed) throw unconfirmed()
              }
              controller.enqueue(part)
            },
          })),
        }
      },
    },
    async repair<T>(toolCallId: string, run: () => Promise<T>) {
      if (!active || streaming) return await run()
      const key = `tool-repair:${modelCalls - 1}:${toolCallId}`
      const stored = recorded.get(key)
      if (stored !== undefined) report("repair")
      // SAFETY: The repair callback wrote this result for the same model step and tool call.
      if (stored !== undefined) return decodeStep(stored) as T
      const result = await run()
      if (!await record(key, result)) throw unconfirmed()
      return result
    },
    resume(steps) {
      const entries = new Map<string, string>()
      for (const step of steps) entries.set(step.key, step.value)
      const begin = entries.get("begin")
      if (!(begin === formatVersion || begin?.startsWith(`${formatVersion}:`)) || entries.has("incomplete")) {
        report(entries.has("incomplete") ? "incomplete" : "missing")
        return false
      }
      report("resumed")
      recorded = entries
      return true
    },
    toolCall(toolCallId, safe) {
      if (!active) return
      const startKey = `tool-start:${modelCalls - 1}:${toolCallId}`
      const endKey = `tool-end:${modelCalls - 1}:${toolCallId}`
      const ended = recorded.get(endKey)
      const interrupted = recorded.has(startKey) && ended === undefined
      const blocked = interrupted && (!safe || recorded.get(startKey) === "never")
      if (blocked) report("blocked")
      return {
        blocked,
        ...(ended === undefined ? {} : {
          replay() {
            report("tool")
            // SAFETY: Only finish and fail below write `tool-end:` steps.
            const outcome = decodeStep(ended) as ToolCallOutcome
            if ("error" in outcome) throw Object.assign(new Error(outcome.error.message), { code: outcome.error.code, name: outcome.error.name })
            return outcome.output
          },
        }),
        async start(required) {
          if (interrupted) report("retried")
          if (!recorded.has(startKey) && !await put(startKey, required ? "never" : "safe") && required) throw unconfirmed()
        },
        async finish(output) {
          await record(endKey, { output })
        },
        async fail(error) {
          const { message, name } = error instanceof Error ? error : { message: String(error), name: "Error" }
          await record(endKey, { error: { code: readAgentErrorProperty(error, "code"), message, name } })
        },
      }
    },
  }
}
