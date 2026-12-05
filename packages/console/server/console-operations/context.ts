import { consoleActiveTeam, consoleKeyCallerOn, consoleKeyTeams, consoleTeamCaller, consoleTeamOf, consoleTeams } from "../utils/console.ts"

import type { ConsoleOperationInput, ConsoleOperationName, ConsoleOperationOutput } from "@vite-hub/internal/console-operations"
import type { ConsoleCallerUser } from "@vite-hub/internal/console-signature"
import type { Diagnostic } from "nostics"
import type { ConsoleApiKeyCaller } from "../../src/api-keys.ts"
import type { ConsoleTeam, ConsoleTeamCaller } from "../utils/console.ts"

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

export type ConsoleOperationIdentity = { key: ConsoleApiKeyCaller } | { user: ConsoleCallerUser, team?: string }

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

/**
 * The team that an operation acts on, and the caller's role there. `team` is the only way to name a team. A key that you
 * made in the Console acts only on its own team, and an account-wide key of `vitehub login` acts on any team of the person.
 */
export async function consoleOperationMember(identity: ConsoleOperationIdentity, team?: string): Promise<ConsoleMember> {
  if ("key" in identity) {
    const caller = await consoleKeyCallerOn(identity.key, team?.trim() || undefined)
    if (caller instanceof Response) throw await problemOf(caller)
    return { ...caller, team: { ...caller.team, role: caller.roles.join(",") } }
  }
  const wanted = team ?? (identity.team || undefined)
  const found = wanted === undefined
    ? await consoleActiveTeam(identity.user.id)
    : await consoleTeams(identity.user.id).then(teams => consoleTeamOf(teams, wanted))
  if (!found) throw new ConsoleOperationProblem(403, teamRequired, wanted === undefined ? "You are not a member of a team. Open the Console to make one." : "Choose a team that you are a member of.")
  const member = await consoleTeamCaller(identity.user, found.id)
  if (member instanceof Response) throw await problemOf(member)
  return { ...member, team: { id: found.id, name: found.name, role: member.roles.join(",") } }
}

export async function consoleOperationTeams(identity: ConsoleOperationIdentity): Promise<ConsoleTeam[]> {
  if ("key" in identity) return consoleKeyTeams(identity.key)
  return consoleTeams(identity.user.id, { defaultId: identity.team || (await consoleActiveTeam(identity.user.id))?.id })
}
