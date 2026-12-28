import { fakeAccess } from "./fake-console/access.ts"
import { fakeAccount } from "./fake-console/account.ts"
import { fakeAppEnv } from "./fake-console/app-env.ts"
import { fakeApps } from "./fake-console/apps.ts"
import { failure } from "./fake-console/context.ts"
import { fakeKeys } from "./fake-console/keys.ts"
import { fakeMembers } from "./fake-console/members.ts"
import { fakeProjectsRoutes } from "./fake-console/projects-routes.ts"
import { fakeTeams } from "./fake-console/teams.ts"
import { createProject, runOperationCommand } from "./setup-helpers.ts"

import type { FakeConsoleOptions } from "./fake-console/context.ts"
import type { SetupRunOptions } from "./setup-helpers.ts"

export type { FakeApp } from "./fake-console/context.ts"

export const consoleUrl = "https://console.example.com"
export const consoleToken = `vhk_${"S".repeat(43)}`
export const consoleEnv = (home: string): NodeJS.ProcessEnv => ({ VITEHUB_CONSOLE_TOKEN: consoleToken, VITEHUB_CONSOLE_URL: consoleUrl, XDG_CONFIG_HOME: home })

const fakeTeamList = [{ id: "t1", name: "Acme", slugs: ["acme"] }, { id: "t2", name: "Beta", slugs: ["beta"] }]

export function fakeConsole(options: FakeConsoleOptions = {}) {
  const groups = {
    access: fakeAccess(),
    account: fakeAccount(),
    appEnv: fakeAppEnv(),
    apps: fakeApps(),
    keys: fakeKeys(),
    members: fakeMembers(),
    teams: fakeTeams(),
  }
  const projectsRoutes = fakeProjectsRoutes(groups.apps.state.apps, options)
  const handlers = Object.assign({}, ...Object.values(groups).map(group => group.handlers))
  const requests: { method: string, origin: string, path: string, search: string, body: unknown }[] = []
  const role = options.role ?? "owner"
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = init?.method ?? "GET"
    const body = (init?.body ? JSON.parse(String(init.body)) : {}) as Record<string, string | boolean | undefined>
    requests.push({ body: init?.body ? body : undefined, method, origin: url.origin, path: url.pathname, search: url.search })
    if (new Headers(init?.headers).get("authorization") !== `Bearer ${consoleToken}`) return Response.json({ code: "CONSOLE_API_KEY_INVALID" }, { status: 401 })
    const route = projectsRoutes(url, method, body)
    if (route) return route
    const name = /^\/api\/operations\/([^/]+)$/.exec(url.pathname)?.[1]
    if (!name || method !== "POST") return Response.json({ code: "NOT_FOUND" }, { status: 404 })
    const handler = handlers[name]
    const asked = typeof body.team === "string" ? body.team : undefined
    const chosen = asked === undefined ? fakeTeamList[0] : fakeTeamList.find(team => team.id === asked || team.slugs.includes(asked))
    if (!chosen || (!options.accountWide && chosen.id !== "t1")) return failure(403, "CONSOLE_TEAM_REQUIRED", options.accountWide ? "Choose a team that you are a member of." : "Choose a team that you are a member of. A key that you made in the Console acts only on its own team.")
    return handler ? handler({ body, options, origin: url.origin, role, team: { id: chosen.id, name: chosen.name } }) : failure(404, "CONSOLE_OPERATION_UNKNOWN", `There is no operation ${name}.`)
  }) as typeof globalThis.fetch
  return { apps: groups.apps.state.apps, fetch, requests, state: Object.fromEntries(Object.entries(groups).map(([name, group]) => [name, group.state])) as { [Name in keyof typeof groups]: (typeof groups)[Name]["state"] } }
}

export async function consoleSession(options: FakeConsoleOptions = {}) {
  const home = await createProject()
  const console = fakeConsole(options)
  const run = <T = Record<string, unknown>>(args: string[], extraEnv?: NodeJS.ProcessEnv, runOptions?: SetupRunOptions) =>
    runOperationCommand<T>(args, home, extraEnv ?? consoleEnv(home), { fetch: console.fetch, ...runOptions })
  return { console, home, run }
}
