/** Match a replayed MCP call to its JSON or event-stream response. Ignore unrelated notifications. */
import { isRecord } from "@vite-hub/internal/object"
import { connectionsErrorDiagnostics } from "../error-diagnostics.ts"

async function* messages(response: Response): AsyncGenerator<unknown> {
  if (response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "text/event-stream") {
    yield await response.json()
    return
  }
  if (!response.body) return
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let line = ""
  let carriage = false
  let data: string[] = []
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return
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

async function toolOutcome(body: string | undefined, response: Response | undefined) {
  if (!body || !response) return "unknown"
  const request: unknown = JSON.parse(body)
  if (!isRecord(request) || (typeof request.id !== "string" && typeof request.id !== "number")) return "unknown"
  for await (const message of messages(response)) {
    if (!isRecord(message) || message.jsonrpc !== "2.0" || message.id !== request.id || "method" in message) continue
    if ("error" in message) return isRecord(message.error) && Number.isInteger(message.error.code) && typeof message.error.message === "string" && !("result" in message) ? "failed" : "unknown"
    const result = message.result
    if (!isRecord(result)) return "unknown"
    if (result.isError === true) return "failed"
    if (result.isError !== undefined && result.isError !== false) return "unknown"
    return Array.isArray(result.content) ? "executed" : "unknown"
  }
  return "unknown"
}

export async function approvedFetchResult(stored: { body?: string, tool?: string }, response: Response | undefined, execution: { rejected: boolean }) {
  if (stored.tool) {
    const outcome = await toolOutcome(stored.body, response)
    if (outcome === "failed") {
      execution.rejected = true
      throw connectionsErrorDiagnostics.CONNECTIONS_PROVIDER_FAILED({ action: stored.tool, problem: "tool" })
    }
    if (outcome === "unknown") throw connectionsErrorDiagnostics.CONNECTIONS_EXECUTION_UNKNOWN({})
  }
  return response ? { status: response.status } : undefined
}
