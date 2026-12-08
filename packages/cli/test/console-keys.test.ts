import { describe, expect, it } from "vitest"

import { consoleEnv as env, fakeConsole } from "./fake-console.ts"
import { createProject, runSetup } from "./setup-helpers.ts"

describe("vitehub keys, mcp-connections, and account", () => {
  it("lists the keys without a secret", async () => {
    const home = await createProject()
    const console = fakeConsole({ accountWide: true })
    const json = await runSetup<{ apiKeys: Array<{ id: string }> }>(["keys", "list", "--json"], home, env(home), { fetch: console.fetch })
    expect(json.exitCode).toBe(0)
    expect(json.json?.apiKeys.map(key => key.id)).toEqual(["key-1"])
    expect(console.requests.at(-1)).toMatchObject({ method: "POST", path: "/api/operations/keys.list" })
    const text = await runSetup(["keys", "list"], home, env(home), { fetch: console.fetch })
    expect(text.stdout).toMatch(/^id\s+name\s+key\s+team\s+scope\s+expires\s+last used\nkey-1\s+vitehub CLI\s+vhk_AAAA\.\.\.\s+Acme\s+account-wide\s+/)
  })

  it("makes a key, shows the secret once, and revokes a key only after a confirmation", async () => {
    const home = await createProject()
    const console = fakeConsole({ accountWide: true })
    const refused = await runSetup(["keys", "create", "CI", "--json"], home, env(home), { fetch: console.fetch })
    expect(refused.exitCode).toBe(1)
    expect(console.state.keys.apiKeys).toHaveLength(1)

    const created = await runSetup<{ apiKey: { id: string, name: string }, key: string }>(["keys", "create", "CI", "--yes", "--json"], home, env(home), { fetch: console.fetch })
    expect(created.exitCode, created.stderr).toBe(0)
    expect(created.json).toMatchObject({ apiKey: { id: "key-2", name: "CI" } })
    expect(created.json?.key).toMatch(/^vhk_/)
    expect(console.requests.at(-1)).toMatchObject({ body: { confirm: true, name: "CI" }, path: "/api/operations/keys.create" })
    const text = await runSetup(["keys", "create", "Again", "--yes"], home, env(home), { fetch: console.fetch })
    expect(text.stdout).toMatch(/This is the only time that the key is shown\.[^\n]*\nvhk_N+\n$/)

    const requests = console.requests.length
    expect((await runSetup(["keys", "revoke", "key-2"], home, env(home), { fetch: console.fetch })).exitCode).toBe(1)
    expect(console.requests).toHaveLength(requests)
    const revoked = await runSetup(["keys", "revoke", "key-2", "--yes"], home, env(home), { fetch: console.fetch })
    expect(revoked.stdout).toBe("Revoked key key-2.\n")
    expect(console.state.keys.apiKeys.map(key => key.id)).toEqual(["key-3", "key-1"])
    expect((await runSetup(["keys", "revoke", "key-9", "--yes"], home, env(home), { fetch: console.fetch })).stderr).toContain("CONSOLE_API_KEY_NOT_FOUND")
  })

  it("lists and revokes MCP connections", async () => {
    const home = await createProject()
    const console = fakeConsole({ accountWide: true })
    expect((await runSetup(["mcp-connections", "list"], home, env(home), { fetch: console.fetch })).stdout).toMatch(/^client id\s+name\s+connected\s+last used\nclient-1\s+Example client\s+/)
    expect((await runSetup(["mcp-connections", "revoke", "client-1"], home, env(home), { fetch: console.fetch })).exitCode).toBe(1)
    const revoked = await runSetup(["mcp-connections", "revoke", "client-1", "--yes"], home, env(home), { fetch: console.fetch })
    expect(revoked.stderr).toBe("")
    expect(revoked.stdout).toBe("Disconnected MCP client client-1.\n")
    expect((await runSetup(["mcp-connections", "list"], home, env(home), { fetch: console.fetch })).stdout).toBe("No MCP client is connected to your account.\n")
  })

  it("renames the account", async () => {
    const home = await createProject()
    const console = fakeConsole({ accountWide: true })
    const renamed = await runSetup<{ user: { name: string } }>(["account", "update", "Ada Lovelace", "--json"], home, env(home), { fetch: console.fetch })
    expect(renamed.exitCode, renamed.stderr).toBe(0)
    expect(renamed.json?.user.name).toBe("Ada Lovelace")
    expect(console.requests.at(-1)).toMatchObject({ body: { name: "Ada Lovelace" }, path: "/api/operations/account.update" })
    expect((await runSetup(["account", "update", "Ada"], home, env(home), { fetch: console.fetch })).stdout).toBe("Your name is now Ada.\n")
  })
})
