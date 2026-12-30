import { afterEach, describe, expect, it, vi } from "vitest"

import { createConsoleTeam, inviteConsoleMember, loadConsoleTeam, removeConsoleMember, revokeConsoleApiKey, updateConsoleMemberAccess } from "../src/console/runtime/client/account.ts"
import { consoleOperation } from "../src/console/runtime/client/operations.ts"
import { memoryProjectStorage } from "../src/console/runtime/client/projects.ts"
import { startConsoleProjects } from "../src/console/runtime/client/project-session.ts"
import { ConsoleRequestError } from "../src/console/runtime/client/request.ts"
import { stubOperationFetch } from "./support/operation-rpc.ts"

interface Call { body: unknown, name: string }

function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" }, status })
}

function stubFetch(answers: Record<string, Response>): Call[] {
  const calls: Call[] = []
  stubOperationFetch(async (url: string | URL, init: RequestInit) => {
    const path = new URL(url, "https://console.example.com").pathname
    const name = path.startsWith("/api/operations/") ? decodeURIComponent(path.slice("/api/operations/".length)) : path
    calls.push({ body: JSON.parse(String(init.body)), name })
    return answers[name]?.clone() ?? answer(500, {})
  })
  return calls
}

function showTeam(teamId: string): void {
  const state = startConsoleProjects({ base: "", home: "/", mode: "account", navigate: vi.fn(), pageOrigin: "https://console.example.com", storage: memoryProjectStorage() })
  state.account.value = { hasEmail: true, projects: [], roles: ["member"], teamId, teams: [{ id: teamId, name: "A", slug: "a" }], user: { email: "ada@example.com", id: "u", name: "Ada" } }
}

afterEach(() => vi.unstubAllGlobals())

describe("consoleOperation", () => {
  it("posts the input to the operations route with the session cookie", async () => {
    const calls = stubFetch({ "account.update": answer(200, { ok: true, output: { user: { id: "u" } } }) })
    await expect(consoleOperation("account.update", { name: "Ada" })).resolves.toEqual({ user: { id: "u" } })
    expect(calls).toEqual([{ body: { name: "Ada" }, name: "account.update" }])
    expect(vi.mocked(fetch).mock.calls[0]![1]).toMatchObject({ credentials: "same-origin", method: "POST" })
  })

  it("surfaces the code, message, and fix of a refusal", async () => {
    stubFetch({ "teams.leave": answer(409, { ok: false, failure: { code: "CONSOLE_LAST_OWNER", fix: "Make another owner first.", why: "You are the last owner.", status: 409 } }) })
    const error = await consoleOperation("teams.leave", { confirm: true }).catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(ConsoleRequestError)
    expect(error).toMatchObject({ code: "CONSOLE_LAST_OWNER", fix: "Make another owner first.", message: "You are the last owner.", status: 409 })
  })
})

describe("team calls", () => {
  it("lets the server choose each team slug and opens the team", async () => {
    vi.stubGlobal("location", { origin: "https://console.example.com" })
    const calls = stubFetch({
      "teams.create": answer(200, { ok: true, output: { team: { id: "team_new" } } }),
      "/api/auth/organization/set-active": answer(200, { id: "team_new" }),
    })
    await createConsoleTeam(" Personal  Notes ", "https://example.com/logo.png")
    await createConsoleTeam("Documentation for Platform Work and Hosts")
    expect(calls).toEqual([
      { body: { name: "Personal Notes", logoUrl: "https://example.com/logo.png" }, name: "teams.create" },
      { body: { organizationId: "team_new" }, name: "/api/auth/organization/set-active" },
      { body: { name: "Documentation for Platform Work and Hosts" }, name: "teams.create" },
      { body: { organizationId: "team_new" }, name: "/api/auth/organization/set-active" },
    ])
  })

  it("names the shown team and tolerates a 403 on invitations.list", async () => {
    showTeam("team_a")
    const calls = stubFetch({
      "invitations.list": answer(403, { ok: false, failure: { code: "CONSOLE_MEMBER_FORBIDDEN", why: "Only owners and admins of the team list invitations.", status: 403 } }),
      "members.list": answer(200, { ok: true, output: { members: [{ createdAt: "2026-01-01T00:00:00.000Z", email: null, id: "m1", image: null, name: "Ada", projectIds: ["docs"], projectSections: { docs: ["comments:read"] }, role: "member", userId: "u1" }], team: { id: "team_a", name: "A", role: "member" } } }),
    })
    const team = await loadConsoleTeam()
    expect(team.invitations).toEqual([])
    expect(team.members).toEqual([{ access: { projectIds: ["docs"], projectSections: { docs: ["comments:read"] } }, createdAt: "2026-01-01T00:00:00.000Z", id: "m1", role: "member", user: { email: "", id: "u1", image: null, name: "Ada" } }])
    expect(calls.map(call => call.body)).toEqual([{ team: "team_a" }, { includeExpired: true, team: "team_a" }])
  })

  it("uses the same app and section limits for an invite and a member", async () => {
    showTeam("team_a")
    const access = { projectIds: ["docs"], projectSections: { docs: ["comments:read", "site"] } }
    const link = "https://console.example.com/invite/i1"
    const calls = stubFetch({
      "invitations.create": answer(200, { ok: true, output: { created: false, invitation: { ...access, link, role: "member" } } }),
      "members.update": answer(200, { ok: true, output: { member: access } }),
    })
    await expect(inviteConsoleMember("ada@example.com", "member", access)).resolves.toMatchObject({ access, created: false, link })
    await expect(updateConsoleMemberAccess("m1", access)).resolves.toEqual(access)
    expect(calls).toEqual([
      { name: "invitations.create", body: { ...access, team: "team_a", email: "ada@example.com", role: "member" } },
      { name: "members.update", body: { ...access, team: "team_a", id: "m1" } },
    ])
  })

  it("keeps expired pending invitations available for renewal", async () => {
    showTeam("team_a")
    const pending = { projectIds: null, id: "invite1", invitee: "@invitee", expiresAt: "2020-01-01T00:00:00.000Z", link: "https://console.example.com/invite/invite1", role: "member", status: "pending" }
    stubFetch({
      "invitations.list": answer(200, { ok: true, output: { invitations: [pending, { ...pending, id: "invite2", status: "canceled" }] } }),
      "members.list": answer(200, { ok: true, output: { members: [] } }),
    })
    expect((await loadConsoleTeam()).invitations).toEqual([{ access: { projectIds: null, projectSections: {} }, id: pending.id, email: pending.invitee, expiresAt: pending.expiresAt, link: pending.link, role: pending.role }])
  })

  it("does not hide other errors of invitations.list", async () => {
    showTeam("team_a")
    stubFetch({
      "invitations.list": answer(500, { ok: false, failure: { why: "Broken." } }),
      "members.list": answer(200, { ok: true, output: { members: [], team: { id: "team_a", name: "A", role: "owner" } } }),
    })
    await expect(loadConsoleTeam()).rejects.toMatchObject({ status: 500 })
  })

  it("confirms a removal and a revoke, and ignores a key that is gone", async () => {
    showTeam("team_a")
    const calls = stubFetch({
      "keys.revoke": answer(404, { ok: false, failure: { code: "CONSOLE_API_KEY_NOT_FOUND", why: "There is no such API key.", status: 404 } }),
      "members.remove": answer(200, { ok: true, output: {} }),
    })
    await removeConsoleMember("m1")
    await revokeConsoleApiKey("k1")
    expect(calls).toEqual([
      { body: { confirm: true, id: "m1", team: "team_a" }, name: "members.remove" },
      { body: { confirm: true, id: "k1" }, name: "keys.revoke" },
    ])
  })
})
