import { describe, expect, it } from "vitest"

import { consoleEnv as env, consoleToken as token, consoleUrl, fakeConsole } from "./fake-console.ts"
import { createProject, runSetup } from "./setup-helpers.ts"

import type { FakeApp } from "./fake-console.ts"

describe("vitehub apps", () => {
  it("links an app, links it again with the same key, lists, and checks it", async () => {
    const home = await createProject()
    const console = fakeConsole()

    const empty = await runSetup(["apps", "list"], home, env(home), { fetch: console.fetch })
    expect(empty.exitCode).toBe(0)
    expect(empty.stdout).toContain("Team Acme has no apps.")

    const linked = await runSetup<{ app: FakeApp, variable: string, next: string }>(["apps", "link", "https://app.example.com", "--label", "Docs", "--json"], home, env(home), { fetch: console.fetch })
    expect(linked.exitCode).toBe(0)
    expect(linked.json).toMatchObject({ app: { id: "a1b2c3d4-0", label: "Docs" }, console: consoleUrl, schemaVersion: 1, variable: "VITEHUB_CONSOLE_KEY_CONSOLE_A1B2C3D4=pk" })
    expect(linked.json.next).toContain("vitehub apps check a1b2c3d4-0")
    expect(console.requests.at(-1)).toMatchObject({ body: { label: "Docs", url: "https://app.example.com" }, method: "POST", path: "/api/operations/apps.link" })
    expect(linked.stdout).not.toContain(token)

    const again = await runSetup(["apps", "link", "https://app.example.com/"], home, env(home), { fetch: console.fetch })
    expect(again.exitCode).toBe(0)
    expect(again.stdout).toContain("Already linked Docs (https://app.example.com) as a1b2c3d4-0.\nVITEHUB_CONSOLE_KEY_CONSOLE_A1B2C3D4=pk\n")
    expect(console.apps).toHaveLength(1)

    const list = await runSetup<{ apps: FakeApp[], team: object }>(["apps", "list", "--json"], home, env(home), { fetch: console.fetch })
    expect(list.json).toMatchObject({ apps: [{ id: "a1b2c3d4-0" }], team: { id: "t1", name: "Acme", role: "owner" } })
    expect((await runSetup(["apps", "list"], home, env(home), { fetch: console.fetch })).stdout).toMatch(/^id\s+label\s+url\s+kind\na1b2c3d4-0\s+Docs\s+https:\/\/app\.example\.com\s+app\n$/)

    const unlinkedApp = await runSetup<{ linked: boolean, status: number }>(["apps", "check", "a1b2c3d4-0", "--json"], home, env(home), { fetch: console.fetch })
    expect(unlinkedApp.exitCode).toBe(1)
    expect(unlinkedApp.json).toMatchObject({ linked: false, status: 401 })
    const text = await runSetup(["apps", "check", "a1b2c3d4-0"], home, env(home), { fetch: console.fetch })
    expect(text.stdout).toBe("The app does not accept the Console yet: 401 CONSOLE_KEY_UNKNOWN: The app has no key for this Console.\n")

    const ok = await runSetup(["apps", "check", "a1b2c3d4-0"], home, env(home), { fetch: fakeConsole({ appKnowsKey: true }).fetch })
    expect(ok.exitCode).toBe(0)
    expect(ok.stdout).toBe(`The app answers signed requests of ${consoleUrl}.\n`)
  })

  it("prints a check command for the selected Console and includes the Node prerequisite", async () => {
    const home = await createProject()
    const console = fakeConsole({ appKnowsKey: true })
    const origin = "https://other-console.example.com"
    const linked = await runSetup<{ next: string }>(["apps", "link", "https://app.example.com", "--console", `${origin}/`, "--json"], home, env(home), { fetch: console.fetch })
    expect(linked.exitCode).toBe(0)
    expect(linked.json.next).toContain('publicUrl: "https://app.example.com"')
    const command = linked.json.next.match(/`(vitehub apps check [^`]+)`/)?.[1]
    expect(command).toBe(`vitehub apps check a1b2c3d4-0 --console ${origin}`)
    const checked = await runSetup(command!.split(" ").slice(1), home, env(home), { fetch: console.fetch })
    expect(checked.exitCode).toBe(0)
    expect(console.requests.map(request => request.origin)).toEqual([origin, origin])
  })

  it("registers a site with --kind site and prints its script tag", async () => {
    const home = await createProject()
    const console = fakeConsole()
    const site = await runSetup<{ script: string }>(["apps", "link", "https://site.example.com", "--kind", "site", "--json"], home, env(home), { fetch: console.fetch })
    expect(site.exitCode).toBe(0)
    expect(site.json.script).toBe(`<script type="module" src="${consoleUrl}/hosted-comments.js" data-vitehub-comments="a1b2c3d4-0"></script>`)
    expect(console.requests.at(-1)?.body).toEqual({ kind: "site", url: "https://site.example.com" })
    const wrong = await runSetup(["apps", "link", "https://site.example.com", "--kind", "app"], home, env(home), { fetch: console.fetch })
    expect(wrong.exitCode).toBe(1)
    expect(wrong.stderr).toContain("apps.link rejected its input: kind: ")
  })

  it("unlinks only after a confirmation, and sends the confirm key", async () => {
    const home = await createProject()
    const console = fakeConsole()
    await runSetup(["apps", "link", "https://app.example.com"], home, env(home), { fetch: console.fetch })
    const requests = console.requests.length
    const refused = await runSetup<{ error: { code: string } }>(["apps", "unlink", "a1b2c3d4-0", "--json"], home, env(home), { fetch: console.fetch })
    expect(refused.exitCode).toBe(1)
    expect(refused.json.error.code).toBe("CLI_R0004")
    expect(console.requests).toHaveLength(requests)
    expect(console.apps).toHaveLength(1)

    const confirmed = await runSetup<{ unlinked: string, next: string }>(["apps", "unlink", "a1b2c3d4-0", "--yes", "--json"], home, env(home), { fetch: console.fetch })
    expect(confirmed.exitCode).toBe(0)
    expect(confirmed.json).toMatchObject({ next: "Remove VITEHUB_CONSOLE_KEY_CONSOLE_A1B2C3D4 from the environment of https://app.example.com.", unlinked: "a1b2c3d4-0" })
    expect(console.requests.at(-1)).toMatchObject({ body: { deleteHostedComments: true, id: "a1b2c3d4-0" }, method: "POST", path: "/api/operations/apps.unlink" })
    expect(console.apps).toHaveLength(0)
  })

  it("takes --delete-hosted-comments as the confirmation", async () => {
    const home = await createProject()
    const console = fakeConsole()
    await runSetup(["apps", "link", "https://app.example.com"], home, env(home), { fetch: console.fetch })
    const unlinked = await runSetup(["apps", "unlink", "a1b2c3d4-0", "--delete-hosted-comments"], home, env(home), { fetch: console.fetch })
    expect(unlinked.exitCode).toBe(0)
    expect(unlinked.stdout).toBe("Unlinked https://app.example.com. Remove VITEHUB_CONSOLE_KEY_CONSOLE_A1B2C3D4 from the environment of https://app.example.com.\n")
    expect(console.requests.at(-1)?.body).toMatchObject({ deleteHostedComments: true })
    expect(console.apps).toHaveLength(0)
  })

  it("requires ok: true in the answer before reporting an unlink", async () => {
    const home = await createProject()
    const console = fakeConsole({ unlinkResponse: new Response("Sign in", { headers: { "content-type": "text/html" } }) })
    await runSetup(["apps", "link", "https://app.example.com"], home, env(home), { fetch: console.fetch })
    const result = await runSetup(["apps", "unlink", "a1b2c3d4-0", "--yes"], home, env(home), { fetch: console.fetch })
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe("")
    expect(result.stderr).toContain("CLI_CONSOLE_REQUEST_FAILED")
    expect(result.stderr).toContain("ok: true")
    expect(console.apps).toHaveLength(1)
  })

  it("names an older Console when it has no operation route", async () => {
    const home = await createProject()
    const old = (async () => Response.json({ statusCode: 404, statusMessage: "Not Found" }, { status: 404 })) as unknown as typeof globalThis.fetch
    const result = await runSetup<{ error: { code: string, why: string, fix: string } }>(["apps", "list", "--json"], home, env(home), { fetch: old })
    expect(result.exitCode).toBe(1)
    expect(result.json.error.code).toBe("CLI_CONSOLE_OUTDATED")
    expect(result.json.error.why).toContain("older than the CLI")
    expect(result.json.error.fix).toContain("pin")
  })

  it("passes the Console's refusal on, and asks for a login without a key", async () => {
    const home = await createProject()
    const member = await runSetup<{ error: { code: string, why: string } }>(["apps", "link", "https://app.example.com", "--json"], home, env(home), { fetch: fakeConsole({ role: "member" }).fetch })
    expect(member.exitCode).toBe(1)
    expect(member.json.error).toMatchObject({ code: "CLI_CONSOLE_REQUEST_FAILED" })
    expect(member.json.error.why).toContain("CONSOLE_PROJECT_FORBIDDEN")

    const signedOut = await runSetup<{ error: { code: string } }>(["apps", "list", "--json"], home, { VITEHUB_CONSOLE_URL: consoleUrl, XDG_CONFIG_HOME: home })
    expect(signedOut.exitCode).toBe(1)
    expect(signedOut.json.error.code).toBe("CLI_CONSOLE_SIGNED_OUT")

    const usage = await runSetup(["apps", "check"], home, env(home))
    expect(usage.exitCode).toBe(1)
    expect(usage.stderr).toContain("apps.check rejected its input: id: ")
    const unknown = await runSetup(["apps", "teleport"], home, env(home))
    expect(unknown.exitCode).toBe(1)
    expect(unknown.stderr).toContain("Unknown command `vitehub apps teleport`")
  })

  it("renames an app and removes its label with an empty one", async () => {
    const home = await createProject()
    const console = fakeConsole()
    await runSetup(["apps", "link", "https://app.example.com", "--label", "Docs"], home, env(home), { fetch: console.fetch })
    const renamed = await runSetup<{ app: FakeApp }>(["apps", "rename", "a1b2c3d4-0", "Handbook", "--json"], home, env(home), { fetch: console.fetch })
    expect(renamed.exitCode).toBe(0)
    expect(renamed.json.app.label).toBe("Handbook")
    expect(console.requests.at(-1)).toMatchObject({ body: { id: "a1b2c3d4-0", label: "Handbook" }, path: "/api/operations/apps.rename" })
    const cleared = await runSetup(["apps", "rename", "a1b2c3d4-0", ""], home, env(home), { fetch: console.fetch })
    expect(cleared.stdout).toBe("Renamed a1b2c3d4-0 to https://app.example.com.\n")
    const missing = await runSetup(["apps", "rename", "nope", "X"], home, env(home), { fetch: console.fetch })
    expect(missing.exitCode).toBe(1)
    expect(missing.stderr).toContain("CONSOLE_PROJECT_NOT_FOUND")
  })

  it("moves an app only after a confirmation, and shows the refusals of the Console", async () => {
    const home = await createProject()
    const console = fakeConsole({ accountWide: true })
    await runSetup(["apps", "link", "https://app.example.com"], home, env(home), { fetch: console.fetch })
    const requests = console.requests.length
    const refused = await runSetup<{ error: { code: string } }>(["apps", "move", "a1b2c3d4-0", "--to", "gamma", "--json"], home, env(home), { fetch: console.fetch })
    expect(refused.exitCode).toBe(1)
    expect(refused.json.error.code).toBe("CLI_R0004")
    expect(console.requests).toHaveLength(requests)

    const member = await runSetup(["apps", "move", "a1b2c3d4-0", "--to", "beta", "--yes"], home, env(home), { fetch: console.fetch })
    expect(member.exitCode).toBe(1)
    expect(member.stderr).toContain("CONSOLE_PROJECT_FORBIDDEN")
    expect(console.apps).toHaveLength(1)

    const moved = await runSetup<{ revokedKeys: number, to: { id: string } }>(["apps", "move", "a1b2c3d4-0", "--to", "gamma", "--yes", "--json"], home, env(home), { fetch: console.fetch })
    expect(moved.exitCode).toBe(0)
    expect(moved.json).toMatchObject({ revokedKeys: 1, to: { id: "t3" } })
    expect(console.requests.at(-1)).toMatchObject({ body: { confirm: true, id: "a1b2c3d4-0", to: "gamma" }, path: "/api/operations/apps.move" })
    expect(console.apps).toHaveLength(0)
  })

})
