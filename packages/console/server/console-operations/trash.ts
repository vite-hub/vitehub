import { consoleErrorDiagnostics } from "../../src/error-diagnostics.ts"
import { listArchivedTeams, purgeConsoleTeam, restoreConsoleTeam } from "../../src/teams.ts"
import { canManageProjects, projectNotFound } from "../utils/console.ts"
import { ConsoleOperationProblem, consoleOperationTeams, problemOf } from "./context.ts"
import { assertPerson, database, forbidden, unwrap } from "./teams.ts"

import type { ConsoleTrashItem } from "@vite-hub/internal/console-operations"
import type { ArchivedConsoleProject } from "../../src/projects.ts"
import type { ArchivedTeam } from "../../src/teams.ts"
import type { ConsoleMember, ConsoleOperationGroup, ConsoleOperationIdentity } from "./context.ts"

function appItem(project: ArchivedConsoleProject, team: ConsoleMember["team"]): ConsoleTrashItem {
  const { archivedAt, archivedBy, id, label, url } = project
  return { archivedAt, archivedBy, id, kind: "app", name: label ?? new URL(url).host, purgeable: true, team: { id: team.id, name: team.name }, url }
}

function teamItem({ archivedAt, archivedBy, id, name, roles }: ArchivedTeam): ConsoleTrashItem {
  return { archivedAt, archivedBy, id, kind: "team", name, purgeable: roles.includes("owner"), team: { id, name }, url: null }
}

const manages = (team: ArchivedTeam, roles: readonly string[]) => roles.some(role => team.roles.includes(role))

async function archivedApp(caller: ConsoleMember, id: string): Promise<ConsoleTrashItem> {
  if (!canManageProjects(caller)) throw new ConsoleOperationProblem(403, "CONSOLE_PROJECT_FORBIDDEN", "Only owners and admins of the team restore or delete its apps in Trash.")
  const project = (await caller.projects.archived()).find(found => found.id === id)
  if (!project) throw await problemOf(projectNotFound())
  return appItem(project, caller.team)
}

async function archivedTeam(identity: ConsoleOperationIdentity, id: string, roles: readonly string[], refusal: string): Promise<ConsoleTrashItem> {
  const teams = await listArchivedTeams(database(), assertPerson(identity))
  const team = teams.find(found => found.id === id) ?? teams.find(found => found.slug === id)
  if (!team) throw new ConsoleOperationProblem(404, "CONSOLE_TEAM_REQUIRED", "Choose a team in Trash that you are a member of.")
  if (!manages(team, roles)) throw forbidden(refusal)
  return teamItem(team)
}

export const trashHandlers: ConsoleOperationGroup<"trash"> = {
  "trash.list": async (input, { identity, member }) => {
    const caller = input.team || (await consoleOperationTeams(identity)).length ? await member() : undefined
    const apps = caller && canManageProjects(caller) ? (await caller.projects.archived()).map(project => appItem(project, caller.team)) : []
    const person = "key" in identity ? (identity.key.accountWide ? identity.key.user.id : undefined) : identity.user.id
    const teams = person ? (await listArchivedTeams(database(), person)).filter(team => manages(team, ["owner", "admin"])).map(teamItem) : []
    return { items: [...apps, ...teams].sort((a, b) => b.archivedAt - a.archivedAt) }
  },
  "trash.restore": async ({ id, kind }, { identity, member, scopes, surface }) => {
    if (kind === "team") {
      if (surface === "mcp" && !scopes?.includes("teams:write")) throw ConsoleOperationProblem.of(403, consoleErrorDiagnostics.CONSOLE_TRASH_RESTORE_SCOPE_MISSING())
      const restored = await archivedTeam(identity, id, ["owner", "admin"], "Only owners and admins of the team restore it.")
      unwrap(await restoreConsoleTeam(database(), restored.id))
      return { restored }
    }
    const caller = await member()
    const restored = await archivedApp(caller, id)
    if (!await caller.projects.restore(id)) throw await problemOf(projectNotFound())
    return { restored }
  },
  "trash.purge": async ({ id, kind }, { identity, member, surface }) => {
    if (surface !== "console") throw ConsoleOperationProblem.of(403, consoleErrorDiagnostics.CONSOLE_TRASH_PURGE_FORBIDDEN())
    if (kind === "team") {
      const purged = await archivedTeam(identity, id, ["owner"], "Only owners of the team delete it forever.")
      unwrap(await purgeConsoleTeam(database(), purged.id))
      return { purged }
    }
    const caller = await member()
    const purged = await archivedApp(caller, id)
    if (!await caller.projects.purge(id)) throw await problemOf(projectNotFound())
    return { purged }
  },
}
