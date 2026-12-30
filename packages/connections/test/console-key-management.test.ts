import { createConsoleKeyPair, signConsoleRequest } from "@vite-hub/internal/console-signature"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createConnectionsHandler } from "../src/http.ts"
import { createTestRuntime } from "./helpers.ts"
import { createCliHarness, createTestHandler } from "./support/http.ts"

const url = "https://app.example.com"
const endpoint = `${url}/_vitehub/connections`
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
  const cli = createCliHarness({ actor, env, runtime: () => createTestRuntime().runtime, url })
  return { output: cli.output, done: cli.run(command, args) }
}

async function signedPost(body: string, options: { requestOrigin?: string, signedBody?: string } = {}) {
  const headers = await signConsoleRequest({ body: options.signedBody ?? body, caller: { via: "cli" }, key: { name: "CI", privateKey: pair.privateKey }, method: "POST", url: endpoint })
  return new Request(`${options.requestOrigin ?? url}/_vitehub/connections`, { body, headers: { ...headers, "content-type": "application/json", origin: url }, method: "POST" })
}

describe("management with a Console key", () => {
  it("accepts a CLI request that a Console key signed", async () => {
    const { output, done } = run("list", ["--json"], { VITEHUB_CONSOLE_PRIVATE_KEY_CI: pair.privateKey })
    expect(await done).toBe(0)
    expect(JSON.parse(output.stdout)).toBeInstanceOf(Array)
  })

  it("parses the verified bytes of a request at the 64 KiB limit", async () => {
    const { handler } = createTestHandler({ actor: "console-key" })
    const body = JSON.stringify({ action: "list" }).padEnd(64 * 1024, " ")
    const response = await handler.fetch(await signedPost(body))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ connections: [{ name: "mail" }] })
  })

  it("uses the configured Agent origin for a Node request behind a proxy", async () => {
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { agents: { bot: url, other: "https://other.example.com" } })
    const { handler } = createTestHandler({ actor: "console-key", agentName: "bot" })
    const request = Object.assign(await signedPost(JSON.stringify({ action: "list" }), { requestOrigin: "http://internal:3000" }), { runtime: { node: {} } })
    expect((await handler.fetch(request)).status).toBe(200)
  })

  it("requires a configured origin for signed Node requests", async () => {
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", {})
    const { handler } = createTestHandler({ actor: "console-key", agentName: "bot" })
    const request = Object.assign(await signedPost(JSON.stringify({ action: "list" })), { runtime: { node: {} } })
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
    const { handler } = createTestHandler({ actor: "console-key" })
    const response = await handler.fetch(await signedPost(JSON.stringify({ action: "revoke", name: "mail" }), { signedBody: JSON.stringify({ action: "list" }) }))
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
