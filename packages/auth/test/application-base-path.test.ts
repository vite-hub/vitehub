import { memoryAdapter } from "better-auth/adapters/memory"
import { nitro } from "nitro/vite"
import { mergeConfig, resolveConfig } from "vite"
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { assertNoCachedAccessRoutes } from "../src/access-route-cache.ts"
import { defineAuth } from "../src/index.ts"
import hubAuthNuxt from "../src/nuxt.ts"
import { resolveAuthOptions } from "../src/runtime-options.ts"
import { createAuthAccessHandler, handleAuthRequest, resetAuth, withAuth } from "../src/internal/server.ts"
import { createAuthNitroConfig, hubAuth } from "../src/vite.ts"
import { defineFixedAuth } from "./fixed-auth.ts"
import { cookieHeader, memoryTables } from "./support/http.ts"
import { tempDir, writeAuthFile } from "./support/temp-dir.ts"

const secret = "abcdefghijklmnopqrstuvwxyz0123456789"

afterEach(() => {
  resetAuth()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.resetModules()
})

async function createProject(): Promise<string> {
  const root = await tempDir("vitehub-auth-base-")
  await writeAuthFile(root)
  return root
}

describe("Auth below an application base path", () => {
  it("serves Better Auth routes and sessions below Nuxt app.baseURL without a configured baseURL", async () => {
    vi.stubGlobal("__VITEHUB_AUTH_APP_BASE_URL__", "/app/")
    const definition = defineFixedAuth({
      appName: "ViteHub",
      emailAndPassword: { enabled: true },
      database: memoryAdapter(memoryTables()),
      secret,
    })
    const origin = "https://example.com"
    const headers = { "content-type": "application/json", origin }

    expect(resolveAuthOptions(definition, { request: new Request(`${origin}/app/api/auth/ok`) }).providerOptions.basePath).toBe("/app/api/auth")
    expect((await handleAuthRequest(definition, new Request(`${origin}/app/api/auth/ok`))).status).toBe(200)
    const signUp = await handleAuthRequest(definition, new Request(`${origin}/app/api/auth/sign-up/email`, {
      body: JSON.stringify({ email: "base@example.com", name: "Base", password: "passwordpassword" }),
      headers,
      method: "POST",
    }))
    expect(signUp.status).toBe(200)
    const signIn = await handleAuthRequest(definition, new Request(`${origin}/app/api/auth/sign-in/email`, {
      body: JSON.stringify({ email: "base@example.com", password: "passwordpassword" }),
      headers,
      method: "POST",
    }))
    expect(signIn.status).toBe(200)
    const cookie = cookieHeader(signIn)
    const session = await handleAuthRequest(definition, new Request(`${origin}/app/api/auth/get-session`, { headers: { cookie } }))
    expect(await session.json()).toMatchObject({ user: { email: "base@example.com" } })
  })

  it("mounts the default Auth route below a matching application base segment", async () => {
    vi.stubGlobal("__VITEHUB_AUTH_APP_BASE_URL__", "/api/")
    const definition = defineFixedAuth({ access: { routes: ["/**"] }, appName: "ViteHub", database: memoryAdapter(memoryTables()), secret })
    const request = new Request("https://example.com/api/api/auth/ok")
    expect(resolveAuthOptions(definition, { request }).providerOptions.basePath).toBe("/api/api/auth")
    const guard = createAuthAccessHandler([{ route: "/**" }], definition, ["/api/auth/**"])
    expect(await guard(request)).toBeUndefined()
    expect((await guard(new Request("https://example.com/api/auth/private")))?.status).toBe(401)
    expect((await handleAuthRequest(definition, request)).status).toBe(200)
  })

  it("preserves a manually mounted Auth exception without exposing the doubled path", async () => {
    vi.stubGlobal("__VITEHUB_AUTH_APP_BASE_URL__", "/app/")
    vi.stubGlobal("__VITEHUB_AUTH_MOUNT_ROUTE__", false)
    const routes = [{ route: "/**" }]
    const publicRoutes = ["/app/auth/**"]
    const definition = defineFixedAuth({ access: { routes: ["/**"] }, appName: "ViteHub", basePath: "/app/auth", route: false, secret })
    const guard = createAuthAccessHandler(routes, definition, publicRoutes)
    expect(await guard(new Request("https://example.com/app/auth/ok"))).toBeUndefined()
    expect((await guard(new Request("https://example.com/app/app/auth/private")))?.status).toBe(401)
    await expect(assertNoCachedAccessRoutes(routes, { "/auth/ok": { cache: { maxAge: 60 } } }, "/app/", publicRoutes, false)).resolves.toBeUndefined()
    await expect(assertNoCachedAccessRoutes(routes, { "/app/auth/private": { cache: { maxAge: 60 } } }, "/app/", publicRoutes, false)).rejects.toThrow(/access.routes/)
  })

  it("keeps private routes guarded when the custom Auth route equals the application base", async () => {
    const root = await tempDir("vitehub-auth-custom-base-")
    await writeAuthFile(root, ["  database: 'memory',", "  basePath: '/auth',", "  access: { routes: ['/**'] },"])
    const nitro = createAuthNitroConfig(hubAuth(), { nitro: { baseURL: "/auth/" }, projectRoot: root })
    expect(nitro.replace).toMatchObject({ __VITEHUB_AUTH_MOUNT_ROUTE__: JSON.stringify("/auth") })
    vi.stubGlobal("__VITEHUB_AUTH_APP_BASE_URL__", "/auth/")
    vi.stubGlobal("__VITEHUB_AUTH_MOUNT_ROUTE__", "/auth")
    const definition = defineFixedAuth({ access: { routes: ["/**"] }, appName: "ViteHub", basePath: "/auth", secret })
    expect(resolveAuthOptions(definition).providerOptions.basePath).toBe("/auth/auth")
    const guard = createAuthAccessHandler([{ route: "/**" }], definition, ["/auth/**"])
    expect(await guard(new Request("https://example.com/auth/auth/ok"))).toBeUndefined()
    expect((await guard(new Request("https://example.com/auth/private")))?.status).toBe(401)
  })

  it("starts provider sign-in with callbacks below the application base path", async () => {
    vi.stubGlobal("__VITEHUB_AUTH_APP_BASE_URL__", "/app/")
    const definition = defineFixedAuth({
      access: { signIn: { provider: "github" } },
      appName: "ViteHub",
      secret, socialProviders: { github: { clientId: "github-client", clientSecret: "github-secret" } },
    })

    const response = await withAuth(() => undefined, definition)(new Request("https://example.com/app/dashboard", {
      headers: { accept: "text/html" },
    }))

    expect(response?.status).toBe(302)
    const location = new URL(response?.headers.get("location") ?? "")
    expect(location.origin).toBe("https://github.com")
    expect(location.searchParams.get("redirect_uri")).toBe("https://example.com/app/api/auth/callback/github")
  })

  it("matches access routes below the application base path", async () => {
    vi.stubGlobal("__VITEHUB_AUTH_APP_BASE_URL__", "/app/")
    const definition = defineFixedAuth({ access: { routes: ["/private/**"] }, appName: "ViteHub", secret })
    const access = createAuthAccessHandler([{ route: "/private/**" }], definition)

    expect((await access(new Request("https://example.com/app/private/page")))?.status).toBe(401)
    expect(await access(new Request("https://example.com/app/public"))).toBeUndefined()
  })

  it("matches recursive root access routes below the application base path", async () => {
    vi.stubGlobal("__VITEHUB_AUTH_APP_BASE_URL__", "/app/")
    const definition = defineFixedAuth({ access: { routes: ["/**"] }, appName: "ViteHub", secret })
    const access = createAuthAccessHandler([{ route: "/**" }], definition)

    expect((await access(new Request("https://example.com/app/private")))?.status).toBe(401)
    expect(await access(new Request("https://example.com/public"))).toBeUndefined()
  })

  it("guards the base path with and without its trailing slash for exact root access routes", async () => {
    vi.stubGlobal("__VITEHUB_AUTH_APP_BASE_URL__", "/app/")
    const definition = defineFixedAuth({ access: { routes: ["/"] }, appName: "ViteHub", secret })
    const access = createAuthAccessHandler([{ route: "/" }], definition)

    expect((await access(new Request("https://example.com/app/")))?.status).toBe(401)
    expect((await access(new Request("https://example.com/app")))?.status).toBe(401)
    expect(await access(new Request("https://example.com/app/page"))).toBeUndefined()
  })

  it("keeps a base path that already includes the application base path", () => {
    vi.stubGlobal("__VITEHUB_AUTH_APP_BASE_URL__", "/app/")
    const definition = defineAuth({ appName: "Console", basePath: "/app/_vitehub/api/auth" })

    expect(resolveAuthOptions(definition).providerOptions.basePath).toBe("/app/_vitehub/api/auth")
  })

  it("keeps root paths when no application base path is configured", () => {
    expect(resolveAuthOptions(defineAuth({ appName: "ViteHub" })).providerOptions.basePath).toBe("/api/auth")
  })

  it("sends default Vue client requests below the application base path", async () => {
    vi.stubGlobal("__VITEHUB_AUTH_APP_BASE_URL__", "/app/")
    const fetch = vi.fn(async () => Response.json(null))
    vi.stubGlobal("fetch", fetch)
    vi.stubGlobal("window", { location: new URL("https://example.com/app/") })
    const { authClient } = await import("../src/vue.ts")

    await authClient.getSession()

    expect(String((fetch.mock.calls[0] as unknown[])[0])).toBe("https://example.com/app/api/auth/get-session")
  })

  it("passes Nitro baseURL to Auth server code and the Vite client", async () => {
    const root = await createProject()
    const plugin = hubAuth()
    const input = { root, nitro: { baseURL: "/app/" } }
    const config = mergeConfig(input, (plugin.config as unknown as (config: typeof input) => Record<string, unknown>)(input))

    expect(config).toMatchObject({
      define: { __VITEHUB_AUTH_APP_BASE_URL__: JSON.stringify("/app/") },
      nitro: { replace: { __VITEHUB_AUTH_APP_BASE_URL__: JSON.stringify("/app/") } },
    })
    expect(createAuthNitroConfig(hubAuth(), { nitro: { baseURL: "/app/", replace: { KEEP: "1" } }, projectRoot: root })).toMatchObject({
      replace: { KEEP: "1", __VITEHUB_AUTH_APP_BASE_URL__: JSON.stringify("/app/") },
    })
  })

  it("reads the Vite base as the Nitro base path, as the Nitro Vite plugin sets it", async () => {
    const root = await createProject()
    const input = { base: "/app/", root }
    const config = (hubAuth().config as unknown as (config: typeof input) => { define?: unknown })(input)
    const nitro = (input as typeof input & { nitro?: { replace?: unknown } }).nitro

    expect(config.define).toEqual({ __VITEHUB_AUTH_DEV__: "false", __VITEHUB_AUTH_APP_BASE_URL__: JSON.stringify("/app") })
    expect(nitro?.replace).toEqual({ __VITEHUB_AUTH_DEV__: "false", __VITEHUB_AUTH_APP_BASE_URL__: JSON.stringify("/app") })
  })

  it("guards root routes when Nitro overrides the Vite asset base", async () => {
    const root = await tempDir("vitehub-auth-override-")
    await writeAuthFile(root, ["  database: 'memory',", "  access: { routes: ['/private/**'] },"])
    const auth = hubAuth()
    let serverBase: () => unknown = () => undefined
    const config = await resolveConfig({
      root,
      base: "/assets/",
      configFile: false,
      plugins: [auth, nitro({
        baseURL: "/",
        modules: [instance => {
          serverBase = () => instance.options.replace.__VITEHUB_AUTH_APP_BASE_URL__
          onTestFinished(() => instance.close())
        }],
      })],
    }, "build")

    expect(config.environments.client.define?.__VITEHUB_AUTH_APP_BASE_URL__).toBe(JSON.stringify("/"))
    expect(serverBase()).toBe(JSON.stringify("/"))
    vi.stubGlobal("__VITEHUB_AUTH_APP_BASE_URL__", JSON.parse(String(serverBase())))
    const definition = defineFixedAuth({ access: { routes: ["/private/**"] }, appName: "ViteHub", secret })
    const access = createAuthAccessHandler([{ route: "/private/**" }], definition)
    expect((await access(new Request("https://example.com/private/page")))?.status).toBe(401)
  })

  it("reads NITRO_APP_BASE_URL before the Vite base, and nitro.baseURL before both", async () => {
    const root = await createProject()
    vi.stubEnv("NITRO_APP_BASE_URL", "/env/")
    const fromEnv = (hubAuth().config as unknown as (config: { base: string, root: string }) => { define?: Record<string, string> })({ base: "/app/", root })
    const fromNitro = (hubAuth().config as unknown as (config: { base: string, nitro: { baseURL: string }, root: string }) => { define?: Record<string, string> })({ base: "/app/", nitro: { baseURL: "/nitro/" }, root })

    expect(fromEnv.define?.__VITEHUB_AUTH_APP_BASE_URL__).toBe(JSON.stringify("/env"))
    expect(fromNitro.define?.__VITEHUB_AUTH_APP_BASE_URL__).toBe(JSON.stringify("/nitro/"))
  })

  it("ignores a Vite base that is a CDN URL, because Nitro serves Auth at the root then", async () => {
    const root = await createProject()
    const config = (hubAuth().config as unknown as (config: { base: string, root: string }) => { define?: unknown })({ base: "https://cdn.example/app/", root })

    expect(config.define).toEqual({ __VITEHUB_AUTH_DEV__: "false" })
  })

  it("keeps the Nuxt application base when Nuxt hands the asset base to Vite as base", async () => {
    const root = await createProject()
    const run = (input: { base: string, root: string, __vitehubAppBaseURL: string }) => (hubAuth().config as unknown as (config: typeof input) => { define?: Record<string, string> })(input).define
    vi.stubEnv("NITRO_APP_BASE_URL", "/env/")
    const rootApp = run({ base: "/_nuxt/", root, __vitehubAppBaseURL: "/" })
    const nestedApp = run({ base: "/app/_nuxt/", root, __vitehubAppBaseURL: "/app/" })

    expect(rootApp).toEqual({ __VITEHUB_AUTH_DEV__: "false" })
    expect(nestedApp).toEqual({ __VITEHUB_AUTH_DEV__: "false", __VITEHUB_AUTH_APP_BASE_URL__: JSON.stringify("/app") })
  })

  it("marks the server bundle of a dev server for the limiter", async () => {
    const root = await createProject()
    const input = { root }
    const config = (hubAuth().config as unknown as (config: typeof input, env: { command: "serve" }) => { define?: unknown })(input, { command: "serve" })
    const nitro = (input as typeof input & { nitro?: { replace?: unknown } }).nitro

    expect(config.define).toEqual({ __VITEHUB_AUTH_DEV__: "true" })
    expect(nitro?.replace).toEqual({ __VITEHUB_AUTH_DEV__: "true" })
    expect(createAuthNitroConfig(hubAuth(), { nitro: { dev: true }, projectRoot: root })).toMatchObject({ replace: { __VITEHUB_AUTH_DEV__: "true" } })
    expect(createAuthNitroConfig(hubAuth(), { nitro: { dev: false }, projectRoot: root })).toMatchObject({ replace: { __VITEHUB_AUTH_DEV__: "false" } })
  })

  it("defines Nuxt app.baseURL for the default Vue client", () => {
    const nuxt = { options: { app: { baseURL: "/app/" }, rootDir: "/tmp/vitehub-auth-base-nuxt", vite: { define: { KEEP: "1" } } } }
    hubAuthNuxt({ env: false, nitro: false }, nuxt)

    expect(nuxt.options.vite.define).toEqual({ KEEP: "1", __VITEHUB_AUTH_APP_BASE_URL__: JSON.stringify("/app/") })
  })

  it("tells the Vite plugin the Nuxt application base from the standalone module", () => {
    const nuxt = { options: { app: { baseURL: "/app/" }, rootDir: "/tmp/vitehub-auth-base-nuxt", vite: {} as Record<string, unknown> } }
    hubAuthNuxt({ env: false, nitro: false }, nuxt)

    expect(nuxt.options.vite.__vitehubAppBaseURL).toBe("/app/")
  })
})
