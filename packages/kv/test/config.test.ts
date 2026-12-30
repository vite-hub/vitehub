import { describe, expect, it, vi } from "vitest"

import { kvInferredStoreNotice, kvRedisEnvHint, normalizeKVOptions, warnVercelKVFallback } from "../src/store-options.ts"
import { configureCloudflareKV } from "../src/integrations/cloudflare.ts"

const defaultContext = { env: {}, hosting: "" }
const normalize = (options?: Parameters<typeof normalizeKVOptions>[0], context: Parameters<typeof normalizeKVOptions>[1] = defaultContext) =>
  normalizeKVOptions(options, context)

const defaultFsLite = () => ({ base: ".vitehub/data/kv", driver: "fs-lite" as const })

describe("normalizeKVOptions", () => {
  it("falls back to fs-lite on Node", () => {
    expect(normalize()).toEqual({ store: { ...defaultFsLite(), inferred: true } })
  })

  it("infers the database driver on Node when the app has a Postgres Default Database", () => {
    expect(normalize(undefined, { env: {}, hosting: "node-server", postgresDatabase: true })).toEqual({
      store: { database: "default", driver: "database", inferred: true, namespace: "default" },
    })
  })

  it("keeps an inferred store local in development, also with REDIS_URL and a Postgres Database", () => {
    expect(normalize(undefined, { dev: true, env: { REDIS_URL: "redis://localhost:6379" }, hosting: "node-server", postgresDatabase: true })).toEqual({
      store: defaultFsLite(),
    })
  })

  it("ignores REDIS_URL and the Database at build time on hosted presets", () => {
    const env = { REDIS_URL: "redis://localhost:6379" }
    expect(normalize(undefined, { env, hosting: "cloudflare-module", postgresDatabase: true })?.store.driver).toBe("cloudflare")
    expect(normalize(undefined, { env, hosting: "vercel", postgresDatabase: true })?.store.driver).toBe("upstash")
    expect(normalize(undefined, { env, hosting: "deno-deploy", postgresDatabase: true })?.store.driver).toBe("deno-kv")
  })

  it("lets Upstash env at build time beat the Database", () => {
    const env = { KV_REST_API_TOKEN: "token", KV_REST_API_URL: "https://example.upstash.io" }
    expect(normalize(undefined, { env, hosting: "node-server", postgresDatabase: true })?.store.driver).toBe("upstash")
  })

  it("gives every Redis store its own prefix, and never an empty one", () => {
    expect(normalize({ driver: "redis", base: " " }, { env: {} })?.store).toMatchObject({ base: "vitehub:kv:default" })
    expect(normalize({ driver: "redis", base: ":" }, { env: {} })?.store).toMatchObject({ base: "vitehub:kv:default" })
    expect(normalize({ driver: "redis", base: "app/kv" }, { env: {} })?.store).toMatchObject({ base: "app:kv" })
  })

  it("gives every Upstash store its own prefix, and never an empty one", () => {
    expect(normalize({ stores: {
      default: { driver: "upstash" },
      cache: { driver: "upstash", base: " " },
      sessions: { driver: "upstash", base: "app/sessions" },
    } }, { env: {} })?.stores).toMatchObject({
      cache: { base: "vitehub:kv:cache" },
      default: { base: "vitehub:kv:default" },
      sessions: { base: "app:sessions" },
    })
    expect(normalize(undefined, { env: {}, hosting: "vercel" })?.store).toMatchObject({ base: "vitehub:kv:default" })
  })

  it("resolves explicit redis and database stores, with a runtime URL and a namespace per store", () => {
    expect(normalize({ stores: {
      default: { driver: "redis" },
      cache: { driver: "redis", url: "env:CACHE_REDIS_URL" },
      sessions: { driver: "database", database: "auth" },
    } }, { env: { REDIS_URL: "redis://build-host:6379" } })).toEqual({
      store: { base: "vitehub:kv:default", driver: "redis", url: "env:REDIS_URL" },
      stores: {
        cache: { base: "vitehub:kv:cache", driver: "redis", url: "env:CACHE_REDIS_URL" },
        default: { base: "vitehub:kv:default", driver: "redis", url: "env:REDIS_URL" },
        sessions: { database: "auth", driver: "database", namespace: "sessions" },
      },
    })
  })
})

describe("kvInferredStoreNotice", () => {
  const inferred = { database: "default", driver: "database" as const, inferred: true as const, namespace: "default" }

  it("says which driver this process picked for an inferred store, and why", () => {
    vi.stubEnv("REDIS_URL", "redis://localhost:6379")
    expect(kvInferredStoreNotice("default", inferred)).toContain("selected at build time")
    vi.stubEnv("REDIS_URL", "")
    expect(kvInferredStoreNotice("default", inferred)).toBe("[vitehub] KV store \"default\" uses the table vitehub_kv of the Database \"default\", selected at build time.")
    expect(kvInferredStoreNotice("default", { ...defaultFsLite(), inferred: true })).toContain("Other server processes cannot read its keys.")
    vi.unstubAllEnvs()
  })

  it("says nothing for an explicit store", () => {
    expect(kvInferredStoreNotice("default", { base: "vitehub:kv:default", driver: "redis", url: "env:REDIS_URL" })).toBeUndefined()
  })
})

describe("kvRedisEnvHint", () => {
  const redisEnv = { REDIS_URL: "redis://localhost:6379" }
  const redisHint = (options?: Parameters<typeof kvRedisEnvHint>[0], overrides: Partial<Parameters<typeof kvRedisEnvHint>[1]> = {}) =>
    kvRedisEnvHint(options, { env: redisEnv, hosting: "node-server", ...overrides })

  it("names REDIS_URL and the fix when a Node build infers fs-lite or the Database", () => {
    expect(redisHint()).toMatchObject({
      code: "KV_REDIS_URL_UNUSED",
      why: "The build has `REDIS_URL`, but KV does not select Redis on its own. The KV store \"default\" uses fs-lite in .vitehub/data/kv.",
      fix: "To keep KV in that Redis, set `kv: { driver: \"redis\" }`. To keep this store, set its `driver`.",
      docs: "https://vitehub.dev/docs/kv/diagnostics/kv_redis_url_unused",
    })
    expect(redisHint({}, { hosting: "", postgresDatabase: true })?.why).toContain("uses the table vitehub_kv of the Database \"default\"")
  })

  it("gives the KV_URL fix for a TLS KV_URL", () => {
    const hint = redisHint(undefined, { env: { KV_URL: "rediss://default:secret@example.com:6380" } })
    expect(hint?.fix).toContain("`kv: { driver: \"redis\", url: \"env:KV_URL\" }`")
    expect(`${hint?.why} ${hint?.fix}`).not.toContain("secret")
    expect(redisHint(undefined, { env: { KV_URL: "redis://localhost:6379" } })).toBeUndefined()
  })

  it("says that Upstash fails on Vercel when the build has only REDIS_URL", () => {
    const hint = redisHint(undefined, { hosting: "vercel" })
    expect(hint?.why).toContain("KV on Vercel uses Upstash, and the build has no `KV_REST_API_URL` and `KV_REST_API_TOKEN`")
    expect(hint?.fix).toContain("`kv: { driver: \"redis\" }`")
    expect(redisHint(undefined, { env: { ...redisEnv, KV_REST_API_TOKEN: "token", KV_REST_API_URL: "https://example.upstash.io" }, hosting: "vercel" })).toBeUndefined()
  })

  it("stays quiet for an explicit driver, Cloudflare, Deno, dev, and builds without a Redis URL", () => {
    expect(redisHint({ driver: "fs-lite" })).toBeUndefined()
    expect(redisHint({ stores: { default: { driver: "database" } } })).toBeUndefined()
    expect(redisHint(false)).toBeUndefined()
    expect(redisHint(undefined, { hosting: "cloudflare-module" })).toBeUndefined()
    expect(redisHint(undefined, { hosting: "deno-deploy" })).toBeUndefined()
    expect(redisHint(undefined, { dev: true })).toBeUndefined()
    expect(redisHint(undefined, { env: {} })).toBeUndefined()
  })
})

describe("normalizeKVOptions existing behavior", () => {
  it("lets explicit config beat hosting defaults", () => {
    expect(normalize(
      { base: ".cache/custom-kv", driver: "fs-lite" },
      { env: { KV_NAMESPACE_ID: "namespace-from-env" }, hosting: "cloudflare-pages" },
    )).toEqual({ store: { base: ".cache/custom-kv", driver: "fs-lite" } })
  })

  it("uses Cloudflare defaults when hosting resolves to Cloudflare", () => {
    expect(normalize(
      undefined,
      { env: { KV_NAMESPACE_ID: "namespace-from-env" }, hosting: "cloudflare-module" },
    )).toEqual({ store: { binding: "KV", driver: "cloudflare", namespaceId: "namespace-from-env" } })
  })

  it("lets Deno hosting beat ambient Upstash credentials", () => {
    expect(normalize(
      undefined,
      { env: { KV_REST_API_TOKEN: "token", KV_REST_API_URL: "https://upstash.example.com" }, hosting: "deno" },
    )).toEqual({ store: { driver: "deno-kv" } })
  })

  it("preserves an explicit Deno KV path", () => {
    expect(normalize({ driver: "deno-kv", path: ":memory:" })).toEqual({ store: { driver: "deno-kv", path: ":memory:" } })
  })

  it("detects Upstash credentials under the Upstash console names", () => {
    expect(normalize(
      undefined,
      { env: { UPSTASH_REDIS_REST_TOKEN: "token", UPSTASH_REDIS_REST_URL: "https://upstash.example.com" }, hosting: "node-server" },
    )).toEqual({ store: { base: "vitehub:kv:default", driver: "upstash", token: "********", url: "********" } })
  })

  it("preserves explicit Upstash credentials", () => {
    expect(normalize(
      { driver: "upstash", token: "explicit-token", url: "https://explicit-upstash.example.com" },
      { env: { KV_REST_API_TOKEN: "env-token", KV_REST_API_URL: "https://env-upstash.example.com" }, hosting: "vercel" },
    )).toEqual({
      store: { base: "vitehub:kv:default", driver: "upstash", token: "explicit-token", url: "https://explicit-upstash.example.com" },
    })
  })

  it("rejects named stores without a default store", () => {
    expect(() => normalize({ stores: { chat: { base: ".data/chat-kv", driver: "fs-lite" } } }))
      .toThrow(expect.objectContaining({ code: "KV_MISSING_DEFAULT_STORE" }))
  })

  it("ignores named stores inherited from an untrusted prototype", () => {
    const options = Object.create({ stores: { default: { base: ".inherited", driver: "fs-lite" } } })
    expect(normalize(options)).toEqual({ store: { ...defaultFsLite(), inferred: true } })
  })

  it("accepts named stores exposed by an accessor", () => {
    const options = {
      get stores() {
        return { default: defaultFsLite() }
      },
    }
    expect(normalize(options)).toEqual({ store: defaultFsLite(), stores: { default: defaultFsLite() } })
  })

  it("preserves proxy-backed named stores access", () => {
    const options = new Proxy({ stores: null }, {
      get(target, property, receiver) {
        if (property === "stores") return { default: defaultFsLite() }
        return Reflect.get(target, property, receiver)
      },
    })
    expect(normalize(options as never)).toEqual({ store: defaultFsLite(), stores: { default: defaultFsLite() } })
  })

  it.each([true, "redis"])("rejects %j and shows the default for each KV config form", options => {
    expect(() => normalize(options as never)).toThrow(expect.objectContaining({
      code: "KV_INVALID_CONFIG",
      fix: expect.stringContaining("Call `hubKV()` for the default store"),
      message: "KV options must be a plain object or `false`. Only `vitehub()` accepts `kv: true`.",
    }))
  })

  it.each([null, [], "stores"])("rejects a non-record stores option: %j", stores => {
    expect(() => normalizeKVOptions({ stores } as never)).toThrow(expect.objectContaining({
      fix: expect.stringContaining("kv: { stores: { default: { driver: 'redis' } } }"),
      message: "`kv.stores` must be a plain object.",
    }))
  })
})

describe("Cloudflare integration", () => {
  it("reads provisioned namespace ids by store name and lets a configured id win", () => {
    const target: { cloudflare?: { wrangler?: { kv_namespaces?: Array<{ binding: string, id?: string }> } } } = {}
    const config = normalize({
      stores: {
        default: { binding: "CACHE", driver: "cloudflare", namespaceName: "app-cache" },
        pinned: { binding: "PINNED", driver: "cloudflare", namespaceId: "configured-id", namespaceName: "pinned" },
        unrecorded: { binding: "UNRECORDED", driver: "cloudflare", namespaceName: "unrecorded" },
      },
    }, { env: {}, hosting: "cloudflare-module" })!

    configureCloudflareKV(target, config, {
      cloudflare: { kv: { default: "provisioned-cache", pinned: "provisioned-pinned" } },
      vercel: { kv: { unrecorded: "vercel-id" } },
    })

    expect(target.cloudflare!.wrangler!.kv_namespaces).toEqual([
      { binding: "CACHE", id: "provisioned-cache" },
      { binding: "PINNED", id: "configured-id" },
      { binding: "UNRECORDED" },
    ])
  })
})

describe("warnVercelKVFallback", () => {
  function expectVercelFallbackWarning(options: Parameters<typeof normalizeKVOptions>[0]) {
    const error = vi.fn()
    warnVercelKVFallback({ logger: { error } }, normalizeKVOptions(options), "vercel")
    expect(error).toHaveBeenCalledWith("Vercel hosting requires Upstash-backed KV. Set `KV_REST_API_URL` and `KV_REST_API_TOKEN`.")
  }

  it("reports explicit fs-lite on Vercel hosting", () => {
    expectVercelFallbackWarning({ driver: "fs-lite" })
  })

  it("reports named fs-lite stores on Vercel hosting", () => {
    expectVercelFallbackWarning({
      stores: {
        chat: { base: ".data/chat", driver: "fs-lite" },
        default: { driver: "upstash" },
      },
    })
  })
})

describe("unknown KV drivers", () => {
  it("lists the drivers for an unknown name", () => {
    expect(() => normalize({ driver: "toString" } as never)).toThrow(expect.objectContaining({
      code: "KV_INVALID_DRIVER",
      fix: expect.stringContaining("\"upstash\""),
      why: "`kv.driver` \"toString\" is not a KV driver.",
    }))
  })
})

describe("unknown KV store options", () => {
  const hostProfile = { binding: "STRATA_KV", namespaceId: "4f701e72f4414181b2a760cbb798fa8d" }

  it("throws for a driver option of a store without driver, and names the driver that reads it", () => {
    expect(() => normalize(hostProfile as never, { env: {}, hosting: "cloudflare" })).toThrow(expect.objectContaining({
      code: "KV_UNKNOWN_STORE_OPTION",
      fix: expect.stringContaining("Set `driver` to \"cloudflare\", which reads `binding`."),
      why: "`kv.binding` is not an option of a KV store without `driver`. ViteHub picks the driver from the host and would ignore it.",
    }))
    expect(normalize({ driver: "cloudflare", ...hostProfile }, { env: {}, hosting: "cloudflare" })?.store).toMatchObject(hostProfile)
  })

  it("throws for an option of another driver and for a key that no driver reads", () => {
    expect(() => normalize({ driver: "fs-lite", url: "redis://localhost:6379" } as never)).toThrow(expect.objectContaining({
      code: "KV_UNKNOWN_STORE_OPTION",
      fix: "Remove `url`, or set `driver` to \"redis\" or \"upstash\", which reads it.",
      why: "`kv.url` is not an option of the `fs-lite` KV driver.",
    }))
    expect(() => normalize({ stores: { default: { driver: "cloudflare", ttl: 60 } } } as never, { env: {}, hosting: "cloudflare" })).toThrow(expect.objectContaining({
      code: "KV_UNKNOWN_STORE_OPTION",
      why: "`kv.stores.default.ttl` is not an option of the `cloudflare` KV driver.",
    }))
    expect(() => normalize({ driver: "fs-lite", stores: { default: { driver: "fs-lite" } } } as never)).toThrow(expect.objectContaining({
      code: "KV_UNKNOWN_STORE_OPTION",
      why: "`kv` has `stores`, so it takes no other key, and it has `driver`.",
    }))
  })

  it("accepts every documented option of each driver", () => {
    const env = { KV_REST_API_TOKEN: "token", KV_REST_API_URL: "https://upstash.example" }
    expect(() => normalize({
      stores: {
        default: { driver: "cloudflare", binding: "KV", namespaceId: "id", namespaceName: "app", remote: false },
        database: { driver: "database", database: "default" },
        deno: { driver: "deno-kv", path: "./kv.sqlite", remote: false },
        fs: { driver: "fs-lite", base: ".data/kv", remote: false },
        redis: { driver: "redis", base: "app", url: "env:REDIS_URL" },
        upstash: { driver: "upstash", base: "app", remote: true, token: "token", url: "https://upstash.example" },
      },
    }, { env, hosting: "" })).not.toThrow()
    expect(() => normalize({ remote: true }, { env, hosting: "vercel" })).not.toThrow()
  })
})
