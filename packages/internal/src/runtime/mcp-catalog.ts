import { defineMCP, inputRequired, toolResult } from "h3-mcp-tools"

import { isRecord } from "../object.ts"

import type { StandardSchemaV1 } from "@standard-schema/spec"
import type { JSONSchemaDocument, MCPContent, MCPInputRequest } from "h3-mcp-tools"
import type { McpServer, McpTool, McpToolResult } from "./mcp-server.ts"

// ViteHub validates the raw arguments before dispatch so the caller gets field-level errors.
const argumentsSchema: StandardSchemaV1<Record<string, unknown>, Record<string, unknown>> = {
  "~standard": { version: 1, vendor: "vitehub", validate: value => isRecord(value) ? { value } : { issues: [{ message: "Expected an object." }] } },
}

/** Dispatch a bounded stateless request after origin, size, scope and argument checks. */
export async function dispatchMcpTools(
  request: Request,
  message: Record<string, unknown>,
  server: McpServer,
  tools: readonly McpTool[],
  invoke: (tool: McpTool, input: Record<string, unknown>) => Promise<McpToolResult | MCPInputRequest>,
) {
  const catalog = defineMCP({ origin: false, serverInfo: server.serverInfo })
  let failure: { cause: unknown } | undefined
  let outcome: Pick<McpToolResult, "isError" | "_meta"> | undefined
  for (const tool of tools) {
    catalog.tool(tool.name, {
      title: tool.title,
      description: tool.description,
      annotations: tool.annotations,
      _meta: tool._meta,
      // SAFETY: The catalog validates each input document at registration.
      validate: { input: { schema: argumentsSchema, jsonSchema: tool.inputSchema as JSONSchemaDocument } },
      async handler(call) {
        try {
          const result = await invoke(tool, call.arguments)
          if (!("content" in result)) return inputRequired(result)
          outcome = { isError: result.isError, _meta: result._meta }
          // SAFETY: The catalog checks every block, including images and resource links.
          return toolResult({ content: result.content as MCPContent[], structuredContent: result.structuredContent })
        }
        catch (cause) {
          failure = { cause }
          throw cause
        }
      },
    })
  }
  const headers = new Headers(request.headers)
  headers.set("accept", "application/json, text/event-stream")
  headers.set("content-type", "application/json")
  const response = await catalog.fetch(new Request(request.url, { method: "POST", headers, body: JSON.stringify(message), signal: request.signal }))
  if (failure) throw failure.cause
  // SAFETY: The local catalog returns a JSON-RPC result or error for this validated request.
  const { result, error } = await response.json() as { result: Record<string, unknown>, error?: { code: number, message: string, data?: unknown } }
  if (error) return { error, status: response.status }
  if (Array.isArray(result.tools)) {
    const byName = new Map(tools.map(tool => [tool.name, tool]))
    for (const descriptor of result.tools) {
      const tool = byName.get(descriptor.name)
      if (tool?.securitySchemes) descriptor.securitySchemes = tool.securitySchemes
      if (tool?.outputSchema) descriptor.outputSchema = tool.outputSchema
    }
    Object.assign(result, server.cache)
  }
  if (outcome) Object.assign(result, outcome)
  return { result }
}
