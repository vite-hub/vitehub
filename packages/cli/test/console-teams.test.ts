import { describe, expect, it } from "vitest"

import { consoleEnv as env, consoleSession, fakeConsole } from "./fake-console.ts"

describe("vitehub teams", () => {
  it("lists the teams and marks the default team of the key", async () => {
    const { console, run } = await consoleSession({ accountWide: true })

    const list = await run<{ teams: Array<{ default: boolean, id: string }> }>(["teams", "list", "--json"])
    expect(list.exitCode).toBe(0)
    expect(list.json).toMatchObject({ teams: [{ default: true, id: "t1", roles: ["owner"], slug: "acme" }, { default: false, id: "t2", roles: ["member"], slug: "beta" }] })
    expect(console.requests.at(-1)).toMatchObject({ method: "POST", path: "/api/operations/teams.list" })

    const text = await run(["teams", "list"])
    expect(text.text).toMatch(/^id\s+name\s+slug\s+roles\s+default\nt1\s+Acme\s+acme\s+owner\s+yes\nt2\s+Beta\s+beta\s+member\n$/)
  })

  it("lists only the team of a key made in the Console", async () => {
    const { run } = await consoleSession()
    const bound = await run<{ teams: Array<{ id: string }> }>(["teams", "list", "--json"])
    expect(bound.json?.teams.map(team => team.id)).toEqual(["t1"])
  })

  it("refuses an unknown command and extra arguments", async () => {
    const { console, run } = await consoleSession()
    const unknown = await run(["teams", "switch"])
    expect(unknown.exitCode).toBe(2)
    expect(unknown.stderr).toContain("switch")
    const extra = await run(["teams", "list", "acme"])
    expect(extra.exitCode).toBe(2)
    expect(extra.stderr).toContain("WHOCALLS_USAGE")
    expect(console.requests).toEqual([])
  })

  it("fills the team input from --team or VITEHUB_CONSOLE_TEAM, and --team wins", async () => {
    const { console, home, run } = await consoleSession({ accountWide: true })
    const teamsOf = (from: number) => console.requests.slice(from).map(request => (request.body as { team?: string }).team)

    const selected = await run(["--team", "t2", "apps", "list", "--json"])
    expect(selected.exitCode, selected.stderr).toBe(0)
    expect(selected.json).toMatchObject({ team: { id: "t2", name: "Beta", role: "member" } })
    expect(console.requests.map(request => [request.path, request.body])).toEqual([["/api/operations/apps.list", { team: "t2" }]])

    const before = console.requests.length
    await run(["--team=beta", "apps", "list"])
    expect(teamsOf(before)).toEqual(["beta"])

    const fromEnv = console.requests.length
    await run(["apps", "list"], { ...env(home), VITEHUB_CONSOLE_TEAM: "acme" })
    expect(teamsOf(fromEnv)).toEqual(["acme"])
    const flag = console.requests.length
    await run(["--team", "beta", "apps", "list"], { ...env(home), VITEHUB_CONSOLE_TEAM: "acme" })
    expect(teamsOf(flag)).toEqual(["beta"])

    const none = console.requests.length
    await run(["apps", "list"])
    expect(teamsOf(none)).toEqual([undefined])
  })

  it("asks for a value after --team", async () => {
    const { console, run } = await consoleSession()
    await expect(run(["--team"])).rejects.toThrow("--team needs the id or slug of a team")
    await expect(run(["--team", "--json", "apps", "list"])).rejects.toThrow("--team needs the id or slug of a team")
    expect(console.requests).toEqual([])
  })

  it("shows whether the key is account-wide and the team that the call acts on", async () => {
    const wide = await consoleSession({ accountWide: true })
    const text = await wide.run(["whoami"])
    expect(text.text).toContain("Ada in team Acme (owner)")
    expect(text.text).toContain("account-wide, for every project of the team")
    expect(text.text).toContain("This call acts on team Acme, the default team of the key.")
    const chosen = await wide.run<{ team: { id: string } }>(["--team", "beta", "whoami", "--json"])
    expect(chosen.json).toMatchObject({ team: { id: "t2", name: "Beta" } })
    const chosenText = await wide.run(["--team", "beta", "whoami"])
    expect(chosenText.text).toContain("This call acts on team Beta, the team that you chose.")

    const bound = await consoleSession()
    expect((await bound.run(["whoami"])).text).not.toContain("account-wide")
  })

  it("explains that a key made in the Console acts on its own team only", async () => {
    const { run } = await consoleSession()
    const whoami = await run(["--team", "beta", "whoami"])
    expect(whoami.exitCode).toBe(1)
    expect(whoami.stderr).toContain("CONSOLE_TEAM_REQUIRED")
    expect(whoami.stderr).toContain("acts only on its own team")
    const apps = await run(["--team", "beta", "apps", "list"])
    expect(apps.exitCode).toBe(1)
    expect(apps.stderr).toContain("acts only on its own team")
    const unknown = await run(["--team", "nowhere", "apps", "list"])
    expect(unknown.stderr).toContain("acts only on its own team")
    const wide = await run(["--team", "nowhere", "apps", "list"], undefined, { fetch: fakeConsole({ accountWide: true }).fetch })
    expect(wide.exitCode).toBe(1)
    expect(wide.stderr).toContain("Choose a team that you are a member of.")
    expect((await run(["--team", "acme", "apps", "list"])).exitCode).toBe(0)
  })
})
