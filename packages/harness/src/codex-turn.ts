/**
 * Translate one app-server turn. Keep native request IDs for replies and
 * match steering to this turn even when completion races the request.
 * Usage reports carry both the last response and the running token count.
 */
import type { HarnessEvent, Turn } from "./index.ts"
import { identifier, record, type CodexConnection, type Message } from "./codex-rpc.ts"

export function textInput(text: string) {
  return { type: "text", text, text_elements: [] }
}

function number(value: unknown) {
  return typeof value === "number" ? value : undefined
}

function usage(params: Message["params"]): HarnessEvent {
  const raw = record(params.tokenUsage)
  const last = record(raw.last)
  const responseId = params.responseId ?? raw.responseId
  return {
    type: "usage", scope: "response", raw,
    responseId: typeof responseId === "string" ? responseId : undefined,
    tokens: {
      inputTokens: number(last.inputTokens), outputTokens: number(last.outputTokens),
      cachedInputTokens: number(last.cachedInputTokens), cacheCreationTokens: number(last.cacheWriteInputTokens),
      reasoningOutputTokens: number(last.reasoningOutputTokens), usedTokens: number(last.totalTokens),
      totalProcessedTokens: number(record(raw.total).totalTokens),
    },
  }
}

function message(error: unknown) {
  return error && typeof error === "object" && "message" in error && typeof error.message === "string" ? error.message : undefined
}

const approvals = new Map([
  ["item/commandExecution/requestApproval", "command_execution"],
  ["item/fileChange/requestApproval", "file_change"],
  ["item/permissions/requestApproval", "permissions"],
  ["mcpServer/elicitation/request", "mcp_elicitation"],
])
const userInput = "item/tool/requestUserInput"

function reply({ method, params }: Message, response: Parameters<Turn["respond"]>[1]) {
  if ("answers" in response) {
    if (method !== userInput) throw new Error("Expected a Codex approval decision")
    return { answers: Object.fromEntries(Object.entries(response.answers).map(([key, value]) => [key, { answers: Array.isArray(value) ? value : [value] }])) }
  }
  if (method === userInput) throw new Error("Expected Codex user input")
  if (method === "item/permissions/requestApproval") return { permissions: response.approved ? params.permissions : {}, scope: "turn" }
  if (method === "mcpServer/elicitation/request") return { action: response.approved ? "accept" : "decline", content: null, _meta: null }
  return { decision: response.approved ? "accept" : "decline" }
}

function tool(item: Message["params"], completed: boolean): HarnessEvent {
  const kind = identifier(item.type).replace(/[A-Z]/g, letter => "_" + letter.toLowerCase())
  const failed = item.status === "failed" || item.status === "declined"
  return {
    type: completed ? "tool-end" : "tool-start", id: identifier(item.id),
    name: typeof item.tool === "string" ? item.tool : kind,
    title: typeof item.command === "string" ? item.command : undefined,
    input: item.arguments ?? item, output: item.result ?? item, durationMs: number(item.durationMs),
    error: failed ? message(item.error) ?? "Codex tool failed." : undefined,
  }
}

export function codexTurn(rpc: CodexConnection, threadId: string, id: string): Turn {
  const requests = new Map<string, Message>()
  const resolutions = new Map<string, HarnessEvent>()
  const phases = new Map<string, "commentary" | "final">()
  const streamed = new Set<string>()
  let active = true

  async function* events(): AsyncGenerator<HarnessEvent> {
    for await (const frame of rpc.messages()) {
      const { method, params } = frame
      const turn = params.turn ? record(params.turn) : undefined
      const turnId = params.turnId ?? turn?.id
      const matches = (!params.threadId || params.threadId === threadId) && (!turnId || turnId === id)
      if (frame.id !== undefined) {
        const name = approvals.get(method)
        if (!matches || (!name && method !== userInput)) {
          rpc.send({ id: frame.id, error: { code: -32601, message: "Unsupported Codex request" } })
          continue
        }
        const requestId = String(frame.id)
        requests.set(requestId, frame)
        if (name) yield { type: "approval", name, id: requestId, input: params, reason: typeof params.reason === "string" ? params.reason : undefined }
        else yield { type: "input", id: requestId, questions: params.questions }
        continue
      }
      if (!matches) continue
      switch (method) {
        case "serverRequest/resolved": {
          const key = String(params.requestId)
          requests.delete(key)
          const resolution = resolutions.get(key)
          resolutions.delete(key)
          if (resolution) yield resolution
          break
        }
        case "item/started":
        case "item/completed": {
          const item = record(params.item)
          const key = identifier(item.id)
          const completed = method === "item/completed"
          if (item.type === "agentMessage") {
            if (item.phase === "commentary" || item.phase === "final_answer") phases.set(key, item.phase === "commentary" ? "commentary" : "final")
            if (completed && !streamed.has(key) && typeof item.text === "string" && item.text) {
              yield { type: "text", id: key, messageId: key, text: item.text, phase: phases.get(key) ?? "final" }
            }
          }
          else if (item.type === "plan") yield { type: "plan", id: key, kind: method, value: item }
          else if (item.type === "userMessage") {
            if (completed && Array.isArray(item.content)) {
              const text = item.content.map(record).filter(part => part.type === "text").map(part => part.text).join("")
              yield { type: "data", id: key, kind: "userMessage", value: text }
            }
          }
          else if (item.type === "subAgentActivity") yield { type: "task", id: key, kind: method, value: item }
          else if (["commandExecution", "fileChange", "mcpToolCall", "dynamicToolCall", "collabAgentToolCall", "webSearch", "imageView", "imageGeneration"].includes(String(item.type))) {
            yield tool(item, completed)
          }
          break
        }
        case "item/agentMessage/delta": {
          const key = identifier(params.itemId)
          streamed.add(key)
          yield { type: "text", id: key, messageId: key, text: String(params.delta), phase: phases.get(key) ?? "final" }
          break
        }
        case "item/reasoning/textDelta":
        case "item/reasoning/summaryTextDelta":
          yield { type: "reasoning", id: [method, params.itemId, params.summaryIndex ?? params.contentIndex].join(":"), text: String(params.delta) }
          break
        case "thread/tokenUsage/updated":
          yield usage(params)
          break
        case "item/plan/delta":
          yield { type: "plan", kind: method, id: identifier(params.itemId), value: params.delta }
          break
        case "item/commandExecution/outputDelta":
        case "item/fileChange/outputDelta":
        case "item/mcpToolCall/progress":
          yield { type: "data", kind: method, id: identifier(params.itemId), value: params.delta ?? params.message }
          break
        case "turn/plan/updated":
          yield { type: "plan", kind: "turn.plan.updated", value: params }
          break
        case "turn/diff/updated":
          yield { type: "diff", kind: "turn.diff.updated", value: params.diff }
          break
        case "error":
          yield { type: params.willRetry ? "warning" : "failure", message: message(params.error) ?? "Codex reported an error." }
          break
        case "warning":
        case "configWarning":
        case "deprecationNotice":
          yield { type: "warning", message: String(params.message ?? params.summary) }
          break
        case "turn/completed":
          if (turn?.id !== id) break
          active = false
          yield {
            type: "terminal", reason: message(turn.error),
            outcome: turn.status === "completed" ? "completed" : turn.status === "interrupted" ? "aborted" : "failed",
          }
          return
      }
    }
  }

  return {
    id, events: events(),
    async steer(text) {
      if (!active) return "unavailable"
      const result = await rpc.request("turn/steer", { threadId, expectedTurnId: id, input: [textInput(text)] })
      return result.turnId === id ? "accepted" : "unavailable"
    },
    async respond(requestId, response) {
      const request = requests.get(requestId)
      if (!active || !request) throw new Error("No matching Codex request")
      rpc.send({ id: request.id, result: reply(request, response) })
      requests.delete(requestId)
      resolutions.set(requestId, "approved" in response
        ? { type: "decision", id: requestId, approved: response.approved }
        : { type: "answered", id: requestId, answers: response.answers })
    },
    async interrupt() {
      if (active) await rpc.request("turn/interrupt", { threadId, turnId: id })
    },
  }
}
