import { expect, it } from "vitest"
import { apiKey } from "../src/api-key.ts"
import { connectionsErrorDiagnostics } from "../src/error-diagnostics.ts"
import { apiKeyRuntime } from "./support/runtime.ts"

function runtimeWithVerify(verify: () => Promise<never>) {
  return apiKeyRuntime(apiKey({ origins: ["https://api.example.com"], verify })).runtime
}

it("keeps a Connections error from API-key verify", async () => {
  const runtime = runtimeWithVerify(async () => {
    throw connectionsErrorDiagnostics.CONNECTIONS_UNAVAILABLE({ connection: "executor" })
  })
  const error: unknown = await runtime.setKey({ actor: "user:owner", name: "executor", key: "key" }).catch(cause => cause)
  expect(error).toMatchObject({ code: "CONNECTIONS_UNAVAILABLE" })
})

it.each([
  ["a plain error", () => new Error("bad secret-key")],
  ["a ViteHubError shape from another package copy", () => Object.assign(new Error("bad secret-key"), { code: "CONNECTIONS_DENIED", name: "ViteHubError" })],
  ["a Connections error that contains the key", () => connectionsErrorDiagnostics.CONNECTIONS_UNAVAILABLE({ connection: "secret-key" })],
])("replaces %s with a provider failure that does not contain the key", async (_, create) => {
  const runtime = runtimeWithVerify(async () => {
    throw create()
  })
  const error: unknown = await runtime.setKey({ actor: "user:owner", name: "executor", key: "secret-key" }).catch(cause => cause)
  expect(error).toMatchObject({ code: "CONNECTIONS_PROVIDER_FAILED", why: "Provider \"api-key\" could not verify the key." })
  expect(JSON.stringify(error)).not.toContain("secret-key")
  expect(String(error)).not.toContain("secret-key")
})
