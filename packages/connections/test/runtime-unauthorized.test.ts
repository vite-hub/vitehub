import { describe, expect, it, vi } from "vitest"

import { defineConnection } from "../src/definition.ts"
import { createConnectionsRuntime } from "../src/runtime.ts"
import { connect, createTestRuntime, testProvider } from "./helpers.ts"

import type { TestRuntime } from "./helpers.ts"
import type { ConnectionOAuthDefinition } from "../src/types.ts"

const MCP = "https://mail.example.com/mcp"
const LABELS = "https://mail.example.com/mail/v1/users/me/labels"

const definition = defineConnection({
  access: { server: { read: true, write: ["fetch"] } },
  api: { mail: ["labels.*"] },
  provider: { ...testProvider(), mcp: MCP },
  scopes: ["mail.modify"],
}) as ConnectionOAuthDefinition

interface Setup {
  redirected?: boolean
  timeoutMs?: number
  wwwAuthenticate?: string
  onUnauthorized?: (test: TestRuntime, count: number) => Promise<void>
}

function setup(options: Setup = {}): TestRuntime {
  const configured = options.timeoutMs === undefined ? definition : {
    ...definition,
    provider: { ...definition.provider, requests: { timeout: `${options.timeoutMs}ms` as const } },
  }
  const test = createTestRuntime(configured)
  let unauthorized = 0
  const runtime = createConnectionsRuntime({
    definitions: { mail: configured },
    fetch: async (input, init) => {
      const response = await test.provider.fetch(input, init)
      if (response.status !== 401) return response
      unauthorized += 1
      await options.onUnauthorized?.(result, unauthorized)
      const challenged = options.wwwAuthenticate
        ? new Response(response.body, { headers: { "www-authenticate": options.wwwAuthenticate }, status: 401 })
        : response
      if (options.redirected) vi.spyOn(challenged, "redirected", "get").mockReturnValue(true)
      return challenged
    },
    now: () => test.now.value,
    store: test.store,
  })
  const result = { ...test, runtime }
  return result
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  }
  catch (error) {
    return error
  }
  throw new Error("Expected the promise to reject.")
}

function post(test: TestRuntime, url: string) {
  return test.runtime.client("mail", {}).fetch(url, { body: "{}", method: "POST" })
}

describe("a 401 after a forced refresh", () => {
  it("requires reconnect when the mcp endpoint rejects the new token", async () => {
    const test = setup()
    await connect(test)
    test.provider.valid = new Set()
    test.provider.tokenResponses.push({ body: { access_token: "access-2", expires_in: 3600 } })
    const error = await rejection(post(test, MCP))
    expect(error).toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT", why: expect.stringContaining("401") })
    expect(await test.runtime.inspect("mail")).toMatchObject({ status: "reauth_required" })
    const calls = test.provider.calls.length
    expect(await rejection(post(test, MCP))).toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
    expect(test.provider.calls).toHaveLength(calls)
  })

  it("keeps the Connection connected for a 401 from another endpoint", async () => {
    const test = setup()
    await connect(test)
    test.provider.valid = new Set()
    test.provider.tokenResponses.push({ body: { access_token: "access-2", expires_in: 3600 } })
    expect((await test.runtime.client("mail", {}).fetch(LABELS)).status).toBe(401)
    expect(await test.runtime.inspect("mail")).toMatchObject({ status: "connected" })
  })

  it("requires reconnect for invalid_token on any endpoint", async () => {
    const test = setup({ wwwAuthenticate: "Bearer realm=\"mail\", error=\"invalid_token\", error_description=\"session expired\"" })
    await connect(test)
    test.provider.valid = new Set()
    test.provider.tokenResponses.push({ body: { access_token: "access-2", expires_in: 3600 } })
    expect(await rejection(test.runtime.client("mail", {}).fetch(LABELS))).toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
    expect(await test.runtime.inspect("mail")).toMatchObject({ status: "reauth_required" })
  })

  it.each([undefined, 5000])("ignores invalid_token after a Fetch redirect (timeout: %s)", async (timeoutMs) => {
    const test = setup({ redirected: true, timeoutMs, wwwAuthenticate: "Bearer error=\"invalid_token\"" })
    await connect(test)
    test.provider.valid.clear()
    test.provider.tokenResponses.push({ body: { access_token: "access-2", expires_in: 3600 } })
    const response = await test.runtime.client("mail", {}).fetch(LABELS)
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: { message: "Invalid credentials" } })
    expect(test.provider.calls.filter(call => call.url === LABELS).map(call => call.headers.get("authorization"))).toEqual(["Bearer access-token-secret-1", "Bearer access-2"])
    expect(await test.runtime.inspect("mail")).toMatchObject({ status: "connected" })
  })

  it("keeps the Connection connected when the refresh returns the same token", async () => {
    const test = setup()
    await connect(test)
    test.provider.valid = new Set()
    test.provider.tokenResponses.push({ body: { access_token: "access-token-secret-1", expires_in: 3600 } })
    expect((await post(test, MCP)).status).toBe(401)
    expect(await test.runtime.inspect("mail")).toMatchObject({ status: "connected" })
  })

  it("does not overwrite a token that changed during the call", async () => {
    const test = setup({
      onUnauthorized: async (current, count) => {
        if (count === 2) await connect(current, { access_token: "access-3" })
      },
    })
    await connect(test)
    test.provider.valid = new Set()
    test.provider.tokenResponses.push({ body: { access_token: "access-2", expires_in: 3600 } })
    expect((await post(test, MCP)).status).toBe(401)
    expect(await test.runtime.inspect("mail")).toMatchObject({ status: "connected" })
    test.provider.valid = new Set(["access-3"])
    expect((await post(test, MCP)).status).toBe(200)
  })
})
