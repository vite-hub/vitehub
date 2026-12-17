/**
 * The MCP client operations of the Console server, served at `POST /api/mcp-client/<name>` with the whocalls HTTP
 * adapter. Only the Console page calls them, for the person who signed in, so the registry serves the `ui` caller only.
 * A failure of an MCP client function keeps its Console code and status; any other error is logged, and the page gets
 * `CONSOLE_REQUEST_FAILED` without its text.
 */
import { OperationError, createRegistry, defineOperation } from "whocalls"
import { createHttpHandler } from "whocalls/http"
import { z } from "zod"

import { callConsoleMcpTool, completeConsoleMcp, connectConsoleMcp, disconnectConsoleMcp, getConsoleMcpPrompt, isConsoleMcpError, listConsoleMcp, listConsoleMcpItems, readConsoleMcpResource, reconnectConsoleMcp } from "./mcp-client.ts"

import type { HttpHandler } from "whocalls/http"
import type { ConsoleMcpScope } from "./mcp-client.ts"

/** The largest request body of an MCP client call: a tool call carries up to 256 KiB of arguments. */
export const consoleMcpMaxRequestBytes = 300 * 1_024

/** The route of the MCP client operations on the Console server. */
export const consoleMcpRpcPath = "/api/mcp-client"

const id = z.string().min(1).max(64)
const optionalText = z.string().max(4_096).optional()
const prompt = z.literal("login").optional()

async function run<Result>(call: () => Promise<Result>): Promise<Result> {
  try {
    return await call()
  }
  catch (error) {
    if (isConsoleMcpError(error)) throw new OperationError({ code: error.code, why: error.message, status: error.data.status, ...(error.fix ? { fix: error.fix } : {}), ...(error.docs ? { docs: error.docs } : {}) })
    console.error("[vitehub] Console MCP client failed:", error)
    throw new OperationError({ code: "CONSOLE_REQUEST_FAILED", why: "The MCP client of the Console failed. Try again.", status: 500 })
  }
}

const operation = defineOperation<ConsoleMcpScope>()

const operations = [
  operation({
    name: "mcp-client.call",
    kind: "write",
    description: "Call a tool of a connected MCP server.",
    input: z.strictObject({ arguments: z.record(z.string(), z.unknown()).optional(), id, tool: z.string().min(1).max(256) }),
    report: (_output, input) => `Called ${input.tool}.`,
    run: (input, ctx) => run(() => callConsoleMcpTool(ctx.app, input)),
  }),
  operation({
    name: "mcp-client.complete",
    kind: "write",
    description: "Finish the sign-in of an MCP connection after the authorization server sends the browser back.",
    input: z.strictObject({ code: optionalText, error: z.string().max(200).optional(), errorDescription: optionalText, iss: optionalText, state: z.string().min(1).max(200) }),
    report: () => "Finished the sign-in of the MCP connection.",
    run: (input, ctx) => run(() => completeConsoleMcp(ctx.app, input)),
  }),
  operation({
    name: "mcp-client.connect",
    kind: "write",
    description: "Connect an MCP server for the person who signed in.",
    input: z.strictObject({ label: z.string().max(80).optional(), prompt, server: z.string().min(1).max(2_048), token: optionalText }),
    report: () => "Connected the MCP server.",
    run: (input, ctx) => run(() => connectConsoleMcp(ctx.app, input)),
  }),
  operation({
    name: "mcp-client.disconnect",
    kind: "destructive",
    description: "Disconnect an MCP server and revoke its stored sign-in.",
    input: z.strictObject({ id }),
    report: () => "Disconnected the MCP server.",
    run: (input, ctx) => run(() => disconnectConsoleMcp(ctx.app, input)),
  }),
  operation({
    name: "mcp-client.items",
    kind: "read",
    description: "List the tools, prompts, resources or resource templates of a connected MCP server.",
    input: z.strictObject({ id, kind: z.enum(["prompts", "resource-templates", "resources", "tools"]) }),
    run: (input, ctx) => run(() => listConsoleMcpItems(ctx.app, input)),
  }),
  operation({
    name: "mcp-client.list",
    kind: "read",
    description: "List the MCP connections of the person and the MCP servers of the apps of the team.",
    input: z.strictObject({ origin: z.string().max(2_048).optional() }),
    run: (input, ctx) => run(() => listConsoleMcp(ctx.app, input)),
  }),
  operation({
    name: "mcp-client.prompt",
    kind: "read",
    description: "Get a prompt of a connected MCP server.",
    input: z.strictObject({ arguments: z.record(z.string(), z.string()).optional(), id, name: z.string().min(1).max(256) }),
    run: (input, ctx) => run(() => getConsoleMcpPrompt(ctx.app, input)),
  }),
  operation({
    name: "mcp-client.read",
    kind: "read",
    description: "Read a resource of a connected MCP server.",
    input: z.strictObject({ id, uri: z.string().min(1).max(2_048) }),
    run: (input, ctx) => run(() => readConsoleMcpResource(ctx.app, input)),
  }),
  operation({
    name: "mcp-client.reconnect",
    kind: "write",
    description: "Connect an MCP connection again, with a new sign-in when it needs one.",
    input: z.strictObject({ id, prompt }),
    report: () => "Connected the MCP server again.",
    run: (input, ctx) => run(() => reconnectConsoleMcp(ctx.app, input)),
  }),
]

const registry = createRegistry(operations, {
  callers: ["ui"],
  name: "vitehub-console-mcp-client",
  unknown: name => ({ why: `The Console has no MCP client operation ${name.slice(0, 80)}.` }),
  version: "0.0.0",
})

/** The handler of one MCP client call. `origin` is the public origin of the Console, which the page calls from. */
export function consoleMcpHandler(scope: ConsoleMcpScope, origin: string): HttpHandler {
  return createHttpHandler(registry, { base: consoleMcpRpcPath, caller: () => "ui", context: () => ({ app: scope }), maxBytes: consoleMcpMaxRequestBytes, origins: [origin] })
}
