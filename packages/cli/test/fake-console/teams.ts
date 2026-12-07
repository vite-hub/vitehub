import { failure, ok } from "./context.ts"

import type { FakeGroup } from "./context.ts"

export function fakeTeams(): FakeGroup {
  const teamOf = (role: string, id: string, name: string, slug: string, logo: string | null = null) => ({ default: id === "t1", id, logo, name, roles: [role], slug })
  return {
    handlers: {
      "teams.list": ({ options, role }) => ok({ teams: [{ default: true, id: "t1", logo: null, name: "Acme", roles: [role], slug: "acme" }, ...(options.accountWide ? [{ default: false, id: "t2", logo: "https://example.com/logo.png", name: "Beta", roles: ["member"], slug: "beta" }] : [])] }),
      "teams.create": ({ body, options }) => {
        if (!options.accountWide) return failure(403, "CONSOLE_TEAM_FORBIDDEN", "A key that you made in the Console acts only on its own team and does not change teams.")
        const name = String(body.name)
        const slug = typeof body.slug === "string" ? body.slug : `${name.toLowerCase()}-a1b2c3`
        if (slug === "acme") return failure(409, "CONSOLE_TEAM_SLUG_TAKEN", "Another team uses this slug.")
        return ok({ team: teamOf("owner", "t3", name, slug, typeof body.logoUrl === "string" ? body.logoUrl : null) })
      },
      "teams.update": ({ body, role, team }) => {
        if (role === "member") return failure(403, "CONSOLE_TEAM_FORBIDDEN", "Only owners and admins of the team change it.")
        const logo = body.logoUrl === undefined ? null : body.logoUrl === null ? null : String(body.logoUrl)
        return ok({ team: teamOf(role, team.id, typeof body.name === "string" ? body.name : team.name, typeof body.slug === "string" ? body.slug : team.id === "t1" ? "acme" : "beta", logo) })
      },
      "teams.delete": ({ body, role, team }) => {
        if (body.confirm !== true) return failure(409, "CONSOLE_OPERATION_UNCONFIRMED", "Pass confirm: true to confirm.")
        if (role !== "owner") return failure(403, "CONSOLE_TEAM_FORBIDDEN", "Only owners of the team delete it.")
        if (team.id === "t1") return failure(409, "CONSOLE_TEAM_HAS_APPS", "The team still has 1 linked app.")
        return ok({ deleted: { id: team.id, name: team.name, slug: "beta" } })
      },
      "teams.leave": ({ body, role, team }) => {
        if (body.confirm !== true) return failure(409, "CONSOLE_OPERATION_UNCONFIRMED", "Pass confirm: true to confirm.")
        if (role === "owner") return failure(409, "CONSOLE_TEAM_LAST_OWNER", "You are the last owner of this team, so you cannot leave it.")
        return ok({ left: { id: team.id, name: team.name, slug: team.id === "t1" ? "acme" : "beta" } })
      },
    },
    state: {},
  }
}
