import { defineMCP, inputRequired, toolResult } from "h3-mcp-tools"

import { isRecord } from "../object.ts"

import type { StandardSchemaV1 } from "@standard-schema/spec"
import type { JSONSchemaDocument, MCPContent, MCPInputRequest } from "h3-mcp-tools"
import type { McpServer, McpServerInfo, McpTool, McpToolResult } from "./mcp-server.ts"

const validatedArgumentsSchema: StandardSchemaV1<Record<string, unknown>, Record<string, unknown>> = {
  "~standard": { version: 1, vendor: "vitehub", validate: value => isRecord(value) ? { value } : { issues: [{ message: "Expected an object." }] } },
}

interface McpDispatchContext {
  failure?: { cause: unknown }
  invoke: (tool: McpTool, input: Record<string, unknown>) => Promise<McpToolResult | MCPInputRequest>
  outcome?: Pick<McpToolResult, "isError" | "_meta">
}

interface CompiledMcpCatalog {
  byName: Map<string, McpTool>
  catalog: ReturnType<typeof defineMCP>
}

interface ServerCatalogCache {
  byArray: WeakMap<readonly McpTool[], CompiledMcpCatalog>
  byElements: Array<{ compiled: CompiledMcpCatalog, tools: readonly McpTool[] }>
  bySingle: WeakMap<McpTool, CompiledMcpCatalog>
}

const maxElementCacheEntries = 16
const catalogCaches = new WeakMap<McpServerInfo, ServerCatalogCache>()
const dispatchContexts = new WeakMap<Request, McpDispatchContext>()

function compileMcpCatalog(serverInfo: McpServerInfo, tools: readonly McpTool[]): CompiledMcpCatalog {
  const catalog = defineMCP({ origin: false, serverInfo })
  const byName = new Map<string, McpTool>()
  for (const tool of tools) {
    byName.set(tool.name, tool)
    catalog.tool(tool.name, {
      title: tool.title,
      description: tool.description,
      annotations: tool.annotations,
      _meta: tool._meta,
      // SAFETY: The catalog validates each input document at registration.
      validate: { input: { schema: validatedArgumentsSchema, jsonSchema: tool.inputSchema as JSONSchemaDocument } },
      async handler(call, event) {
        const context = dispatchContexts.get(event.req)
        if (!context) return toolResult({ content: [] })
        try {
          const result = await context.invoke(tool, call.arguments)
          if (!("content" in result)) return inputRequired(result)
          context.outcome = { isError: result.isError, _meta: result._meta }
          // SAFETY: The catalog checks every block, including images and resource links.
          return toolResult({ content: result.content as MCPContent[], structuredContent: result.structuredContent })
        }
        catch (cause) {
          context.failure = { cause }
          throw cause
        }
      },
    })
  }
  return { byName, catalog }
}

function getCompiledMcpCatalog(serverInfo: McpServerInfo, tools: readonly McpTool[]): CompiledMcpCatalog {
  let cache = catalogCaches.get(serverInfo)
  if (!cache) {
    cache = { byArray: new WeakMap(), byElements: [], bySingle: new WeakMap() }
    catalogCaches.set(serverInfo, cache)
  }
  if (tools.length === 1) {
    const tool = tools[0]!
    let compiled = cache.bySingle.get(tool)
    if (!compiled) {
      compiled = compileMcpCatalog(serverInfo, tools)
      cache.bySingle.set(tool, compiled)
    }
    return compiled
  }
  const byArray = cache.byArray.get(tools)
  if (byArray) return byArray
  const matchIndex = cache.byElements.findIndex(entry => entry.tools.length === tools.length && entry.tools.every((tool, index) => tool === tools[index]))
  if (matchIndex !== -1) {
    const matched = cache.byElements[matchIndex]!
    if (matchIndex > 0) {
      cache.byElements.splice(matchIndex, 1)
      cache.byElements.unshift(matched)
    }
    cache.byArray.set(tools, matched.compiled)
    return matched.compiled
  }
  const compiled = compileMcpCatalog(serverInfo, tools)
  cache.byArray.set(tools, compiled)
  cache.byElements.unshift({ compiled, tools: [...tools] })
  if (cache.byElements.length > maxElementCacheEntries) cache.byElements.pop()
  return compiled
}

/** Dispatch a bounded stateless request after origin, size, scope and argument checks. */
export async function dispatchMcpTools(
  request: Request,
  message: Record<string, unknown>,
  server: McpServer,
  tools: readonly McpTool[],
  invoke: (tool: McpTool, input: Record<string, unknown>) => Promise<McpToolResult | MCPInputRequest>,
) {
  const { byName, catalog } = getCompiledMcpCatalog(server.serverInfo, tools)
  const headers = new Headers(request.headers)
  headers.set("accept", "application/json, text/event-stream")
  headers.set("content-type", "application/json")
  const inner = new Request(request.url, { method: "POST", headers, body: JSON.stringify(message), signal: request.signal })
  const context: McpDispatchContext = { invoke }
  dispatchContexts.set(inner, context)
  const response = await catalog.fetch(inner)
  if (context.failure) throw context.failure.cause
  // SAFETY: The local catalog returns a JSON-RPC result or error for this validated request.
  const { result, error } = await response.json() as { result: Record<string, unknown>, error?: { code: number, message: string, data?: unknown } }
  if (error) return { error, status: response.status }
  if (Array.isArray(result.tools)) {
    for (const descriptor of result.tools) {
      const tool = byName.get(descriptor.name)
      if (tool?.securitySchemes) descriptor.securitySchemes = tool.securitySchemes
      if (tool?.outputSchema) descriptor.outputSchema = tool.outputSchema
    }
    Object.assign(result, server.cache)
  }
  if (context.outcome) Object.assign(result, context.outcome)
  return { result }
}
