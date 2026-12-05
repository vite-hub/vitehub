import { consoleActiveTeam, consoleTeamCaller, consoleTeams } from "../utils/console.ts"

import type { ConsoleOperationInput, ConsoleOperationName, ConsoleOperationOutput } from "@vite-hub/internal/console-operations"
import type { ConsoleCallerUser } from "@vite-hub/internal/console-signature"
import type { Diagnostic } from "nostics"
import type { ConsoleKeyCaller, ConsoleTeam, ConsoleTeamCaller } from "../utils/console.ts"

export class ConsoleOperationProblem extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly fix?: string) {
    super(message)
  }

  static of(status: number, diagnostic: Diagnostic<unknown>): ConsoleOperationProblem {
    return new ConsoleOperationProblem(status, diagnostic.code, diagnostic.why, diagnostic.fix)
  }
}

export async function problemOf(response: Response): Promise<ConsoleOperationProblem> {
  const body: unknown = await response.json().catch(() => undefined)
  const field = (name: string): string | undefined => {
    const value: unknown = body instanceof Object ? Reflect.get(body, name) : undefined
    return typeof value === "string" && value ? value : undefined
  }
  return new ConsoleOperationProblem(response.status, field("code") ?? String(response.status), field("message") ?? `The Console answered ${response.status}.`, field("fix"))
}

export async function answerOf(response: Response): Promise<unknown> {
  if (!response.ok) throw await problemOf(response)
  return response.status === 204 ? null : await response.json()
}

export type ConsoleOperationIdentity = { key: ConsoleKeyCaller } | { user: ConsoleCallerUser, team?: string }

export interface ConsoleMember extends ConsoleTeamCaller {
  team: { id: string, name: string, role: string }
}

export interface ConsoleOperationCall {
  identity: ConsoleOperationIdentity
  origin: string
  surface: "cli" | "console" | "mcp"
}

export interface ConsoleOperationContext extends ConsoleOperationCall {
  member: () => Promise<ConsoleMember>
}

export type ConsoleOperationHandlers = {
  [Name in ConsoleOperationName]: (input: ConsoleOperationInput<Name>, context: ConsoleOperationContext) => Promise<ConsoleOperationOutput<Name>>
}

export type ConsoleOperationGroup<Group extends string> = Pick<ConsoleOperationHandlers, Extract<ConsoleOperationName, `${Group}.${string}`>>

const teamRequired = "CONSOLE_TEAM_REQUIRED"

export async function consoleOperationMember(identity: ConsoleOperationIdentity, team?: string): Promise<ConsoleMember> {
  if ("key" in identity) {
    const { key } = identity
    if (team !== undefined && team !== key.teamId && (await consoleTeams(key.user.id)).find(item => item.slug === team)?.id !== key.teamId) {
      throw new ConsoleOperationProblem(403, teamRequired, `This API key acts only on team ${key.team.name}.`, "Leave out team, or run `vitehub login` and choose the other team.")
    }
    return { ...key, team: { ...key.team, role: key.roles.join(",") } }
  }
  const wanted = team ?? (identity.team || undefined)
  const found = wanted === undefined
    ? await consoleActiveTeam(identity.user.id)
    : await consoleTeams(identity.user.id).then(teams => teams.find(item => item.id === wanted) ?? teams.find(item => item.slug === wanted))
  if (!found) throw new ConsoleOperationProblem(403, teamRequired, wanted === undefined ? "You are not a member of a team. Open the Console to make one." : "Choose a team that you are a member of.")
  const member = await consoleTeamCaller(identity.user, found.id)
  if (member instanceof Response) throw await problemOf(member)
  return { ...member, team: { id: found.id, name: found.name, role: member.roles.join(",") } }
}

export async function consoleOperationTeams(identity: ConsoleOperationIdentity): Promise<ConsoleTeam[]> {
  if ("key" in identity) return consoleTeams(identity.key.user.id, { teamId: identity.key.teamId })
  return consoleTeams(identity.user.id, { defaultId: identity.team || (await consoleActiveTeam(identity.user.id))?.id })
}
