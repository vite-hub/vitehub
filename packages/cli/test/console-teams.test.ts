import { describe, expect, it } from "vitest"

import { consoleEnv as env, consoleUrl, fakeConsole } from "./fake-console.ts"
import { createProject, runSetup } from "./setup-helpers.ts"

describe("vitehub teams", () => {
  it("lists the teams and marks the default team of the key", async () => {
    const home = await createProject()
    const console = fakeConsole({ accountWide: true })

    const list = await runSetup<{ teams: Array<{ default: boolean, id: string }> }>(["teams", "list", "--json"], home, env(home), { fetch: console.fetch })
    expect(list.exitCode).toBe(0)
    expect(list.json).toMatchObject({ console: consoleUrl, schemaVersion: 1, teams: [{ default: true, id: "t1", roles: ["owner"], slug: "acme" }, { default: false, id: "t2", roles: ["member"], slug: "beta" }] })
    expect(console.requests.at(-1)).toMatchObject({ method: "POST", path: "/api/operations/teams.list" })

    const text = await runSetup(["teams", "list"], home, env(home), { fetch: console.fetch })
    expect(text.stdout).toMatch(/^id\s+name\s+slug\s+roles\s+default\nt1\s+Acme\s+acme\s+owner\s+yes\nt2\s+Beta\s+beta\s+member\n$/)
  })

  it("lists only the team of a key made in the Console", async () => {
    const home = await createProject()
    const bound = await runSetup<{ teams: Array<{ id: string }> }>(["teams", "list", "--json"], home, env(home), { fetch: fakeConsole().fetch })
    expect(bound.json?.teams.map(team => team.id)).toEqual(["t1"])
  })

  it("refuses an unknown command and extra arguments", async () => {
    const home = await createProject()
    const console = fakeConsole()
    const unknown = await runSetup(["teams", "switch"], home, env(home), { fetch: console.fetch })
    expect(unknown.exitCode).toBe(1)
    expect(unknown.stderr).toContain("Unknown command `vitehub teams switch`")
    const extra = await runSetup(["teams", "list", "acme"], home, env(home), { fetch: console.fetch })
    expect(extra.exitCode).toBe(1)
    expect(extra.stderr).toContain("Usage: vitehub teams list")
    expect(console.requests).toEqual([])
  })

  it("fills the team input from --team or VITEHUB_CONSOLE_TEAM, and --team wins", async () => {
    const home = await createProject()
    const console = fakeConsole({ accountWide: true })
    const teamsOf = (from: number) => console.requests.slice(from).map(request => (request.body as { team?: string }).team)

    const after = await runSetup(["apps", "list", "--team", "t2", "--json"], home, env(home), { fetch: console.fetch })
    expect(after.exitCode, after.stderr).toBe(0)
    expect(after.json).toMatchObject({ team: { id: "t2", name: "Beta", role: "member" } })
    expect(console.requests.map(request => [request.path, request.body])).toEqual([["/api/operations/apps.list", { team: "t2" }]])

    const before = console.requests.length
    await runSetup(["--team=beta", "apps", "list"], home, env(home), { fetch: console.fetch })
    expect(teamsOf(before)).toEqual(["beta"])

    const fromEnv = console.requests.length
    await runSetup(["apps", "list"], home, { ...env(home), VITEHUB_CONSOLE_TEAM: "acme" }, { fetch: console.fetch })
    expect(teamsOf(fromEnv)).toEqual(["acme"])
    const flag = console.requests.length
    await runSetup(["apps", "list", "--team", "beta"], home, { ...env(home), VITEHUB_CONSOLE_TEAM: "acme" }, { fetch: console.fetch })
    expect(teamsOf(flag)).toEqual(["beta"])

    const none = console.requests.length
    await runSetup(["apps", "list"], home, env(home), { fetch: console.fetch })
    expect(teamsOf(none)).toEqual([undefined])
  })

  it("asks for a value after --team", async () => {
    const home = await createProject()
    const console = fakeConsole()
    await expect(runSetup(["apps", "list", "--team"], home, env(home), { fetch: console.fetch })).rejects.toThrow("--team needs the id or slug of a team")
    await expect(runSetup(["apps", "list", "--team", "--json"], home, env(home), { fetch: console.fetch })).rejects.toThrow("--team needs the id or slug of a team")
    expect(console.requests).toEqual([])
  })

  it("shows whether the key is account-wide and the team that the call acts on", async () => {
    const home = await createProject()
    const wide = fakeConsole({ accountWide: true })
    const text = await runSetup(["whoami"], home, env(home), { fetch: wide.fetch })
    expect(text.stdout).toContain("Ada in team Acme (owner)")
    expect(text.stdout).toContain("account-wide, for every project of the team")
    expect(text.stdout).toContain("This call acts on team Acme, the default team of the key.")
    const chosen = await runSetup<{ accountWide: boolean, team: { id: string }, teamChosen: boolean }>(["whoami", "--team", "beta", "--json"], home, env(home), { fetch: wide.fetch })
    expect(chosen.json).toMatchObject({ accountWide: true, team: { id: "t2", name: "Beta" }, teamChosen: true })
    const chosenText = await runSetup(["whoami", "--team", "beta"], home, env(home), { fetch: wide.fetch })
    expect(chosenText.stdout).toContain("This call acts on team Beta, the team that you chose.")

    const bound = fakeConsole()
    const plain = await runSetup<{ accountWide: boolean }>(["whoami", "--json"], home, env(home), { fetch: bound.fetch })
    expect(plain.json).toMatchObject({ accountWide: false, teamChosen: false })
    expect((await runSetup(["whoami"], home, env(home), { fetch: bound.fetch })).stdout).not.toContain("account-wide")
  })

  it("explains that a key made in the Console acts on its own team only", async () => {
    const home = await createProject()
    const console = fakeConsole()
    const whoami = await runSetup(["whoami", "--team", "beta"], home, env(home), { fetch: console.fetch })
    expect(whoami.exitCode).toBe(1)
    expect(whoami.stderr).toContain("CONSOLE_TEAM_REQUIRED")
    expect(whoami.stderr).toContain("acts only on its own team")
    const apps = await runSetup(["apps", "list", "--team", "beta"], home, env(home), { fetch: console.fetch })
    expect(apps.exitCode).toBe(1)
    expect(apps.stderr).toContain("acts only on its own team")
    const unknown = await runSetup(["apps", "list", "--team", "nowhere"], home, env(home), { fetch: console.fetch })
    expect(unknown.stderr).toContain("acts only on its own team")
    const wide = await runSetup(["apps", "list", "--team", "nowhere"], home, env(home), { fetch: fakeConsole({ accountWide: true }).fetch })
    expect(wide.exitCode).toBe(1)
    expect(wide.stderr).toContain("Choose a team that you are a member of.")
    expect((await runSetup(["apps", "list", "--team", "acme"], home, env(home), { fetch: console.fetch })).exitCode).toBe(0)
  })
})
