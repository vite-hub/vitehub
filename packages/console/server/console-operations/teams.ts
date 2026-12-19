import { useDatabase } from "vite-hub/database"

import { archiveConsoleTeam, createConsoleTeam, isTeamWriteProblem, leaveConsoleTeam, updateConsoleTeam } from "../../src/teams.ts"
import { consoleTeamOf } from "../utils/console.ts"
import { ConsoleOperationProblem, consoleOperationTeams } from "./context.ts"

import type { ConsoleMember, ConsoleOperationGroup, ConsoleOperationIdentity } from "./context.ts"
import type { TeamRow, TeamWriteProblem } from "../../src/teams.ts"

export const forbidden = (message: string) => new ConsoleOperationProblem(403, "CONSOLE_TEAM_FORBIDDEN", message)

export function assertPerson(identity: ConsoleOperationIdentity): string {
  if (!("key" in identity)) return identity.user.id
  if (!identity.key.accountWide) throw forbidden("A key that you made in the Console acts only on its own team and does not change teams. Run `vitehub login` for a key that does.")
  return identity.key.user.id
}

function assertRole(caller: ConsoleMember, roles: readonly string[], message: string): void {
  if (caller.projectIds) throw forbidden("An API key for some projects cannot change teams.")
  if (!roles.some(role => caller.roles.includes(role))) throw forbidden(message)
}

export function unwrap(result: TeamRow | TeamWriteProblem): TeamRow {
  if (!isTeamWriteProblem(result)) return result
  throw new ConsoleOperationProblem(result.status, result.code, result.message, result.fix)
}

export const database = () => useDatabase("default").db

async function teamAnswer(identity: ConsoleOperationIdentity, id: string) {
  const team = consoleTeamOf(await consoleOperationTeams(identity), id)
  if (!team) throw new ConsoleOperationProblem(404, "CONSOLE_TEAM_REQUIRED", "Choose a team that you are a member of.")
  return { team }
}

export const teamsHandlers: ConsoleOperationGroup<"teams"> = {
  "teams.list": async (_input, { identity }) => ({ teams: await consoleOperationTeams(identity) }),
  "teams.create": async ({ logoUrl, name, slug }, { identity }) => {
    const created = unwrap(await createConsoleTeam(database(), assertPerson(identity), { name, ...(slug === undefined ? {} : { slug }), ...(logoUrl === undefined ? {} : { logoUrl }) }))
    return teamAnswer(identity, created.id)
  },
  "teams.update": async ({ logoUrl, name, slug }, { identity, member }) => {
    assertPerson(identity)
    const caller = await member()
    assertRole(caller, ["owner", "admin"], "Only owners and admins of the team change it.")
    const updated = unwrap(await updateConsoleTeam(database(), caller.teamId, { ...(name === undefined ? {} : { name }), ...(slug === undefined ? {} : { slug }), ...(logoUrl === undefined ? {} : { logoUrl }) }))
    return teamAnswer(identity, updated.id)
  },
  "teams.archive": async (_input, { identity, member }) => {
    const userId = assertPerson(identity)
    const caller = await member()
    assertRole(caller, ["owner"], "Only owners of the team move it to Trash.")
    return { archived: unwrap(await archiveConsoleTeam(database(), caller.teamId, userId)) }
  },
  "teams.leave": async (_input, { identity, member }) => {
    const userId = assertPerson(identity)
    const caller = await member()
    if (caller.projectIds) throw forbidden("An API key for some projects cannot change teams.")
    return { left: unwrap(await leaveConsoleTeam(database(), caller.teamId, userId)) }
  },
}
