import { readFileSync } from "node:fs"

import { describe, expect, it } from "vitest"

import { verifyBuiltPackageExports } from "../../internal/test-utils/built-package-exports.js"

const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  exports: Record<string, unknown>
}

describe("@vite-hub/auth package contract", () => {
  it("exposes only the documented public entrypoints", () => {
    expect(Object.keys(packageJson.exports).sort()).toEqual([
      ".",
      "./abilities",
      "./agent",
      "./cli",
      "./console",
      "./console-runtime",
      "./database",
      "./forward",
      "./internal/server",
      "./mcp",
      "./nuxt",
      "./package.json",
      "./presets",
      "./react",
      "./runtime/console",
      "./runtime/server",
      "./schema",
      "./server",
      "./svelte",
      "./test",
      "./vite",
      "./vue",
    ])
  })

  it("exposes only the documented server API", async () => {
    expect(Object.keys(await import("../src/server.ts")).sort()).toEqual([
      "AbilityError",
      "aggregateAuthEvents",
      "authMiddleware",
      "browserSession",
      "can",
      "checkAuthMember",
      "checkCaller",
      "createAuthHandler",
      "default",
      "getAuthConsoleForRequest",
      "getAuthEvents",
      "handleAuth",
      "hasAuthMembers",
      "listAuthEvents",
      "requireAbility",
      "requireAuth",
      "requireAuthorization",
      "requireCaller",
      "signOut",
      "useAuth",
      "withAnonymousAuthorization",
      "withAuth",
      "withAuthorization",
    ])
  })

  it.each([
    ".",
    "./agent",
    "./cli",
    "./console",
    "./console-runtime",
    "./database",
    "./forward",
    "./internal/server",
    "./mcp",
    "./nuxt",
    "./presets",
    "./runtime/console",
    "./runtime/server",
    "./schema",
    "./server",
    "./test",
    "./vue",
    "./vite",
  ])("loads documented export %s from the built package", async (entry) => {
    await verifyBuiltPackageExports(new URL("../", import.meta.url), "@vite-hub/auth", [entry])
  })
})
