import { describe, expect, it } from "vitest"

import { consoleEnv as env, fakeConsole } from "./fake-console.ts"
import { createProject, runOperationCommand } from "./setup-helpers.ts"

const placeholder = "placeholder-value"

describe("vitehub app-env", () => {
  it("sets, lists without values, reveals, and deletes an env value", async () => {
    const home = await createProject()
    const console = fakeConsole()
    const run = (args: string[]) => runOperationCommand<Record<string, unknown>>([...args, "--json"], home, env(home), { fetch: console.fetch })

    const set = await run(["app-env", "set", "app1", "API_TOKEN", placeholder])
    expect(set.exitCode, set.stderr).toBe(0)
    expect(console.requests.at(-1)).toMatchObject({ body: { id: "app1", name: "API_TOKEN", value: placeholder }, path: "/api/operations/app-env.set" })

    const list = await run(["app-env", "list", "app1"])
    expect(list.json).toMatchObject({ canReveal: true, stage: "production", variables: [{ name: "API_TOKEN" }] })
    expect(JSON.stringify(list.json)).not.toContain(placeholder)
    const text = await runOperationCommand(["app-env", "list", "app1"], home, env(home), { fetch: console.fetch })
    expect(text.text).toMatch(/^name\s+updated\nAPI_TOKEN\s+/)

    const reveal = await run(["app-env", "reveal", "app1", "--names", "API_TOKEN"])
    expect(reveal.json).toMatchObject({ stage: "production", values: { API_TOKEN: placeholder } })
    const revealText = await runOperationCommand(["app-env", "reveal", "app1"], home, env(home), { fetch: console.fetch })
    expect(revealText.text).toBe(`API_TOKEN="${placeholder}"\n`)

    const refused = await runOperationCommand(["app-env", "delete", "app1", "API_TOKEN"], home, env(home), { fetch: console.fetch })
    expect(refused.exitCode).not.toBe(0)
    expect(console.state.appEnv.values.size).toBe(1)

    const deleted = await run(["app-env", "delete", "app1", "API_TOKEN", "--yes"])
    expect(deleted.exitCode, JSON.stringify([deleted.stdout, deleted.stderr])).toBe(0)
    expect(deleted.json).toMatchObject({ deleted: "API_TOKEN", stage: "production" })
    expect(console.state.appEnv.values.size).toBe(0)
  })

  it("lets a member list the names and refuses the values", async () => {
    const home = await createProject()
    const console = fakeConsole({ role: "member" })
    const list = await runOperationCommand(["app-env", "list", "app1", "--json"], home, env(home), { fetch: console.fetch })
    expect(list.json).toMatchObject({ canReveal: false })
    const set = await runOperationCommand(["app-env", "set", "app1", "API_TOKEN", placeholder], home, env(home), { fetch: console.fetch })
    expect(set.exitCode).toBe(1)
    expect(set.stderr).toContain("Only owners and admins")
    const reveal = await runOperationCommand(["app-env", "reveal", "app1"], home, env(home), { fetch: console.fetch })
    expect(reveal.exitCode).toBe(1)
  })
})
