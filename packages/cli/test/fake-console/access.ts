import { failure, ok } from "./context.ts"

import type { FakeCall, FakeGroup } from "./context.ts"

interface FakeInvite { id: string, name: string, grants: string[], path: string, expiresAt: string, createdBy: { id: string, name: string } }

const grantList = [{ id: "console", label: "Console" }, { id: "comments-read", label: "Read comments" }, { id: "comments-write", label: "Comment" }]

export function fakeAccess(): FakeGroup<{ comments: FakeInvite[], site: FakeInvite[], sessions: string[] }> {
  const state = { comments: [] as FakeInvite[], site: [] as FakeInvite[], sessions: ["s1"] }
  const sessionOf = (id: string) => ({ createdAt: "2026-12-01T00:00:00.000Z", device: "Browser", expiresAt: "2026-12-08T00:00:00.000Z", grants: ["comments-write"], id, kind: "guest", lastSeenAt: "2026-12-01T00:00:00.000Z", person: { id: `site-guest:${id}`, name: "Guest" } })
  const list = (invites: FakeInvite[]) => ok({ grants: grantList, invites, sessions: state.sessions.map(sessionOf) })
  const invite = (invites: FakeInvite[], origin: string, path: string) => ({ body, role }: FakeCall) => {
    if (path === "/comments/invite" && role === "member") return failure(403, "CONSOLE_SITE_FORBIDDEN", "Only owners and admins of the team invite and remove Comments guests.")
    const grants: unknown = body.grants
    if (!Array.isArray(grants) || !grants.length) return failure(400, "CONSOLE_SITE_INVITE_INVALID", "Pick at least one role.")
    if (grants.includes("console")) return failure(400, "CONSOLE_SITE_INVITE_INVALID", "Guests cannot get the console role.")
    const made: FakeInvite = { createdBy: { id: "u1", name: "Ada" }, expiresAt: "2026-12-08T00:00:00.000Z", grants: grants.map(String), id: `i${invites.length + 1}`, name: String(body.name), path: String(body.path ?? "/") }
    invites.push(made)
    return ok({ expiresAt: made.expiresAt, invite: made, url: `${origin}${path}/SECRET${made.id}` }, 201)
  }
  const revokeInvite = (invites: FakeInvite[], hosted: boolean) => ({ body, role }: FakeCall) => {
    if (hosted && role === "member") return failure(403, "CONSOLE_SITE_FORBIDDEN", "Only owners and admins of the team invite and remove Comments guests.")
    if (body.confirm !== true) return failure(409, "CONSOLE_OPERATION_UNCONFIRMED", "Pass confirm: true.")
    const index = invites.findIndex(item => item.id === body.invite)
    if (index < 0) return failure(404, "CONSOLE_SITE_INVITE_NOT_FOUND", "No open invite has this id.")
    invites.splice(index, 1)
    return ok({ revoked: true })
  }
  const revokeSession = (hosted: boolean) => ({ body, role }: FakeCall) => {
    if (hosted && role === "member") return failure(403, "CONSOLE_SITE_FORBIDDEN", "Only owners and admins of the team invite and remove Comments guests.")
    if (body.confirm !== true) return failure(409, "CONSOLE_OPERATION_UNCONFIRMED", "Pass confirm: true.")
    const index = state.sessions.indexOf(String(body.session))
    if (index < 0) return failure(404, "CONSOLE_SITE_SESSION_NOT_FOUND", "No browser has this pass.")
    state.sessions.splice(index, 1)
    return ok(hosted ? { revoked: true } : { removedUser: true, revoked: true })
  }
  return {
    handlers: {
      "access.site-list": () => list(state.site),
      "access.site-invite": call => invite(state.site, call.origin, "/i")(call),
      "access.site-revoke-invite": revokeInvite(state.site, false),
      "access.site-revoke-session": revokeSession(false),
      "access.site-phone-link": ({ origin }) => ok({ expiresAt: "2026-12-01T00:10:00.000Z", url: `${origin}/go/SECRETCODE` }, 201),
      "access.comments-list": () => list(state.comments),
      "access.comments-invite": call => invite(state.comments, call.origin, "/comments/invite")(call),
      "access.comments-revoke-invite": revokeInvite(state.comments, true),
      "access.comments-revoke-access": revokeSession(true),
    },
    state,
  }
}
