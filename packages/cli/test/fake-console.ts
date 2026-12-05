export const consoleUrl = "https://console.example.com"
export const consoleToken = `vhk_${"S".repeat(43)}`
export const consoleEnv = (home: string): NodeJS.ProcessEnv => ({ VITEHUB_CONSOLE_TOKEN: consoleToken, VITEHUB_CONSOLE_URL: consoleUrl, XDG_CONFIG_HOME: home })

export interface FakeApp { id: string, teamId: string, url: string, label: string | null, createdBy: string, createdAt: number, publicKey: string | null, keyVariable: string | null }

export function fakeConsole(options: { role?: string, appKnowsKey?: boolean, deleteResponse?: Response, accountWide?: boolean } = {}) {
  const apps: FakeApp[] = []
  const requests: { method: string, origin: string, path: string, search: string, body: unknown, team: string | null }[] = []
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = init?.method ?? "GET"
    const body: unknown = init?.body ? JSON.parse(String(init.body)) : undefined
    const team = new Headers(init?.headers).get("x-vitehub-team")
    requests.push({ body, method, origin: url.origin, path: url.pathname, search: url.search, team })
    if (new Headers(init?.headers).get("authorization") !== `Bearer ${consoleToken}`) return Response.json({ code: "CONSOLE_API_KEY_INVALID" }, { status: 401 })
    if (team && url.pathname !== "/api/teams" && !options.accountWide && team !== "t1" && team !== "acme") return Response.json({ code: "CONSOLE_TEAM_REQUIRED", message: "Choose a team that you are a member of. A key that you made in the Console acts only on its own team.", ok: false, status: 403 }, { status: 403 })
    if (url.pathname === "/api/whoami") {
      const beta = team === "t2" || team === "beta"
      return Response.json({ key: { accountWide: options.accountWide === true, expiresAt: 0, id: "key-1" }, projectIds: null, roles: [beta ? "member" : options.role ?? "owner"], team: beta ? { id: "t2", name: "Beta" } : { id: "t1", name: "Acme" }, user: { email: "", id: "u1", name: "Ada" } })
    }
    if (url.pathname === "/api/teams") return Response.json({ teams: [{ default: true, id: "t1", logo: null, name: "Acme", roles: [options.role ?? "owner"], slug: "acme" }, { default: false, id: "t2", logo: "https://example.com/logo.png", name: "Beta", roles: ["member"], slug: "beta" }] })
    if (url.pathname === "/api/projects" && method === "GET") return Response.json({ projects: apps })
    if (url.pathname === "/api/projects" && method === "POST") {
      if (options.role === "member") return Response.json({ code: "CONSOLE_PROJECT_FORBIDDEN", message: "Only owners and admins of the team link projects.", ok: false, status: 403 }, { status: 403 })
      const input = body as { url: string, label?: string, kind?: "site" }
      const found = apps.find(app => app.url === input.url.replace(/\/$/, ""))
      if (found) return Response.json({ project: found })
      const id = `a1b2c3d4-${apps.length}`
      const app: FakeApp = { createdAt: 1, createdBy: "u1", id, label: input.label ?? null, teamId: "t1", url: input.url.replace(/\/$/, ""), ...(input.kind === "site" ? { keyVariable: null, publicKey: null } : { keyVariable: "VITEHUB_CONSOLE_KEY_CONSOLE_A1B2C3D4", publicKey: "pk" }) }
      apps.push(app)
      return Response.json({ project: app }, { status: 201 })
    }
    const check = /^\/api\/projects\/([^/]+)\/check$/.exec(url.pathname)
    if (check && method === "POST") {
      return options.appKnowsKey
        ? Response.json({ answer: { name: "app" }, linked: true, status: 200 })
        : Response.json({ answer: { code: "CONSOLE_KEY_UNKNOWN", message: "The app has no key for this Console." }, linked: false, status: 401 })
    }
    const project = /^\/api\/projects\/([^/]+)$/.exec(url.pathname)
    if (project && method === "DELETE") {
      if (options.deleteResponse) return options.deleteResponse
      const index = apps.findIndex(app => app.id === decodeURIComponent(project[1]!))
      if (index < 0) return Response.json({ code: "CONSOLE_PROJECT_NOT_FOUND", message: "There is no such project." }, { status: 404 })
      apps.splice(index, 1)
      return new Response(null, { status: 204 })
    }
    return Response.json({ code: "NOT_FOUND" }, { status: 404 })
  }) as typeof globalThis.fetch
  return { apps, fetch, requests }
}
