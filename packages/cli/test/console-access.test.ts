import { describe, expect, it } from "vitest"

import { consoleSession, consoleUrl } from "./fake-console.ts"

describe("vitehub access", () => {
  it("invites a site guest, lists the invite, and revokes it and a session", async () => {
    const { console, run } = await consoleSession()
    const runJson = (args: string[]) => run([...args, "--json"])

    const invited = await runJson(["access", "site-invite", "app1", "Guest", "--grants", "comments-read", "--grants", "comments-write", "--expires-in-days", "7"])
    expect(invited.exitCode, invited.stderr).toBe(0)
    expect(invited.json).toMatchObject({ invite: { grants: ["comments-read", "comments-write"], name: "Guest" }, url: `${consoleUrl}/i/SECRETi1` })
    expect(console.requests.at(-1)).toMatchObject({ body: { expiresInDays: 7, grants: ["comments-read", "comments-write"], id: "app1", name: "Guest" } })

    const text = await run(["access", "site-list", "app1"])
    expect(text.text).toMatch(/session\s+name[\s\S]*s1\s+Guest[\s\S]*invite\s+name[\s\S]*i1\s+Guest/)

    expect((await run(["access", "site-revoke-invite", "app1", "i1"])).exitCode).not.toBe(0)
    expect(console.state.access.site).toHaveLength(1)
    expect((await runJson(["access", "site-revoke-invite", "app1", "i1", "--yes"])).json).toMatchObject({ revoked: true })
    expect((await runJson(["access", "site-revoke-session", "app1", "s1", "--yes"])).json).toMatchObject({ revoked: true })
    expect(console.state.access.site).toHaveLength(0)
    expect(console.state.access.sessions).toHaveLength(0)
  })

  it("makes a phone link", async () => {
    const { run } = await consoleSession()
    const link = await run<{ url: string }>(["access", "site-phone-link", "app1", "--path", "/runs/1", "--json"])
    expect(link.json).toMatchObject({ url: `${consoleUrl}/go/SECRETCODE` })
  })

  it("warns that a browser keeps access after session revocation", async () => {
    const { run } = await consoleSession()
    const revoked = await run(["access", "site-revoke-session", "app1", "s1", "--yes"])
    expect(revoked.exitCode, revoked.stderr).toBe(0)
    expect(revoked.text).toContain("The browser keeps access until its app cookie expires, up to 12 hours.")
  })

  it("keeps comments access to owners and admins", async () => {
    const member = await consoleSession({ role: "member" })
    const refused = await member.run(["access", "comments-invite", "app1", "Guest", "--grants", "comments-write"])
    expect(refused.exitCode).toBe(1)
    expect(refused.stderr).toContain("Only owners and admins")
    expect((await member.run(["access", "comments-list", "app1"])).exitCode).toBe(0)

    const owner = await consoleSession()
    const invited = await owner.run<{ url: string }>(["access", "comments-invite", "app1", "Guest", "--grants", "comments-write", "--json"])
    expect(invited.json.url).toBe(`${consoleUrl}/comments/invite/SECRETi1`)
    expect((await owner.run(["access", "comments-revoke-access", "app1", "s1", "--yes", "--json"])).json).toMatchObject({ revoked: true })
  })
})
