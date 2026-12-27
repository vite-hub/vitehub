import { afterEach, describe, expect, it, vi } from "vitest"

import { clientAddressHeader, withClientAddress } from "../src/client-address.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

function createWrappedApi() {
  const received: Array<{ headers?: unknown, request?: Request } | undefined> = []
  const auth = {
    handler: async () => new Response("ok"),
    api: {
      getSession(input?: { headers?: ConstructorParameters<typeof Headers>[0], request?: Request }) {
        received.push(input)
        return input
      },
    },
  }
  const wrapped = withClientAddress(auth as never) as unknown as typeof auth
  return { received, wrapped }
}

describe("withClientAddress api wrapper", () => {
  it("returns the input directly without cloning Headers when the client address header is absent", () => {
    const { wrapped } = createWrappedApi()
    const headers = new Headers({ authorization: "Bearer token", cookie: "session=abc" })
    const input = { headers }
    const hasSpy = vi.spyOn(headers, "has")
    const iteratorSpy = vi.spyOn(headers, Symbol.iterator)
    const entriesSpy = vi.spyOn(headers, "entries")

    const result = wrapped.api.getSession(input)

    expect(result).toBe(input)
    expect(result?.headers).toBe(headers)
    expect(hasSpy).toHaveBeenCalledWith(clientAddressHeader)
    expect(iteratorSpy).not.toHaveBeenCalled()
    expect(entriesSpy).not.toHaveBeenCalled()
  })

  it("clones and strips the client address header from a Headers instance without mutating the original", () => {
    const { wrapped } = createWrappedApi()
    const headers = new Headers({ cookie: "session=abc", "X-ViteHub-Client-Address": "203.0.113.10" })
    const input = { headers }

    const result = wrapped.api.getSession(input)

    expect(result).not.toBe(input)
    expect(result?.headers).toBeInstanceOf(Headers)
    expect(result?.headers).not.toBe(headers)
    if (!(result?.headers instanceof Headers)) throw new Error("Expected cloned Headers")
    expect(result.headers.has(clientAddressHeader)).toBe(false)
    expect(result.headers.get("cookie")).toBe("session=abc")
    expect(headers.get(clientAddressHeader)).toBe("203.0.113.10")
  })

  it("strips the client address header from plain header records and keeps inputs without it unchanged", () => {
    const { wrapped } = createWrappedApi()
    const clean = { headers: { cookie: "session=abc" } }
    expect(wrapped.api.getSession(clean)).toBe(clean)

    const spoofed = { headers: { cookie: "session=abc", "X-ViteHub-Client-Address": "203.0.113.20" } }
    const result = wrapped.api.getSession(spoofed)
    expect(result).not.toBe(spoofed)
    expect(result?.headers).toBeInstanceOf(Headers)
    if (!(result?.headers instanceof Headers)) throw new Error("Expected cloned Headers")
    expect(result.headers.has(clientAddressHeader)).toBe(false)
    expect(result.headers.get("cookie")).toBe("session=abc")
  })

  it("lazily wraps endpoints via Proxy while preserving Object.keys, Object.values, in, and metadata", async () => {
    const { withSessionMarker } = await import("../src/session-marker.ts")
    const getSession = Object.assign((input?: { headers?: Headers }) => input, { path: "/get-session", options: { method: "GET" } })
    const signOut = Object.assign((input?: { headers?: Headers }) => input, { path: "/sign-out", options: { method: "POST" } })
    const auth = {
      handler: async () => new Response("ok"),
      api: { getSession, signOut },
    }
    const wrapped = withSessionMarker(withClientAddress(auth as never)) as unknown as typeof auth

    expect("getSession" in wrapped.api).toBe(true)
    expect("missing" in wrapped.api).toBe(false)
    expect(Object.keys(wrapped.api)).toEqual(["getSession", "signOut"])
    expect(Object.getOwnPropertyDescriptor(wrapped.api, "getSession")?.value).toBe(wrapped.api.getSession)
    expect(Object.values(wrapped.api).map(endpoint => endpoint.path)).toEqual(["/get-session", "/sign-out"])
    expect(wrapped.api.signOut.options.method).toBe("POST")
  })
})
