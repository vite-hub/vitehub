import { describe, expect, it, vi } from "vitest"
import { ViteHubError } from "@vite-hub/runtime"

import { env } from "../src/core/declarations.ts"
import { createRuntimeRegistry } from "../src/core/resolve.ts"
import { defineEnvProvider } from "../src/provider.ts"
import { inspectServerEnv, loadServerEnv, resolveServerEnv } from "../src/server.ts"
import type { SecretEnv } from "../src/index.ts"
import type { EnvProviderValues } from "../src/types.ts"
import { cloudflareRequest } from "./cloudflare-request.ts"

function providerRegistry() {
  return createRuntimeRegistry({
    gatewayKey: env({ secret: true, source: env.source("GATEWAY_KEY") }),
    codexAuth: env({ secret: true, source: env.provider("secrets", "codex-auth") }),
    primary: env({ secret: true, source: env.provider("secrets", "remote-token") }),
    secondary: env({ source: env.provider("secrets", "remote-token") }),
    static: { flags: ["one", "two"] },
  })
}

describe("Server Env providers", () => {
  it("captures only declared bindings before a provider runs and isolates concurrent snapshots", async () => {
    const registry = createRuntimeRegistry({
      region: env(),
      remote: env({ source: env.provider("store", "token") }),
    })
    const unrelated = vi.fn(() => "unused")
    const region = vi.fn(() => "first")
    const bindings = {
      REGION: "fallback",
      get VITEHUB_REGION() { return region() },
      get UNRELATED() { return unrelated() },
    }
    const event = cloudflareRequest(bindings)
    const providers = { store: defineEnvProvider({ read: async ({ env }) => ({ token: String(env.region) }) }) }

    const first = loadServerEnv(registry, event, { providers })
    region.mockReturnValue("second")
    const second = loadServerEnv(registry, event, { providers })
    const inspection = await inspectServerEnv(registry, event, { providers })
    await expect(first).resolves.toEqual({ region: "first", remote: "first" })
    await expect(second).resolves.toEqual({ region: "second", remote: "second" })
    expect(inspection.entries[0]).toMatchObject({ via: "canonical", conflict: true })
    expect(resolveServerEnv(registry, event).region).toBe("second")
    expect(region).toHaveBeenCalledTimes(4)
    expect(unrelated).not.toHaveBeenCalled()
  })

  it("treats an empty variable as missing in every ordered source", async () => {
    const registry = createRuntimeRegistry({
      token: env({ source: env.source(["PRIMARY_TOKEN", "FALLBACK_TOKEN"]) }),
    })

    const event = cloudflareRequest({ PRIMARY_TOKEN: "", FALLBACK_TOKEN: "fallback" })
    expect(resolveServerEnv(registry, event)).toEqual({ token: "fallback" })
    await expect(loadServerEnv(registry, event)).resolves.toEqual({ token: "fallback" })
    expect(() => resolveServerEnv(registry, cloudflareRequest({ PRIMARY_TOKEN: "", FALLBACK_TOKEN: "" })).token).toThrow(expect.objectContaining({
      code: "ENV_REQUIRED_MISSING",
      details: { names: ["VITEHUB_TOKEN", "PRIMARY_TOKEN", "FALLBACK_TOKEN"], path: "env.server.token", source: "env" },
    }))
  })

  it("does not let an empty VITEHUB_<PATH> win over the conventional name or satisfy a required secret", async () => {
    const registry = createRuntimeRegistry({
      apiKey: env({ secret: true, source: env.source("VENDOR_API_KEY") }),
      region: env(),
    })
    const shadowed = resolveServerEnv<{ apiKey: SecretEnv<string>, region: string }>(registry, cloudflareRequest({ VITEHUB_API_KEY: "", VENDOR_API_KEY: "vendor-secret", VITEHUB_REGION: "", REGION: "eu" }))
    expect(shadowed.region).toBe("eu")
    expect(shadowed.apiKey.unseal()).toBe("vendor-secret")
    expect(() => resolveServerEnv(registry, cloudflareRequest({ VITEHUB_API_KEY: "", REGION: "eu" })).apiKey).toThrow(expect.objectContaining({
      code: "ENV_REQUIRED_MISSING",
      details: { names: ["VITEHUB_API_KEY", "VENDOR_API_KEY"], path: "env.server.apiKey", source: "env" },
    }))
    const inspection = await inspectServerEnv(registry, cloudflareRequest({ VITEHUB_API_KEY: "", VITEHUB_REGION: "" }))
    expect(inspection.entries.map(entry => entry.status)).toEqual(["missing", "missing"])
  })

  it("preserves __proto__ as an own key in every snapshot", async () => {
    const registry = createRuntimeRegistry({
      ["__proto__"]: { nested: env({ source: env.source("NESTED") }) },
      provided: { ["__proto__"]: env({ source: env.provider("secrets", "token") }) },
    })
    const event = cloudflareRequest({ NESTED: "local" })

    const local = resolveServerEnv(registry, event)
    expect(Object.hasOwn(local, "__proto__")).toBe(true)
    expect(Object.getPrototypeOf(local)).toBe(null)
    expect(local["__proto__"]).toEqual({ nested: "local" })

    const loaded = await loadServerEnv(registry, event, {
      providers: { secrets: defineEnvProvider({ read: async () => ({ token: "remote" }) }) },
    })
    expect(Object.hasOwn(loaded, "__proto__")).toBe(true)
    expect(Object.hasOwn(loaded.provided as object, "__proto__")).toBe(true)
    expect(Object.getPrototypeOf(loaded)).toBe(null)
    expect(loaded.provided).toEqual({ ["__proto__"]: "remote" })
  })

  it("keeps local values synchronous and loads one immutable provider snapshot", async () => {
    const providerValues = { "codex-auth": "codex-secret", "remote-token": "first-token" }
    const read = vi.fn(async (input: { env: Readonly<Record<string, unknown>>, keys: readonly string[], signal?: AbortSignal }) => {
      const { env: localEnv, keys } = input
      expect(Object.keys(input).sort()).toEqual(["env", "keys", "signal"])
      expect(Object.hasOwn(input, "event")).toBe(false)
      expect((localEnv.gatewayKey as { unseal(): string }).unseal()).toBe("gateway-secret")
      expect(Object.hasOwn(localEnv, "undeclaredRawSecret")).toBe(false)
      expect(Object.isFrozen(localEnv)).toBe(true)
      expect(keys).toEqual(["codex-auth", "remote-token"])
      expect(Object.isFrozen(keys)).toBe(true)
      return providerValues
    })
    const registry = providerRegistry()
    const event = cloudflareRequest({ GATEWAY_KEY: "gateway-secret", undeclaredRawSecret: "must-not-cross-provider-boundary" })

    const local = resolveServerEnv<{
      gatewayKey: { unseal(): string }
      codexAuth: { unseal(): string }
      primary: { unseal(): string }
    }>(registry, event)
    expect(local.gatewayKey.unseal()).toBe("gateway-secret")
    expect(() => local.primary).toThrow("Server Env requires asynchronous loading")

    const snapshot = await loadServerEnv<{
      codexAuth: { unseal(): string }
      gatewayKey: { unseal(): string }
      primary: { unseal(): string }
      secondary: string
      static: { flags: string[] }
    }>(registry, event, { providers: { secrets: defineEnvProvider({ read }) } })

    providerValues["remote-token"] = "mutated-after-load"
    expect(read).toHaveBeenCalledTimes(1)
    expect(snapshot.codexAuth.unseal()).toBe("codex-secret")
    expect(snapshot.primary.unseal()).toBe("first-token")
    expect(snapshot.secondary).toBe("first-token")
    expect(String(snapshot.primary)).toBe("<redacted>")
    expect(Object.isFrozen(snapshot)).toBe(true)
    expect(Object.isFrozen(snapshot.static)).toBe(true)
    expect(Object.isFrozen(snapshot.static.flags)).toBe(true)

    const next = await loadServerEnv<typeof snapshot>(registry, event, { providers: { secrets: defineEnvProvider({ read }) } })
    expect(next.static.flags).not.toBe(snapshot.static.flags)
    expect(next.primary.unseal()).toBe("mutated-after-load")
    expect(snapshot.primary.unseal()).toBe("first-token")
  })

  it("observes rotation only on the next load and isolates concurrent loads", async () => {
    const registry = createRuntimeRegistry({
      token: env({ source: env.provider("secrets", "token") }),
    })
    let current = "first"
    const provider = defineEnvProvider({
      read: vi.fn(async () => ({ token: current })),
    })

    await expect(loadServerEnv<{ token: string }>(registry, undefined, { providers: { secrets: provider } }))
      .resolves.toEqual({ token: "first" })
    current = "second"
    await expect(loadServerEnv<{ token: string }>(registry, undefined, { providers: { secrets: provider } }))
      .resolves.toEqual({ token: "second" })
    expect(provider.read).toHaveBeenCalledTimes(2)

    const pending: Array<(value: { token: string }) => void> = []
    const concurrentProvider = defineEnvProvider({
      read: vi.fn(async () => await new Promise<{ token: string }>(resolve => pending.push(resolve))),
    })
    const first = loadServerEnv<{ token: string }>(registry, undefined, { providers: { secrets: concurrentProvider } })
    const second = loadServerEnv<{ token: string }>(registry, undefined, { providers: { secrets: concurrentProvider } })
    await vi.waitFor(() => expect(pending).toHaveLength(2))
    pending[1]!({ token: "second-complete" })
    pending[0]!({ token: "first-complete" })
    await expect(first).resolves.toEqual({ token: "first-complete" })
    await expect(second).resolves.toEqual({ token: "second-complete" })
  })

  it("preserves abort identity before and during non-cooperative provider work", async () => {
    const registry = createRuntimeRegistry({
      token: env({ source: env.provider("secrets", "token") }),
    })
    const before = new AbortController()
    const beforeReason = new Error("cancelled before load")
    before.abort(beforeReason)
    const provider = defineEnvProvider({ read: vi.fn(async () => ({ token: "unused" })) })
    const missingLocalRegistry = createRuntimeRegistry({
      requiredLocal: env({ source: env.source("MISSING_LOCAL") }),
      token: env({ source: env.provider("secrets", "token") }),
    })
    await expect(loadServerEnv(missingLocalRegistry, undefined, {
      providers: { secrets: provider },
      signal: before.signal,
    })).rejects.toBe(beforeReason)
    await expect(inspectServerEnv(missingLocalRegistry, undefined, {
      providers: { secrets: provider },
      signal: before.signal,
    })).rejects.toBe(beforeReason)
    expect(provider.read).not.toHaveBeenCalled()

    const during = new AbortController()
    const duringReason = new Error("cancelled during load")
    const hanging = defineEnvProvider({
      read: vi.fn(async ({ signal }: { signal?: AbortSignal }) => {
        if (!signal) return { token: "independent" }
        expect(signal).toBe(during.signal)
        return await new Promise<EnvProviderValues>(() => {})
      }),
    })
    const loading = loadServerEnv(registry, undefined, {
      providers: { secrets: hanging },
      signal: during.signal,
    })
    await vi.waitFor(() => expect(hanging.read).toHaveBeenCalledOnce())
    await expect(loadServerEnv<{ token: string }>(registry, undefined, {
      providers: { secrets: hanging },
    })).resolves.toEqual({ token: "independent" })
    during.abort(duringReason)
    await expect(loading).rejects.toBe(duringReason)
  })

  it("preserves abort identity when provider output validation triggers cancellation", async () => {
    const registry = createRuntimeRegistry({ token: env({ source: env.provider("secrets", "token") }) })
    const controller = new AbortController()
    const reason = new Error("cancelled while validating provider output")
    const privateFailure = new Error("private provider output failure")
    const output = new Proxy({}, {
      getPrototypeOf() {
        controller.abort(reason)
        throw privateFailure
      },
    })

    await expect(loadServerEnv(registry, undefined, {
      providers: { secrets: defineEnvProvider({ read: async () => output }) },
      signal: controller.signal,
    })).rejects.toBe(reason)
  })

  it("does not start provider work after immediate cancellation", async () => {
    const providerRegistry = createRuntimeRegistry({
      token: env({ source: env.provider("secrets", "token") }),
    })
    const localRegistry = createRuntimeRegistry({
      token: env({ default: "local", source: env.source("LOCAL_TOKEN") }),
    })
    const providerFailure = new Error("private provider failure")
    const provider = defineEnvProvider({
      read: vi.fn(async () => Promise.reject(providerFailure)),
    })

    for (const registry of [providerRegistry, localRegistry]) {
      const controller = new AbortController()
      const reason = new Error("cancelled immediately")
      const loading = loadServerEnv(registry, undefined, {
        providers: { secrets: provider },
        signal: controller.signal,
      })
      controller.abort(reason)
      await expect(loading).rejects.toBe(reason)
    }

    expect(provider.read).not.toHaveBeenCalled()
  })

  it("redacts provider AbortError and ViteHubError failures", async () => {
    const registry = createRuntimeRegistry({ token: env({ source: env.provider("secrets", "token") }) })
    const failures = [
      Object.assign(new Error("provider cancelled with private token"), { name: "AbortError" }),
      new ViteHubError("ENV_SOURCE_FAILED", "Application provider exposed a private token.", {
        details: { source: "provider", token: "private" } as never,
      }),
    ]

    for (const failure of failures) {
      const error = await loadServerEnv(registry, undefined, {
        providers: { secrets: defineEnvProvider({ read: async () => Promise.reject(failure) }) },
      }).then(() => undefined, value => value)
      expect(error).not.toBe(failure)
      expect(error).toMatchObject({
        code: "ENV_SOURCE_FAILED",
        details: { source: "provider" },
        message: "[vitehub] Env source resolution failed.",
      })
      expect(JSON.stringify(error)).not.toMatch(/private token|private/)
    }
  })

  it("redacts provider traps during lookup and output inspection", async () => {
    const registry = createRuntimeRegistry({ token: env({ source: env.provider("secrets", "token") }) })
    const privateFailure = new ViteHubError("ENV_SOURCE_FAILED", "private provider failure", {
      details: { source: "provider", token: "private" } as never,
    })
    const providers = {
      secrets: Object.defineProperty({}, "read", { get: () => { throw privateFailure } }),
    } as never
    const hostileOutput = new Proxy({}, {
      getOwnPropertyDescriptor() { throw privateFailure },
    })

    for (const options of [
      { providers },
      { providers: { secrets: defineEnvProvider({ read: async () => hostileOutput }) } },
    ]) {
      const error = await loadServerEnv(registry, undefined, options)
        .then(() => undefined, value => value)
      expect(error).not.toBe(privateFailure)
      expect(error).toMatchObject({
        code: "ENV_SOURCE_FAILED",
        details: { source: "provider" },
        message: "[vitehub] Env source resolution failed.",
      })
      expect(JSON.stringify(error)).not.toMatch(/private provider failure|private/)
    }
  })

  it("applies missing, default, invalid, and safe provider error contracts", async () => {
    const registry = createRuntimeRegistry({
      defaulted: env({ default: "fallback", source: env.provider("values", "missing-default") }),
      invalid: env({ optional: true, source: env.provider("values", "invalid-value") }),
      missing: env({ optional: true, secret: true, source: env.provider("values", "missing-optional") }),
      failed: env({ optional: true, secret: true, source: env.provider("failed", "private/remote-key") }),
    })
    const values = defineEnvProvider({
      read: vi.fn(async () => Object.defineProperty({}, "invalid-value", {
        enumerable: true,
        value: { secret: "must-not-leak" },
      })),
    })
    const failed = defineEnvProvider({
      read: vi.fn(async () => {
        throw new Error("https://user:credential@example.test/private/remote-key")
      }),
    })

    const inspection = await inspectServerEnv(registry, undefined, { providers: { failed, values } })
    expect(inspection.entries).toEqual([
      { secret: false, path: "env.server.defaulted", provider: "values", required: true, source: "provider", hasDefault: true, type: "string", status: "defaulted" },
      { secret: false, path: "env.server.invalid", provider: "values", required: false, source: "provider", hasDefault: false, type: "string", status: "invalid" },
      { secret: true, path: "env.server.missing", provider: "values", required: false, source: "provider", hasDefault: false, type: "string", status: "missing" },
      { secret: true, path: "env.server.failed", provider: "failed", required: false, source: "provider", hasDefault: false, type: "string", status: "error" },
    ])
    expect(Object.isFrozen(inspection)).toBe(true)
    expect(JSON.stringify(inspection)).not.toMatch(/remote-key|credential|example\.test|must-not-leak/)

    const required = createRuntimeRegistry({
      token: env({ secret: true, source: env.provider("failed", "private/remote-key") }),
    })
    const error = await loadServerEnv(required, undefined, { providers: { failed } }).then(() => undefined, value => value)
    expect(error).toMatchObject({
      code: "ENV_SOURCE_FAILED",
      details: { source: "provider" },
      message: "[vitehub] Env source resolution failed.",
    })
    expect(JSON.stringify(error)).not.toMatch(/remote-key|credential|example\.test/)

    const missingRequired = await loadServerEnv(required, undefined, {
      providers: { failed: defineEnvProvider({ read: async () => ({}) }) },
    }).then(() => undefined, value => value)
    expect(missingRequired).toMatchObject({
      code: "ENV_REQUIRED_MISSING",
      details: { path: "env.server.token", source: "provider" },
      message: "[vitehub] Required Env value env.server.token is missing.",
    })

    const hostile = createRuntimeRegistry({
      "https://user:token@example.test": env({ optional: true, source: env.provider("values", "private/remote-key") }),
    })
    const hostileInspection = await inspectServerEnv(hostile, undefined, { providers: { values } })
    expect(hostileInspection.entries).toEqual([
      { secret: false, provider: "values", required: false, source: "provider", hasDefault: false, type: "string", status: "missing" },
    ])
    expect(JSON.stringify(hostileInspection)).not.toMatch(/token|example\.test|remote-key/)
  })

  it("rejects accessors and prototype-bearing provider snapshots without reading them", async () => {
    const registry = createRuntimeRegistry({
      token: env({ source: env.provider("secrets", "token") }),
    })
    const getter = vi.fn(() => "secret")
    const accessor = Object.defineProperty({}, "token", { enumerable: true, get: getter })
    const accessorError = await loadServerEnv(registry, undefined, {
      providers: { secrets: defineEnvProvider({ read: async () => accessor }) },
    }).then(() => undefined, error => error)
    expect(accessorError).toMatchObject({ code: "ENV_RUNTIME_VALUE_INVALID", details: { source: "provider" } })
    expect(getter).not.toHaveBeenCalled()

    await expect(loadServerEnv(registry, undefined, {
      providers: {
        secrets: defineEnvProvider({
          read: async () => Object.create(new (class ProviderValues { token = "secret" })()),
        }),
      },
    })).rejects.toMatchObject({ code: "ENV_RUNTIME_VALUE_INVALID", details: { source: "provider" } })
  })
})
