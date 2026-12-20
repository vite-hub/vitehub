import { describe, expect, it } from "vitest"

import { consoleSession } from "./fake-console.ts"

describe("vitehub keys, mcp-connections, and account", () => {
  it("lists the keys without a secret", async () => {
    const { console, run } = await consoleSession({ accountWide: true })
    const json = await run<{ apiKeys: Array<{ id: string }> }>(["keys", "list", "--json"])
    expect(json.exitCode).toBe(0)
    expect(json.json?.apiKeys.map(key => key.id)).toEqual(["key-1"])
    expect(console.requests.at(-1)).toMatchObject({ method: "POST", path: "/api/operations/keys.list" })
    const text = await run(["keys", "list"])
    expect(text.text).toMatch(/^id\s+name\s+key\s+team\s+scope\s+expires\s+last used\nkey-1\s+vitehub CLI\s+vhk_AAAA\.\.\.\s+Acme\s+account-wide\s+/)
  })

  it("makes a key, shows the secret once, and revokes a key only after a confirmation", async () => {
    const { console, run } = await consoleSession({ accountWide: true })
    const refused = await run(["keys", "create", "CI", "--json"])
    expect(refused.exitCode).toBe(1)
    expect(console.state.keys.apiKeys).toHaveLength(1)

    const created = await run<{ apiKey: { id: string, name: string }, key: string }>(["keys", "create", "CI", "--yes", "--json"])
    expect(created.exitCode, created.stderr).toBe(0)
    expect(created.json).toMatchObject({ apiKey: { id: "key-2", name: "CI" } })
    expect(created.json?.key).toMatch(/^vhk_/)
    expect(console.requests.at(-1)).toMatchObject({ body: { confirm: true, name: "CI" }, path: "/api/operations/keys.create" })
    const text = await run(["keys", "create", "Again", "--yes"])
    expect(text.text).toMatch(/This is the only time that the key is shown\.[^\n]*\nvhk_N+\n$/)

    const requests = console.requests.length
    expect((await run(["keys", "revoke", "key-2"])).exitCode).toBe(1)
    expect(console.requests).toHaveLength(requests)
    const revoked = await run(["keys", "revoke", "key-2", "--yes"])
    expect(revoked.text).toBe("Revoked key key-2.\n")
    expect(console.state.keys.apiKeys.map(key => key.id)).toEqual(["key-3", "key-1"])
    expect((await run(["keys", "revoke", "key-9", "--yes"])).stderr).toContain("CONSOLE_API_KEY_NOT_FOUND")
  })

  it("lists and revokes MCP connections", async () => {
    const { run } = await consoleSession({ accountWide: true })
    expect((await run(["mcp-connections", "list"])).text).toMatch(/^client id\s+name\s+connected\s+last used\nclient-1\s+Example client\s+/)
    expect((await run(["mcp-connections", "revoke", "client-1"])).exitCode).toBe(1)
    const revoked = await run(["mcp-connections", "revoke", "client-1", "--yes"])
    expect(revoked.stderr).toBe("")
    expect(revoked.text).toBe("Disconnected MCP client client-1.\n")
    expect((await run(["mcp-connections", "list"])).text).toBe("No MCP client is connected to your account.\n")
  })

  it("renames the account", async () => {
    const { console, run } = await consoleSession({ accountWide: true })
    const renamed = await run<{ user: { name: string } }>(["account", "update", "Ada Lovelace", "--json"])
    expect(renamed.exitCode, renamed.stderr).toBe(0)
    expect(renamed.json?.user.name).toBe("Ada Lovelace")
    expect(console.requests.at(-1)).toMatchObject({ body: { name: "Ada Lovelace" }, path: "/api/operations/account.update" })
    expect((await run(["account", "update", "Ada"])).text).toBe("Your name is now Ada.\n")
  })
})
