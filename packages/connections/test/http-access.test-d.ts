import { describe, expectTypeOf, it, vi } from "vitest"

import { createConnectionsHandler } from "../src/index.ts"
import { checkConnectionsAccess, connectionsRuntimeFor } from "../src/internal/http-access.ts"
import { connectionsRoutes } from "../src/internal/http-routes.ts"

import type { ConnectionsAccessPolicy, ConnectionsHandler } from "../src/index.ts"
import type { ConnectionsAccess } from "../src/internal/http-access.ts"
import type { ConnectionsRuntime } from "../src/runtime.ts"

declare const request: Request
declare const runtime: () => ConnectionsRuntime

describe("Connections route access types", () => {
  it("requires an access policy", () => {
    // @ts-expect-error The handler has no default policy.
    createConnectionsHandler()
    // @ts-expect-error The handler has no default policy.
    createConnectionsHandler({ basePath: "/_vitehub/connections" })
    // @ts-expect-error Only "development" is a named policy.
    createConnectionsHandler({ actor: "production" })
    // @ts-expect-error A policy returns the actor id, not a boolean.
    createConnectionsHandler({ actor: () => true })
    expectTypeOf(createConnectionsHandler({ actor: "development" }).fetch).toEqualTypeOf<(request: Request) => Promise<Response>>()
    expectTypeOf(createConnectionsHandler({ actor: "development" })).toEqualTypeOf<ConnectionsHandler>()
    expectTypeOf<ConnectionsAccessPolicy>().toEqualTypeOf<"console-key" | "development" | ((request: Request) => string | Response | undefined | Promise<string | Response | undefined>)>()
  })

  it("accepts only an access from the check in a route body", async () => {
    const route = connectionsRoutes[0]!
    const onAction = vi.fn()
    // @ts-expect-error A plain object is not a checked access.
    await route.handle({ actor: "user:owner", request }, "/_vitehub/connections", onAction)
    // @ts-expect-error The runtime needs a checked access.
    connectionsRuntimeFor({ actor: "user:owner", request })

    const check = await checkConnectionsAccess(() => "user:owner", request, runtime)
    // @ts-expect-error The check can return a rejection instead of an access.
    await route.handle(check.access, "/_vitehub/connections", onAction)
    if (check.rejection) return
    expectTypeOf(check.access).toEqualTypeOf<ConnectionsAccess>()
    // @ts-expect-error An access is read-only.
    check.access.actor = "user:other"
    await route.handle(check.access, "/_vitehub/connections", onAction)
  })
})
