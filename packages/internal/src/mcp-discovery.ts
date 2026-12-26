import { isRecord } from "./object.ts"

type Send = (url: string | URL, init?: RequestInit) => Promise<Response>
const version = "2026-07-28"

function nameHeader(name: string) {
  if (/^[\x20-\x7e]+$/.test(name) && name.trim() === name && !name.startsWith("=?base64?")) return name
  let binary = ""
  for (const byte of new TextEncoder().encode(name)) binary += String.fromCharCode(byte)
  return `=?base64?${btoa(binary)}?=`
}

/** Let an SDK 1.x HTTP connection discover a stateless server while retaining SDK auth and response validation. */
export function mcpDiscoveryFetch(send: Send = fetch) {
  let stateless = false
  const fetchMcp: Send = async (url, init) => {
    if (stateless && init?.method === "GET") return new Response(null, { status: 405 })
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
    // SDK 1.x rejects HTTP errors before it can dispatch a JSON-RPC method error.
    if (!discover && response.status === 404 && response.headers.get("content-type")?.includes("application/json")) {
      const reply: unknown = await response.clone().json().catch(() => undefined)
      if (isRecord(reply) && reply.jsonrpc === "2.0" && message.id != null && reply.id === message.id && !("result" in reply)
        && isRecord(reply.error) && reply.error.code === -32601 && typeof reply.error.message === "string") {
        return new Response(response.body, { headers: response.headers })
      }
    }
    if (!discover || response.status === 401 || response.status === 403) return response
    if ([400, 404, 405].includes(response.status) || (response.ok && response.headers.get("content-type")?.includes("text/event-stream"))) {
      await response.body?.cancel()
      return send(url, init)
    }
    if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) return response
    const reply: unknown = await response.json()
    if (!isRecord(reply)) return Response.json(reply)
    if (isRecord(reply.error) && (reply.error.code === -32601 || reply.error.code === -32022)) return send(url, init)
    const result = reply.result
    if (isRecord(result) && Array.isArray(result.supportedVersions) && result.supportedVersions.includes(version)) {
      stateless = true
      result.serverInfo = isRecord(result._meta) ? result._meta["io.modelcontextprotocol/serverInfo"] : undefined
      result.serverInfo ??= { name: new URL(url).hostname, version: "unknown" }
      result.protocolVersion = isRecord(message.params) ? message.params.protocolVersion : undefined
    }
    return Response.json(reply)
  }
  return { fetch: fetchMcp, get protocolVersion() { return stateless ? version : undefined } }
}
