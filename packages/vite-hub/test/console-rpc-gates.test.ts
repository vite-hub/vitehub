import { createConsoleKeyPair, signConsoleRequest } from "@vite-hub/internal/console-signature"
import { defineOperation } from "@vite-hub/internal/operations"
import { defineHandler } from "h3"
import * as v from "valibot"
import { afterEach, describe, expect, it, vi } from "vitest"

import { consoleRpcHeader } from "../src/console/runtime/rpc.ts"
import { installConsoleAccess } from "../src/console/runtime/server/access.ts"
import { installConsoleOperations } from "../src/console/runtime/server/operation-contributions.ts"
import consoleRpcHandler from "../src/console/runtime/server/rpc.ts"

const whoami = defineOperation({
  description: "Who calls.",
  input: v.object({}),
  kind: "read",
  mcp: { catalog: true },
  name: "test.whoami",
  run: async (_input, ctx) => ({ caller: ctx.caller, surface: ctx.app.surface }),
  section: false,
})

const dropped = vi.fn(async ({ key }: { key: string }) => ({ dropped: key }))
const drop = defineOperation({
  description: "Delete one key.",
  input: v.object({ key: v.string() }),
  kind: "destructive",
  mcp: { catalog: true },
  name: "test.drop",
  report: (_output, { key }) => `Deleted the key ${key}.`,
  run: dropped,
  section: false,
})

const headers = { "content-type": "application/json", [consoleRpcHeader]: "1" }

function install(mode: "open" | "token"): void {
  installConsoleAccess({ mode })
  installConsoleOperations([{ operations: [whoami, drop], plugin: "test" }])
}

function send(request: Request): Promise<Response> {
  return defineHandler(consoleRpcHandler).fetch(request)
}

async function signedCall(url: string, body: string, extra: Record<string, string> = {}): Promise<Record<string, string>> {
  const pair = await createConsoleKeyPair()
  vi.stubEnv("VITEHUB_CONSOLE_KEY_CI", pair.publicKey)
  return { ...headers, ...await signConsoleRequest({ body, caller: { via: "cli" }, key: { name: "CI", privateKey: pair.privateKey }, method: "POST", url }), ...extra }
}

afterEach(() => {
  dropped.mockClear()
  vi.unstubAllEnvs()
  installConsoleOperations([])
  installConsoleAccess({ mode: "open" })
})

describe("Console RPC gates", () => {
  it("answers a refused signature as a Result that keeps its code", async () => {
    install("token")
    const url = "https://app.example.com/_vitehub/rpc/test.whoami"
    const signed = await signedCall(url, "{}")
    const missing = await send(new Request(url, { body: "{}", headers, method: "POST" }))
    expect(missing.status).toBe(401)
    expect(missing.headers.get("www-authenticate")).toContain("VitehubSignature")
    expect(await missing.json()).toMatchObject({ changed: "no", failure: { code: "CONSOLE_SIGNATURE_MISSING", status: 401 }, ok: false, operation: "test.whoami" })
    const malformed = await send(new Request(url, { body: "{}", headers: { ...signed, "x-vitehub-signature": "nope" }, method: "POST" }))
    expect(await malformed.json()).toMatchObject({ failure: { code: "CONSOLE_SIGNATURE_INVALID", why: "The `x-vitehub-signature` header is malformed." }, ok: false })
  })

  it("accepts a same-origin call behind a TLS proxy, whose Origin is not the origin of the request URL", async () => {
    install("open")
    const response = await send(new Request("http://vitehub.local/_vitehub/rpc/test.whoami", { body: "{}", headers: { ...headers, origin: "https://app.example", "sec-fetch-site": "same-origin" }, method: "POST" }))
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({ ok: true, output: { caller: "ui", surface: "console" } })
  })

  it.each([
    ["cli", { caller: "http", surface: "cli" }],
    ["mcp", { caller: "ui", surface: "console" }],
    ["agent", { caller: "ui", surface: "console" }],
  ])("lets the unsigned surface header %s choose only the CLI or the Console page", async (surface, output) => {
    install("open")
    const response = await send(new Request("http://vitehub.local/_vitehub/rpc/test.whoami", { body: "{}", headers: { ...headers, "x-vitehub-surface": surface }, method: "POST" }))
    await expect(response.json()).resolves.toMatchObject({ ok: true, output })
  })

  it("refuses a signed call whose body was changed, and does not run it", async () => {
    install("token")
    const url = "https://app.example.com/_vitehub/rpc/test.drop"
    const signed = await signedCall(url, JSON.stringify({ key: "a" }))
    const response = await send(new Request(url, { body: JSON.stringify({ key: "b" }), headers: signed, method: "POST" }))
    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toMatchObject({ failure: { code: "CONSOLE_SIGNATURE_BODY" }, ok: false })
    expect(dropped).not.toHaveBeenCalled()
  })

  it("refuses a signed call sent to another operation name, and does not run it", async () => {
    install("token")
    const body = JSON.stringify({ key: "a" })
    const signed = await signedCall("https://app.example.com/_vitehub/rpc/test.whoami", body)
    const response = await send(new Request("https://app.example.com/_vitehub/rpc/test.drop", { body, headers: signed, method: "POST" }))
    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toMatchObject({ failure: { code: "CONSOLE_SIGNATURE_INVALID" }, ok: false })
    expect(dropped).not.toHaveBeenCalled()
  })

  it("refuses an unconfirmed destructive call, and does not run it", async () => {
    install("token")
    const url = "https://app.example.com/_vitehub/rpc/test.drop"
    const body = JSON.stringify({ key: "a" })
    const response = await send(new Request(url, { body, headers: await signedCall(url, body, { "x-vitehub-confirmation": "required" }), method: "POST" }))
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ failure: { code: "INTERNAL_R0026" }, ok: false })
    expect(dropped).not.toHaveBeenCalled()
    const confirmed = await send(new Request(url, { body, headers: await signedCall(url, body), method: "POST" }))
    await expect(confirmed.json()).resolves.toMatchObject({ ok: true, output: { dropped: "a" } })
  })
})
