import type { FakeApp, FakeConsoleOptions } from "./context.ts"

export function fakeProjectsRoutes(apps: FakeApp[], options: FakeConsoleOptions) {
  return (url: URL, method: string, body: Record<string, string | boolean | undefined>): Response | undefined => {
    if (url.pathname === "/api/projects" && method === "GET") return Response.json({ projects: apps })
    if (url.pathname === "/api/projects" && method === "POST") {
      if (options.role === "member") return Response.json({ code: "CONSOLE_PROJECT_FORBIDDEN", message: "Only owners and admins of the team link projects.", ok: false, status: 403 }, { status: 403 })
      const projectUrl = String(body.url).replace(/\/$/, "")
      const found = apps.find(app => app.url === projectUrl)
      if (found) return Response.json({ project: found })
      const app: FakeApp = { createdAt: 1, createdBy: "u1", id: `a1b2c3d4-${apps.length}`, label: body.label ? String(body.label) : null, teamId: "t1", url: projectUrl, ...(body.kind === "site" ? { keyVariable: null, publicKey: null } : { keyVariable: "VITEHUB_CONSOLE_KEY_CONSOLE_A1B2C3D4", publicKey: "pk" }) }
      apps.push(app)
      return Response.json({ project: app }, { status: 201 })
    }
    if (/^\/api\/projects\/[^/]+\/check$/.test(url.pathname) && method === "POST") {
      return options.appKnowsKey
        ? Response.json({ answer: { name: "app" }, linked: true, status: 200 })
        : Response.json({ answer: { code: "CONSOLE_KEY_UNKNOWN", message: "The app has no key for this Console." }, linked: false, status: 401 })
    }
    return undefined
  }
}
