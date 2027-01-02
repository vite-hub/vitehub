/** Match a replayed MCP call to its JSON or event-stream response. Ignore unrelated notifications. */
import { isRecord } from "@vite-hub/internal/object"
import { connectionsErrorDiagnostics } from "../error-diagnostics.ts"

const emptyBody = Symbol("empty body")

async function* messages(response: Response): AsyncGenerator<unknown> {
  if (response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "text/event-stream") {
    const bytes = await response.arrayBuffer()
    yield bytes.byteLength ? JSON.parse(new TextDecoder().decode(bytes)) : emptyBody
    return
  }
  if (!response.body) return
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let empty = true
  let line = ""
  let carriage = false
  let data: string[] = []
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) {
        if (empty) yield emptyBody
        return
      }
      empty = false
      for (const char of value) {
        const skip = carriage && char === "\n"
        carriage = char === "\r"
        if (skip) continue
        if (!carriage && char !== "\n") {
          line += char
          continue
        }
        if (!line && data.length) {
          const payload = data.join("\n")
          data = []
          if (payload.trim()) yield JSON.parse(payload)
        }
        if (line === "data" || line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""))
        line = ""
      }
    }
  }
  finally {
    void reader.cancel().catch(() => undefined)
  }
}

/** The message that answers `id`, once it arrives. Leaving the stream here cancels it. */
export async function replyTo(id: string, response: Response) {
  for await (const message of messages(response)) {
    if (isRecord(message) && message.jsonrpc === "2.0" && message.id === id && !("method" in message)) return message
  }
}

async function toolOutcome(body: string | undefined, response: Response) {
  if (!body) return
  const request: unknown = JSON.parse(body)
  if (!isRecord(request) || (typeof request.id !== "string" && typeof request.id !== "number")) return
  for await (const message of messages(response)) {
    if (message === emptyBody && response.status >= 400 && response.status < 500 && response.status !== 408) return { failed: true, result: undefined }
    if (!isRecord(message) || message.jsonrpc !== "2.0" || message.id !== request.id || "method" in message) continue
    if ("error" in message) {
      const error = message.error
      if (!isRecord(error) || !Number.isInteger(error.code) || typeof error.message !== "string" || "result" in message) return
      return { failed: true, result: { error } }
    }
    const result = message.result
    if (!isRecord(result)) return
    if (result.isError === true) return { failed: true, result }
    if (result.isError !== undefined && result.isError !== false) return
    if (response.ok && Array.isArray(result.content)) return { failed: false, result }
    return
  }
}

export async function checkToolResponse(tool: string, body: string | undefined, response: Response, execution: { rejected: boolean }) {
  execution.rejected = false
  const outcome = await toolOutcome(body, response)
  if (!outcome) throw connectionsErrorDiagnostics.CONNECTIONS_EXECUTION_UNKNOWN({})
  if (outcome.failed) {
    execution.rejected = true
    if (outcome.result === undefined) throw connectionsErrorDiagnostics.CONNECTIONS_PROVIDER_FAILED({ action: tool, status: response.status })
    const failure = connectionsErrorDiagnostics.CONNECTIONS_PROVIDER_FAILED({ action: tool, problem: "tool" })
    throw Object.defineProperty(failure, "result", { value: outcome.result })
  }
  return outcome.result
}
