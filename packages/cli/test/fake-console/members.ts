import { failure, ok } from "./context.ts"

import type { FakeGroup } from "./context.ts"

type Sections = Record<string, string[]>
interface FakeMember { id: string, userId: string, name: string, email: string | null, role: string, projectIds: string[] | null, projectSections?: Sections, createdAt: string }
interface FakeInvitation { id: string, teamId: string, invitee: string, role: string, status: string, expiresAt: string, link: string, projectIds: string[] | null, projectSections?: Sections }

function sectionsIn(value: unknown, projectIds: string[] | null): Sections | undefined {
  if (!projectIds || !(value instanceof Object)) return undefined
  const kept: Array<[string, string[]]> = []
  for (const id of projectIds) {
    const list: unknown = Reflect.get(value, id)
    if (Array.isArray(list)) kept.push([id, list.map(String)])
  }
  return kept.length ? Object.fromEntries(kept) : undefined
}

export function fakeMembers(): FakeGroup<{ invitations: FakeInvitation[], members: FakeMember[] }> {
  const members: FakeMember[] = [
    { createdAt: "2026-01-01T00:00:00.000Z", email: "ada@example.com", id: "m1", name: "Ada", projectIds: null, role: "owner", userId: "u1" },
    { createdAt: "2026-01-02T00:00:00.000Z", email: "bob@example.com", id: "m2", name: "Bob", projectIds: null, role: "member", userId: "u2" },
  ]
  const invitations: FakeInvitation[] = []
  const forbidden = (what: string) => failure(403, "CONSOLE_MEMBER_FORBIDDEN", `Only owners and admins of the team ${what}.`)
  const invite = (origin: string, invitee: string, role: string, projectIds: string[] | null): FakeInvitation => ({ expiresAt: "2026-01-03T00:00:00.000Z", id: `i${invitations.length + 1}`, link: `${origin}/invite/i${invitations.length + 1}`, projectIds, role, invitee, status: "pending", teamId: "t1" })
  return {
    handlers: {
      "members.list": ({ role, team }) => ok({ members, team: { ...team, role } }),
      "members.update": ({ body, role }) => {
        if (role === "member") return forbidden("change roles")
        const found = members.find(item => item.id === body.id)
        if (!found) return failure(404, "CONSOLE_MEMBER_NOT_FOUND", "The team has no member with this id.")
        if (body.role !== undefined) found.role = String(body.role)
        const projectIds: unknown = body.projectIds
        if (projectIds !== undefined) found.projectIds = Array.isArray(projectIds) ? projectIds.map(String) : null
        if (body.projectSections !== undefined && found.role !== "member") return failure(400, "CONSOLE_MEMBER_SECTIONS_ROLE_INVALID", "Only a member with the role member can have section limits.")
        const sections = sectionsIn(body.projectSections === undefined ? found.projectSections : body.projectSections, found.role === "member" ? found.projectIds : null)
        if (found.role !== "member") found.projectIds = null
        if (sections) found.projectSections = sections
        else delete found.projectSections
        return ok({ member: found })
      },
      "members.remove": ({ body, role }) => {
        if (role === "member") return forbidden("remove members")
        if (body.confirm !== true) return failure(409, "CONSOLE_OPERATION_UNCONFIRMED", "Pass confirm: true.")
        const index = members.findIndex(item => item.id === body.id)
        if (index < 0) return failure(404, "CONSOLE_MEMBER_NOT_FOUND", "The team has no member with this id.")
        const [removed] = members.splice(index, 1)
        return ok({ member: removed, removed: removed!.id })
      },
      "invitations.list": ({ role, team }) => role === "member" ? forbidden("see invitations") : ok({ invitations: invitations.filter(item => item.status === "pending"), team: { ...team, role } }),
      "invitations.create": ({ body, origin, role }) => {
        if (role === "member") return forbidden("invite people")
        if (body.github === "ghost") return failure(404, "CONSOLE_GITHUB_USER_UNKNOWN", "Nobody with the GitHub login ghost has signed in to this Console with GitHub.")
        const invitee = body.github === "octocat" ? "@octocat" : String(body.email)
        const projectIds: unknown = body.projectIds
        const created = invite(origin, invitee, String(body.role ?? "member"), Array.isArray(projectIds) ? projectIds.map(String) : null)
        const sections = sectionsIn(body.projectSections, created.projectIds)
        if (sections) created.projectSections = sections
        invitations.push(created)
        return ok({ created: true, invitation: created, next: `Send ${invitee} the link ${created.link}. The Console sends no email.` })
      },
      "invitations.resend": ({ body, role }) => {
        if (role === "member") return forbidden("resend invitations")
        const found = invitations.find(item => item.id === body.id && item.status === "pending")
        return found ? ok({ invitation: found, next: `Send ${found.invitee} the link ${found.link}. The Console sends no email.` }) : failure(404, "CONSOLE_INVITATION_NOT_FOUND", "The team has no pending invitation with this id.")
      },
      "invitations.cancel": ({ body, role }) => {
        if (role === "member") return forbidden("cancel invitations")
        if (body.confirm !== true) return failure(409, "CONSOLE_OPERATION_UNCONFIRMED", "Pass confirm: true.")
        const found = invitations.find(item => item.id === body.id && item.status === "pending")
        if (!found) return failure(404, "CONSOLE_INVITATION_NOT_FOUND", "The team has no pending invitation with this id.")
        found.status = "canceled"
        return ok({ canceled: found.id, invitation: found })
      },
      "invitations.mine": () => ok({ invitations: [{ expiresAt: "2026-01-03T00:00:00.000Z", id: "i9", invitee: "ada@example.com", link: "https://console.example.com/invite/i9", projectIds: null, role: "admin", status: "pending", teamId: "t2", teamName: "Beta" }] }),
      "invitations.accept": ({ body }) => body.id === "i9"
        ? ok({ invitation: { expiresAt: "2026-01-03T00:00:00.000Z", id: "i9", invitee: "ada@example.com", link: "https://console.example.com/invite/i9", projectIds: null, role: "admin", status: "accepted", teamId: "t2" }, member: { ...members[0]!, role: "admin" }, team: { id: "t2", name: "Beta" } })
        : failure(404, "CONSOLE_INVITATION_NOT_FOUND", "There is no pending invitation with this id, or it expired."),
    },
    state: { invitations, members },
  }
}
