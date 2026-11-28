import { formatRuntimeDiagnosticError } from "@vite-hub/runtime"
import { VITEHUB_ENV_SERVER } from "@vite-hub/internal/build/vite"
import { describe, expect, it } from "vitest"

import { createRuntimeRegistry } from "../src/core/resolve.ts"
import { resolveServerEnv } from "../src/server.ts"
import { env, hubEnv } from "../src/vite.ts"
import { cloudflareRequest } from "./cloudflare-request.ts"

function declarationError(run: () => unknown): unknown {
  try {
    run()
  }
  catch (error) {
    return error
  }
  throw new Error("Expected the declarations to fail.")
}

describe("Env canonical name clashes", () => {
  it("names the app key, the variable, and the ViteHub declaration that it repeats", () => {
    const plugin = hubEnv({
      server: { typesafeApiKey: env({ optional: true, secret: true, source: env.source("TYPESAFE_API_KEY") }) },
    })
    const withTypesafeGatewayPreset = plugin.api.resolveDeclarations({
      [VITEHUB_ENV_SERVER]: { typesafe: { apiKey: env({ optional: true, secret: true, source: env.source(["TYPESAFE_API_KEY"]) }) } },
    })

    const error = declarationError(() => createRuntimeRegistry(withTypesafeGatewayPreset?.server))
    const message = "[vitehub] Server Env key typesafeApiKey reads VITEHUB_TYPESAFE_API_KEY, and ViteHub already declares that variable as env.server.typesafe.apiKey. If the built-in declaration reads the value you need, remove typesafeApiKey and read useServerEnv(event).typesafe.apiKey. If typesafeApiKey has its own source or options for that value, move it to env.server.typesafe.apiKey. If it is a different value, rename typesafeApiKey."

    expect(error).toMatchObject({ code: "ENV_DECLARATION_INVALID", details: { path: "env.typesafeApiKey" }, message })
    expect(formatRuntimeDiagnosticError(error)).toContain(message)
  })

  it("keeps a custom source when the app moves its declaration to the built-in path", () => {
    const clash = hubEnv({
      server: { typesafeApiKey: env({ secret: true, source: env.source("PROJECT_TYPESAFE_KEY") }) },
    }).api.resolveDeclarations({
      [VITEHUB_ENV_SERVER]: { typesafe: { apiKey: env({ optional: true, secret: true, source: env.source(["TYPESAFE_API_KEY"]) }) } },
    })
    expect(declarationError(() => createRuntimeRegistry(clash?.server))).toMatchObject({ message: expect.stringContaining("move it to env.server.typesafe.apiKey") })

    const moved = hubEnv({
      server: { typesafe: { apiKey: env({ secret: true, source: env.source("PROJECT_TYPESAFE_KEY") }) } },
    }).api.resolveDeclarations({
      [VITEHUB_ENV_SERVER]: { typesafe: { apiKey: env({ optional: true, secret: true, source: env.source(["TYPESAFE_API_KEY"]) }) } },
    })
    const registry = createRuntimeRegistry(moved?.server)
    expect(resolveServerEnv<{ typesafe: { apiKey: { unseal: () => string } } }>(registry, cloudflareRequest({ PROJECT_TYPESAFE_KEY: "project-key" })).typesafe.apiKey.unseal()).toBe("project-key")
  })
})
