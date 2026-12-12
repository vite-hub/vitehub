import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { defineAuth } from "../src/index.ts"
import { createAuthForRequest, resetAuth } from "../src/internal/server.ts"
import { ensureWebContainerRequestState } from "../src/web-container-request-state.ts"

type RequestState = WeakMap<object, unknown>
interface RequestStateStorage {
  getStore: () => RequestState | undefined
  run: <T>(store: RequestState, fn: () => T) => T
}

const globalKey = Symbol.for("better-auth:global")
type Globals = typeof globalThis & { [globalKey]?: { context: { requestStateAsyncStorage?: RequestStateStorage } } }
const globals = globalThis as Globals
const origin = "https://app.example.com"
let saved: Globals[typeof globalKey]

function storageThatLosesItsStoreAtFirstAwait(): RequestStateStorage {
  let current: RequestState | undefined
  return {
    getStore: () => current,
    run(store, fn) {
      current = store
      try {
        return fn()
      }
      finally {
        current = undefined
      }
    },
  }
}

function installedStorage(): RequestStateStorage {
  const storage = globals[globalKey]?.context.requestStateAsyncStorage
  if (!storage) throw new Error("No request-state storage installed")
  return storage
}

async function sessionStatus(): Promise<number> {
  vi.spyOn(console, "error").mockImplementation(() => {})
  const auth = createAuthForRequest(defineAuth({ emailAndPassword: { enabled: true } }), new Request(origin))
  const signUp = await auth.handler(new Request(`${origin}/api/auth/sign-up/email`, {
    body: JSON.stringify({ email: "ada@example.com", name: "Ada", password: "correct-horse-battery" }),
    headers: { "content-type": "application/json", origin },
    method: "POST",
  }))
  expect(signUp.status).toBe(200)
  const cookie = signUp.headers.getSetCookie().map(value => value.split(";")[0]).join("; ")
  return (await auth.handler(new Request(`${origin}/api/auth/get-session`, { headers: { cookie } }))).status
}

beforeEach(() => {
  saved = globals[globalKey]
  delete globals[globalKey]
})

afterEach(() => {
  delete process.versions.webcontainer
  if (saved) globals[globalKey] = saved
  else delete globals[globalKey]
  resetAuth()
  vi.restoreAllMocks()
})

describe("Auth WebContainer request state", () => {
  it("does nothing outside a WebContainer", () => {
    ensureWebContainerRequestState()
    expect(globals[globalKey]).toBeUndefined()
  })

  it("keeps the request state across awaits inside a WebContainer and reports it once", async () => {
    process.versions.webcontainer = "1"
    const info = vi.spyOn(console, "info").mockImplementation(() => {})
    ensureWebContainerRequestState()
    ensureWebContainerRequestState()
    const storage = installedStorage()
    expect(storage.getStore()).toBeUndefined()

    const store: RequestState = new WeakMap()
    const read = await storage.run(store, async () => {
      await new Promise(resolve => setTimeout(resolve, 1))
      return storage.getStore()
    })
    expect(read).toBe(store)
    expect(storage.getStore()).toBeUndefined()
    expect(() => storage.run(store, () => { throw new Error("sync failure") })).toThrow("sync failure")
    expect(storage.getStore()).toBeUndefined()
    expect(installedStorage()).toBe(storage)
    expect(info).toHaveBeenCalledOnce()
  })

  it("gives overlapping requests an empty state instead of the other request's state", async () => {
    process.versions.webcontainer = "1"
    vi.spyOn(console, "info").mockImplementation(() => {})
    ensureWebContainerRequestState()
    const storage = installedStorage()
    const first: RequestState = new WeakMap()
    const second: RequestState = new WeakMap()
    let finishSecond = () => {}
    const two = storage.run(second, () => new Promise<void>(resolve => { finishSecond = resolve }))
    const seen = await storage.run(first, async () => storage.getStore())
    finishSecond()
    await two
    expect(seen).toBeInstanceOf(WeakMap)
    expect(seen).not.toBe(first)
    expect(seen).not.toBe(second)
    expect(storage.getStore()).toBeUndefined()
  })

  it("lets Better Auth read a session when AsyncLocalStorage loses its store across awaits", async () => {
    globals[globalKey] = { context: { requestStateAsyncStorage: storageThatLosesItsStoreAtFirstAwait() } }
    expect(await sessionStatus()).toBe(500)

    resetAuth()
    process.versions.webcontainer = "1"
    vi.spyOn(console, "info").mockImplementation(() => {})
    globals[globalKey] = { context: { requestStateAsyncStorage: storageThatLosesItsStoreAtFirstAwait() } }
    expect(await sessionStatus()).toBe(200)
  })
})
