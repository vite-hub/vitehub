import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("#vitehub/auth/definition", () => ({
  default: { options: { appName: "Static Auth", secret: "abcdefghijklmnopqrstuvwxyz0123456789" } },
}))

import { defineAuth } from "../src/definition.ts"
import { assertAuthOrigin, resetAuth, useAuth } from "../src/internal/server.ts"
import { resolveAuthOptions } from "../src/runtime-options.ts"
import type { AuthRuntimeContext } from "../src/types.ts"

describe("static Auth public URL request helpers", () => {
  afterEach(() => {
    resetAuth()
    vi.unstubAllGlobals()
  })

  it.each([
    { url: "https://public.example.com" },
    { agents: { bot: "https://public.example.com", other: "https://other.example.com" } },
  ])("trusts the configured public origin behind a TLS proxy: %j", async (config) => {
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", config)
    const request = new Request("http://public.example.com/api/auth/session", {
      headers: { origin: "https://public.example.com" },
    })
    const auth = await assertAuthOrigin(request)
    expect((await auth.$context).options.baseURL).toBe("https://public.example.com")
    const other = useAuth(new Request("http://other.example.com/api/auth/session"))
    expect((await other.$context).options.baseURL).toBe("url" in config ? config.url : "https://other.example.com")
  })

  it("preserves the cached provider when no public URL is configured", () => {
    const request = new Request("http://localhost/api/auth/session")
    expect(useAuth(request)).toBe(useAuth(request))
  })

  it("resolves the forwarded origin when several public origins are configured", () => {
    const support = "https://support.example.com"
    const sales = "https://sales.example.com"
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { agents: { support, sales } })
    const callback = vi.fn((_context: AuthRuntimeContext) => ({ advanced: { trustedProxyHeaders: true } }))
    const request = new Request(`${support}/api/auth`, { headers: { "x-forwarded-host": "sales.example.com" } })
    const { requestRuntimeOptions } = resolveAuthOptions(defineAuth(callback), { request })
    expect(callback.mock.calls.map(([context]) => context.requestOrigin)).toEqual([support, sales])
    expect(requestRuntimeOptions).toMatchObject({ baseURL: sales, trustedOrigins: [sales] })
  })
})
