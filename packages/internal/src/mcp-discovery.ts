import { isRecord } from "./object.ts"

type Send = (url: string | URL, init?: RequestInit) => Promise<Response>
const version = "2026-07-28"

function nameHeader(name: string) {
  if (/^[\x20-\x7e]+$/.test(name) && name.trim() === name && !name.startsWith("=?base64?")) return name
  let binary = ""
  for (const byte of new TextEncoder().encode(name)) binary += String.fromCharCode(byte)
  return `=?base64?${btoa(binary)}?=`
}

async function streamedReply(response: Response, id: unknown) {
  if (!response.body) return
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ""
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return
      buffer += value
      const events = buffer.split(/(?:\r\n|\r(?!\n)|\n){2}/)
      buffer = events.pop() ?? ""
      for (const event of events) {
        const data = event.split(/\r\n|\r|\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5)).join("\n")
        if (!data.trim()) continue
        const reply: unknown = JSON.parse(data)
        if (isRecord(reply) && reply.id === id && ("result" in reply || "error" in reply)) return reply
      }
    }
  }
  finally {
    await reader.cancel()
  }
}

/** Let an SDK 1.x HTTP connection discover a stateless server while retaining SDK auth and response validation. */
export function mcpDiscoveryFetch(send: Send = fetch) {
  let stateless = false
  const fetchMcp: Send = async (url, init) => {
    if (stateless && init?.method === "GET") {
      const headers = new Headers(init.headers)
      if (!headers.has("last-event-id")) return new Response(null, { status: 405 })
      headers.set("MCP-Protocol-Version", version)
      return send(url, { ...init, headers })
    }
    if (init?.method !== "POST" || typeof init.body !== "string" || !init.body.startsWith("{")) return send(url, init)
    const message: unknown = JSON.parse(init.body)
    if (!isRecord(message) || typeof message.method !== "string") return send(url, init)
    const discover = message.method === "initialize"
    if (!discover && !stateless) return send(url, init)
    if (message.method === "notifications/initialized") return new Response(null, { status: 202 })
    const method = discover ? "server/discover" : message.method
    const params = !discover && isRecord(message.params) ? message.params : {}
    const headers = new Headers(init.headers)
    headers.set("MCP-Protocol-Version", version)
    headers.set("Mcp-Method", method)
    const name = method === "resources/read" ? params.uri : params.name
    if (typeof name === "string") headers.set("Mcp-Name", nameHeader(name))
    params._meta = {
      ...isRecord(params._meta) ? params._meta : {},
      "io.modelcontextprotocol/protocolVersion": version,
      "io.modelcontextprotocol/clientCapabilities": {},
    }
    const response = await send(url, { ...init, headers, body: JSON.stringify({ ...message, method, params }) })
    const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase()
    if (!discover && response.status === 404 && contentType === "application/json") {
      const reply: unknown = await response.clone().json().catch(() => undefined)
      if (isRecord(reply) && reply.jsonrpc === "2.0" && message.id != null && reply.id === message.id && !("result" in reply)
        && isRecord(reply.error) && reply.error.code === -32601 && typeof reply.error.message === "string") {
        return new Response(response.body, { headers: response.headers })
      }
    }
    if (!discover || response.status === 401 || response.status === 403) return response
    if ([400, 404, 405].includes(response.status)) {
      await response.body?.cancel()
      return send(url, init)
    }
    const streamed = contentType === "text/event-stream"
    if (!response.ok || (!streamed && contentType !== "application/json")) return response
    const reply: unknown = streamed ? await streamedReply(response, message.id) : await response.json()
    if (streamed && reply === undefined) return send(url, init)
    if (!isRecord(reply)) return Response.json(reply)
    if (isRecord(reply.error) && typeof reply.error.code === "number" && [-32601, -32600, -32000, -32022].includes(reply.error.code)) return send(url, init)
    const result = reply.result
    if (isRecord(result) && Array.isArray(result.supportedVersions)) {
      if (!result.supportedVersions.includes(version)) return send(url, init)
      stateless = true
      result.serverInfo = isRecord(result._meta) ? result._meta["io.modelcontextprotocol/serverInfo"] : undefined
      result.serverInfo ??= { name: new URL(url).hostname, version: "unknown" }
      result.protocolVersion = isRecord(message.params) ? message.params.protocolVersion : undefined
    }
    return Response.json(reply)
  }
  return { fetch: fetchMcp, get protocolVersion() { return stateless ? version : undefined } }
}
