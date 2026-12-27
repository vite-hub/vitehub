import { betterAuth } from "better-auth"
import { admin, username } from "better-auth/plugins"
import { getAuthTables } from "better-auth/db"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { deriveViteHubSecret } from "@vite-hub/internal/secret"

import { defineAuth } from "../src/definition.ts"
import { resolveAuthOptions } from "../src/runtime-options.ts"
import type { AuthRuntimeContext } from "../src/types.ts"
import { requestEvent } from "./request-event.ts"
import { defineFixedAuth } from "./fixed-auth.ts"

describe("Auth option resolution", () => {
  it("rejects an invalid `components` returned by a Definition callback", () => {
    const definition = defineAuth(({ env }) => env.SIMPLE ? {} : { components: { prefix: " Custom" } })
    expect(() => resolveAuthOptions(definition).providerOptions).toThrow(expect.objectContaining({ code: "AUTH_COMPONENTS_INVALID" }))
  })

  it("keeps every nested option of the callback result", () => {
    const definition = defineAuth(() => ({ advanced: { cookiePrefix: "acme", trustedProxyHeaders: true } }))
    expect(resolveAuthOptions(definition).providerOptions.advanced).toMatchObject({ cookiePrefix: "acme", trustedProxyHeaders: true })
  })

  it("keeps the `uuid` ID strategy for the adapter, which compares it with the ID columns", () => {
    const database = Object.assign(() => { throw new Error("Adapter must not run") }, { vitehubDatabase: "default" })
    const definition = defineAuth(() => ({ database, advanced: { database: { generateId: "uuid" as const } } }))
    expect(resolveAuthOptions(definition).providerOptions.advanced?.database?.generateId).toBe("uuid")
  })

  it.each(["serial", false] as const)("rejects runtime ID strategy %s for owned text IDs", (generateId) => {
    const database = Object.assign(() => { throw new Error("Adapter must not run") }, { vitehubDatabase: "default" })
    const definition = defineAuth(() => ({ database, advanced: { database: { generateId } } }))
    expect(() => resolveAuthOptions(definition).providerOptions).toThrow(/text IDs/)
  })

  it("leaves additional fields and plugin columns to the adapter, which compares them with the Database", () => {
    const database = Object.assign(vi.fn(), { vitehubDatabase: "default" })
    const user = { additionalFields: { plan: { type: "string" as const } } }
    const plugins = [username()]
    for (const definition of [
      defineAuth({ database, user, plugins }),
      defineAuth(() => ({ database, user, plugins })),
    ]) {
      const { providerOptions } = resolveAuthOptions(definition)
      expect(providerOptions.user).toMatchObject(user)
      expect(providerOptions.plugins).toContain(plugins[0])
    }
    expect(database).not.toHaveBeenCalled()
  })

  it("adds no role field to the user table of an app without a plugin that declares one", () => {
    const database = Object.assign(vi.fn(), { vitehubDatabase: "default" })
    for (const options of [{ database }, { database: "memory" as const }]) {
      const { providerOptions } = resolveAuthOptions(defineFixedAuth(options))
      expect(getAuthTables(providerOptions).user?.fields).not.toHaveProperty("role")
    }
  })

  it.each([
    { user: { modelName: "users" } },
    { user: { fields: { email: "email_address" } } },
    { session: { fields: { userId: "owner" } } },
    { account: { modelName: "accounts" } },
    { verification: { fields: { value: "code" } } },
  ])("rejects schema remapping for owned tables: %j", (options) => {
    const database = Object.assign(vi.fn(), { vitehubDatabase: "default" })
    expect(() => resolveAuthOptions(defineAuth({ database, ...options })).providerOptions).toThrow(expect.objectContaining({ code: "AUTH_C0056" }))
    expect(database).not.toHaveBeenCalled()
  })

  it("rejects remapped plugin fields", () => {
    const database = Object.assign(vi.fn(), { vitehubDatabase: "default" })
    try {
      const plugins = [admin({ schema: { user: { fields: { role: "admin_role" } } } })]
      expect(() => resolveAuthOptions(defineAuth({ database, plugins })).providerOptions).toThrow(/user.role cannot map/)
    } finally {
      admin({ schema: { user: { fields: { role: "role" } } } })
    }
  })

  it("accepts identity schema mappings and the supported admin fields", () => {
    const database = Object.assign(vi.fn(), { vitehubDatabase: "default" })
    expect(resolveAuthOptions(defineAuth({ database, user: { modelName: "user", fields: { email: "email" } }, plugins: [admin()] })).providerOptions.database).toBe(database)
  })

  it("resolves one snapshot and projects provider options without repeating callbacks", () => {
    const request = new Request("https://auth.example.com/api/auth")
    const event = requestEvent(request)
    const env = vi.fn(() => ({ secret: "env-secret" }))
    const runtime = vi.fn(({ requestOrigin, env: values }: AuthRuntimeContext) => ({
      appName: "ViteHub",
      basePath: "/auth/",
      access: { routes: ["/private"] },
      baseURL: requestOrigin,
      secret: String(values.secret),
    }))
    const resolved = resolveAuthOptions(defineAuth(runtime), { request, event, env })

    expect(resolved.options).toMatchObject({ access: { routes: ["/private"] }, secret: "env-secret" })
    expect(resolved.requestRuntimeOptions).toMatchObject({ baseURL: "https://auth.example.com", trustedOrigins: ["https://auth.example.com"] })
    expect(resolved.providerOptions).toMatchObject({ appName: "ViteHub", basePath: "/auth", secret: "env-secret" })
    for (const name of ["access", "secondaryStorage"]) expect(resolved.providerOptions).not.toHaveProperty(name)
    expect(resolved.providerOptions.database).toBeTypeOf("function")
    expect(runtime).toHaveBeenCalledOnce()
    expect(env).toHaveBeenCalledExactlyOnceWith(event)
  })

  it("gives a Definition callback VITEHUB_PUBLIC_URL as requestOrigin, not the Host or forwarded headers", () => {
    vi.stubEnv("VITEHUB_PUBLIC_URL", "https://shop.example.com")
    try {
      const callback = vi.fn(({ requestOrigin }: AuthRuntimeContext) => ({ baseURL: requestOrigin, secret: "callback-secret", advanced: { trustedProxyHeaders: true } }))
      const request = new Request("http://10.0.0.5:3000/api/auth", { headers: { "x-forwarded-host": "evil.test", "x-forwarded-proto": "http" } })
      const resolved = resolveAuthOptions(defineAuth(callback), { request })
      expect(resolved.providerOptions.baseURL).toBe("https://shop.example.com")
      expect(callback).toHaveBeenCalledWith(expect.objectContaining({ requestOrigin: "https://shop.example.com" }))
    }
    finally {
      vi.unstubAllEnvs()
    }
  })

  it.each([
    { name: "a callback", definition: () => defineAuth(({ requestOrigin }) => ({ appName: requestOrigin })), appName: "https://shop.example.com" },
    { name: "static options", definition: () => defineAuth({ appName: "ViteHub" }), appName: "ViteHub" },
  ])("uses VITEHUB_PUBLIC_URL without a request for $name", ({ appName, definition }) => {
    vi.stubEnv("VITEHUB_PUBLIC_URL", "https://shop.example.com")
    try {
      expect(resolveAuthOptions(definition()).providerOptions).toMatchObject({ appName, baseURL: "https://shop.example.com" })
      expect(resolveAuthOptions(defineAuth(() => ({ baseURL: "https://auth.example.com" }))).providerOptions.baseURL).toBe("https://auth.example.com")
    }
    finally {
      vi.unstubAllEnvs()
    }
  })

  it("keeps static request origins and avoids loading unused runtime environment", () => {
    const env = vi.fn(() => { throw new Error("Unused environment must not load") })
    const definition = defineAuth({ appName: "ViteHub", trustedOrigins: ["https://trusted.example.com"] })
    const request = new Request("https://request.example.com/api/auth")
    const resolved = resolveAuthOptions(definition, { request, env })

    expect(resolved.requestRuntimeOptions).toEqual({ baseURL: "https://request.example.com" })
    expect(resolved.providerOptions.trustedOrigins).toEqual(["https://trusted.example.com"])
    expect(env).not.toHaveBeenCalled()
  })

  it.each([
    { name: "a callback", definition: () => defineAuth(() => ({ database: { name: "auth", dedicated: true } }) as never) },
    { name: "a callback with `true`", definition: () => defineAuth(() => ({ database: true }) as never) },
  ])("rejects database placement from $name instead of using memory", ({ definition }) => {
    expect(() => resolveAuthOptions(definition()).providerOptions).toThrow(expect.objectContaining({
      code: "AUTH_C0061",
      fix: expect.stringContaining("authDatabase()"),
    }))
  })

  describe("memory store outside a development server", () => {
    afterEach(() => {
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
    })

    function buildRuntime() {
      vi.stubGlobal("__VITEHUB_AUTH_DEV__", false)
      vi.stubEnv("NODE_ENV", "production")
      vi.stubEnv("VITEHUB_SECRET", "s".repeat(32))
    }

    it.each([
      { name: "static options", definition: () => defineAuth({ appName: "ViteHub" }) },
      { name: "a callback", definition: () => defineAuth(() => ({ appName: "ViteHub" })) },
    ])("rejects a Definition without database from $name", ({ definition }) => {
      buildRuntime()
      expect(() => resolveAuthOptions(definition()).providerOptions).toThrow(expect.objectContaining({
        code: "AUTH_C0063",
        fix: expect.stringContaining("authDatabase()"),
      }))
    })

    it.each([
      { name: "static options", definition: () => defineAuth({ appName: "ViteHub", database: "memory" }) },
      { name: "a callback", definition: () => defineAuth(() => ({ appName: "ViteHub", database: "memory" as const })) },
    ])("keeps users in memory with database: \"memory\" from $name", ({ definition }) => {
      buildRuntime()
      const database = resolveAuthOptions(definition()).providerOptions.database
      expect(database).toBeTypeOf("function")
    })

    it("keeps the implicit memory store on a development server", () => {
      vi.stubGlobal("__VITEHUB_AUTH_DEV__", true)
      expect(resolveAuthOptions(defineAuth({ appName: "ViteHub" })).providerOptions.database).toBeTypeOf("function")
    })
  })

  it.each([true, { store: "auth" }])("rejects secondary storage placement %j", (secondaryStorage) => {
    const definition = defineAuth(() => ({ secondaryStorage }) as never)
    expect(() => resolveAuthOptions(definition).providerOptions).toThrow(expect.objectContaining({ code: "AUTH_C0062" }))
  })

  it("preserves runtime placement objects with inherited metadata names", () => {
    const database = Object.create({ name: "adapter-name" })
    const secondaryStorage = Object.create({ store: "adapter-store" })
    const definition = defineAuth(() => ({ appName: "ViteHub", database, secondaryStorage }))

    const options = resolveAuthOptions(definition).providerOptions
    expect(options.database).toBe(database)
    expect(options.secondaryStorage).toBe(secondaryStorage)
  })

  it("does not treat inherited trusted origins as a static configuration", () => {
    const options = Object.create({ trustedOrigins: ["https://inherited.example.com"] }) as { appName: string }
    options.appName = "ViteHub"
    const resolved = resolveAuthOptions(defineAuth(options), { request: new Request("https://request.example.com/api/auth") })

    expect(resolved.requestRuntimeOptions).toEqual({
      baseURL: "https://request.example.com",
      trustedOrigins: ["https://request.example.com"],
    })
    expect(resolved.providerOptions.trustedOrigins).toEqual(["https://request.example.com"])
  })

  it("reads static metadata only when full or provider options are needed", () => {
    const appName = vi.fn(() => "ViteHub")
    const definition = defineAuth({ appName: "ViteHub" })
    Object.defineProperty(definition.options, "appName", { enumerable: true, get: appName })
    const resolved = resolveAuthOptions(definition, { request: new Request("https://request.example.com/api/auth") })

    expect(resolved.requestRuntimeOptions).toEqual({
      baseURL: "https://request.example.com",
      trustedOrigins: ["https://request.example.com"],
    })
    expect(appName).not.toHaveBeenCalled()
    expect(resolved.options.appName).toBe("ViteHub")
    expect(resolved.providerOptions.appName).toBe("ViteHub")
    expect(resolved.providerOptions.appName).toBe("ViteHub")
    expect(appName).toHaveBeenCalledOnce()
  })

  it("computes static providerKey without re-walking plugins and invalidates when origin or env changes", () => {
    const definition = defineAuth({ appName: "ViteHub", plugins: [admin(), username()] })
    const keyFor = (url: string, cfEnv?: Record<string, unknown>) => {
      const req = new Request(url)
      const event = cfEnv ? requestEvent(req, cfEnv) : undefined
      return resolveAuthOptions(definition, { request: req, event }).providerKey
    }

    const first = keyFor("https://app.example/one")
    expect(first).toBeDefined()
    expect(keyFor("https://app.example/two")).toBe(first)
    expect(keyFor("https://other.example/one")).not.toBe(first)

    vi.stubEnv("BETTER_AUTH_SECRET", "first-secret-at-least-32-characters")
    try {
      const withSecretA = keyFor("https://app.example/one")
      expect(withSecretA).not.toBe(first)
      expect(keyFor("https://app.example/two")).toBe(withSecretA)

      vi.stubEnv("BETTER_AUTH_SECRET", "second-secret-at-least-32-characters")
      const withSecretB = keyFor("https://app.example/one")
      expect(withSecretB).not.toBe(withSecretA)

      const withCfOverride = keyFor("https://app.example/one", { BETTER_AUTH_SECRET: "cf-secret-at-least-32-characters!!" })
      expect(withCfOverride).not.toBe(withSecretB)
      expect(keyFor("https://app.example/two", { BETTER_AUTH_SECRET: "cf-secret-at-least-32-characters!!" })).toBe(withCfOverride)
    }
    finally {
      vi.unstubAllEnvs()
    }
  })
})

describe("Better Auth secret from VITEHUB_SECRET", () => {
  const root = "r".repeat(16) + "o".repeat(16) + "ot-secret"
  const definition = defineAuth({ appName: "ViteHub" })

  beforeEach(() => {
    for (const name of ["VITEHUB_SECRET", "NUXT_APP_SECRET", "BETTER_AUTH_SECRET", "BETTER_AUTH_SECRETS", "AUTH_SECRET"]) vi.stubEnv(name, undefined)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it("ignores NUXT_APP_SECRET and reads Cloudflare bindings of the event", async () => {
    vi.stubEnv("NUXT_APP_SECRET", root)
    expect(resolveAuthOptions(definition).providerOptions.secret).not.toBe(await deriveViteHubSecret(root, "vitehub:auth"))
    vi.stubEnv("NUXT_APP_SECRET", undefined)

    const other = `${root}-cloudflare`
    const event = requestEvent(new Request("https://app.example.com/api/auth"), { VITEHUB_SECRET: other })
    const resolved = resolveAuthOptions(definition, { request: event["~standard"].req, event })
    expect(resolved.providerOptions.secret).toBe(await deriveViteHubSecret(other, "vitehub:auth"))
  })

  it("keeps an explicit secret, secrets, or Better Auth environment secret", () => {
    vi.stubEnv("VITEHUB_SECRET", root)
    expect(resolveAuthOptions(defineAuth(() => ({ secret: "explicit" }))).providerOptions.secret).toBe("explicit")
    expect(resolveAuthOptions(defineAuth(() => ({ secret: "" }))).providerOptions.secret).toBe("")
    const secrets = [{ version: 1, value: "rotated" }]
    expect(resolveAuthOptions(defineAuth(() => ({ secrets }))).providerOptions).not.toHaveProperty("secret")
    for (const name of ["BETTER_AUTH_SECRET", "AUTH_SECRET"]) {
      vi.stubEnv(name, "from-better-auth-env")
      expect(resolveAuthOptions(definition).providerOptions.secret).toBe("from-better-auth-env")
      vi.stubEnv(name, undefined)
    }
    vi.stubEnv("BETTER_AUTH_SECRETS", "1:from-better-auth-env")
    expect(resolveAuthOptions(definition).providerOptions.secrets).toEqual([{ version: 1, value: "from-better-auth-env" }])
  })

  it("leaves the secret to Better Auth without a root secret, and rejects a short one", () => {
    expect(resolveAuthOptions(definition).providerOptions).not.toHaveProperty("secret")
    vi.stubEnv("VITEHUB_SECRET", "short")
    expect(() => resolveAuthOptions(definition).providerOptions).toThrow(expect.objectContaining({ code: "AUTH_R0016" }))
  })

  it("fails a build without any secret, also without NODE_ENV", () => {
    vi.stubGlobal("__VITEHUB_AUTH_DEV__", false)
    vi.stubEnv("NODE_ENV", undefined)
    const definition = defineAuth({ appName: "ViteHub", database: "memory" })
    expect(() => resolveAuthOptions(definition).providerOptions).toThrow(expect.objectContaining({ code: "AUTH_SECRET_MISSING" }))
    expect(resolveAuthOptions(defineAuth(() => ({ database: "memory" as const, secret: "explicit" }))).providerOptions.secret).toBe("explicit")
    const request = new Request("https://app.example.com/api/auth")
    const event = requestEvent(request, { VITEHUB_SECRET: root })
    expect(resolveAuthOptions(definition, { request, event }).providerOptions.secret).toMatch(/^[0-9a-f]{64}$/)
  })

  it.each([{ secret: "" }, { secret: undefined }, { secrets: undefined }])("rejects an unset Definition secret in a build: %o", async (options) => {
    vi.stubGlobal("__VITEHUB_AUTH_DEV__", false)
    vi.stubEnv("NODE_ENV", undefined)
    const definition = defineAuth(() => ({ database: "memory" as const, ...options }))
    await expect(async () => betterAuth(resolveAuthOptions(definition).providerOptions).$context)
      .rejects.toMatchObject({ code: "AUTH_SECRET_MISSING" })
    vi.stubEnv("VITEHUB_SECRET", root)
    const context = await betterAuth(resolveAuthOptions(definition).providerOptions).$context
    expect(context.secret).toBe(await deriveViteHubSecret(root, "vitehub:auth"))
  })

  it.each(["BETTER_AUTH_SECRET", "AUTH_SECRET", "BETTER_AUTH_SECRETS"])("passes the binding-only %s to Better Auth", async (name) => {
    vi.stubGlobal("__VITEHUB_AUTH_DEV__", false)
    vi.stubEnv("NODE_ENV", undefined)
    const definition = defineAuth({ database: "memory" })
    const request = new Request("https://app.example.com/api/auth")
    const event = requestEvent(request, { [name]: name === "BETTER_AUTH_SECRETS" ? `2:${root},1:previous-key` : root })
    const context = await betterAuth(resolveAuthOptions(definition, { request, event }).providerOptions).$context
    expect(context.secret).toBe(root)
    if (name === "BETTER_AUTH_SECRETS") {
      expect(context.secretConfig).toMatchObject({ currentVersion: 2, keys: new Map([[2, root], [1, "previous-key"]]) })
    }
  })

  it("rejects the public default even when configured for rotation", () => {
    vi.stubGlobal("__VITEHUB_AUTH_DEV__", false)
    vi.stubEnv("BETTER_AUTH_SECRETS", `2:${root},1:better-auth-secret-12345678901234567890`)
    const definition = defineAuth({ database: "memory" })
    expect(() => resolveAuthOptions(definition).providerOptions).toThrow(expect.objectContaining({ code: "AUTH_SECRET_MISSING" }))
  })
})
