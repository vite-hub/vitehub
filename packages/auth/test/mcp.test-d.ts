import { describe, expectTypeOf, it } from "vitest"

import { defineAuth } from "../src/definition.ts"
import { deleteUnusedMcpClients, mcpOAuth, serveMcpOAuthDiscovery, verifyMcpRequest } from "../src/mcp.ts"
import { checkCaller, requireCaller } from "../src/server.ts"

import type { BetterAuthPlugin } from "better-auth"
import type { H3Event } from "h3"
import type { McpTokenInvalidData } from "../src/mcp.ts"
import type { AuthFor } from "../src/types.ts"

it("returns the codes that each MCP helper can fail with", async () => {
  const [error, caller] = await verifyMcpRequest(new Request("https://app.example.com/mcp"))
  if (error) expectTypeOf(error.code).toEqualTypeOf<"AUTH_MCP_TOKEN_INVALID" | "AUTH_MCP_TOKEN_MISSING">()
  else expectTypeOf(caller.clientName).toEqualTypeOf<string | undefined>()
  const [cleanupError, cleanup] = await deleteUnusedMcpClients()
  if (cleanupError) expectTypeOf(cleanupError.code).toEqualTypeOf<"AUTH_MCP_CLEANUP_FAILED">()
  else expectTypeOf(cleanup.deleted).toEqualTypeOf<number>()
})

it("returns Better Auth plugins and passes provider options through", () => {
  expectTypeOf(mcpOAuth({ loginPage: "/oauth", provider: { cachedResources: new Set(["https://app.example.com/mcp"]), codeExpiresIn: 1800, resourceSeedScope: "adapter" }, resource: "https://app.example.com/mcp" })).toExtend<BetterAuthPlugin[]>()
  // @ts-expect-error The resource is required.
  mcpOAuth({ loginPage: "/oauth" })
})

it("accepts an H3 request and any value with url and headers", async () => {
  const event = {} as H3Event
  await verifyMcpRequest(event.req)
  await verifyMcpRequest({ headers: new Headers({ authorization: "Bearer token" }), url: "https://app.example.com/mcp" })
  // @ts-expect-error The request needs headers.
  await verifyMcpRequest({ url: "https://app.example.com/mcp" })
})

describe("the typed Auth of a Definition with mcpOAuth()", () => {
  const callback = defineAuth(({ requestOrigin }) => ({
    baseURL: requestOrigin,
    plugins: [...mcpOAuth({ loginPage: "/oauth", resource: `${requestOrigin}/mcp` })],
  }))
  const object = defineAuth({ plugins: [...mcpOAuth({ loginPage: "/oauth", resource: "https://app.example.com/mcp" })] })

  it("has the JWT and OAuth provider endpoints", () => {
    expectTypeOf<AuthFor<typeof callback>["api"]>().toHaveProperty("getJwks")
    expectTypeOf<AuthFor<typeof object>["api"]>().toHaveProperty("getOAuthServerConfig")
  })

  it("is accepted as the auth of each MCP helper", async () => {
    const auth = {} as AuthFor<typeof callback>
    const request = new Request("https://app.example.com/mcp")
    await verifyMcpRequest(request, { auth })
    await serveMcpOAuthDiscovery(request, { auth })
    await deleteUnusedMcpClients({ auth })
    await verifyMcpRequest(request, { auth: {} as AuthFor<typeof object> })
  })
})

it("narrows the caller of checkCaller() by kind", async () => {
  const event = {} as H3Event
  const [error, caller] = await checkCaller(event)
  if (error) {
    expectTypeOf(error.code).toEqualTypeOf<"AUTH_MCP_TOKEN_INVALID" | "AUTH_SIGNED_OUT">()
    return
  }
  expectTypeOf(caller.user.id).toEqualTypeOf<string>()
  expectTypeOf(caller.user.email).toEqualTypeOf<string>()
  if (caller.kind === "agent") {
    expectTypeOf(caller.client.name).toEqualTypeOf<string | undefined>()
    expectTypeOf(caller.scopes).toEqualTypeOf<string[]>()
  }
  else {
    // @ts-expect-error Only an agent caller has a client.
    void caller.client
  }
})

it("returns the caller from requireCaller()", async () => {
  const caller = await requireCaller({} as H3Event)
  expectTypeOf(caller.user.id).toEqualTypeOf<string>()
  expectTypeOf(caller.kind).toEqualTypeOf<"agent" | "browser">()
})

it("narrows the data of a refused MCP token by its code", async () => {
  const event = {} as H3Event
  const [verifyError] = await verifyMcpRequest(event.req)
  if (verifyError?.code === "AUTH_MCP_TOKEN_INVALID") {
    expectTypeOf(verifyError.data).toEqualTypeOf<McpTokenInvalidData>()
    expectTypeOf(verifyError.data.reason).toEqualTypeOf<McpTokenInvalidData["reason"]>()
    expectTypeOf(verifyError.data.clientId).toEqualTypeOf<string | undefined>()
  }
  if (verifyError?.code === "AUTH_MCP_TOKEN_MISSING") expectTypeOf(verifyError.data).toEqualTypeOf<undefined>()

  const [callerError] = await checkCaller(event)
  if (callerError?.code === "AUTH_MCP_TOKEN_INVALID") expectTypeOf(callerError.data).toEqualTypeOf<McpTokenInvalidData>()
  if (callerError?.code === "AUTH_SIGNED_OUT") expectTypeOf(callerError.data).toEqualTypeOf<undefined>()
})
