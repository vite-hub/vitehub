import { describe, expect, it } from "vitest"

import { consoleEnv as env, consoleToken as token, consoleUrl, fakeConsole } from "./fake-console.ts"
import { createProject, runOperationCommand } from "./setup-helpers.ts"

import type { FakeApp } from "./fake-console.ts"

describe("vitehub apps", () => {
  it("links an app, links it again with the same key, lists, and checks it", async () => {
    const home = await createProject()
    const console = fakeConsole()

    const empty = await runOperationCommand(["apps", "list"], home, env(home), { fetch: console.fetch })
    expect(empty.exitCode).toBe(0)
    expect(empty.text).toContain("Team Acme has no apps.")

    const linked = await runOperationCommand<{ app: FakeApp, variable: string, next: string }>(["apps", "link", "https://app.example.com", "--label", "Docs", "--json"], home, env(home), { fetch: console.fetch })
    expect(linked.exitCode).toBe(0)
    expect(linked.json).toMatchObject({ app: { id: "a1b2c3d4-0", label: "Docs" }, variable: "VITEHUB_CONSOLE_KEY_CONSOLE_A1B2C3D4=pk" })
    expect(linked.json.next).toContain("vitehub apps check a1b2c3d4-0")
    expect(console.requests.at(-1)).toMatchObject({ body: { label: "Docs", url: "https://app.example.com" }, method: "POST", path: "/api/operations/apps.link" })
    expect(linked.stdout).not.toContain(token)

    const again = await runOperationCommand(["apps", "link", "https://app.example.com/"], home, env(home), { fetch: console.fetch })
    expect(again.exitCode).toBe(0)
    expect(again.text).toContain("Already linked Docs (https://app.example.com) as a1b2c3d4-0.\nVITEHUB_CONSOLE_KEY_CONSOLE_A1B2C3D4=pk\n")
    expect(console.apps).toHaveLength(1)

    const list = await runOperationCommand<{ apps: FakeApp[], team: object }>(["apps", "list", "--json"], home, env(home), { fetch: console.fetch })
    expect(list.json).toMatchObject({ apps: [{ id: "a1b2c3d4-0" }], team: { id: "t1", name: "Acme", role: "owner" } })
    expect((await runOperationCommand(["apps", "list"], home, env(home), { fetch: console.fetch })).text).toMatch(/^id\s+label\s+url\s+kind\na1b2c3d4-0\s+Docs\s+https:\/\/app\.example\.com\s+app\n$/)

    const unlinkedApp = await runOperationCommand<{ linked: boolean, status: number }>(["apps", "check", "a1b2c3d4-0", "--json"], home, env(home), { fetch: console.fetch })
    expect(unlinkedApp.exitCode).toBe(1)
    expect(unlinkedApp.json).toMatchObject({ linked: false, status: 401 })
    const text = await runOperationCommand(["apps", "check", "a1b2c3d4-0"], home, env(home), { fetch: console.fetch })
    expect(text.text).toBe("The app does not accept the Console yet: 401 CONSOLE_KEY_UNKNOWN: The app has no key for this Console.\n")

    const ok = await runOperationCommand(["apps", "check", "a1b2c3d4-0"], home, env(home), { fetch: fakeConsole({ appKnowsKey: true }).fetch })
    expect(ok.exitCode).toBe(0)
    expect(ok.text).toBe(`The app answers signed requests of ${consoleUrl}.\n`)
  })

  it("prints a check command for the selected Console and includes the Node prerequisite", async () => {
    const home = await createProject()
    const console = fakeConsole({ appKnowsKey: true })
    const origin = "https://other-console.example.com"
    const linked = await runOperationCommand<{ next: string }>(["apps", "link", "https://app.example.com", "--console", `${origin}/`, "--json"], home, env(home), { fetch: console.fetch })
    expect(linked.exitCode).toBe(0)
    expect(linked.json.next).toContain('publicUrl: "https://app.example.com"')
    const command = linked.json.next.match(/`(vitehub apps check [^`]+)`/)?.[1]
    expect(command).toBe(`vitehub apps check a1b2c3d4-0 --console ${origin}`)
    const checked = await runOperationCommand(command!.split(" ").slice(1), home, env(home), { fetch: console.fetch })
    expect(checked.exitCode).toBe(0)
    expect(console.requests.map(request => request.origin)).toEqual([origin, origin])
  })

  it("registers a site with --kind site and prints its script tag", async () => {
    const home = await createProject()
    const console = fakeConsole()
    const site = await runOperationCommand<{ script: string }>(["apps", "link", "https://site.example.com", "--kind", "site", "--json"], home, env(home), { fetch: console.fetch })
    expect(site.exitCode).toBe(0)
    expect(site.json.script).toBe(`<script type="module" src="${consoleUrl}/hosted-comments.js" data-vitehub-comments="a1b2c3d4-0"></script>`)
    expect(console.requests.at(-1)?.body).toEqual({ kind: "site", url: "https://site.example.com" })
    const wrong = await runOperationCommand(["apps", "link", "https://site.example.com", "--kind", "app"], home, env(home), { fetch: console.fetch })
    expect(wrong.exitCode).toBe(2)
    expect(wrong.stderr).toContain("kind")
  })

  it("moves an app to Trash without a confirmation, lists Trash, and restores the app", async () => {
    const home = await createProject()
    const console = fakeConsole()
    await runOperationCommand(["apps", "link", "https://app.example.com"], home, env(home), { fetch: console.fetch })
    const archived = await runOperationCommand<{ archived: string, next: string }>(["apps", "archive", "a1b2c3d4-0", "--json"], home, env(home), { fetch: console.fetch })
    expect(archived.exitCode, archived.stderr).toBe(0)
    expect(archived.json).toMatchObject({ archived: "a1b2c3d4-0", next: "The app is in Trash. An owner or admin of the team can restore it there." })
    expect(console.requests.at(-1)).toMatchObject({ body: { id: "a1b2c3d4-0" }, method: "POST", path: "/api/operations/apps.archive" })
    expect(console.apps).toHaveLength(0)

    const listed = await runOperationCommand(["trash", "list"], home, env(home), { fetch: console.fetch })
    expect(listed.exitCode, listed.stderr).toBe(0)
    expect(listed.text).toMatch(/app\s+a1b2c3d4-0\s+app\.example\.com\s+Acme\s+Ada\s+1970-01-01T00:00:00\.001Z/)
    const restored = await runOperationCommand(["trash", "restore", "app", "a1b2c3d4-0"], home, env(home), { fetch: console.fetch })
    expect(restored.exitCode, restored.stderr).toBe(0)
    expect(restored.text).toBe("Restored the app app.example.com from Trash.\n")
    expect(console.requests.at(-1)).toMatchObject({ body: { id: "a1b2c3d4-0", kind: "app" }, path: "/api/operations/trash.restore" })
    expect(console.apps).toHaveLength(1)
    expect((await runOperationCommand(["trash", "list"], home, env(home), { fetch: console.fetch })).text).toBe("Trash is empty.\n")

    const text = await runOperationCommand(["apps", "archive", "a1b2c3d4-0"], home, env(home), { fetch: console.fetch })
    expect(text.text).toBe("Moved https://app.example.com to Trash. Run `vitehub trash restore app a1b2c3d4-0` to restore it.\n")
    const missing = await runOperationCommand(["trash", "restore", "app", "no-such-app"], home, env(home), { fetch: console.fetch })
    expect(missing.exitCode).toBe(1)
    expect(missing.stderr).toContain("CONSOLE_PROJECT_NOT_FOUND")
  })

  it("has no command that deletes an item in Trash forever", async () => {
    const home = await createProject()
    const console = fakeConsole()
    const purge = await runOperationCommand(["trash", "purge", "app", "a1b2c3d4-0", "--yes"], home, env(home), { fetch: console.fetch })
    expect(purge.exitCode).toBe(2)
    expect(console.requests).toEqual([])
    const help = await runOperationCommand(["trash", "--help"], home, env(home))
    expect(help.stdout).toContain("trash restore")
    expect(help.stdout).not.toContain("purge")
  })

  it("never takes the confirm key of the Console as the approval", async () => {
    const home = await createProject()
    const console = fakeConsole()
    await runOperationCommand(["apps", "link", "https://app.example.com"], home, env(home), { fetch: console.fetch })
    const requests = console.requests.length
    const attempts = [
      ["apps", "move", "--input", JSON.stringify({ confirm: true, id: "a1b2c3d4-0", to: "gamma" })],
      ["apps", "move", "a1b2c3d4-0", "--to", "gamma", "--confirm", "--yes"],
    ]
    for (const args of attempts) {
      const refused = await runOperationCommand([...args, "--json"], home, env(home), { fetch: console.fetch })
      expect(refused.exitCode, args.join(" ")).toBe(2)
      expect(refused.failure).toBeDefined()
    }
    expect(console.requests).toHaveLength(requests)
    expect(console.apps).toHaveLength(1)

    const help = await runOperationCommand(["apps", "move", "--help"], home, env(home))
    expect(help.stdout).toContain("--yes")
    expect(help.stdout).not.toMatch(/--confirm|confirm: true/)
  })

  it("ignores the --yes of an agent", async () => {
    const home = await createProject()
    const console = fakeConsole()
    await runOperationCommand(["apps", "link", "https://app.example.com"], home, env(home), { fetch: console.fetch })
    const requests = console.requests.length
    const refused = await runOperationCommand(["apps", "move", "a1b2c3d4-0", "--to", "gamma", "--yes", "--json"], home, { ...env(home), CLAUDECODE: "1" }, { fetch: console.fetch })
    expect(refused.failure).toMatchObject({ code: "WHOCALLS_APPROVAL_REQUIRED" })
    expect(console.requests).toHaveLength(requests)
  })

  it("requires ok: true in the answer before reporting that an app is in Trash", async () => {
    const home = await createProject()
    const console = fakeConsole({ archiveResponse: new Response("Sign in", { headers: { "content-type": "text/html" } }) })
    await runOperationCommand(["apps", "link", "https://app.example.com"], home, env(home), { fetch: console.fetch })
    const result = await runOperationCommand(["apps", "archive", "a1b2c3d4-0"], home, env(home), { fetch: console.fetch })
    expect(result.exitCode).toBe(1)
    expect(result.text).toBe("")
    expect(result.stderr).toContain("CLI_CONSOLE_REQUEST_FAILED")
    expect(result.stderr).toContain("ok: true")
    expect(console.apps).toHaveLength(1)
  })

  it("names an older Console when it has no operation route", async () => {
    const home = await createProject()
    const old = (async () => Response.json({ statusCode: 404, statusMessage: "Not Found" }, { status: 404 })) as unknown as typeof globalThis.fetch
    const result = await runOperationCommand(["apps", "list", "--json"], home, env(home), { fetch: old })
    expect(result.exitCode).toBe(1)
    expect(result.failure?.code).toBe("CLI_CONSOLE_OUTDATED")
    expect(result.failure?.why).toContain("older than the CLI")
    expect(result.failure?.fix).toContain("pin")
  })

  it("names an older Console when its answer has no output", async () => {
    const home = await createProject()
    const old = (async () => Response.json({ ok: true, value: { apps: [] } })) as unknown as typeof globalThis.fetch
    const result = await runOperationCommand(["apps", "list", "--json"], home, env(home), { fetch: old })
    expect(result.exitCode).toBe(1)
    expect(result.failure?.code).toBe("CLI_CONSOLE_OUTDATED")
  })

  it("passes the Console's refusal on, and asks for a login without a key", async () => {
    const home = await createProject()
    const member = await runOperationCommand(["apps", "link", "https://app.example.com", "--json"], home, env(home), { fetch: fakeConsole({ role: "member" }).fetch })
    expect(member.exitCode).toBe(1)
    expect(member.failure).toMatchObject({ code: "CLI_CONSOLE_REQUEST_FAILED" })
    expect(member.failure?.why).toContain("CONSOLE_PROJECT_FORBIDDEN")

    const signedOut = await runOperationCommand(["apps", "list", "--json"], home, { VITEHUB_CONSOLE_URL: consoleUrl, XDG_CONFIG_HOME: home })
    expect(signedOut.exitCode).toBe(1)
    expect(signedOut.failure?.code).toBe("CLI_CONSOLE_SIGNED_OUT")

    const usage = await runOperationCommand(["apps", "check"], home, env(home))
    expect(usage.exitCode).toBe(2)
    expect(usage.stderr).toContain("id")
    const unknown = await runOperationCommand(["apps", "teleport"], home, env(home))
    expect(unknown.exitCode).toBe(2)
    expect(unknown.stderr).toContain("teleport")
  })

  it("renames an app and removes its label with an empty one", async () => {
    const home = await createProject()
    const console = fakeConsole()
    await runOperationCommand(["apps", "link", "https://app.example.com", "--label", "Docs"], home, env(home), { fetch: console.fetch })
    const renamed = await runOperationCommand<{ app: FakeApp }>(["apps", "rename", "a1b2c3d4-0", "Handbook", "--json"], home, env(home), { fetch: console.fetch })
    expect(renamed.exitCode).toBe(0)
    expect(renamed.json.app.label).toBe("Handbook")
    expect(console.requests.at(-1)).toMatchObject({ body: { id: "a1b2c3d4-0", label: "Handbook" }, path: "/api/operations/apps.rename" })
    const cleared = await runOperationCommand(["apps", "rename", "a1b2c3d4-0", ""], home, env(home), { fetch: console.fetch })
    expect(cleared.text).toBe("Renamed a1b2c3d4-0 to https://app.example.com.\n")
    const missing = await runOperationCommand(["apps", "rename", "nope", "X"], home, env(home), { fetch: console.fetch })
    expect(missing.exitCode).toBe(1)
    expect(missing.stderr).toContain("CONSOLE_PROJECT_NOT_FOUND")
  })

  it("moves an app only after a confirmation, and shows the refusals of the Console", async () => {
    const home = await createProject()
    const console = fakeConsole({ accountWide: true })
    await runOperationCommand(["apps", "link", "https://app.example.com"], home, env(home), { fetch: console.fetch })
    const requests = console.requests.length
    const refused = await runOperationCommand(["apps", "move", "a1b2c3d4-0", "--to", "gamma", "--json"], home, env(home), { fetch: console.fetch })
    expect(refused.exitCode).toBe(1)
    expect(refused.failure?.code).toBe("WHOCALLS_APPROVAL_REQUIRED")
    expect(console.requests).toHaveLength(requests)

    const member = await runOperationCommand(["apps", "move", "a1b2c3d4-0", "--to", "beta", "--yes"], home, env(home), { fetch: console.fetch })
    expect(member.exitCode).toBe(1)
    expect(member.stderr).toContain("CONSOLE_PROJECT_FORBIDDEN")
    expect(console.apps).toHaveLength(1)

    const moved = await runOperationCommand<{ revokedKeys: number, to: { id: string } }>(["apps", "move", "a1b2c3d4-0", "--to", "gamma", "--yes", "--json"], home, env(home), { fetch: console.fetch })
    expect(moved.exitCode).toBe(0)
    expect(moved.json).toMatchObject({ revokedKeys: 1, to: { id: "t3" } })
    expect(console.requests.at(-1)).toMatchObject({ body: { confirm: true, id: "a1b2c3d4-0", to: "gamma" }, path: "/api/operations/apps.move" })
    expect(console.apps).toHaveLength(0)
  })

})
