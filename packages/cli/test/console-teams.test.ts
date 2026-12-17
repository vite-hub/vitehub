import { describe, expect, it } from "vitest"

import { consoleEnv as env, fakeConsole } from "./fake-console.ts"
import { createProject, runOperationCommand } from "./setup-helpers.ts"

describe("vitehub teams", () => {
  it("lists the teams and marks the default team of the key", async () => {
    const home = await createProject()
    const console = fakeConsole({ accountWide: true })

    const list = await runOperationCommand<{ teams: Array<{ default: boolean, id: string }> }>(["teams", "list", "--json"], home, env(home), { fetch: console.fetch })
    expect(list.exitCode).toBe(0)
    expect(list.json).toMatchObject({ teams: [{ default: true, id: "t1", roles: ["owner"], slug: "acme" }, { default: false, id: "t2", roles: ["member"], slug: "beta" }] })
    expect(console.requests.at(-1)).toMatchObject({ method: "POST", path: "/api/operations/teams.list" })

    const text = await runOperationCommand(["teams", "list"], home, env(home), { fetch: console.fetch })
    expect(text.text).toMatch(/^id\s+name\s+slug\s+roles\s+default\nt1\s+Acme\s+acme\s+owner\s+yes\nt2\s+Beta\s+beta\s+member\n$/)
  })

  it("lists only the team of a key made in the Console", async () => {
    const home = await createProject()
    const bound = await runOperationCommand<{ teams: Array<{ id: string }> }>(["teams", "list", "--json"], home, env(home), { fetch: fakeConsole().fetch })
    expect(bound.json?.teams.map(team => team.id)).toEqual(["t1"])
  })

  it("refuses an unknown command and extra arguments", async () => {
    const home = await createProject()
    const console = fakeConsole()
    const unknown = await runOperationCommand(["teams", "switch"], home, env(home), { fetch: console.fetch })
    expect(unknown.exitCode).toBe(2)
    expect(unknown.stderr).toContain("switch")
    const extra = await runOperationCommand(["teams", "list", "acme"], home, env(home), { fetch: console.fetch })
    expect(extra.exitCode).toBe(2)
    expect(extra.stderr).toContain("WHOCALLS_USAGE")
    expect(console.requests).toEqual([])
  })

  it("fills the team input from --team or VITEHUB_CONSOLE_TEAM, and --team wins", async () => {
    const home = await createProject()
    const console = fakeConsole({ accountWide: true })
    const teamsOf = (from: number) => console.requests.slice(from).map(request => (request.body as { team?: string }).team)

    const selected = await runOperationCommand(["--team", "t2", "apps", "list", "--json"], home, env(home), { fetch: console.fetch })
    expect(selected.exitCode, selected.stderr).toBe(0)
    expect(selected.json).toMatchObject({ team: { id: "t2", name: "Beta", role: "member" } })
    expect(console.requests.map(request => [request.path, request.body])).toEqual([["/api/operations/apps.list", { team: "t2" }]])

    const before = console.requests.length
    await runOperationCommand(["--team=beta", "apps", "list"], home, env(home), { fetch: console.fetch })
    expect(teamsOf(before)).toEqual(["beta"])

    const fromEnv = console.requests.length
    await runOperationCommand(["apps", "list"], home, { ...env(home), VITEHUB_CONSOLE_TEAM: "acme" }, { fetch: console.fetch })
    expect(teamsOf(fromEnv)).toEqual(["acme"])
    const flag = console.requests.length
    await runOperationCommand(["--team", "beta", "apps", "list"], home, { ...env(home), VITEHUB_CONSOLE_TEAM: "acme" }, { fetch: console.fetch })
    expect(teamsOf(flag)).toEqual(["beta"])

    const none = console.requests.length
    await runOperationCommand(["apps", "list"], home, env(home), { fetch: console.fetch })
    expect(teamsOf(none)).toEqual([undefined])
  })

  it("asks for a value after --team", async () => {
    const home = await createProject()
    const console = fakeConsole()
    await expect(runOperationCommand(["--team"], home, env(home), { fetch: console.fetch })).rejects.toThrow("--team needs the id or slug of a team")
    await expect(runOperationCommand(["--team", "--json", "apps", "list"], home, env(home), { fetch: console.fetch })).rejects.toThrow("--team needs the id or slug of a team")
    expect(console.requests).toEqual([])
  })

  it("shows whether the key is account-wide and the team that the call acts on", async () => {
    const home = await createProject()
    const wide = fakeConsole({ accountWide: true })
    const text = await runOperationCommand(["whoami"], home, env(home), { fetch: wide.fetch })
    expect(text.text).toContain("Ada in team Acme (owner)")
    expect(text.text).toContain("account-wide, for every project of the team")
    expect(text.text).toContain("This call acts on team Acme, the default team of the key.")
    const chosen = await runOperationCommand<{ team: { id: string } }>(["--team", "beta", "whoami", "--json"], home, env(home), { fetch: wide.fetch })
    expect(chosen.json).toMatchObject({ team: { id: "t2", name: "Beta" } })
    const chosenText = await runOperationCommand(["--team", "beta", "whoami"], home, env(home), { fetch: wide.fetch })
    expect(chosenText.text).toContain("This call acts on team Beta, the team that you chose.")

    const bound = fakeConsole()
    expect((await runOperationCommand(["whoami"], home, env(home), { fetch: bound.fetch })).text).not.toContain("account-wide")
  })

  it("explains that a key made in the Console acts on its own team only", async () => {
    const home = await createProject()
    const console = fakeConsole()
    const whoami = await runOperationCommand(["--team", "beta", "whoami"], home, env(home), { fetch: console.fetch })
    expect(whoami.exitCode).toBe(1)
    expect(whoami.stderr).toContain("CONSOLE_TEAM_REQUIRED")
    expect(whoami.stderr).toContain("acts only on its own team")
    const apps = await runOperationCommand(["--team", "beta", "apps", "list"], home, env(home), { fetch: console.fetch })
    expect(apps.exitCode).toBe(1)
    expect(apps.stderr).toContain("acts only on its own team")
    const unknown = await runOperationCommand(["--team", "nowhere", "apps", "list"], home, env(home), { fetch: console.fetch })
    expect(unknown.stderr).toContain("acts only on its own team")
    const wide = await runOperationCommand(["--team", "nowhere", "apps", "list"], home, env(home), { fetch: fakeConsole({ accountWide: true }).fetch })
    expect(wide.exitCode).toBe(1)
    expect(wide.stderr).toContain("Choose a team that you are a member of.")
    expect((await runOperationCommand(["--team", "acme", "apps", "list"], home, env(home), { fetch: console.fetch })).exitCode).toBe(0)
  })
})
