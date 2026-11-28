import { formatRuntimeDiagnosticError } from "@vite-hub/runtime"
import { VITEHUB_ENV_SERVER } from "@vite-hub/internal/build/vite"
import { describe, expect, it } from "vitest"

import { createRuntimeRegistry } from "../src/core/resolve.ts"
import { env, hubEnv } from "../src/vite.ts"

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
    const message = "[vitehub] Server Env key typesafeApiKey reads VITEHUB_TYPESAFE_API_KEY, and ViteHub already declares that variable as env.server.typesafe.apiKey. Remove typesafeApiKey from env.server, and read useServerEnv(event).typesafe.apiKey."

    expect(error).toMatchObject({ code: "ENV_DECLARATION_INVALID", details: { path: "env.typesafeApiKey" }, message })
    expect(formatRuntimeDiagnosticError(error)).toContain(message)
  })
})
