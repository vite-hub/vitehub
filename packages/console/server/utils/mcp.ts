import { HTTPError } from "h3"
import { isPromptFreeMcpWrite } from "@vite-hub/internal/operations"
import { z } from "zod"

import { callProjectOperation, consoleActiveTeam, consoleCallerUser, consoleProblem, consoleTeamCaller, consoleTeams, projectNotFound } from "./console.ts"

import type { McpToolCaller } from "vite-hub/mcp"
import type { ConsoleTeamCaller } from "./console.ts"

export interface McpTeamCaller extends ConsoleTeamCaller {
  team: { id: string, name: string, role: string }
}

export async function consoleToolError(response: Response): Promise<HTTPError> {
  const body: unknown = await response.json().catch(() => undefined)
  const code: unknown = body instanceof Object ? Reflect.get(body, "code") : undefined
  const fix: unknown = body instanceof Object ? Reflect.get(body, "fix") : undefined
  const message: unknown = body instanceof Object ? Reflect.get(body, "message") : undefined
  const text = typeof message === "string" && message ? message : `The Console answered ${response.status}.`
  return new HTTPError({ message: `${typeof code === "string" ? `${code}: ` : ""}${text}${typeof fix === "string" && fix ? ` Fix: ${fix}` : ""}`, status: response.status >= 400 && response.status < 500 ? response.status : 400 })
}

export const teamInput = z.string().optional().describe("The id or slug of a team from list_teams. Without it, the tool acts on the team that you opened last in the Console.")

function mcpUser(caller: McpToolCaller | undefined): McpToolCaller["user"] {
  if (!caller) throw new HTTPError({ message: "This tool needs a Console account. Connect to /mcp/account and sign in.", status: 401 })
  return caller.user
}

export async function mcpTeams(caller: McpToolCaller | undefined) {
  const user = mcpUser(caller)
  return consoleTeams(user.id, { defaultId: (await consoleActiveTeam(user.id))?.id })
}

export async function mcpTeamCaller(caller: McpToolCaller | undefined, team?: string): Promise<McpTeamCaller> {
  const user = mcpUser(caller)
  const found = team === undefined
    ? await consoleActiveTeam(user.id)
    : await consoleTeams(user.id).then(teams => teams.find(item => item.id === team) ?? teams.find(item => item.slug === team))
  if (!found) {
    if (team !== undefined) throw await consoleToolError(consoleProblem(403, "CONSOLE_TEAM_REQUIRED", "Choose a team that you are a member of."))
    throw new HTTPError({ message: "CONSOLE_TEAM_REQUIRED: You are not a member of a team. Open the Console to make one.", status: 403 })
  }
  const member = await consoleTeamCaller(consoleCallerUser(user), found.id)
  if (member instanceof Response) throw await consoleToolError(member)
  return { ...member, team: { id: found.id, name: found.name, role: member.roles.join(",") } }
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
  if (options.readOnly && code === "CONSOLE_ACCESS_DENIED" && message.endsWith("this caller may only read.")) {
    const next = isPromptFreeMcpWrite(operation) ? "Use run_operation." : "Explain the change and use run_destructive_operation with confirm: true after the user agrees."
    throw new HTTPError({ message: `${operation} changes data, and read_operation runs only reads and dry runs. ${next}`, status: 403 })
  }
  throw new HTTPError({ message: `The app answered ${result.status}${code ? ` ${code}` : ""}: ${message}${fix ? ` Fix: ${fix}` : ""}`, status: 400 })
}
