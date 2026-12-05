export const consoleUrl = "https://console.example.com"
export const consoleToken = `vhk_${"S".repeat(43)}`
export const consoleEnv = (home: string): NodeJS.ProcessEnv => ({ VITEHUB_CONSOLE_TOKEN: consoleToken, VITEHUB_CONSOLE_URL: consoleUrl, XDG_CONFIG_HOME: home })

export interface FakeApp { id: string, teamId: string, url: string, label: string | null, createdBy: string, createdAt: number, publicKey: string | null, keyVariable: string | null }

const failure = (status: number, code: string, message: string) => Response.json({ code, message, ok: false, status }, { status })

export function fakeConsole(options: { role?: string, appKnowsKey?: boolean, unlinkResponse?: Response } = {}) {
  const apps: FakeApp[] = []
  const requests: { method: string, origin: string, path: string, search: string, body: unknown }[] = []
  const role = options.role ?? "owner"
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = init?.method ?? "GET"
    const body = (init?.body ? JSON.parse(String(init.body)) : {}) as Record<string, string | boolean | undefined>
    requests.push({ body: init?.body ? body : undefined, method, origin: url.origin, path: url.pathname, search: url.search })
    if (new Headers(init?.headers).get("authorization") !== `Bearer ${consoleToken}`) return Response.json({ code: "CONSOLE_API_KEY_INVALID" }, { status: 401 })
    const name = /^\/api\/operations\/([^/]+)$/.exec(url.pathname)?.[1]
    if (!name || method !== "POST") return Response.json({ code: "NOT_FOUND" }, { status: 404 })
    const ok = (value: unknown, status = 200) => Response.json({ ok: true, value }, { status })
    if (name === "account.whoami") return ok({ key: { expiresAt: 0, id: "key-1" }, projectIds: null, roles: [role], team: { id: "t1", name: "Acme" }, user: { email: "", id: "u1", name: "Ada" } })
    if (name === "teams.list") return ok({ teams: [{ default: true, id: "t1", logo: null, name: "Acme", roles: [role], slug: "acme" }, { default: false, id: "t2", logo: "https://example.com/logo.png", name: "Beta", roles: ["member"], slug: "beta" }] })
    if (name === "apps.list") return ok({ apps, team: { id: "t1", name: "Acme", role } })
    if (name === "apps.link") {
      if (role === "member") return failure(403, "CONSOLE_PROJECT_FORBIDDEN", "Only owners and admins of the team link projects.")
      const link = (app: FakeApp, created: boolean) => {
        const next = app.keyVariable === null
          ? `Add the script to the HTML of ${app.url} and of the pages to review, then open ${app.url}?vitehub and choose Comments.`
          : `Set ${app.keyVariable} in the environment of ${app.url} and enable console: true in its vitehub config. On Node, also set publicUrl: ${JSON.stringify(new URL(app.url).origin)} in that config. Deploy it, then run \`vitehub apps check ${app.id} --console ${url.origin}\`.`
        const site = app.keyVariable === null ? { script: `<script type="module" src="${url.origin}/hosted-comments.js" data-vitehub-comments="${app.id}"></script>` } : { variable: `${app.keyVariable}=${app.publicKey}` }
        return ok({ app, created, next, ...site }, created ? 201 : 200)
      }
      const linkUrl = String(body.url)
      const found = apps.find(app => app.url === linkUrl.replace(/\/$/, ""))
      if (found) return link(found, false)
      const app: FakeApp = { createdAt: 1, createdBy: "u1", id: `a1b2c3d4-${apps.length}`, label: body.label ? String(body.label) : null, teamId: "t1", url: linkUrl.replace(/\/$/, ""), ...(body.kind === "site" ? { keyVariable: null, publicKey: null } : { keyVariable: "VITEHUB_CONSOLE_KEY_CONSOLE_A1B2C3D4", publicKey: "pk" }) }
      apps.push(app)
      return link(app, true)
    }
    if (name === "apps.check") {
      return ok(options.appKnowsKey
        ? { answer: { name: "app" }, linked: true, status: 200 }
        : { answer: { code: "CONSOLE_KEY_UNKNOWN", message: "The app has no key for this Console." }, linked: false, status: 401 })
    }
    if (name === "apps.unlink") {
      if (options.unlinkResponse) return options.unlinkResponse
      if (body.deleteHostedComments !== true) return failure(400, "CONSOLE_OPERATION_UNCONFIRMED", "Pass deleteHostedComments: true to confirm.")
      const index = apps.findIndex(app => app.id === body.id)
      if (index < 0) return failure(404, "CONSOLE_PROJECT_NOT_FOUND", "There is no such project.")
      const [app] = apps.splice(index, 1)
      return ok({ app, next: app!.keyVariable ? `Remove ${app!.keyVariable} from the environment of ${app!.url}.` : "", unlinked: app!.id })
    }
    return failure(404, "CONSOLE_OPERATION_UNKNOWN", `There is no operation ${name}.`)
  }) as typeof globalThis.fetch
  return { apps, fetch, requests }
}
