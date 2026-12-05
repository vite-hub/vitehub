import { describe, expect, it } from "vitest"

import { consoleEnv as env, consoleUrl, fakeConsole } from "./fake-console.ts"
import { createProject, runSetup } from "./setup-helpers.ts"

describe("vitehub teams", () => {
  it("lists the teams and marks the team of the key", async () => {
    const home = await createProject()
    const console = fakeConsole()

    const list = await runSetup<{ teams: Array<{ default: boolean, id: string }> }>(["teams", "list", "--json"], home, env(home), { fetch: console.fetch })
    expect(list.exitCode).toBe(0)
    expect(list.json).toMatchObject({ console: consoleUrl, schemaVersion: 1, teams: [{ default: true, id: "t1", roles: ["owner"], slug: "acme" }, { default: false, id: "t2", roles: ["member"], slug: "beta" }] })
    expect(console.requests.at(-1)).toMatchObject({ method: "POST", path: "/api/operations/teams.list" })

    const text = await runSetup(["teams", "list"], home, env(home), { fetch: console.fetch })
    expect(text.stdout).toMatch(/^id\s+name\s+slug\s+roles\s+key\nt1\s+Acme\s+acme\s+owner\s+yes\nt2\s+Beta\s+beta\s+member\n$/)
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
})
