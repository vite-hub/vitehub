import { afterEach, describe, expect, it } from "vitest"

import { createOperationRegistry } from "@vite-hub/internal/operations"

import { apiKey } from "../src/api-key.ts"
import { aws } from "../src/aws.ts"
import { bluesky } from "../src/bluesky.ts"
import { chatgpt } from "../src/chatgpt.ts"
import { connectionsConsoleSection } from "../src/console.ts"
import { defineConnection } from "../src/definition.ts"
import { createConnectionsHandler } from "../src/http.ts"
import { connectionsOperations } from "../src/operations.ts"
import { setConnectionsRuntimeConfig } from "../src/runtime/state.ts"
import { ACCESS_TOKEN, createStore, createTestRuntime, mailConnection, REFRESH_TOKEN } from "./helpers.ts"

import type { OperationApp } from "@vite-hub/internal/operations"
import type { TestRuntime } from "./helpers.ts"

const app = "https://agents.example.com"

function consoleCall(user = "u1"): OperationApp {
  return {
    access: { mode: "token", sections: "all" },
    request: new Request(`${app}/portal/_vitehub/rpc/connections.connect`, { method: "POST" }),
    user: { id: user },
  }
}

const registry = createOperationRegistry([{ operations: connectionsOperations }])

function operation(name: string) {
  return async (input: unknown, app: OperationApp) => {
    const result = await registry.call(name, input, { app, caller: "http" })
    if (!result.ok) throw new Error(`${result.failure.code}: ${result.failure.why}`)
    return result.output
  }
}

function productionHandler(test: TestRuntime) {
  return createConnectionsHandler({ actor: () => undefined, basePath: "/portal/_vitehub/connections", runtime: () => test.runtime })
}

describe("Connections in the Console", () => {
  afterEach(() => setConnectionsRuntimeConfig(undefined))

  it("shows a failed fallback's error code without exposing the key", async () => {
    const invalidKey = "key with spaces"
    const provider = (fallback: () => string | undefined) => apiKey({ fallback, origins: ["https://api.example.com"] })
    setConnectionsRuntimeConfig({
      definitions: {
        invalid: defineConnection({ provider: provider(() => invalidKey) }),
        unset: defineConnection({ provider: provider(() => undefined) }),
      },
      store: createStore(),
    })
    const rows = await operation("connections.list")({}, consoleCall()) as Array<{ name: string }>
    expect(rows.find(row => row.name === "invalid")).toMatchObject({ credentialLabel: "Fallback API key", keyError: "CONNECTIONS_INVALID_PROVIDER", status: "disconnected" })
    expect(rows.find(row => row.name === "unset")).toMatchObject({ credentialLabel: "API key", setupCommand: `printf %s "$KEY" | vitehub connections set-key 'unset'`, status: "disconnected" })
    expect(rows.find(row => row.name === "unset")).not.toHaveProperty("keyError")
    expect(JSON.stringify(rows)).not.toContain(invalidKey)
    expect(connectionsConsoleSection.view.columns).toContainEqual(expect.objectContaining({ key: "status", secondary: "keyError" }))
  })

  it("directs only Connections without a Connect button to the CLI", async () => {
    setConnectionsRuntimeConfig({
      definitions: {
        "team's $feed": defineConnection({ provider: bluesky({ handle: "alice.test" }) }),
        chat: defineConnection({ provider: chatgpt({ appName: "Example" }), access: { "agent:assistant": { read: true } } }),
        mail: mailConnection(),
      },
      store: createStore(),
    })
    const rows = await operation("connections.list")({}, consoleCall()) as Array<{ name: string }>
    expect(rows.find(row => row.name === "chat")).toMatchObject({ credentialLabel: "ChatGPT", setupCommand: "vitehub connections connect 'chat'" })
    expect(rows.find(row => row.name === "team's $feed")).toMatchObject({ setupCommand: `printf %s "$APP_PASSWORD" | vitehub connections set-key 'team'"'"'s $feed'` })
    expect(rows.find(row => row.name === "mail")).not.toHaveProperty("setupCommand")
  })

  it("shows an identity that the host signs with, and offers no action for it", async () => {
    setConnectionsRuntimeConfig({
      definitions: { orders: defineConnection({ provider: aws({ binding: "ORDERS_AWS", origins: ["https://dynamodb.eu-west-1.amazonaws.com"] }) }) },
      store: createStore(),
    })
    const [row] = await operation("connections.list")({}, consoleCall()) as Array<Record<string, unknown>>
    expect(row).toMatchObject({ account: "Worker binding ORDERS_AWS", credentialLabel: "Signed by the host", status: "connected" })
    expect(row).not.toHaveProperty("setupCommand")
    const { view } = connectionsConsoleSection
    const actions = view.kind === "operation-view" ? view.actions ?? [] : []
    const shown = (credential: string) => actions.filter(action => Object.entries(action.when ?? {}).every(([key, values]) => values.includes({ credential, status: "connected" }[key] ?? ""))).map(action => action.label)
    expect(shown("federated")).toEqual([])
    expect(shown("oauth2")).toEqual(["Reconnect", "Revoke"])
    expect(shown("api-key")).toEqual(["Revoke"])
  })

  it("connects through the app's callback without an app session", async () => {
    const test = createTestRuntime()
    setConnectionsRuntimeConfig({ definitions: { mail: mailConnection() }, fetch: test.provider.fetch, now: () => test.now.value, store: test.store })
    const started = await operation("connections.connect")({ name: "mail" }, consoleCall()) as { url: string }
    const authorize = new URL(started.url)
    expect(authorize.origin + authorize.pathname).toBe("https://auth.example.com/authorize")
    expect(authorize.searchParams.get("redirect_uri")).toBe(`${app}/portal/_vitehub/connections/callback`)

    test.provider.tokenResponses.push({ body: { access_token: ACCESS_TOKEN, expires_in: 3600, id_token: "account-1", refresh_token: REFRESH_TOKEN, token_type: "Bearer" } })
    const callback = await productionHandler(test).fetch(new Request(`${app}/portal/_vitehub/connections/callback?code=code-1&state=${authorize.searchParams.get("state")}`))
    expect(callback.status).toBe(200)
    expect(await callback.text()).toContain("mail is connected as owner@example.com.")

    const [connection] = await operation("connections.list")({}, consoleCall()) as Array<{ status: string, account: string }>
    expect(connection).toMatchObject({ account: "owner@example.com", id: "mail", status: "connected" })
    expect(connection).not.toHaveProperty("credentialLabel")
    expect(connection).not.toHaveProperty("setupCommand")
    const activity = await test.runtime.activity({ name: "mail" })
    expect(activity.some(event => event.action === "replace" && event.actor.id === "u1")).toBe(true)
  })

  it("keeps the browser check for flows that the app started", async () => {
    const test = createTestRuntime()
    const { state } = await test.runtime.authorize({ actor: "user:owner", name: "mail", redirectUri: `${app}/portal/_vitehub/connections/callback` })
    const callback = await productionHandler(test).fetch(new Request(`${app}/portal/_vitehub/connections/callback?code=code-1&state=${state}`))
    expect(callback.status).toBe(403)
    await expect(test.runtime.complete({ code: "code-1", state })).rejects.toMatchObject({ code: "CONNECTIONS_INVALID_ACTOR" })
  })

  it("completes a Console flow once", async () => {
    const test = createTestRuntime(mailConnection(), createStore())
    const { state } = await test.runtime.authorize({ actor: "user:u1", name: "mail", redirectUri: `${app}/_vitehub/connections/callback`, via: "console" })
    test.provider.tokenResponses.push({ body: { access_token: ACCESS_TOKEN, id_token: "account-1", token_type: "Bearer" } })
    const handler = createConnectionsHandler({ actor: () => undefined, runtime: () => test.runtime })
    expect((await handler.fetch(new Request(`${app}/_vitehub/connections/callback?code=code-1&state=${state}`))).status).toBe(200)
    const replay = await handler.fetch(new Request(`${app}/_vitehub/connections/callback?code=code-1&state=${state}`))
    expect(replay.status).toBe(400)
    expect(await replay.text()).toContain("CONNECTIONS_AUTHORIZATION_EXPIRED")
  })

  it("revokes as the Console user", async () => {
    const test = createTestRuntime()
    setConnectionsRuntimeConfig({ definitions: { mail: mailConnection() }, fetch: test.provider.fetch, now: () => test.now.value, store: test.store })
    const { state } = await test.runtime.authorize({ actor: "user:u1", name: "mail", redirectUri: `${app}/_vitehub/connections/callback`, via: "console" })
    test.provider.tokenResponses.push({ body: { access_token: ACCESS_TOKEN, id_token: "account-1", refresh_token: REFRESH_TOKEN, token_type: "Bearer" } })
    await test.runtime.complete({ code: "code-1", state })
    expect(await operation("connections.revoke")({ name: "mail" }, consoleCall("u2"))).toMatchObject({ status: "revoked" })
    const activity = await test.runtime.activity({ name: "mail" })
    expect(activity.some(event => event.operation === "revoke" && event.actor.id === "u2")).toBe(true)
  })
})
