import { describe, expect, it } from "vitest"

import { consoleEnv as env, fakeConsole } from "./fake-console.ts"
import { createProject, runOperationCommand } from "./setup-helpers.ts"

describe("vitehub teams create, update, archive, and leave", () => {
  it("creates a team and prints how to act on it", async () => {
    const home = await createProject()
    const console = fakeConsole({ accountWide: true })
    const made = await runOperationCommand<{ team: { id: string, slug: string } }>(["teams", "create", "Gamma", "--slug", "gamma", "--logo-url", "https://github.com/gamma.png", "--json"], home, env(home), { fetch: console.fetch })
    expect(made.exitCode, made.stderr).toBe(0)
    expect(made.json).toMatchObject({ team: { id: "t3", logo: "https://github.com/gamma.png", roles: ["owner"], slug: "gamma" } })
    expect(console.requests.at(-1)).toMatchObject({ body: { logoUrl: "https://github.com/gamma.png", name: "Gamma", slug: "gamma" }, path: "/api/operations/teams.create" })
    const text = await runOperationCommand(["teams", "create", "Delta"], home, env(home), { fetch: console.fetch })
    expect(text.text).toBe("Created team Delta (delta-a1b2c3, id t3). You are its owner. Pass --team delta-a1b2c3 to act on it.\n")
  })

  it("shows the refusal for a taken slug and for a key made in the Console", async () => {
    const home = await createProject()
    const taken = await runOperationCommand(["teams", "create", "Acme", "--slug", "acme"], home, env(home), { fetch: fakeConsole({ accountWide: true }).fetch })
    expect(taken.exitCode).toBe(1)
    expect(taken.stderr).toContain("CONSOLE_TEAM_SLUG_TAKEN")
    const bound = await runOperationCommand(["teams", "create", "Gamma"], home, env(home), { fetch: fakeConsole().fetch })
    expect(bound.exitCode).toBe(1)
    expect(bound.stderr).toContain("CONSOLE_TEAM_FORBIDDEN")
  })

  it("updates the name, the slug, and the logo, and clears the logo with null", async () => {
    const home = await createProject()
    const console = fakeConsole({ accountWide: true })
    const renamed = await runOperationCommand<{ team: { name: string, slug: string } }>(["teams", "update", "--team", "beta", "--name", "Beta Inc", "--slug", "beta-inc", "--json"], home, env(home), { fetch: console.fetch })
    expect(renamed.json).toMatchObject({ team: { id: "t2", name: "Beta Inc", slug: "beta-inc" } })
    expect(console.requests.at(-1)?.body).toEqual({ name: "Beta Inc", slug: "beta-inc", team: "beta" })
    const logo = await runOperationCommand(["teams", "update", "--logo-url", "https://github.com/acme.png"], home, env(home), { fetch: console.fetch })
    expect(logo.text).toBe("Updated team Acme (acme). Logo: https://github.com/acme.png\n")
    await runOperationCommand(["teams", "update", "--logo-url", "null"], home, env(home), { fetch: console.fetch })
    expect(console.requests.at(-1)?.body).toEqual({ logoUrl: null })
  })

  it("shows the role refusal of a member", async () => {
    const home = await createProject()
    const result = await runOperationCommand(["teams", "update", "--name", "Nope"], home, env(home), { fetch: fakeConsole({ role: "member" }).fetch })
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain("Only owners and admins of the team change it.")
  })

  it("moves a team to Trash without --yes, and shows why a team with apps stays", async () => {
    const home = await createProject()
    const console = fakeConsole({ accountWide: true })
    const done = await runOperationCommand(["teams", "archive", "--team", "beta"], home, env(home), { fetch: console.fetch })
    expect(done.exitCode, done.stderr).toBe(0)
    expect(done.text).toBe("Moved team Beta (beta) to Trash. Run `vitehub trash restore team t2` to restore it.\n")
    expect(console.requests.at(-1)).toMatchObject({ body: { team: "beta" }, path: "/api/operations/teams.archive" })
    const apps = await runOperationCommand(["teams", "archive"], home, env(home), { fetch: console.fetch })
    expect(apps.exitCode).toBe(1)
    expect(apps.stderr).toContain("CONSOLE_TEAM_HAS_APPS")
    const member = await runOperationCommand(["teams", "archive", "--team", "beta"], home, env(home), { fetch: fakeConsole({ accountWide: true, role: "member" }).fetch })
    expect(member.exitCode).toBe(1)
    expect(member.stderr).toContain("CONSOLE_TEAM_FORBIDDEN")
  })

  it("leaves a team after --yes, and refuses the last owner", async () => {
    const home = await createProject()
    const console = fakeConsole({ accountWide: true, role: "member" })
    const unconfirmed = await runOperationCommand(["teams", "leave", "--team", "beta"], home, env(home), { fetch: console.fetch })
    expect(unconfirmed.exitCode).not.toBe(0)
    expect(console.requests).toEqual([])
    const left = await runOperationCommand<{ left: { slug: string } }>(["teams", "leave", "--team", "beta", "--yes", "--json"], home, env(home), { fetch: console.fetch })
    expect(left.json).toMatchObject({ left: { id: "t2", slug: "beta" } })
    const last = await runOperationCommand(["teams", "leave", "--yes"], home, env(home), { fetch: fakeConsole().fetch })
    expect(last.exitCode).toBe(1)
    expect(last.stderr).toContain("CONSOLE_TEAM_LAST_OWNER")
  })
})
