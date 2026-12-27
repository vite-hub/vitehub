import { sql } from "drizzle-orm"
import { describe, expect, it, vi } from "vitest"

import type { GenericEndpointContext } from "better-auth"
import { adoptGitHubEmail, bindGitHubInvitations, readConsoleAccount, sessionTeam } from "../src/accounts.ts"
import { createConsoleProjectStore } from "../src/projects.ts"
import { consoleTestSecret, openConsoleDatabase } from "./support/database.ts"

function context(users: Record<string, { id: string, email: string }>) {
  const updateUser = vi.fn(async (id: string, data: { email: string }) => { users[id] = { ...users[id]!, ...data } })
  const internalAdapter = {
    findUserById: async (id: string) => users[id] ?? null,
    findUserByEmail: async (email: string) => {
      const user = Object.values(users).find(item => item.email === email)
      return user ? { user, accounts: [] } : null
    },
    updateUser,
  }
  const logger = { warn: vi.fn() }
  return { context: { context: { internalAdapter, logger } } as unknown as GenericEndpointContext, updateUser, logger }
}

const githubEmails = (emails: unknown) => vi.fn(async () => Response.json(emails))

describe("adoptGitHubEmail", () => {
  it("gives a passkey account the verified primary GitHub email", async () => {
    const users = { u1: { id: "u1", email: "u1@passkey.invalid" } }
    const { context: ctx, updateUser } = context(users)
    const fetcher = githubEmails([{ email: "other@example.com", primary: false, verified: true }, { email: "Ada@Example.com", primary: true, verified: true }])
    await adoptGitHubEmail({ userId: "u1", providerId: "github", accessToken: "token" }, ctx, fetcher)
    expect(updateUser).toHaveBeenCalledWith("u1", { email: "ada@example.com", emailVerified: true })
    const [, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer token")
  })

  it("keeps a real email, and does not take an email that another account has", async () => {
    const real = context({ u1: { id: "u1", email: "ada@example.com" } })
    await adoptGitHubEmail({ userId: "u1", providerId: "github", accessToken: "token" }, real.context, githubEmails([{ email: "new@example.com", primary: true, verified: true }]))
    expect(real.updateUser).not.toHaveBeenCalled()

    const taken = context({ u1: { id: "u1", email: "u1@passkey.invalid" }, u2: { id: "u2", email: "ada@example.com" } })
    await adoptGitHubEmail({ userId: "u1", providerId: "github", accessToken: "token" }, taken.context, githubEmails([{ email: "ada@example.com", primary: true, verified: true }]))
    expect(taken.updateUser).not.toHaveBeenCalled()
  })

  it("ignores an unverified primary email, another provider, and a failed GitHub answer", async () => {
    const { context: ctx, updateUser } = context({ u1: { id: "u1", email: "u1@passkey.invalid" } })
    await adoptGitHubEmail({ userId: "u1", providerId: "github", accessToken: "token" }, ctx, githubEmails([{ email: "ada@example.com", primary: true, verified: false }]))
    await adoptGitHubEmail({ userId: "u1", providerId: "google", accessToken: "token" }, ctx, githubEmails([{ email: "ada@example.com", primary: true, verified: true }]))
    await adoptGitHubEmail({ userId: "u1", providerId: "github", accessToken: "token" }, ctx, vi.fn(async () => new Response("no", { status: 401 })))
    expect(updateUser).not.toHaveBeenCalled()
  })

  it("does not fail the GitHub link when the email lookup fails", async () => {
    const { context: ctx, updateUser, logger } = context({ u1: { id: "u1", email: "u1@passkey.invalid" } })
    await expect(adoptGitHubEmail({ userId: "u1", providerId: "github", accessToken: "token" }, ctx, vi.fn(async () => { throw new TypeError("network") }))).resolves.toBeUndefined()
    await expect(adoptGitHubEmail({ userId: "u1", providerId: "github", accessToken: "token" }, ctx, vi.fn(async () => new Response("not json")))).resolves.toBeUndefined()
    expect(updateUser).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledTimes(2)
  })

  it("takes the email when GitHub is connected again after a failed lookup", async () => {
    const users = { u1: { id: "u1", email: "u1@passkey.invalid" } }
    const { context: ctx, updateUser } = context(users)
    const account = { userId: "u1", providerId: "github", accessToken: "token" }
    await adoptGitHubEmail(account, ctx, vi.fn(async () => new Response("rate limited", { status: 403 })))
    expect(updateUser).not.toHaveBeenCalled()
    await adoptGitHubEmail({ ...account, accessToken: "new-token" }, ctx, githubEmails([{ email: "ada@example.com", primary: true, verified: true }]))
    expect(updateUser).toHaveBeenCalledWith("u1", { email: "ada@example.com", emailVerified: true })
  })
})

describe("bindGitHubInvitations", () => {
  it("never copies a placeholder email to a waiting invitation", async () => {
    for (const email of ["u1@passkey.invalid", "201@github.invalid"]) {
      const updateMany = vi.fn()
      const ctx = { context: { internalAdapter: { findUserById: async () => ({ id: "u1", email }) }, adapter: { updateMany }, logger: { warn: vi.fn() } } } as unknown as GenericEndpointContext
      await bindGitHubInvitations({ userId: "u1", providerId: "github", accountId: "201" }, ctx)
      expect(updateMany).not.toHaveBeenCalled()
    }
  })
})

describe("readConsoleAccount", () => {
  async function consoleDatabase() {
    const { client, db } = await openConsoleDatabase({
      foreignKeys: false,
      logger: {
        logQuery(_query, params) {
          if (params.length > 100) throw new Error("The query exceeds D1's 100-parameter limit.")
        },
      },
    })
    await client.executeMultiple(`
      INSERT INTO user (id, name, email) VALUES ('u1', 'Ada', 'ada@example.com'), ('u2', 'Bob', 'u2@passkey.invalid');
      INSERT INTO organization (id, name, slug, created_at) VALUES ('t1', 'Personal', 'personal-u1', 1), ('t2', 'Shop', 'shop', 2);
      INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES ('m1', 't1', 'u1', 'owner', 1), ('m2', 't2', 'u1', 'admin,member', 2), ('m3', 't2', 'u2', 'member', 3);
    `)
    return db
  }

  it("opens the only other team and keeps empty Personal available for an explicit switch", async () => {
    const db = await consoleDatabase()
    const user = { id: "u1" }
    await db.run(sql`UPDATE organization SET name = 'Mine' WHERE id = 't1'`)
    const account = await readConsoleAccount(db, user, "t2")
    expect(account.hiddenPersonalTeamId).toBe("t1")
    expect(await sessionTeam(user.id, db)).toBe("t2")
    expect(account.teams.map(team => team.id)).toEqual(["t1", "t2"])
    expect((await readConsoleAccount(db, user, "t1")).hiddenPersonalTeamId).toBeUndefined()

    await createConsoleProjectStore(db, consoleTestSecret, "t1").registerSite({ createdBy: user.id, url: "https://docs.example.com" })
    expect(await sessionTeam(user.id, db)).toBe("t1")
    expect((await readConsoleAccount(db, user, "t2")).hiddenPersonalTeamId).toBeUndefined()
  })

  it("shows Personal again when the person joins a second team or leaves both", async () => {
    const db = await consoleDatabase()
    expect((await readConsoleAccount(db, { id: "u1" }, "t2")).hiddenPersonalTeamId).toBe("t1")
    await db.run(sql`INSERT INTO organization (id, name, slug, created_at) VALUES ('t3', 'Other', 'other', 3)`)
    await db.run(sql`INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES ('m4', 't3', 'u1', 'member', 4)`)
    expect(await sessionTeam("u1", db)).toBe("t1")
    expect((await readConsoleAccount(db, { id: "u1" }, "t2")).hiddenPersonalTeamId).toBeUndefined()
    await db.run(sql`DELETE FROM member WHERE user_id = 'u1' AND organization_id != 't1'`)
    expect(await sessionTeam("u1", db)).toBe("t1")
  })

  it("shows a live default team invitation only to its verified recipient before they join", async ({ onTestFinished }) => {
    const db = await consoleDatabase()
    const user = { id: "u1", email: "ada@example.com", emailVerified: true }
    await db.run(sql`INSERT INTO organization (id, name, slug, created_at) VALUES ('t3', 'Studio', 'studio', 3)`)
    await db.run(sql`INSERT INTO invitation (id, organization_id, email, status, expires_at, inviter_id, created_at) VALUES
      ('expired', 't3', 'ada@example.com', 'pending', 1, 'u2', 1),
      ('canceled', 't3', 'ada@example.com', 'canceled', 4102444800000, 'u2', 2),
      ('other', 't3', 'eve@example.com', 'pending', 4102444800000, 'u2', 3),
      ('join', 't3', 'Ada@Example.com', 'pending', 4102444800000, 'u2', 4)`)
    onTestFinished(() => { vi.unstubAllEnvs() })
    vi.stubEnv("VITEHUB_CONSOLE_DEFAULT_TEAM", "other")
    expect(await readConsoleAccount(db, user, "t1")).not.toHaveProperty("defaultTeamInvitation")
    vi.stubEnv("VITEHUB_CONSOLE_DEFAULT_TEAM", "t3")
    expect(await readConsoleAccount(db, user, "t1")).toMatchObject({ teamId: "t1", defaultTeamInvitation: { id: "join", teamName: "Studio" } })
    expect(await readConsoleAccount(db, { ...user, emailVerified: false }, "t1")).not.toHaveProperty("defaultTeamInvitation")
    await db.run(sql`INSERT INTO console_archived_teams (team_id, archived_at, archived_by) VALUES ('t3', 5, 'u2')`)
    expect(await readConsoleAccount(db, user, "t1")).not.toHaveProperty("defaultTeamInvitation")
    await db.run(sql`DELETE FROM console_archived_teams WHERE team_id = 't3'`)
    await db.run(sql`DELETE FROM invitation WHERE id = 'join'`)
    expect(await readConsoleAccount(db, user, "t1")).not.toHaveProperty("defaultTeamInvitation")
  })

  it("answers the teams, the roles in the session's team, and its projects", async () => {
    const db = await consoleDatabase()
    const shop = await createConsoleProjectStore(db, consoleTestSecret, "t2").create({ createdBy: "u1", url: "https://shop.example.com" })
    await createConsoleProjectStore(db, consoleTestSecret, "t1").create({ createdBy: "u1", url: "https://docs.example.com" })
    await expect(readConsoleAccount(db, { id: "u1", name: "Ada", email: "ada@example.com" }, "t2")).resolves.toEqual({
      user: { id: "u1", name: "Ada", email: "ada@example.com", image: null },
      hasEmail: true,
      teams: [{ id: "t1", name: "Personal", slug: "personal-u1" }, { id: "t2", name: "Shop", slug: "shop" }],
      teamId: "t2",
      roles: ["admin", "member"],
      projects: [shop],
    })
  })

  it("shows no projects of a team that the person is not a member of, and no email for a passkey account", async () => {
    const db = await consoleDatabase()
    await createConsoleProjectStore(db, consoleTestSecret, "t1").create({ createdBy: "u1", url: "https://docs.example.com" })
    await expect(readConsoleAccount(db, { id: "u2", name: "Bob", email: "u2@passkey.invalid" }, "t1")).resolves.toEqual({
      user: { id: "u2", name: "Bob", email: "u2@passkey.invalid", image: null },
      hasEmail: false,
      teams: [{ id: "t2", name: "Shop", slug: "shop" }],
      roles: [],
      projects: [],
    })
    await expect(readConsoleAccount(db, { id: "u2", name: "Bob", email: "u2@passkey.invalid" }, undefined)).resolves.toMatchObject({ projects: [], roles: [] })
  })

  it("answers the section list of a member in each project that has one, and none for an admin", async () => {
    const db = await consoleDatabase()
    const store = createConsoleProjectStore(db, consoleTestSecret, "t2")
    const shop = await store.create({ createdBy: "u1", url: "https://shop.example.com" })
    const docs = await store.create({ createdBy: "u1", url: "https://docs.example.com" })
    const sections = JSON.stringify({ [shop!.id]: ["kv", "logs:read"] })
    const ids = JSON.stringify([shop!.id, docs!.id])
    await db.run(sql`INSERT INTO console_member_apps (member_id, project_ids, project_sections) VALUES ('m3', ${ids}, ${sections}), ('m2', ${ids}, ${sections})`)
    const { projects } = await readConsoleAccount(db, { id: "u2", name: "Bob" }, "t2")
    expect(Object.fromEntries(projects.map(project => [project.id, project.memberSections]))).toEqual({ [shop!.id]: ["kv", "logs:read"], [docs!.id]: undefined })
    const admin = await readConsoleAccount(db, { id: "u1", name: "Ada" }, "t2")
    expect(admin.projects.map(project => project.memberSections)).toEqual([undefined, undefined])
  })

  it("answers the logo of a team that has one", async () => {
    const db = await consoleDatabase()
    await db.run(sql`UPDATE organization SET logo = 'https://logos.example.com/shop.svg' WHERE id = 't2'`)
    const { teams } = await readConsoleAccount(db, { id: "u1", name: "Ada", email: "ada@example.com" }, "t1")
    expect(teams).toEqual([
      { id: "t1", name: "Personal", slug: "personal-u1" },
      { id: "t2", name: "Shop", slug: "shop", logo: "https://logos.example.com/shop.svg" },
    ])
  })

  it("names the owner of a personal team of another person, so two Personal teams differ", async () => {
    const db = await consoleDatabase()
    await db.run(sql`INSERT INTO user (id, name, email) VALUES ('U3', 'Chris', 'chris@example.com')`)
    await db.run(sql`INSERT INTO organization (id, name, slug, created_at) VALUES ('t3', 'Personal', 'personal-u3', 3), ('t4', 'Personal Studio', 'personal-studio-123abc', 4)`)
    await db.run(sql`INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES ('m4', 't3', 'U3', 'admin,owner', 4), ('m5', 't3', 'u1', 'owner', 5), ('m6', 't4', 'U3', 'owner', 6), ('m7', 't4', 'u1', 'member', 7)`)
    const { teams } = await readConsoleAccount(db, { id: "u1", name: "Ada", email: "ada@example.com" }, "t1")
    expect(teams).toEqual([
      { id: "t1", name: "Personal", slug: "personal-u1" },
      { id: "t2", name: "Shop", slug: "shop" },
      { id: "t3", name: "Personal", slug: "personal-u3", owner: "Chris" },
      { id: "t4", name: "Personal Studio", slug: "personal-studio-123abc" },
    ])
  })

  it("answers teams without exceeding D1's bind limit", async () => {
    const db = await consoleDatabase()
    const numbers = sql`WITH RECURSIVE numbers(n) AS (VALUES (1) UNION ALL SELECT n + 1 FROM numbers WHERE n < 100)`
    await db.run(sql`${numbers} INSERT INTO user (id, name, email) SELECT 'owner-' || n, 'Owner ' || n, n || '@example.com' FROM numbers`)
    await db.run(sql`${numbers} INSERT INTO organization (id, name, slug, created_at) SELECT 'team-' || n, 'Personal', 'personal-owner-' || n, 10 + n FROM numbers`)
    await db.run(sql`${numbers} INSERT INTO member (id, organization_id, user_id, role, created_at)
      SELECT 'owner-' || n, 'team-' || n, 'owner-' || n, 'owner', 10 + n FROM numbers
      UNION ALL SELECT 'viewer-' || n, 'team-' || n, 'u1', 'member', 10 + n FROM numbers`)
    const { teams } = await readConsoleAccount(db, { id: "u1" }, undefined)
    expect(teams.slice(2).map(team => team.owner)).toEqual(Array.from({ length: 100 }, (_, index) => `Owner ${index + 1}`))
  })

  it("guards the personal team owner subquery with CASE WHEN so shared teams skip scanning members", async () => {
    const queries: string[] = []
    const { client, db } = await openConsoleDatabase({
      foreignKeys: false,
      logger: {
        logQuery(query) {
          queries.push(query)
        },
      },
    })
    await client.executeMultiple(`
      INSERT INTO user (id, name, email) VALUES ('u1', 'Ada', 'ada@example.com'), ('U2', 'Bob', 'bob@example.com');
      INSERT INTO organization (id, name, slug, created_at) VALUES
        ('t1', 'Personal', 'personal-u1', 1),
        ('t2', 'Shop', 'shop', 2),
        ('t3', 'Personal', 'personal-u2', 3),
        ('t4', 'Personal Lab', 'personal-lab', 4);
      INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES
        ('m1', 't1', 'u1', 'owner', 1),
        ('m2', 't2', 'u1', 'owner', 2),
        ('m3', 't2', 'U2', 'member', 3),
        ('m4', 't3', 'U2', 'owner', 4),
        ('m5', 't3', 'u1', 'member', 5),
        ('m6', 't4', 'u1', 'owner', 6);
    `)
    const { teams } = await readConsoleAccount(db, { id: "u1", name: "Ada", email: "ada@example.com" }, "t2")
    expect(teams).toEqual([
      { id: "t1", name: "Personal", slug: "personal-u1" },
      { id: "t2", name: "Shop", slug: "shop" },
      { id: "t3", name: "Personal", slug: "personal-u2", owner: "Bob" },
      { id: "t4", name: "Personal Lab", slug: "personal-lab" },
    ])
    const membershipQuery = queries.find(query => query.includes("personal_member"))
    expect(membershipQuery).toBeDefined()
    expect(membershipQuery).toMatch(/case\s+when\s+"organization"\."slug"\s+glob\s+\?\s+and\s+"organization"\."slug"\s+<>\s+\?\s+then\s+\(+select/i)
  })
})
