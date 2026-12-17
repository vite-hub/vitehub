/**
 * Step log of one Workflow turn of the model Driver.
 *
 * The log holds each finished model call and each tool call of the main loop under a key, so that a
 * Workflow retry of an interrupted turn gives the loop the recorded results and continues after them.
 * `put` adds a step only while this attempt holds the Invocation and the key is new. When a model step
 * or the start of a tool call is not confirmed, the call fails, so a log never has a gap that a retry
 * could run a second time.
 */
import { agentDiagnostics } from "../agent-diagnostics.ts"
import { readAgentErrorProperty } from "../agent-error.ts"
import type { LanguageModelMiddleware } from "ai"

const formatVersion = "1"
const maxStepLength = 1_048_576
const bytesTag = "$vitehub.bytes"
const dateTag = "$vitehub.date"

type GenerateResult = Awaited<ReturnType<NonNullable<LanguageModelMiddleware["wrapGenerate"]>>>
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
  /** Starts the log before the main loop. Returns false when the turn runs without a log. */
  begin(): Promise<boolean>
  /** Marks the end of the main loop. A retry does not continue past it. */
  end(): Promise<void>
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
    if (raw instanceof Uint8Array) return { [bytesTag]: btoa(Array.from(raw, byte => String.fromCharCode(byte)).join("")) }
    return item
  })
}

function decodeStep(text: string): unknown {
  return JSON.parse(text, (_key, item: unknown) => {
    if (!item || typeof item !== "object") return item
    const date: unknown = Reflect.get(item, dateTag)
    if (typeof date === "string") return new Date(date)
    const bytes: unknown = Reflect.get(item, bytesTag)
    if (typeof bytes === "string") return Uint8Array.from(atob(bytes), character => character.charCodeAt(0))
    return item
  })
}

type ReplayEvent = "oversized" | "resumed" | "model" | "repair" | "tool" | "blocked" | "retried" | "incomplete" | "ended" | "missing"

export function createAgentStepLog(invocationId: string, report: (event: ReplayEvent) => void, put: (key: string, value: string) => Promise<boolean>): AgentStepLog {
  const recorded = new Map<string, string>()
  let active = false
  let modelCalls = 0
  const unconfirmed = () => agentDiagnostics.AGENT_INVOCATION_STORE_UNCONFIRMED({ step: "record a step of the Workflow turn" })
  const record = async (key: string, value: unknown): Promise<boolean> => {
    const text = encodeStep(value)
    if (new TextEncoder().encode(text).byteLength <= maxStepLength) return await put(key, text)
    report("oversized")
    console.warn(`[vitehub] Invocation ${invocationId} exceeded the ${maxStepLength} bytes per step limit. The turn continues, but it cannot resume from its step log.`)
    if (!await put("incomplete", formatVersion)) return false
    active = false
    return true
  }
  return {
    async begin() {
      active = recorded.has("begin") || await put("begin", formatVersion)
      if (!active) console.warn("[vitehub] The Invocations store did not confirm the first step of this Workflow turn, so the turn runs without a step log, and a Workflow retry cannot continue it.")
      return active
    },
    async end() {
      if (active && !await put("loop-end", formatVersion)) throw unconfirmed()
    },
    middleware: {
      wrapGenerate: async ({ doGenerate }) => {
        if (!active) return await doGenerate()
        const key = `model:${modelCalls}`
        const stored = recorded.get(key)
        if (stored !== undefined) {
          report("model")
          modelCalls++
          // SAFETY: Only wrapGenerate below writes `model:` steps, in the shape of a generate result.
          return decodeStep(stored) as GenerateResult
        }
        const result = await doGenerate()
        modelCalls++
        const { content, finishReason, providerMetadata, response, usage, warnings } = result
        const step = { content, finishReason, providerMetadata, response: response && { id: response.id, modelId: response.modelId, timestamp: response.timestamp }, usage, warnings }
        if (!await record(key, step)) throw unconfirmed()
        return result
      },
    },
    async repair<T>(toolCallId: string, run: () => Promise<T>) {
      if (!active) return await run()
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
      const entries = new Map(steps.map(step => [step.key, step.value]))
      if (entries.get("begin") !== formatVersion || entries.has("incomplete") || entries.has("loop-end")) {
        report(entries.has("incomplete") ? "incomplete" : entries.has("loop-end") ? "ended" : "missing")
        return false
      }
      report("resumed")
      for (const [key, value] of entries) recorded.set(key, value)
      return true
    },
    toolCall(toolCallId, safe) {
      if (!active) return
      const startKey = `tool-start:${modelCalls - 1}:${toolCallId}`
      const endKey = `tool-end:${modelCalls - 1}:${toolCallId}`
      const ended = recorded.get(endKey)
      const interrupted = recorded.has(startKey) && ended === undefined
      const blocked = interrupted && (!safe || recorded.get(startKey) !== "safe")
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
