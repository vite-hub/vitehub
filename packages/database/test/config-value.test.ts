import { describe, expect, it } from "vitest"

import { createRuntimeEnvConfigValue, renderConfigValueExpression } from "../src/config-value.ts"

describe("database config values", () => {
  it("renders env-backed config with blank-value fallbacks", () => {
    const expression = renderConfigValueExpression(createRuntimeEnvConfigValue([
      "VITEHUB_PRIMARY_DATABASE_URL",
      "VITEHUB_FALLBACK_DATABASE_URL",
    ], "file:.vitehub/data/database/sqlite.db"))!
    const read = (env: Record<string, string>) => new Function("process", `return ${expression}`)({ env }) as string

    expect(read({ VITEHUB_PRIMARY_DATABASE_URL: "libsql://primary" })).toBe("libsql://primary")
    expect(read({ VITEHUB_FALLBACK_DATABASE_URL: "libsql://fallback", VITEHUB_PRIMARY_DATABASE_URL: "" })).toBe("libsql://fallback")
    expect(read({})).toBe("file:.vitehub/data/database/sqlite.db")
  })
})
