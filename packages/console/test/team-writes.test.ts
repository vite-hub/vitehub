import { authSqliteSchema } from "@vite-hub/auth/schema"
import { betterAuth } from "better-auth"
import { drizzleAdapter } from "better-auth/adapters/drizzle"
import { organization } from "better-auth/plugins"
import { describe, expect, it } from "vitest"

import { refuseConsoleTeamWrites } from "../src/team-writes.ts"
import { jsonPost, signedSessionCookie } from "./support/auth.ts"
import { openConsoleDatabase } from "./support/database.ts"

const origin = "http://localhost:3000"
const secret = "console-team-writes-tests-secret-1234567890"

async function setup() {
  const { client, db } = await openConsoleDatabase()
  const auth = betterAuth({
    baseURL: origin,
    secret,
    logger: { disabled: true },
    database: drizzleAdapter(db, { provider: "sqlite", schema: authSqliteSchema }),
    plugins: [organization({ creatorRole: "owner" }), refuseConsoleTeamWrites()],
  })
  const context = await auth.$context
  const user = await context.internalAdapter.createUser({ name: "Ada", email: "ada@example.com", emailVerified: true }, { method: "test" })
  const team = await context.adapter.create<{ id: string }>({ model: "organization", data: { name: "Acme", slug: "acme", createdAt: new Date() } })
  await context.adapter.create({ model: "member", data: { organizationId: team.id, userId: user.id, role: "owner", createdAt: new Date() } })
  const session = await context.internalAdapter.createSession(user.id)
  const cookie = signedSessionCookie(session.token, secret)
  const post = (path: string, body: object) => auth.handler(jsonPost(`${origin}/api/auth/organization/${path}`, body, { origin, cookie }))
  return { client, post, team }
}

describe("Console team writes", () => {
  it.each(["delete", "update", "create", "invite-member", "cancel-invitation", "accept-invitation", "remove-member", "update-member-role", "leave"])("refuses organization/%s", async (path) => {
    const { client, post, team } = await setup()
    const response = await post(path, { organizationId: team.id, data: { name: "Renamed" }, name: "New", slug: "new", email: "bob@example.com", role: "member", memberIdOrEmail: "ada@example.com", invitationId: "x", memberId: "x", userId: "x" })
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: "CONSOLE_TEAM_WRITE_REFUSED" })
    expect((await client.execute("select name from organization")).rows.map(row => String(row.name))).toEqual(["Acme"])
  })

  it("keeps set-active", async () => {
    const { post, team } = await setup()
    const response = await post("set-active", { organizationId: team.id })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ id: team.id })
  })
})
