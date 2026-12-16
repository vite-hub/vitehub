import childProcess from "node:child_process"
import { mkdir, readFile, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { describe, expect, it, vi } from "vitest"

import { createProject, pnpmManifest, runSetup, viteConfig } from "./setup-helpers.ts"

import type { ConsoleCredential } from "../src/setup/console-auth.ts"

const consoleUrl = "https://console.example.com"
const token = `vhk_${"S".repeat(43)}`

const ada: ConsoleCredential["user"] = { email: "ada@example.com", id: "u1", name: "Ada" }

function fakeConsole(options: { accountWide?: boolean, deny?: boolean, pending?: number, user?: ConsoleCredential["user"], approvalUrl?: string, completeUrl?: string } = {}) {
  const user = options.user ?? ada
  const requests: { method: string, path: string, authorization: string | null, body: unknown }[] = []
  let pending = options.pending ?? 1
  let revoked = false
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const headers = new Headers(init?.headers)
    const body: unknown = init?.body ? JSON.parse(String(init.body)) : undefined
    requests.push({ authorization: headers.get("authorization"), body, method: init?.method ?? "GET", path: url.pathname })
    if (url.origin !== consoleUrl) throw new Error(`unexpected request to ${url.origin}`)
    if (url.pathname === "/api/auth/device/code") {
      return Response.json({ device_code: "device-1", expires_in: 900, interval: 0, user_code: "WDJBMJHT", verification_uri: options.approvalUrl ?? `${consoleUrl}/device`, verification_uri_complete: options.completeUrl ?? `${consoleUrl}/device?user_code=WDJBMJHT` })
    }
    if (url.pathname === "/api/auth/cli/token") {
      if (options.deny) return Response.json({ error: "access_denied" }, { status: 400 })
      if (pending-- > 0) return Response.json({ error: "authorization_pending" }, { status: 400 })
      return Response.json({ access_token: token, ...(options.accountWide ? { account_wide: true } : {}), expires_in: 90 * 86_400, key_id: "key-1", scope: "", team: { id: "t1", name: "Ada's team" }, token_type: "Bearer", user })
    }
    if (url.pathname === "/api/operations/account.whoami") {
      if (revoked || headers.get("authorization") !== `Bearer ${token}`) return Response.json({ code: "CONSOLE_API_KEY_INVALID" }, { status: 401 })
      return Response.json({ ok: true, output: { key: { expiresAt: Date.UTC(2027, 1, 13), id: "key-1" }, projectIds: null, roles: ["owner"], team: { id: "t1", name: "Ada's team" }, user } })
    }
    if (url.pathname === "/api/api-keys/current" && init?.method === "DELETE") {
      revoked = true
      return new Response(null, { status: 204 })
    }
    return Response.json({ code: "NOT_FOUND" }, { status: 404 })
  }) as typeof globalThis.fetch
  return { fetch, requests }
}

describe("vitehub login, whoami, and logout", () => {
  it("signs in with the device flow, saves the key with mode 600, and never prints it", async () => {
    const home = await createProject()
    const env = { XDG_CONFIG_HOME: home }
    const console = fakeConsole()
    const login = await runSetup(["login", "--console", `${consoleUrl}/some/path`], home, env, { fetch: console.fetch })
    expect(login.stderr).toBe("")
    expect(login.exitCode).toBe(0)
    expect(login.stdout).toContain(`Open ${consoleUrl}/device and enter the code WDJB-MJHT`)
    expect(login.stdout).toContain(`Signed in to ${consoleUrl} as Ada (ada@example.com) in team Ada's team.`)
    expect(login.stdout + login.stderr).not.toContain(token)
    expect(login.stdout).toContain(`Next, paste this into your coding agent:\n  Set up ViteHub for me on ${consoleUrl}. Fetch https://vitehub.dev/docs/console/agent-setup.md and follow it.\n`)
    expect(console.requests.filter(request => request.path === "/api/auth/cli/token")).toHaveLength(2)
    expect(console.requests[0]!.body).toMatchObject({ client_id: "vitehub-cli", client_name: expect.stringMatching(/^vitehub CLI on /) })

    const file = join(home, "vitehub", "credentials.json")
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect((await stat(join(home, "vitehub"))).mode & 0o777).toBe(0o700)
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      version: 1,
      consoles: { [consoleUrl]: { expiresAt: expect.any(Number), keyId: "key-1", team: { id: "t1", name: "Ada's team" }, token, user: { email: "ada@example.com", id: "u1", name: "Ada" } } },
    })

    const whoami = await runSetup(["whoami"], home, env, { fetch: console.fetch })
    expect(whoami.exitCode).toBe(0)
    expect(whoami.stdout).toBe(`Ada (ada@example.com) in team Ada's team (owner) on ${consoleUrl}\nKey from ${file}, for every project of the team, expires on 13 Feb 2027.\n`)
    expect(console.requests.at(-1)).toMatchObject({ authorization: `Bearer ${token}`, method: "POST", path: "/api/operations/account.whoami" })

    const json = await runSetup<{ user: { name: string }, source: string }>(["whoami", "--json"], home, env, { fetch: console.fetch })
    expect(json.json).toMatchObject({ console: consoleUrl, schemaVersion: 1, source: file, user: { name: "Ada" } })
    expect(json.stdout).not.toContain(token)

    const logout = await runSetup(["logout"], home, env, { fetch: console.fetch })
    expect(logout.exitCode).toBe(0)
    expect(logout.stdout).toBe(`Signed out of ${consoleUrl}.\n`)
    expect(console.requests.at(-1)).toMatchObject({ authorization: `Bearer ${token}`, method: "DELETE", path: "/api/api-keys/current" })
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ consoles: {}, version: 1 })

    const after = await runSetup(["whoami", "--json"], home, env, { fetch: console.fetch })
    expect(after.exitCode).toBe(1)
    expect(after.json).toMatchObject({ error: { code: "CLI_CONSOLE_SIGNED_OUT" } })
  })

  it("tells the person that the key of an account-wide login works on every team", async () => {
    const home = await createProject()
    const env = { XDG_CONFIG_HOME: home }
    const wide = await runSetup(["login", "--console", consoleUrl], home, env, { fetch: fakeConsole({ accountWide: true }).fetch })
    expect(wide.stdout).toContain("The key works on every team that you are in, and team Ada's team is its default. Put --team <id|slug> before the command to act on another.")
    expect(wide.stdout).toContain(`Next, paste this into your coding agent:\n  Set up ViteHub for me on ${consoleUrl}.`)
    const json = await runSetup<{ accountWide: boolean }>(["login", "--console", consoleUrl, "--json"], home, env, { fetch: fakeConsole({ accountWide: true }).fetch })
    expect(json.json.accountWide).toBe(true)
    const bound = await runSetup(["login", "--console", consoleUrl], home, env, { fetch: fakeConsole().fetch })
    expect(bound.stdout).not.toContain("every team")
  })

  it("signs in and shows the account of a person who has no email", async () => {
    const home = await createProject()
    const env = { XDG_CONFIG_HOME: home }
    const passkeyUser: ConsoleCredential["user"] = { id: "u1", name: "Ada" }
    const console = fakeConsole({ user: passkeyUser })
    const login = await runSetup(["login", "--console", consoleUrl], home, env, { fetch: console.fetch })
    expect(login.exitCode).toBe(0)
    expect(login.stdout).toContain(`Signed in to ${consoleUrl} as Ada in team Ada's team.`)
    const file = join(home, "vitehub", "credentials.json")
    expect(JSON.parse(await readFile(file, "utf8")).consoles[consoleUrl].user).toEqual(passkeyUser)

    const whoami = await runSetup(["whoami"], home, env, { fetch: console.fetch })
    expect(whoami.exitCode).toBe(0)
    expect(whoami.stdout).toBe(`Ada in team Ada's team (owner) on ${consoleUrl}\nKey from ${file}, for every project of the team, expires on 13 Feb 2027.\n`)
    const json = await runSetup<{ user: ConsoleCredential["user"] }>(["whoami", "--json"], home, env, { fetch: console.fetch })
    expect(json.json.user).toEqual(passkeyUser)
  })

  it("polls without waiting for the browser to exit, and honors --no-open and --json", async () => {
    const tty = [process.stdin, process.stderr].map(stream => ({ descriptor: Object.getOwnPropertyDescriptor(stream, "isTTY"), stream }))
    for (const { stream } of tty) Object.defineProperty(stream, "isTTY", { configurable: true, value: true })
    const child = new childProcess.ChildProcess()
    const unref = vi.spyOn(child, "unref")
    const spawn = vi.spyOn(childProcess, "spawn").mockReturnValue(child)
    try {
      const home = await createProject()
      const env: NodeJS.ProcessEnv = { XDG_CONFIG_HOME: home }
      const login = (options = {}, flags: string[] = []) => runSetup(["login", "--console", consoleUrl, ...flags], home, env, { fetch: fakeConsole(options).fetch })
      expect((await login()).exitCode).toBe(0)
      expect(spawn).toHaveBeenCalledWith(expect.any(String), [`${consoleUrl}/device?user_code=WDJBMJHT`], expect.objectContaining({ detached: true, shell: false, stdio: "ignore" }))
      expect(unref).toHaveBeenCalledOnce()
      spawn.mockClear()
      expect((await login({}, ["--no-open"])).exitCode).toBe(0)
      expect((await login({}, ["--json"])).exitCode).toBe(0)
      expect((await login({ approvalUrl: "file:///device" })).exitCode).not.toBe(0)
      env.AI_AGENT = "codex"
      expect((await login()).exitCode).toBe(0)
      delete env.AI_AGENT
      env.CI = "true"
      expect((await login()).exitCode).toBe(0)
      delete env.CI
      expect(spawn).not.toHaveBeenCalled()
      const fallback = await login({ completeUrl: "https://other.example.com/device" })
      expect(fallback.exitCode).toBe(0)
      expect(fallback.stdout).not.toContain("other.example.com")
      expect(spawn).toHaveBeenCalledExactlyOnceWith(expect.any(String), [`${consoleUrl}/device`], expect.objectContaining({ shell: false }))
    }
    finally {
      spawn.mockRestore()
      for (const { descriptor, stream } of tty) {
        if (descriptor) Object.defineProperty(stream, "isTTY", descriptor)
        else Reflect.deleteProperty(stream, "isTTY")
      }
    }
  })

  it("keeps the code prompt off stdout with --json", async () => {
    const home = await createProject()
    const console = fakeConsole()
    const login = await runSetup<{ console: string }>(["login", "--console", consoleUrl, "--json"], home, { XDG_CONFIG_HOME: home }, { fetch: console.fetch })
    expect(login.exitCode).toBe(0)
    expect(login.json).toMatchObject({ console: consoleUrl, team: { name: "Ada's team" }, user: { name: "Ada" } })
    expect(login.stderr).toContain("WDJB-MJHT")
    expect(login.stdout + login.stderr).not.toContain(token)
  })

  it("uses VITEHUB_CONSOLE_TOKEN before the saved key", async () => {
    const home = await createProject()
    const console = fakeConsole()
    const whoami = await runSetup(["whoami"], home, { VITEHUB_CONSOLE_TOKEN: token, VITEHUB_CONSOLE_URL: consoleUrl, XDG_CONFIG_HOME: home }, { fetch: console.fetch })
    expect(whoami.exitCode).toBe(0)
    expect(whoami.stdout).toContain("Key from VITEHUB_CONSOLE_TOKEN")
    expect(whoami.stdout).not.toContain(token)
  })

  it("fails when the person denies, and refuses a plain http Console that is not local", async () => {
    const home = await createProject()
    const denied = await runSetup(["login", "--console", consoleUrl], home, { XDG_CONFIG_HOME: home }, { fetch: fakeConsole({ deny: true }).fetch })
    expect(denied.exitCode).toBe(1)
    expect(denied.stderr).toContain("CLI_CONSOLE_LOGIN_FAILED")
    expect(denied.stderr).toContain("denied")
    await expect(stat(join(home, "vitehub", "credentials.json"))).rejects.toThrow()

    const insecure = await runSetup(["login", "--console", "http://console.example.com"], home, { XDG_CONFIG_HOME: home })
    expect(insecure.exitCode).toBe(1)
    expect(insecure.stderr).toContain("https://")
  })

  it("uses the console.url of the app config before the saved logins, after --console and VITEHUB_CONSOLE_URL", async () => {
    const selfHosted = "https://console.self.example"
    const keys: Record<string, string> = { [consoleUrl]: `vhk_${"H".repeat(43)}`, [selfHosted]: `vhk_${"O".repeat(43)}` }
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ console: { url: "${selfHosted}" } }`) })
    await mkdir(join(root, "xdg", "vitehub"), { recursive: true })
    const credential = (key: string) => ({ expiresAt: Date.UTC(2027, 1, 13), keyId: "key-1", team: { id: "t1", name: "Ada's team" }, token: key, user: { email: "ada@example.com", id: "u1", name: "Ada" } })
    await writeFile(join(root, "xdg", "vitehub", "credentials.json"), JSON.stringify({ consoles: { [consoleUrl]: credential(keys[consoleUrl]!), [selfHosted]: credential(keys[selfHosted]!) }, version: 1 }))
    const calls: string[] = []
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      calls.push(url.origin)
      if (new Headers(init?.headers).get("authorization") !== `Bearer ${keys[url.origin]}`) return Response.json({ code: "CONSOLE_API_KEY_INVALID" }, { status: 401 })
      return Response.json({ ok: true, output: { key: { expiresAt: Date.UTC(2027, 1, 13), id: "key-1" }, projectIds: null, roles: ["owner"], team: { id: "t1", name: "Ada's team" }, user: { email: "ada@example.com", id: "u1", name: "Ada" } } })
    }) as typeof globalThis.fetch
    const env = { XDG_CONFIG_HOME: join(root, "xdg") }

    const fromConfig = await runSetup<{ console: string }>(["whoami", "--json"], root, env, { fetch })
    expect(fromConfig.exitCode).toBe(0)
    expect(fromConfig.json.console).toBe(selfHosted)

    const fromEnv = await runSetup<{ console: string }>(["whoami", "--json"], root, { ...env, VITEHUB_CONSOLE_URL: consoleUrl }, { fetch })
    expect(fromEnv.json.console).toBe(consoleUrl)

    const fromFlag = await runSetup<{ console: string }>(["whoami", "--json", "--console", consoleUrl], root, env, { fetch })
    expect(fromFlag.json.console).toBe(consoleUrl)
    expect(calls).toEqual([selfHosted, consoleUrl, consoleUrl])

    const withEnvToken = await runSetup<{ console: string }>(["whoami", "--json"], root, { ...env, VITEHUB_CONSOLE_TOKEN: token }, { fetch })
    expect(withEnvToken.exitCode).toBe(0)
    expect(withEnvToken.json.console).toBe(selfHosted)

    const invalid = await runSetup(["logout", "--console="], root, env, { fetch })
    expect(invalid.exitCode).toBe(1)
    expect(invalid.stderr).toContain("must be a URL")
    expect(calls).toEqual([selfHosted, consoleUrl, consoleUrl, selfHosted])
  })

  it("does not send an environment token to an app Console without explicit authorization", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ console: { url: "${consoleUrl}" } }`) })
    const { fetch, requests } = fakeConsole()
    const env = { VITEHUB_CONSOLE_TOKEN: token, XDG_CONFIG_HOME: join(root, "xdg") }
    const signedOut = await runSetup(["whoami"], root, env, { fetch })
    expect(signedOut.exitCode).toBe(1)
    expect(signedOut.stderr).toContain(consoleUrl)
    expect(requests).toEqual([])

    const authorized = await runSetup(["whoami", "--console", consoleUrl], root, env, { fetch })
    expect(authorized.exitCode).toBe(0)
    expect(requests.map(request => request.authorization)).toEqual([`Bearer ${token}`])
  })

  it.each([
    [`url: "${consoleUrl}", impersonation: process.env.ADMIN_IMPERSONATION === "1"`, consoleUrl],
    [`url: "${consoleUrl}", ...overrides`, "https://console.vitehub.dev"],
    [`...overrides, url: "${consoleUrl}"`, consoleUrl],
    [`url: "${consoleUrl}", [key]: value`, "https://console.vitehub.dev"],
    ["url: process.env.APP_CONSOLE", "https://console.vitehub.dev"],
  ])("selects a Nuxt Console only when its URL is known: %s", async (options, origin) => {
    const root = await createProject({ "package.json": pnpmManifest, "nuxt.config.ts": `export default defineNuxtConfig({ modules: ["vite-hub/nuxt"], vitehub: { console: { ${options} } } })` })
    const calls: string[] = []
    const fetch: typeof globalThis.fetch = async (input) => {
      calls.push(new URL(String(input)).origin)
      return new Response(null, { status: 400 })
    }
    await runSetup(["login"], root, { XDG_CONFIG_HOME: join(root, "xdg") }, { fetch })
    expect(calls).toEqual([origin])
  })
})
