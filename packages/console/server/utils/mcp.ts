import { HTTPError } from "h3"
import { consoleOAuthScopes } from "@vite-hub/internal/console-operations"
import { isPromptFreeMcpWrite } from "@vite-hub/internal/operations"
import { defineMcpTool } from "vite-hub/mcp"
import { toolOf } from "whocalls/mcp"
import { z } from "zod"

import { ConsoleOperationProblem, consoleOperationMember, problemOf, runConsoleOperation } from "../console-operations/index.ts"
import { callProjectOperation, consoleCallerUser, consoleKeyHolder, projectNotFound } from "./console.ts"

import type { ConsoleOperation } from "@vite-hub/internal/console-operations"
import type { McpToolCaller } from "vite-hub/mcp"
import type { ConsoleApiKeyCaller } from "../../src/api-keys.ts"
import type { ConsoleMember, ConsoleOperationIdentity } from "../console-operations/index.ts"

function toolError(problem: ConsoleOperationProblem): HTTPError {
  const { code, fix, message, status } = problem
  return new HTTPError({ message: `${code}: ${message}${fix ? ` Fix: ${fix}` : ""}`, status: status >= 400 && status < 500 ? status : 400 })
}

function toolErrorOf(error: unknown): never {
  throw error instanceof ConsoleOperationProblem ? toolError(error) : error
}

export async function consoleToolError(response: Response): Promise<HTTPError> {
  return toolError(await problemOf(response))
}

export const teamInput = z.string().optional().describe("The id or slug of a team from list_teams. Without it, the tool acts on the team that you opened last in the Console.")

const apiKeys = new WeakMap<McpToolCaller, ConsoleApiKeyCaller>()

export async function mcpApiKeyCaller(request: Request): Promise<McpToolCaller | undefined> {
  const key = await consoleKeyHolder(request)
  if (!key) return undefined
  if (key instanceof Response) {
    const { message, status } = await problemOf(key)
    if (status === 401) return undefined
    throw new HTTPError({ message, status })
  }
  // The operations check the limits of the key, so a tool with a scope gives the same refusal as the HTTP API.
  const caller: McpToolCaller = { clientId: `api-key:${key.keyId}`, clientName: "API key", scopes: Object.keys(consoleOAuthScopes), user: { ...consoleCallerUser(key.user) } }
  apiKeys.set(caller, key)
  return caller
}

function mcpIdentity(caller: McpToolCaller | undefined): ConsoleOperationIdentity {
  if (!caller) throw new HTTPError({ message: "This tool needs a Console account. Connect to /mcp/account and sign in.", status: 401 })
  const key = apiKeys.get(caller)
  if (key) return { key }
  return { user: consoleCallerUser(caller.user) }
}

export async function mcpTeamCaller(caller: McpToolCaller | undefined, team?: string): Promise<ConsoleMember> {
  return consoleOperationMember(mcpIdentity(caller), team).catch(toolErrorOf)
}

export function consoleMcpTool<Name extends string, Input, Output, Accepts>(operation: ConsoleOperation<Name, Input, Output, Accepts>) {
  const { exclude, input, name, oauthScope } = operation
  const tool = toolOf(operation)
  if (!tool) throw new Error(`${name} has no MCP tool: ${exclude?.mcp ?? ""}`)
  const { annotations, description = operation.description, title } = tool
  return defineMcpTool({
    title,
    description,
    input,
    annotations,
    ...(oauthScope ? { scopes: [oauthScope] } : {}),
    handler: (value, { caller, event }) => runConsoleOperation(name, value, { identity: mcpIdentity(caller), request: event.req, scopes: caller?.scopes ?? [], surface: "mcp" }).catch(toolErrorOf),
  })
}

export async function consoleToolAnswer(response: Response): Promise<unknown> {
  if (!response.ok) throw await consoleToolError(response)
  return response.status === 204 ? null : await response.json()
}

export async function projectOperation(caller: McpToolCaller | undefined, id: string, operation: string, input: unknown, options: { confirmed?: boolean, readOnly?: boolean, team?: string } = {}): Promise<unknown> {
  const { team, ...callOptions } = options
  const member = await mcpTeamCaller(caller, team)
  const result = await callProjectOperation(member, id, operation, input, { surface: "mcp", ...callOptions })
  if (!result) throw await consoleToolError(projectNotFound())
  if (result.ok) return result.value ?? null
  const { code, fix, message } = result.error
  if (member.readOnly && code === "WHOCALLS_READ_ONLY") {
    throw new HTTPError({ message: `${operation} changes data, and you only read the apps of this team. Ask an owner or admin of the team to give you write access.`, status: 403 })
  }
  if (options.readOnly && code === "WHOCALLS_READ_ONLY") {
    const next = isPromptFreeMcpWrite(operation) ? "Use run_operation." : "Explain the change and use run_destructive_operation with confirm: true after the user agrees."
    throw new HTTPError({ message: `${operation} changes data, and read_operation runs only reads and dry runs. ${next}`, status: 403 })
  }
  throw new HTTPError({ message: `The app answered ${result.status}${code ? ` ${code}` : ""}: ${message}${fix ? ` Fix: ${fix}` : ""}`, status: 400 })
}
