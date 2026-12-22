import { failure, ok } from "./context.ts"

import type { FakeApp, FakeGroup } from "./context.ts"

export function fakeApps(): FakeGroup<{ apps: FakeApp[] }> {
  const apps: FakeApp[] = []
  const trash: FakeApp[] = []
  const trashItem = (app: FakeApp, team: { id: string, name: string }) => ({ archivedAt: 1, archivedBy: { id: "u1", name: "Ada" }, id: app.id, kind: "app", name: app.label ?? new URL(app.url).host, purgeable: true, team: { id: team.id, name: team.name }, url: app.url })
  return {
    handlers: {
      "apps.list": ({ role, team }) => ok({ apps, team: { ...team, role: team.id === "t1" ? role : "member" } }),
      "apps.link": ({ body, origin, role }) => {
        if (role === "member") return failure(403, "CONSOLE_PROJECT_FORBIDDEN", "Only owners and admins of the team link projects.")
        const link = (app: FakeApp, created: boolean) => {
          const next = app.keyVariable === null
            ? `Add the script to the HTML of ${app.url} and of the pages to review, then open ${app.url}?vitehub and choose Comments.`
            : `Set ${app.keyVariable} in the environment of ${app.url} and enable console: true in its vitehub config. On Node, also set publicUrl: ${JSON.stringify(new URL(app.url).origin)} in that config. Deploy it, then run \`vitehub apps check ${app.id} --console ${origin}\`.`
          const site = app.keyVariable === null ? { script: `<script type="module" src="${origin}/hosted-comments.js" data-vitehub-comments="${app.id}"></script>` } : { variable: `${app.keyVariable}=${app.publicKey}` }
          return ok({ app, created, next, ...site }, created ? 201 : 200)
        }
        const linkUrl = String(body.url)
        const found = apps.find(app => app.url === linkUrl.replace(/\/$/, ""))
        if (found) return link(found, false)
        const app: FakeApp = { createdAt: 1, createdBy: "u1", id: `a1b2c3d4-${apps.length}`, label: body.label ? String(body.label) : null, teamId: "t1", url: linkUrl.replace(/\/$/, ""), ...(body.kind === "site" ? { keyVariable: null, publicKey: null } : { keyVariable: "VITEHUB_CONSOLE_KEY_CONSOLE_A1B2C3D4", publicKey: "pk" }) }
        apps.push(app)
        return link(app, true)
      },
      "apps.check": ({ options }) => ok(options.appKnowsKey
        ? { answer: { name: "app" }, linked: true, status: 200 }
        : { answer: { code: "CONSOLE_KEY_UNKNOWN", message: "The app has no key for this Console." }, linked: false, status: 401 }),
      "apps.rename": ({ body, role }) => {
        if (role === "member") return failure(403, "CONSOLE_PROJECT_FORBIDDEN", "Only owners and admins of the team rename projects.")
        const app = apps.find(found => found.id === body.id)
        if (!app) return failure(404, "CONSOLE_PROJECT_NOT_FOUND", "There is no such project.")
        app.label = String(body.label).trim() || null
        return ok({ app })
      },
      "apps.move": ({ body, role, team }) => {
        if (body.confirm !== true) return failure(400, "CONSOLE_OPERATION_UNCONFIRMED", "Pass confirm: true to confirm.")
        const target = { gamma: { id: "t3", name: "Gamma", roles: ["admin"] }, t3: { id: "t3", name: "Gamma", roles: ["admin"] }, beta: { id: "t2", name: "Beta", roles: ["member"] }, t2: { id: "t2", name: "Beta", roles: ["member"] } }[String(body.to)]
        if (!target) return failure(403, "CONSOLE_TEAM_REQUIRED", "Choose a target team that you are a member of, by id or slug from list_teams.")
        if (role === "member" || !target.roles.includes("admin")) return failure(403, "CONSOLE_PROJECT_FORBIDDEN", `Only owners and admins of ${target.name} receive projects.`)
        const app = apps.find(found => found.id === body.id)
        if (!app) return failure(404, "CONSOLE_PROJECT_NOT_FOUND", "There is no such project.")
        apps.splice(apps.indexOf(app), 1)
        return ok({ app: { ...app, teamId: target.id }, from: { id: team.id, name: team.name }, next: `The app is now in ${target.name}.`, revokedKeys: 1, to: { id: target.id, name: target.name } })
      },
      "apps.archive": ({ body, options }) => {
        if (options.archiveResponse) return options.archiveResponse
        const index = apps.findIndex(app => app.id === body.id)
        if (index < 0) return failure(404, "CONSOLE_PROJECT_NOT_FOUND", "There is no such project.")
        const [app] = apps.splice(index, 1)
        trash.push(app!)
        return ok({ app, archived: app!.id, next: "The app is in Trash. An owner or admin of the team can restore it there." })
      },
      "trash.list": ({ team }) => ok({ items: trash.map(app => trashItem(app, team)) }),
      "trash.restore": ({ body, team }) => {
        const index = body.kind === "app" ? trash.findIndex(app => app.id === body.id) : -1
        if (index < 0) return failure(404, "CONSOLE_PROJECT_NOT_FOUND", "There is no such project.")
        const [app] = trash.splice(index, 1)
        apps.push(app!)
        return ok({ restored: trashItem(app!, team) })
      },
      "trash.purge": () => failure(403, "CONSOLE_TRASH_PURGE_FORBIDDEN", "Only a person who is signed in to the Console deletes an app or a team forever."),
    },
    state: { apps },
  }
}
