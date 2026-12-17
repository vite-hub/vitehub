import { describe, expect, it } from "vitest"

import { consoleEnv as env, consoleUrl, fakeConsole } from "./fake-console.ts"
import { createProject, runOperationCommand } from "./setup-helpers.ts"

describe("vitehub access", () => {
  it("invites a site guest, lists the invite, and revokes it and a session", async () => {
    const home = await createProject()
    const console = fakeConsole()
    const run = (args: string[]) => runOperationCommand<Record<string, unknown>>([...args, "--json"], home, env(home), { fetch: console.fetch })

    const invited = await run(["access", "site-invite", "app1", "Guest", "--grants", "comments-read", "--grants", "comments-write", "--expires-in-days", "7"])
    expect(invited.exitCode, invited.stderr).toBe(0)
    expect(invited.json).toMatchObject({ invite: { grants: ["comments-read", "comments-write"], name: "Guest" }, url: `${consoleUrl}/i/SECRETi1` })
    expect(console.requests.at(-1)).toMatchObject({ body: { expiresInDays: 7, grants: ["comments-read", "comments-write"], id: "app1", name: "Guest" } })

    const text = await runOperationCommand(["access", "site-list", "app1"], home, env(home), { fetch: console.fetch })
    expect(text.text).toMatch(/session\s+name[\s\S]*s1\s+Guest[\s\S]*invite\s+name[\s\S]*i1\s+Guest/)

    expect((await runOperationCommand(["access", "site-revoke-invite", "app1", "i1"], home, env(home), { fetch: console.fetch })).exitCode).not.toBe(0)
    expect(console.state.access.site).toHaveLength(1)
    expect((await run(["access", "site-revoke-invite", "app1", "i1", "--yes"])).json).toMatchObject({ revoked: true })
    expect((await run(["access", "site-revoke-session", "app1", "s1", "--yes"])).json).toMatchObject({ revoked: true })
    expect(console.state.access.site).toHaveLength(0)
    expect(console.state.access.sessions).toHaveLength(0)
  })

  it("makes a phone link", async () => {
    const home = await createProject()
    const link = await runOperationCommand<{ url: string }>(["access", "site-phone-link", "app1", "--path", "/runs/1", "--json"], home, env(home), { fetch: fakeConsole().fetch })
    expect(link.json).toMatchObject({ url: `${consoleUrl}/go/SECRETCODE` })
  })

  it("warns that a browser keeps access after session revocation", async () => {
    const home = await createProject()
    const revoked = await runOperationCommand(["access", "site-revoke-session", "app1", "s1", "--yes"], home, env(home), { fetch: fakeConsole().fetch })
    expect(revoked.exitCode, revoked.stderr).toBe(0)
    expect(revoked.text).toContain("The browser keeps access until its app cookie expires, up to 12 hours.")
  })

  it("keeps comments access to owners and admins", async () => {
    const home = await createProject()
    const member = fakeConsole({ role: "member" })
    const refused = await runOperationCommand(["access", "comments-invite", "app1", "Guest", "--grants", "comments-write"], home, env(home), { fetch: member.fetch })
    expect(refused.exitCode).toBe(1)
    expect(refused.stderr).toContain("Only owners and admins")
    expect((await runOperationCommand(["access", "comments-list", "app1"], home, env(home), { fetch: member.fetch })).exitCode).toBe(0)

    const owner = fakeConsole()
    const invited = await runOperationCommand<{ url: string }>(["access", "comments-invite", "app1", "Guest", "--grants", "comments-write", "--json"], home, env(home), { fetch: owner.fetch })
    expect(invited.json.url).toBe(`${consoleUrl}/comments/invite/SECRETi1`)
    expect((await runOperationCommand(["access", "comments-revoke-access", "app1", "s1", "--yes", "--json"], home, env(home), { fetch: owner.fetch })).json).toMatchObject({ revoked: true })
  })
})
