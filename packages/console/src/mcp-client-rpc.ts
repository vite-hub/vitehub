import { answerOperationRpc, operationRpcRefusal, readOperationRpcCall } from "@vite-hub/internal/operation-rpc"
import { z } from "zod"

import { callConsoleMcpTool, completeConsoleMcp, consoleMcpError, consoleMcpStateProject, connectConsoleMcp, disconnectConsoleMcp, getConsoleMcpPrompt, isConsoleMcpError, listConsoleMcp, listConsoleMcpItems, readConsoleMcpResource, reconnectConsoleMcp } from "./mcp-client.ts"
import { sectionModeIn } from "./member-apps.ts"

import type { ConsoleMcpResults } from "@vite-hub/internal/console-mcp"
import type { OperationRpcReply } from "@vite-hub/internal/operation-rpc"
import type { ConsoleMcpScope } from "./mcp-client.ts"

type OperationRpcFailure = Extract<OperationRpcReply, { e: unknown }>["e"]

/** The largest request body of an MCP client call: a tool call carries up to 256 KiB of arguments. */
export const consoleMcpMaxRequestBytes = 300 * 1_024

/**
 * Reads the body of an MCP client call as text. It stops reading and cancels the body once it passes
 * `consoleMcpMaxRequestBytes`, and returns undefined then, so a large body is not buffered in full.
 */
export async function readConsoleMcpRequest(request: Request, maximumBytes = consoleMcpMaxRequestBytes): Promise<string | undefined> {
  if (!request.body) return ""
  const reader = request.body.getReader()
  const decoder = new TextDecoder()
  let text = ""
  let bytes = 0
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) return text + decoder.decode()
      bytes += chunk.value.byteLength
      if (bytes > maximumBytes) {
        await reader.cancel().catch(() => undefined)
        return undefined
      }
      text += decoder.decode(chunk.value, { stream: true })
    }
  }
  finally {
    reader.releaseLock()
  }
}

const id = z.string().min(1).max(64)
const optionalText = z.string().max(4_096).optional()
const prompt = z.literal("login").optional()

type McpOperation<Result> = (scope: ConsoleMcpScope, input: unknown) => Promise<Result>

function operation<Schema extends z.ZodType, Result>(schema: Schema, run: (scope: ConsoleMcpScope, input: z.infer<Schema>) => Promise<Result>): McpOperation<Result> {
  return (scope, input) => {
    const parsed = schema.safeParse(input ?? {})
    if (!parsed.success) throw consoleMcpError(400, "CONSOLE_REQUEST_INVALID", `The input is not valid: ${parsed.error.issues.map(issue => `${issue.path.join(".") || "input"} ${issue.message}`).join("; ").slice(0, 300)}`)
    return run(scope, parsed.data)
  }
}

const operations: { [Name in keyof ConsoleMcpResults]: McpOperation<ConsoleMcpResults[Name]> } = {
  "mcp-client.call": operation(z.strictObject({ arguments: z.record(z.string(), z.unknown()).optional(), id, tool: z.string().min(1).max(256) }), callConsoleMcpTool),
  "mcp-client.complete": operation(z.strictObject({ code: optionalText, error: z.string().max(200).optional(), errorDescription: optionalText, iss: optionalText, state: z.string().min(1).max(200) }), completeConsoleMcp),
  "mcp-client.connect": operation(z.strictObject({ label: z.string().max(80).optional(), prompt, server: z.string().min(1).max(2_048), token: optionalText }), connectConsoleMcp),
  "mcp-client.disconnect": operation(z.strictObject({ id }), disconnectConsoleMcp),
  "mcp-client.items": operation(z.strictObject({ id, kind: z.enum(["prompts", "resource-templates", "resources", "tools"]) }), listConsoleMcpItems),
  "mcp-client.list": operation(z.strictObject({}), listConsoleMcp),
  "mcp-client.prompt": operation(z.strictObject({ arguments: z.record(z.string(), z.string()).optional(), id, name: z.string().min(1).max(256) }), getConsoleMcpPrompt),
  "mcp-client.read": operation(z.strictObject({ id, uri: z.string().min(1).max(2_048) }), readConsoleMcpResource),
  "mcp-client.reconnect": operation(z.strictObject({ id, prompt }), reconnectConsoleMcp),
}

function failure(error: unknown): OperationRpcFailure {
  if (isConsoleMcpError(error)) return { code: error.code, message: error.message, status: error.data.status, ...(error.fix ? { fix: error.fix } : {}), ...(error.docs ? { docs: error.docs } : {}) }
  console.error("[vitehub] Console MCP client failed:", error)
  return { code: "CONSOLE_REQUEST_FAILED", message: "The MCP client of the Console failed. Try again.", status: 500 }
}

/**
 * The project of an `mcp-client.complete` call, from its OAuth `state`, or `undefined` for another call. A sign-in can
 * come back after the person opened another project or another team, so the Console finishes it on the project that
 * started it, through the person's membership of that project's team, and not on the project of the route.
 */
export function consoleMcpCompletionProject(body: unknown): string | undefined {
  const call = readOperationRpcCall(body)
  if (call?.m !== "mcp-client.complete") return undefined
  const input: unknown = call.a[0]
  const state: unknown = input instanceof Object ? Reflect.get(input, "state") : undefined
  return typeof state === "string" ? consoleMcpStateProject(state) ?? "" : ""
}

const readOperations: ReadonlySet<string> = new Set(["mcp-client.items", "mcp-client.list", "mcp-client.prompt", "mcp-client.read"])

/**
 * Why the member's section list for the project refuses this call, or `undefined` when it allows it. The MCP client is a
 * section of the Console, so no app gives it: no list is no limit, a list without `mcp-client` refuses every call, and
 * `mcp-client:read` runs only the operations that read.
 */
export function consoleMcpSectionRefusal(body: unknown, sections: readonly string[] | null | undefined): string | undefined {
  const mode = sectionModeIn(sections, "mcp-client")
  if (mode === "write") return undefined
  if (!mode) return "Your access to this app does not include the MCP client. Ask an owner or admin of the team to add it in Members."
  const name = readOperationRpcCall(body)?.m
  if (name !== undefined && readOperations.has(name)) return undefined
  return "You have read-only access to the MCP client. Changing connections and calling tools require full access."
}

/** Answer one birpc call of the MCP client section with the operations of the Console server. */
export async function answerConsoleMcpCall(body: unknown, scope: ConsoleMcpScope): Promise<OperationRpcReply> {
  const call = readOperationRpcCall(body)
  if (!call) return operationRpcRefusal({ code: "CONSOLE_REQUEST_INVALID", message: "The request is not one operation call.", status: 400 })
  return answerOperationRpc<McpOperation<unknown>>(call, {
    failure,
    operations,
    run: (selected, input) => selected(scope, input),
    unknown: name => consoleMcpError(404, "CONSOLE_NOT_FOUND", `The Console has no MCP client operation ${name.slice(0, 80)}.`),
  })
}

/** The HTTP status of a reply: the status of its failure, or 200. */
export function consoleMcpReplyStatus(reply: OperationRpcReply): number {
  return "e" in reply ? reply.e.status : 200
}
