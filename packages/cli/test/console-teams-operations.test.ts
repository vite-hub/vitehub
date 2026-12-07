import { describe, expect, it } from "vitest"

import { consoleEnv as env, fakeConsole } from "./fake-console.ts"
import { createProject, runSetup } from "./setup-helpers.ts"

describe("vitehub teams create, update, delete, and leave", () => {
  it("creates a team and prints how to act on it", async () => {
    const home = await createProject()
    const console = fakeConsole({ accountWide: true })
    const made = await runSetup<{ team: { id: string, slug: string } }>(["teams", "create", "Gamma", "--slug", "gamma", "--logo-url", "https://github.com/gamma.png", "--json"], home, env(home), { fetch: console.fetch })
    expect(made.exitCode, made.stderr).toBe(0)
    expect(made.json).toMatchObject({ team: { id: "t3", logo: "https://github.com/gamma.png", roles: ["owner"], slug: "gamma" } })
    expect(console.requests.at(-1)).toMatchObject({ body: { logoUrl: "https://github.com/gamma.png", name: "Gamma", slug: "gamma" }, path: "/api/operations/teams.create" })
    const text = await runSetup(["teams", "create", "Delta"], home, env(home), { fetch: console.fetch })
    expect(text.stdout).toBe("Created team Delta (delta-a1b2c3, id t3). You are its owner. Pass --team delta-a1b2c3 to act on it.\n")
  })

  it("shows the refusal for a taken slug and for a key made in the Console", async () => {
    const home = await createProject()
    const taken = await runSetup(["teams", "create", "Acme", "--slug", "acme"], home, env(home), { fetch: fakeConsole({ accountWide: true }).fetch })
    expect(taken.exitCode).toBe(1)
    expect(taken.stderr).toContain("CONSOLE_TEAM_SLUG_TAKEN")
    const bound = await runSetup(["teams", "create", "Gamma"], home, env(home), { fetch: fakeConsole().fetch })
    expect(bound.exitCode).toBe(1)
    expect(bound.stderr).toContain("CONSOLE_TEAM_FORBIDDEN")
  })

  it("updates the name, the slug, and the logo, and clears the logo with null", async () => {
    const home = await createProject()
    const console = fakeConsole({ accountWide: true })
    const renamed = await runSetup<{ team: { name: string, slug: string } }>(["teams", "update", "--team", "beta", "--name", "Beta Inc", "--slug", "beta-inc", "--json"], home, env(home), { fetch: console.fetch })
    expect(renamed.json).toMatchObject({ team: { id: "t2", name: "Beta Inc", slug: "beta-inc" } })
    expect(console.requests.at(-1)?.body).toEqual({ name: "Beta Inc", slug: "beta-inc", team: "beta" })
    const logo = await runSetup(["teams", "update", "--logo-url", "https://github.com/acme.png"], home, env(home), { fetch: console.fetch })
    expect(logo.stdout).toBe("Updated team Acme (acme). Logo: https://github.com/acme.png\n")
    await runSetup(["teams", "update", "--logo-url", "null"], home, env(home), { fetch: console.fetch })
    expect(console.requests.at(-1)?.body).toEqual({ logoUrl: null })
  })

  it("shows the role refusal of a member", async () => {
    const home = await createProject()
    const result = await runSetup(["teams", "update", "--name", "Nope"], home, env(home), { fetch: fakeConsole({ role: "member" }).fetch })
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain("Only owners and admins of the team change it.")
  })

  it("deletes a team only after --yes, and shows why a team with apps stays", async () => {
    const home = await createProject()
    const console = fakeConsole({ accountWide: true })
    const unconfirmed = await runSetup(["teams", "delete", "--team", "beta", "--json"], home, env(home), { fetch: console.fetch })
    expect(unconfirmed.exitCode).not.toBe(0)
    expect(console.requests).toEqual([])
    const done = await runSetup(["teams", "delete", "--team", "beta", "--yes"], home, env(home), { fetch: console.fetch })
    expect(done.exitCode, done.stderr).toBe(0)
    expect(done.stdout).toBe("Deleted team Beta (beta).\n")
    expect(console.requests.at(-1)?.body).toEqual({ confirm: true, team: "beta" })
    const apps = await runSetup(["teams", "delete", "--yes"], home, env(home), { fetch: console.fetch })
    expect(apps.exitCode).toBe(1)
    expect(apps.stderr).toContain("CONSOLE_TEAM_HAS_APPS")
  })

  it("leaves a team after --yes, and refuses the last owner", async () => {
    const home = await createProject()
    const console = fakeConsole({ accountWide: true, role: "member" })
    const unconfirmed = await runSetup(["teams", "leave", "--team", "beta"], home, env(home), { fetch: console.fetch })
    expect(unconfirmed.exitCode).not.toBe(0)
    expect(console.requests).toEqual([])
    const left = await runSetup<{ left: { slug: string } }>(["teams", "leave", "--team", "beta", "--yes", "--json"], home, env(home), { fetch: console.fetch })
    expect(left.json).toMatchObject({ left: { id: "t2", slug: "beta" } })
    const last = await runSetup(["teams", "leave", "--yes"], home, env(home), { fetch: fakeConsole().fetch })
    expect(last.exitCode).toBe(1)
    expect(last.stderr).toContain("CONSOLE_TEAM_LAST_OWNER")
  })
})
