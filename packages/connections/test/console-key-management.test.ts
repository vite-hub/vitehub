import { createConsoleKeyPair, signConsoleRequest } from "@vite-hub/internal/console-signature"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { runConnectionsCli } from "../src/cli.ts"
import { createConnectionsHandler } from "../src/http.ts"
import { createTestRuntime } from "./helpers.ts"

const url = "https://app.example.com"
let pair: Awaited<ReturnType<typeof createConsoleKeyPair>>

beforeEach(async () => {
  pair = await createConsoleKeyPair()
  vi.stubEnv("VITEHUB_CONSOLE_KEY_CI", pair.publicKey)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

function run(command: string, args: string[], env: Record<string, string>, actor: Parameters<typeof createConnectionsHandler>[0]["actor"] = "console-key") {
  const handler = createConnectionsHandler({ actor, runtime: () => createTestRuntime().runtime })
  const output = { stderr: "", stdout: "" }
  const context = {
    env,
    stderr: { write: (chunk: string | Uint8Array) => (output.stderr += String(chunk)) },
    stdout: { write: (chunk: string | Uint8Array) => (output.stdout += String(chunk)) },
  }
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => handler.fetch(new Request(input, init)))
  return { fetch, output, done: runConnectionsCli(command, [...args, "--url", url], context, { fetch }) }
}

describe("management with a Console key", () => {
  it("accepts a CLI request that a Console key signed", async () => {
    const { output, done } = run("list", ["--json"], { VITEHUB_CONSOLE_PRIVATE_KEY_CI: pair.privateKey })
    expect(await done).toBe(0)
    expect(JSON.parse(output.stdout)).toBeInstanceOf(Array)
  })

  it("parses the verified bytes of a request at the 64 KiB limit", async () => {
    const handler = createConnectionsHandler({ actor: "console-key", runtime: () => createTestRuntime().runtime })
    const endpoint = `${url}/_vitehub/connections`
    const body = JSON.stringify({ action: "list" }).padEnd(64 * 1024, " ")
    const headers = await signConsoleRequest({ body, caller: { via: "cli" }, key: { name: "CI", privateKey: pair.privateKey }, method: "POST", url: endpoint })
    const response = await handler.fetch(new Request(endpoint, { body, headers: { ...headers, "content-type": "application/json", origin: url }, method: "POST" }))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ connections: [{ name: "mail" }] })
  })

  it("uses the configured Agent origin for a Node request behind a proxy", async () => {
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { agents: { bot: url, other: "https://other.example.com" } })
    const handler = createConnectionsHandler({ actor: "console-key", agentName: "bot", runtime: () => createTestRuntime().runtime })
    const body = JSON.stringify({ action: "list" })
    const headers = await signConsoleRequest({ body, caller: { via: "cli" }, key: { name: "CI", privateKey: pair.privateKey }, method: "POST", url: `${url}/_vitehub/connections` })
    const request = Object.assign(new Request("http://internal:3000/_vitehub/connections", { body, headers: { ...headers, "content-type": "application/json", origin: url }, method: "POST" }), { runtime: { node: {} } })
    expect((await handler.fetch(request)).status).toBe(200)
  })

  it("requires a configured origin for signed Node requests", async () => {
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", {})
    const handler = createConnectionsHandler({ actor: "console-key", agentName: "bot", runtime: () => createTestRuntime().runtime })
    const endpoint = `${url}/_vitehub/connections`
    const body = JSON.stringify({ action: "list" })
    const headers = await signConsoleRequest({ body, caller: { via: "cli" }, key: { name: "CI", privateKey: pair.privateKey }, method: "POST", url: endpoint })
    const request = Object.assign(new Request(endpoint, { body, headers: { ...headers, "content-type": "application/json", origin: url }, method: "POST" }), { runtime: { node: {} } })
    const response = await handler.fetch(request)
    expect(response.status).toBe(500)
    expect(await response.json()).toMatchObject({ error: { code: "CONSOLE_SIGNATURE_ORIGIN" } })
  })

  it("lets a custom actor decide instead of the Console key", async () => {
    const { output, done } = run("list", [], { VITEHUB_CONSOLE_PRIVATE_KEY_CI: pair.privateKey }, () => undefined)
    expect(await done).toBe(1)
    expect(output.stderr).toContain("CONNECTIONS_FORBIDDEN")
  })

  it("rejects a request without a signature and shows how to sign", async () => {
    const { output, done } = run("list", [], {})
    expect(await done).toBe(1)
    expect(output.stderr).toContain("CONNECTIONS_FORBIDDEN")
    expect(output.stderr).toContain("VITEHUB_CONSOLE_KEY_<NAME>")
  })

  it("rejects a signature of a key that the app does not know", async () => {
    const other = await createConsoleKeyPair()
    const { output, done } = run("list", [], { VITEHUB_CONSOLE_PRIVATE_KEY_CI: other.privateKey })
    expect(await done).toBe(1)
    expect(output.stderr).toContain("CONSOLE_SIGNATURE_INVALID")
  })

  it("rejects a body that is not the signed body", async () => {
    const handler = createConnectionsHandler({ actor: "console-key", runtime: () => createTestRuntime().runtime })
    const endpoint = `${url}/_vitehub/connections`
    const headers = await signConsoleRequest({ body: JSON.stringify({ action: "list" }), caller: { via: "cli" }, key: { name: "CI", privateKey: pair.privateKey }, method: "POST", url: endpoint })
    const response = await handler.fetch(new Request(endpoint, { body: JSON.stringify({ action: "revoke", name: "mail" }), headers: { ...headers, "content-type": "application/json", origin: url }, method: "POST" }))
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ error: { code: "CONSOLE_SIGNATURE_BODY" } })
  })

  it("fails with a setup error when the app has no Console key", async () => {
    vi.stubEnv("VITEHUB_CONSOLE_KEY_CI", "")
    const { output, done } = run("list", [], { VITEHUB_CONSOLE_PRIVATE_KEY_CI: pair.privateKey })
    expect(await done).toBe(1)
    expect(output.stderr).toContain("CONSOLE_KEY_NOT_CONFIGURED")
  })
})
