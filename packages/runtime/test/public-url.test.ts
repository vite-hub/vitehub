import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { configuredAppOrigin, configuredPublicOrigins, consoleInvocationUrl, registerPublicUrlAgentName, resetPublicUrlAgentNames, resolvePublicUrl } from "../src/public-url.ts"

describe("public URL", () => {
  beforeEach(() => {
    vi.stubEnv("VERCEL_ENV", undefined)
    vi.stubEnv("VITEHUB_PUBLIC_URL", undefined)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    resetPublicUrlAgentNames()
  })

  it("reads each request binding unless a development global is installed", async () => {
    const first = { url: "http://localhost/", runtime: { cloudflare: { env: { VITEHUB_PUBLIC_URL: "https://first.example.com" } } } }
    const second = { url: "http://localhost/", runtime: { cloudflare: { env: { VITEHUB_PUBLIC_URL: "https://second.example.com" } } } }
    expect(configuredAppOrigin(first)).toBe("https://first.example.com")
    expect(configuredAppOrigin(second)).toBe("https://second.example.com")
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", {})
    expect(configuredAppOrigin(first)).toBeUndefined()
    vi.resetModules()
    const runtime = await import("../src/public-url.ts")
    expect(runtime.configuredAppOrigin(first)).toBeUndefined()
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { agents: { one: "https://a.example.com", two: "https://a.example.com" } })
    expect(runtime.configuredAppOrigin(first)).toBe("https://a.example.com")
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { agents: { one: "https://a.example.com", two: "https://b.example.com" } })
    expect(runtime.configuredAppOrigin(first)).toBeUndefined()
    vi.unstubAllGlobals()
    expect(runtime.configuredAppOrigin(second)).toBe("https://second.example.com")
  })

  it("lists the configured origins", () => {
    expect(configuredPublicOrigins()).toEqual([])
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { url: "https://shop.example.com" })
    expect(configuredPublicOrigins()).toEqual(["https://shop.example.com"])
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { agents: { bot: "https://a.example.com", helper: "https://a.example.com", support: "https://b.example.com" } })
    expect(configuredPublicOrigins()).toEqual(["https://a.example.com", "https://b.example.com"])
  })

  it("falls back to the request origin when no public URL is configured", () => {
    expect(resolvePublicUrl({ agentName: "bot" })).toBeUndefined()
    expect(resolvePublicUrl({ agentName: "bot", request: { url: "http://localhost:3000/api" } })).toBe("http://localhost:3000")
  })

  it("uses the Vercel deployment URL outside a request when no public URL is configured", () => {
    vi.stubEnv("VERCEL_ENV", "preview")
    vi.stubEnv("VERCEL_URL", "shop-git-feat-acme.vercel.app")
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "shop.example.com")
    expect(resolvePublicUrl()).toBe("https://shop-git-feat-acme.vercel.app")
    expect(resolvePublicUrl({ agentName: "bot" })).toBe("https://shop-git-feat-acme.vercel.app")
    expect(resolvePublicUrl({ request: { url: "https://shop-alias.vercel.app/api" } })).toBe("https://shop-alias.vercel.app")
    expect(resolvePublicUrl({ configuredOnly: true })).toBeUndefined()
    vi.stubEnv("VERCEL_ENV", "production")
    vi.stubEnv("VERCEL_URL", "shop-new-acme.vercel.app")
    expect(resolvePublicUrl()).toBe("https://shop-new-acme.vercel.app")
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { url: "https://www.shop.example.com" })
    expect(resolvePublicUrl()).toBe("https://www.shop.example.com")
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { agents: { bot: "https://agent.example.com" } })
    expect(resolvePublicUrl({ agentName: "other" })).toBeUndefined()
    vi.unstubAllGlobals()
    vi.stubEnv("VERCEL_ENV", "development")
    expect(resolvePublicUrl()).toBeUndefined()
  })

  it("does not use the production alias when deployment variables are missing", () => {
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "shop.example.com")
    vi.stubEnv("VERCEL_ENV", "production")
    vi.stubEnv("VERCEL_URL", undefined)
    expect(resolvePublicUrl()).toBeUndefined()
    vi.stubEnv("VERCEL_URL", "shop-new-acme.vercel.app")
    vi.stubEnv("VERCEL_ENV", undefined)
    expect(resolvePublicUrl()).toBeUndefined()
  })

  it("can require a configured origin without trusting the request authority", () => {
    const resolve = (url: string) => resolvePublicUrl({ configuredOnly: true, request: { url } })
    expect(resolve("https://preview.example.com/rpc")).toBeUndefined()
    expect(resolve("http://10.0.0.1/rpc")).toBeUndefined()
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { url: "https://production.example.com" })
    expect(resolve("https://preview.example.com/rpc")).toBe("https://production.example.com")
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { agents: { bot: "https://production.example.com" } })
    expect(resolve("http://production.example.com/rpc")).toBe("https://production.example.com")
    expect(resolve("https://preview.example.com/rpc")).toBe("https://production.example.com")
    expect(resolve("http://10.0.0.1/rpc")).toBe("https://production.example.com")
  })

  it("reads VITEHUB_PUBLIC_URL from the server env when the build sets no publicUrl", () => {
    vi.stubEnv("VITEHUB_PUBLIC_URL", "https://shop.example.com/")
    expect(configuredPublicOrigins()).toEqual(["https://shop.example.com"])
    expect(resolvePublicUrl()).toBe("https://shop.example.com")
    expect(resolvePublicUrl({ agentName: "bot", configuredOnly: true, request: { url: "http://10.0.0.1:3000/rpc" } })).toBe("https://shop.example.com")

    vi.stubGlobal("__env__", { VITEHUB_PUBLIC_URL: "https://worker.example.com" })
    expect(resolvePublicUrl()).toBe("https://worker.example.com")

  })

  it("ignores VITEHUB_PUBLIC_URL on a development server, which defines an empty publicUrl", () => {
    vi.stubEnv("VITEHUB_PUBLIC_URL", "https://shop.example.com")
    vi.stubGlobal("__env__", { VITEHUB_PUBLIC_URL: "https://worker.example.com" })
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", {})
    expect(configuredPublicOrigins()).toEqual([])
    expect(resolvePublicUrl({ request: { url: "http://localhost:3000/api" } })).toBe("http://localhost:3000")
  })

  it("lets a build-time publicUrl win over VITEHUB_PUBLIC_URL", () => {
    vi.stubEnv("VITEHUB_PUBLIC_URL", "https://env.example.com")
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { url: "https://build.example.com" })
    expect(resolvePublicUrl()).toBe("https://build.example.com")
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { agents: { bot: "https://bot.example.com" } })
    expect(configuredPublicOrigins()).toEqual(["https://bot.example.com"])
    expect(resolvePublicUrl({ request: { url: "https://env.example.com/api" } })).toBe("https://bot.example.com")
  })

  it.each([
    "shop.example.com",
    "ftp://shop.example.com",
    "https://shop.example.com/app",
    "https://shop.example.com/store/..",
    "https://shop.example.com\\app",
    "https://shop.example.com/?a=1",
    "https://shop.example.com/?",
    "https://shop.example.com#",
    "https://user:token@shop.example.com",
    "https://@shop.example.com",
  ])("refuses VITEHUB_PUBLIC_URL %s without repeating it", (value) => {
    vi.stubEnv("VITEHUB_PUBLIC_URL", value)
    expect(() => resolvePublicUrl()).toThrow(expect.objectContaining({ code: "RUNTIME_PUBLIC_URL_INVALID", message: expect.not.stringContaining(value) }))
    expect(() => configuredPublicOrigins()).toThrow(expect.objectContaining({ code: "RUNTIME_PUBLIC_URL_INVALID" }))
  })

  it("prefers the Agent origin, then the deployment origin, then a configured origin for the request host", () => {
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { agents: { bot: "https://agent.example.com", "bot-dev": "https://agent-dev.example.com" } })
    expect(resolvePublicUrl({ agentName: "bot" })).toBe("https://agent.example.com")
    expect(resolvePublicUrl({ agentName: "other" })).toBeUndefined()
    expect(resolvePublicUrl({ request: { url: "http://agent-dev.example.com/api/auth" } })).toBe("https://agent-dev.example.com")

    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { url: "https://agents.example.com" })
    expect(resolvePublicUrl({ agentName: "bot", request: { url: "http://10.0.0.1:3000/" } })).toBe("https://agents.example.com")
  })

  it("never takes the origin from the request Host when publicUrl is configured", () => {
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { agents: { bot: "https://agent.example.com" } })
    expect(resolvePublicUrl({ agentName: "bot", request: { url: "https://attacker.example/api" } })).toBe("https://agent.example.com")
    expect(resolvePublicUrl({ request: { url: "https://attacker.example/api" } })).toBe("https://agent.example.com")
    expect(resolvePublicUrl({ agentName: "other", request: { url: "http://10.0.0.1:3000/api" } })).toBe("https://agent.example.com")

    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { agents: { bot: "https://agent.example.com", "bot-dev": "https://agent-dev.example.com" } })
    expect(resolvePublicUrl({ agentName: "bot-dev", request: { url: "https://agent.example.com/api" } })).toBe("https://agent-dev.example.com")
    expect(resolvePublicUrl({ request: { url: "https://attacker.example/api" } })).toBeUndefined()
    expect(resolvePublicUrl({ request: { url: "http://10.0.0.1:3000/api" } })).toBeUndefined()
    expect(resolvePublicUrl({ agentName: "other", request: { url: "https://attacker.example/api" } })).toBeUndefined()
  })

  it("resolves explicit names without overriding exact configured names", () => {
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { agents: { discovered: "https://discovered.example.com", exact: "https://exact.example.com" } })
    registerPublicUrlAgentName("declared", "discovered")
    expect(resolvePublicUrl({ agentName: "declared" })).toBe("https://discovered.example.com")
    registerPublicUrlAgentName("exact", "discovered")
    expect(resolvePublicUrl({ agentName: "exact" })).toBe("https://exact.example.com")
    registerPublicUrlAgentName("ambiguous", "discovered")
    registerPublicUrlAgentName("ambiguous", "exact")
    expect(resolvePublicUrl({ agentName: "ambiguous" })).toBeUndefined()
  })

  it.each(["constructor", "toString", "__proto__"])("ignores inherited URL entries for Agent %s", (agentName) => {
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { agents: { discovered: "https://discovered.example.com" } })
    expect(resolvePublicUrl({ agentName })).toBeUndefined()
    expect(resolvePublicUrl({ agentName, request: { url: "http://localhost:3000/api" } })).toBe("https://discovered.example.com")

    registerPublicUrlAgentName(agentName, "discovered")
    expect(resolvePublicUrl({ agentName })).toBe("https://discovered.example.com")

    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { agents: { [agentName]: "https://exact.example.com", discovered: "https://discovered.example.com" } })
    expect(resolvePublicUrl({ agentName })).toBe("https://exact.example.com")
  })

  it.each(["constructor", "toString", "__proto__"])("ignores inherited discovered URL entries for %s", (discoveredName) => {
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { agents: {}, url: "https://agents.example.com" })
    registerPublicUrlAgentName("declared", discoveredName)
    expect(resolvePublicUrl({ agentName: "declared" })).toBe("https://agents.example.com")
  })

  it("replaces aliases when another generated registry is installed", () => {
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { agents: { first: "https://first.example.com", second: "https://second.example.com" } })
    registerPublicUrlAgentName("declared", "first")
    expect(resolvePublicUrl({ agentName: "declared" })).toBe("https://first.example.com")
    resetPublicUrlAgentNames()
    registerPublicUrlAgentName("declared", "second")
    expect(resolvePublicUrl({ agentName: "declared" })).toBe("https://second.example.com")
    registerPublicUrlAgentName("declared", "first")
    expect(resolvePublicUrl({ agentName: "declared" })).toBeUndefined()
    resetPublicUrlAgentNames()
    registerPublicUrlAgentName("declared", "first")
    expect(resolvePublicUrl({ agentName: "declared" })).toBe("https://first.example.com")
  })

  it("builds one hosted Console invocation URL with the application base path", () => {
    const first = new URL(consoleInvocationUrl("https://agents.example.com", "team/support", "a/b"))
    expect(first.origin + first.pathname).toBe("https://console.vitehub.dev/open")
    expect(Object.fromEntries(first.searchParams)).toEqual({
      project: "https://agents.example.com",
      path: "/agents/~007400650061006d002f0073007500700070006f00720074/invocations/a%2Fb",
    })
    vi.stubGlobal("__VITEHUB_APP_BASE_URL__", "/portal/")
    const mounted = new URL(consoleInvocationUrl("https://agents.example.com", "bot", "id"))
    expect(Object.fromEntries(mounted.searchParams)).toEqual({ project: "https://agents.example.com/portal", path: "/agents/bot/invocations/id" })
  })
})
