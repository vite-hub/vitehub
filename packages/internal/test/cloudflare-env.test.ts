import { AsyncLocalStorage } from "node:async_hooks"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  clearActiveCloudflareEnv,
  getActiveCloudflareBinding,
  getActiveCloudflareEnv,
  getActiveCloudflareRequestScope,
  getCloudflareEnv,
  installCloudflareRequestEnv,
  resolveWaitUntil,
  runWithActiveCloudflareEnv,
  setActiveCloudflareEnv,
} from "../src/runtime/cloudflare-env.ts"
import { workerEnvKey } from "../src/runtime/cloudflare-env-lookup.ts"

afterEach(() => clearActiveCloudflareEnv())

describe("Cloudflare environment context", () => {
  it("installs the env of a request event, then the fallback, and keeps the active env without either", () => {
    const request = { KV: "request" }
    const fallback = { KV: "module" }
    installCloudflareRequestEnv({ req: { runtime: { cloudflare: { env: request } } } }, fallback)
    expect(getActiveCloudflareEnv()).toBe(request)
    installCloudflareRequestEnv({}, fallback)
    expect(getActiveCloudflareEnv()).toBe(fallback)
    installCloudflareRequestEnv({ req: { runtime: { name: "node" } } })
    expect(getActiveCloudflareEnv()).toBe(fallback)
  })

  it("does not expose inherited environment bindings", () => {
    const env = Object.create({ BUCKET: "inherited-bucket" }) as Record<string, unknown>
    setActiveCloudflareEnv(env)

    expect(getActiveCloudflareEnv()).toBe(env)
    expect(getActiveCloudflareBinding("BUCKET")).toBeUndefined()
  })

  it("keeps the host bindings when the env reads globalThis.__env__", () => {
    const scope = globalThis as { __env__?: Record<PropertyKey, unknown> }
    const workersEnv = new Proxy({}, {
      get: (_, key) => scope.__env__?.[key],
      has: (_, key) => Boolean(scope.__env__ && key in scope.__env__),
      ownKeys: () => Reflect.ownKeys(scope.__env__ ?? {}),
      getOwnPropertyDescriptor: (_, key) => scope.__env__ && key in scope.__env__
        ? { configurable: true, enumerable: true, value: scope.__env__[key], writable: true }
        : undefined,
    }) as Record<string, unknown>
    const bindings = { BUCKET: "dev-bucket" }
    scope.__env__ = bindings

    setActiveCloudflareEnv(workersEnv)
    setActiveCloudflareEnv(workersEnv)

    expect(scope.__env__).toBe(bindings)
    expect({ ...workersEnv }).toEqual({ BUCKET: "dev-bucket" })
    expect(getActiveCloudflareBinding("BUCKET")).toBe("dev-bucket")

    const requestEnv = { BUCKET: "request-bucket" }
    setActiveCloudflareEnv(requestEnv)
    expect(scope.__env__).toBe(requestEnv)
  })

  it("uses the fallback when the ambient environment is explicitly undefined", () => {
    const fallback = { BUCKET: "fallback-bucket" }
    const scope = globalThis as { __env__?: Record<string, unknown> }
    setActiveCloudflareEnv(fallback)
    scope.__env__ = undefined

    expect(getActiveCloudflareEnv()).toBe(fallback)
    expect(getActiveCloudflareBinding("BUCKET")).toBe("fallback-bucket")
  })

  it("falls back to the Worker env of the generated plugin after every request env", () => {
    const scope = globalThis as typeof globalThis & { __env__?: Record<string, unknown> } & Record<symbol, unknown>
    const worker = { BUCKET: "worker-bucket" }
    scope[workerEnvKey] = worker
    try {
      expect(getActiveCloudflareBinding("BUCKET")).toBe("worker-bucket")
      scope.__env__ = { BUCKET: "host-bucket" }
      expect(getActiveCloudflareBinding("BUCKET")).toBe("host-bucket")
      runWithActiveCloudflareEnv({ BUCKET: "request-bucket" }, () => expect(getActiveCloudflareBinding("BUCKET")).toBe("request-bucket"))
      delete scope.__env__
      expect(getActiveCloudflareBinding("BUCKET")).toBe("worker-bucket")
      runWithActiveCloudflareEnv(undefined, () => expect(getActiveCloudflareEnv()).toBeUndefined())
    }
    finally {
      delete scope[workerEnvKey]
    }
  })

  it("clears the installed environment and its bindings", async () => {
    setActiveCloudflareEnv({ BUCKET: "old-bucket" })

    clearActiveCloudflareEnv()

    expect(getActiveCloudflareEnv()).toBeUndefined()
    expect(getActiveCloudflareBinding("BUCKET")).toBeUndefined()
    await Promise.resolve()
    expect(getCloudflareEnv({})).toBeUndefined()
  })

  it("clears only the current request context without disabling another request", async () => {
    let release: () => void = () => {}
    const waiting = new Promise<void>(resolve => { release = resolve })
    const otherRequest = runWithActiveCloudflareEnv({ BUCKET: "other-bucket" }, async () => {
      await waiting
      expect(getActiveCloudflareBinding("BUCKET")).toBe("other-bucket")
    })

    try {
      runWithActiveCloudflareEnv({ BUCKET: "cleared-bucket" }, () => {
        clearActiveCloudflareEnv()
        expect(getActiveCloudflareBinding("BUCKET")).toBeUndefined()
      })
    }
    finally {
      release()
      await otherRequest
    }
  })

  it("does not retain a handler environment after nested cleanup", async () => {
    const outer = { BUCKET: "outer-bucket" }
    const handler = { BUCKET: "handler-bucket" }
    setActiveCloudflareEnv(outer)

    await runWithActiveCloudflareEnv(handler, async () => {
      clearActiveCloudflareEnv()
      expect(getActiveCloudflareBinding("BUCKET")).toBeUndefined()
    })

    expect(getActiveCloudflareBinding("BUCKET")).toBe("outer-bucket")
  })

  it("can read event bindings without inheriting the ambient environment", () => {
    const ambient = { name: "ambient" }
    const eventEnv = { name: "event" }
    setActiveCloudflareEnv(ambient)
    expect(getCloudflareEnv({})).toBe(ambient)
    expect(getCloudflareEnv({}, { fallback: false })).toBeUndefined()
    expect(getCloudflareEnv({ env: eventEnv }, { fallback: false })).toBe(eventEnv)
  })

  it("does not read inherited event environment carriers", () => {
    const eventEnv = { name: "inherited" }
    const event = Object.create({ env: eventEnv }) as object

    expect(getCloudflareEnv(event, { fallback: false })).toBeUndefined()
  })

  it("does not read inherited event lifetime carriers", () => {
    const waitUntil = () => {}
    const event = Object.create({ waitUntil }) as object

    expect(resolveWaitUntil(event)).toBeUndefined()
  })

  it("can prefer a host lifetime without changing default event precedence", () => {
    const owners: unknown[] = []
    const waitUntil = function (this: unknown) { owners.push(this) }
    const host = { waitUntil }
    const event = { context: { cloudflare: { context: host } }, waitUntil }
    const task = Promise.resolve()
    resolveWaitUntil(event)?.(task)
    resolveWaitUntil(event, { preferHost: true })?.(task)
    expect(owners).toEqual([event, host])
  })

  it("shares request bindings across bundled runtime copies", async () => {
    const first = await import("../src/runtime/cloudflare-env.ts?copy=first")
    const second = await import("../src/runtime/cloudflare-env.ts?copy=second")

    await first.runWithActiveCloudflareEnv({ BLOB: "bucket" }, async () => {
      await Promise.resolve()
      expect(second.getActiveCloudflareBinding("BLOB")).toBe("bucket")
    })
  })

  it("restores the fallback environment after synchronous request context", () => {
    const fallback = { name: "fallback" }
    const request = { name: "request" }
    setActiveCloudflareEnv(fallback)

    expect(runWithActiveCloudflareEnv(request, getActiveCloudflareEnv)).toBe(request)
    expect(getActiveCloudflareEnv()).toBe(fallback)
  })

  it("masks the fallback environment in an explicit empty request context", () => {
    const fallback = { name: "fallback" }
    setActiveCloudflareEnv(fallback)

    expect(runWithActiveCloudflareEnv(undefined, getActiveCloudflareEnv)).toBeUndefined()
    expect(getActiveCloudflareEnv()).toBe(fallback)
  })

  it("restores the fallback environment after asynchronous request context", async () => {
    const fallback = { name: "fallback" }
    const request = { name: "request" }
    setActiveCloudflareEnv(fallback)

    await expect(runWithActiveCloudflareEnv(request, async () => {
      await Promise.resolve()
      return getActiveCloudflareEnv()
    })).resolves.toBe(request)
    expect(getActiveCloudflareEnv()).toBe(fallback)
  })

  it("short-circuits getCloudflareEnv and resolveWaitUntil on the first matching carrier", () => {
    let contextReads = 0
    let reqReads = 0
    const directEnv = { DB: "direct" }
    const directWaitUntil = () => {}
    const directEvent = {
      env: directEnv,
      waitUntil: directWaitUntil,
      get context() {
        contextReads += 1
        return undefined
      },
      get req() {
        reqReads += 1
        return undefined
      },
    }

    expect(getCloudflareEnv(directEvent, { fallback: false })).toBe(directEnv)
    expect(resolveWaitUntil(directEvent)).toBeTypeOf("function")
    expect(contextReads).toBe(0)
    expect(reqReads).toBe(0)

    const contextEnv = { DB: "context" }
    const contextWaitUntil = () => {}
    const h3Event = {
      context: { cloudflare: { env: contextEnv, context: { waitUntil: contextWaitUntil } } },
      get req() {
        reqReads += 1
        return undefined
      },
    }
    expect(getCloudflareEnv(h3Event, { fallback: false })).toBe(contextEnv)
    expect(resolveWaitUntil(h3Event, { preferHost: true })).toBeTypeOf("function")
    expect(reqReads).toBe(0)
  })

  it("caches unsupported AsyncLocalStorage.enterWith after the first failure", async () => {
    const enterWith = vi.spyOn(AsyncLocalStorage.prototype, "enterWith").mockImplementation(() => {
      throw new Error("AsyncLocalStorage.enterWith is not implemented")
    })
    try {
      const workerCopy = await import("../src/runtime/cloudflare-env.ts?copy=enter-with-unsupported")
      const env = { KV: "worker-kv" }
      for (let index = 0; index < 10; index++) workerCopy.setActiveCloudflareEnv(env)
      expect(enterWith).toHaveBeenCalledTimes(1)
      expect(workerCopy.getActiveCloudflareEnv()).toBe(env)
      expect(workerCopy.getActiveCloudflareBinding("KV")).toBe("worker-kv")
      workerCopy.clearActiveCloudflareEnv()
      expect(enterWith).toHaveBeenCalledTimes(1)
    }
    finally {
      enterWith.mockRestore()
    }
  })

  it("preserves request scope identity across nested runWithActiveCloudflareEnv calls with the same env", () => {
    const env = { HYPERDRIVE: { connectionString: "postgres://hyperdrive/app" } }
    const otherEnv = { HYPERDRIVE: { connectionString: "postgres://other/app" } }
    setActiveCloudflareEnv(env)

    const first = runWithActiveCloudflareEnv(env, () => {
      const outer = getActiveCloudflareRequestScope()
      const nested = runWithActiveCloudflareEnv(env, () => {
        const inner = getActiveCloudflareRequestScope()
        const deeper = runWithActiveCloudflareEnv(env, () => getActiveCloudflareRequestScope())
        expect(deeper).toBe(outer)
        return inner
      })
      expect(nested).toBe(outer)

      runWithActiveCloudflareEnv(env, clearActiveCloudflareEnv)
      expect(getActiveCloudflareEnv()).toBe(env)
      expect(getActiveCloudflareRequestScope()).toBe(outer)
      const different = runWithActiveCloudflareEnv(otherEnv, () => getActiveCloudflareRequestScope())
      expect(different).not.toBe(outer)
      expect(getActiveCloudflareRequestScope()).toBe(outer)
      return outer
    })

    const second = runWithActiveCloudflareEnv(env, () => getActiveCloudflareRequestScope())
    expect(first).toBeDefined()
    expect(second).toBeDefined()
    expect(second).not.toBe(first)
  })

  it("keeps the active request scope and skips enterWith when setActiveCloudflareEnv receives the same scoped env", async () => {
    const env = { KV: "worker-kv" }
    const enterWith = vi.spyOn(AsyncLocalStorage.prototype, "enterWith")
    try {
      const workerCopy = await import("../src/runtime/cloudflare-env.ts?copy=enter-with-same-scoped")
      workerCopy.runWithActiveCloudflareEnv(env, () => {
        const scopeBefore = workerCopy.getActiveCloudflareRequestScope()
        enterWith.mockClear()
        workerCopy.setActiveCloudflareEnv(env)
        expect(enterWith).not.toHaveBeenCalled()
        expect(workerCopy.getActiveCloudflareRequestScope()).toBe(scopeBefore)
      })
    }
    finally {
      enterWith.mockRestore()
    }
  })
})
