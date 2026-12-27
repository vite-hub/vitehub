import { generateKeyPairSync } from "node:crypto"

import { ForgeNetworkError, ForgeTimeoutError } from "forges"
import { describe, expect, it, vi } from "vitest"

import type { ForgeCachedResponse, ForgeResponseCache } from "../src/index.ts"
import { conditionalFetch, forgeMemoryCache, forgeProvider, useForge } from "../src/index.ts"

interface Resource { body: unknown, etag: string, link?: string }

function fakeGitHub(resources: Record<string, Resource>) {
  const calls: { url: string, authorization: string | null, ifNoneMatch: string | null, status: number }[] = []
  let tokens = 0
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input)
    const headers = new Headers(init?.headers)
    if ((init?.method ?? "GET") === "POST" && url.endsWith("/access_tokens")) {
      return Response.json({ token: `installation-token-${++tokens}`, expires_at: new Date(Date.now() + 3_600_000).toISOString() }, { status: 201 })
    }
    const resource = resources[url.replace("https://api.github.com", "")]
    const call = { url, authorization: headers.get("authorization"), ifNoneMatch: headers.get("if-none-match"), status: 200 }
    calls.push(call)
    if (!resource) {
      call.status = 404
      return Response.json({ message: "Not Found" }, { status: 404 })
    }
    const common = { etag: resource.etag, "x-ratelimit-limit": "5000", "x-ratelimit-remaining": "4999", "x-ratelimit-reset": "2000000000" }
    if (call.ifNoneMatch === resource.etag) {
      call.status = 304
      return new Response(null, { status: 304, headers: common })
    }
    return new Response(JSON.stringify(resource.body), {
      status: 200,
      headers: { ...common, "content-type": "application/json; charset=utf-8", ...(resource.link ? { link: resource.link } : {}) },
    })
  }
  return { calls, fetch, charged: () => calls.filter(call => call.status !== 304).length }
}

function copyingCache() {
  const entries = new Map<string, ForgeCachedResponse>()
  const cache: ForgeResponseCache = {
    get: key => structuredClone(entries.get(key)),
    set: (key, value) => void entries.set(key, structuredClone(value)),
    delete: key => void entries.delete(key),
  }
  return { cache, entries }
}

function privateKey() {
  return generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ format: "pem", type: "pkcs8" }).toString()
}

async function readAll(provider: Awaited<ReturnType<typeof forgeProvider>>, path: string) {
  const items: unknown[] = []
  let next: string | undefined = path
  while (next) {
    const response: { data: unknown, headers: Headers } = await provider.request<unknown>("GET", next)
    items.push(...(response.data as unknown[]))
    next = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get("link") ?? "")?.[1]
  }
  return items
}

describe("conditional Forge requests", () => {
  it.each([undefined, "1024"])("maps provider body timeouts with content-length %s", async (length) => {
    const fetcher: typeof fetch = async (_input, init) => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"data":'))
        const signal = init?.signal
        if (signal?.aborted) controller.error(signal.reason)
        else signal?.addEventListener("abort", () => controller.error(signal.reason), { once: true })
      },
    }), { headers: { etag: '"stall"', "content-type": "application/json", ...(length && { "content-length": length }) } })
    const provider = await forgeProvider({
      forge: "github", token: "test", timeout: 100, fetch: fetcher,
      conditionalRequests: { cache: forgeMemoryCache({ maxEntrySize: 16 }) },
    })
    await expect(provider.request("GET", "/stall")).rejects.toBeInstanceOf(ForgeTimeoutError)
  })

  it.each(["network", "abort"])("classifies a provider body %s after headers", async (failure) => {
    const abort = new AbortController()
    const reason = new Error("Stopped reading")
    let failBody = () => {}
    const fetcher: typeof fetch = async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"data":'))
        failBody = () => controller.error(new TypeError("Connection lost"))
      },
      pull() {
        if (failure === "abort") abort.abort(reason)
        failBody()
      },
    }), { headers: { etag: '"broken"', "content-type": "application/json" } })
    const provider = await forgeProvider({ forge: "github", token: "test", fetch: fetcher })
    const request = provider.request("GET", "/broken", { signal: abort.signal })
    if (failure === "abort") await expect(request).rejects.toBe(reason)
    else await expect(request).rejects.toBeInstanceOf(ForgeNetworkError)
  })

  it("uses the replacement headers when called with a Request and an init", async () => {
    const echo: typeof fetch = async (input, init) => Response.json(Object.fromEntries(new Request(input, init).headers))
    const request = new Request("https://api.github.com/user", { headers: { "accept-language": "es" } })
    const init = { headers: { accept: "application/json", authorization: "Bearer test" } }
    const result = await conditionalFetch(echo)(request, init)
    expect(await result.json()).toEqual(await (await echo(request, init)).json())
  })

  it("rejects null headers before calling the fetcher", async () => {
    const request = new Request("https://api.github.com/user", { headers: { authorization: "Bearer test" } })
    const fetcher = vi.fn<typeof fetch>()
    await expect(conditionalFetch(fetcher)(request, { headers: null as unknown as Headers })).rejects.toThrow(TypeError)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it("revalidates a repeated GET and returns the cached body on a 304", async () => {
    const github = fakeGitHub({ "/repos/acme/web/pulls/1": { body: { number: 1, title: "Fix" }, etag: "W/\"pr-1\"" } })
    const cache = forgeMemoryCache()
    const connection = { forge: "github" as const, token: "token-a", fetch: github.fetch, conditionalRequests: { cache } }

    const first = await (await forgeProvider(connection)).request("GET", "/repos/acme/web/pulls/1")
    const second = await (await forgeProvider(connection)).request("GET", "/repos/acme/web/pulls/1")

    expect(first.data).toEqual({ number: 1, title: "Fix" })
    expect(second.data).toEqual({ number: 1, title: "Fix" })
    expect(github.calls.map(call => [call.ifNoneMatch, call.status])).toEqual([[null, 200], ["W/\"pr-1\"", 304]])
    expect(second.headers.get("x-ratelimit-remaining")).toBe("4999")
  })

  it("returns the new body when the resource changed", async () => {
    const resources = { "/repos/acme/web/pulls/1": { body: { title: "Old" }, etag: "\"1\"" } }
    const github = fakeGitHub(resources)
    const connection = { forge: "github" as const, token: "token-a", fetch: github.fetch, conditionalRequests: { cache: forgeMemoryCache() } }
    await (await forgeProvider(connection)).request("GET", "/repos/acme/web/pulls/1")
    resources["/repos/acme/web/pulls/1"] = { body: { title: "New" }, etag: "\"2\"" }

    await expect((await forgeProvider(connection)).request("GET", "/repos/acme/web/pulls/1")).resolves.toMatchObject({ data: { title: "New" } })
    await expect((await forgeProvider(connection)).request("GET", "/repos/acme/web/pulls/1")).resolves.toMatchObject({ data: { title: "New" } })
    expect(github.calls.map(call => call.status)).toEqual([200, 200, 304])
  })

  it("caches each page of a list with its link header", async () => {
    const base = "https://api.github.com/repos/acme/web/issues/1/comments?per_page=2"
    const github = fakeGitHub({
      "/repos/acme/web/issues/1/comments?per_page=2": { body: [{ id: 1 }, { id: 2 }], etag: "\"p1\"", link: `<${base}&page=2>; rel="next"` },
      "/repos/acme/web/issues/1/comments?per_page=2&page=2": { body: [{ id: 3 }], etag: "\"p2\"" },
    })
    const connection = { forge: "github" as const, token: "token-a", fetch: github.fetch, conditionalRequests: { cache: forgeMemoryCache() } }

    await expect(readAll(await forgeProvider(connection), "/repos/acme/web/issues/1/comments?per_page=2")).resolves.toEqual([{ id: 1 }, { id: 2 }, { id: 3 }])
    await expect(readAll(await forgeProvider(connection), "/repos/acme/web/issues/1/comments?per_page=2")).resolves.toEqual([{ id: 1 }, { id: 2 }, { id: 3 }])

    expect(github.calls.map(call => [call.ifNoneMatch, call.status])).toEqual([[null, 200], [null, 200], ["\"p1\"", 304], ["\"p2\"", 304]])
  })

  it.each([["memory", forgeMemoryCache], ["copying", () => copyingCache().cache]] as const)("keeps the validator and headers of the latest 304 in a %s cache", async (_name, createCache) => {
    const url = "https://api.github.com/repos/acme/web/issues"
    const replies = [
      new Response("[1]", { headers: { "content-type": "application/json", etag: "\"one\"", link: "<page2>; rel=\"next\"" } }),
      new Response(null, { status: 304, headers: { etag: "W/\"one\"", link: "<page3>; rel=\"next\"", "last-modified": "Thu, 01 Jan 2026 10:00:00 GMT", "x-test": "temporary", "content-length": "0" } }),
      new Response(null, { status: 304 }),
    ]
    const validators: (string | null)[] = []
    const read = conditionalFetch(async (_input, init) => {
      validators.push(new Headers(init?.headers).get("if-none-match"))
      return replies.shift()!
    }, { cache: createCache() })

    const responses = []
    for (let pass = 0; pass < 3; pass++) {
      const response = await read(url, { headers: { authorization: "Bearer token" } })
      expect(await response.json()).toEqual([1])
      responses.push(response.headers)
    }

    expect(validators).toEqual([null, "\"one\"", "W/\"one\""])
    expect(responses.map(headers => [headers.get("link"), headers.get("last-modified"), headers.get("x-test"), headers.has("content-length")])).toEqual([
      ["<page2>; rel=\"next\"", null, null, false],
      ["<page3>; rel=\"next\"", "Thu, 01 Jan 2026 10:00:00 GMT", "temporary", false],
      ["<page3>; rel=\"next\"", "Thu, 01 Jan 2026 10:00:00 GMT", null, false],
    ])
  })

  it("does not let a late 304 replace a newer entry or restore an evicted one", async () => {
    const url = "https://api.github.com/repos/acme/web/issues"
    const init = { headers: { authorization: "Bearer token" } }
    const json = (n: number) => Response.json([n], { headers: { etag: `"v${n}"`, link: `page${n}` } })
    const late = () => {
      let resolve!: (response: Response) => void
      const promise = new Promise<Response>((done) => { resolve = done })
      return { promise, resume: () => resolve(new Response(null, { status: 304, headers: { etag: "W/\"v1\"", link: "page3" } })) }
    }
    const newer = late()
    const evicted = late()
    const replies: (Response | Promise<Response>)[] = [json(1), newer.promise, json(2), new Response(null, { status: 304 }), json(1), evicted.promise]
    const validators: (string | null)[] = []
    const { cache, entries } = copyingCache()
    const read = conditionalFetch(async (_input, options) => {
      validators.push(new Headers(options?.headers).get("if-none-match"))
      return await replies.shift()!
    }, { cache })

    expect(await (await read(url, init)).json()).toEqual([1])
    const pending = read(url, init)
    expect(await (await read(url, init)).json()).toEqual([2])
    newer.resume()
    expect(await (await pending).json()).toEqual([1])
    const fresh = await read(url, init)
    expect(await fresh.json()).toEqual([2])
    expect(fresh.headers.get("link")).toBe("page2")
    expect(validators).toEqual([null, "\"v1\"", "\"v1\"", "\"v2\""])

    entries.clear()
    expect(await (await read(url, init)).json()).toEqual([1])
    const afterEviction = read(url, init)
    entries.clear()
    evicted.resume()
    expect(await (await afterEviction).json()).toEqual([1])
    expect(entries.size).toBe(0)
  })

  it("shares entries across tokens of one identity, not across identities", async () => {
    const github = fakeGitHub({ "/repos/acme/web/pulls/1": { body: { number: 1 }, etag: "\"pr\"" } })
    const cache = forgeMemoryCache()
    const read = async (token: string, identity: string) =>
      (await forgeProvider({ forge: "github", token, fetch: github.fetch, conditionalRequests: { cache, identity } })).request("GET", "/repos/acme/web/pulls/1")

    await read("token-1", "app:1:42")
    await read("token-2", "app:1:42")
    await read("token-3", "app:1:43")

    expect(github.calls.map(call => call.status)).toEqual([200, 304, 200])
  })

  it("keys entries by token without an identity", async () => {
    const github = fakeGitHub({ "/user": { body: { login: "a" }, etag: "\"u\"" } })
    const cache = forgeMemoryCache()
    const read = async (token: string) => (await forgeProvider({ forge: "github", token, fetch: github.fetch, conditionalRequests: { cache } })).request("GET", "/user")
    await read("token-a")
    await read("token-b")
    await read("token-a")
    expect(github.calls.map(call => call.status)).toEqual([200, 200, 304])
  })

  it("leaves writes, anonymous reads and opted-out providers alone", async () => {
    const github = fakeGitHub({ "/repos/acme/web": { body: { id: 1 }, etag: "\"r\"" } })
    for (let pass = 0; pass < 2; pass++) {
      await (await forgeProvider({ forge: "github", fetch: github.fetch })).request("GET", "/repos/acme/web")
      await (await forgeProvider({ forge: "github", token: "t", fetch: github.fetch, conditionalRequests: false })).request("GET", "/repos/acme/web")
    }
    expect(github.calls.every(call => call.ifNoneMatch === null)).toBe(true)
  })

  it("keeps other entries when a replacement exceeds the whole cache", () => {
    const cache = forgeMemoryCache({ maxSize: 4 })
    cache.set("a", { etag: "1", body: "12", headers: [] })
    cache.set("b", { etag: "2", body: "34", headers: [] })
    cache.set("b", { etag: "3", body: "12345", headers: [] })

    expect(cache.get("b")).toBeUndefined()
    expect(cache.get("a")).toMatchObject({ etag: "1" })
  })

  it("drops the oldest entries past the size cap", async () => {
    const cache = forgeMemoryCache({ maxSize: 10 })
    cache.set("a", { etag: "1", body: "123456", headers: [] })
    cache.set("b", { etag: "2", body: "123456", headers: [] })
    expect(cache.get("a")).toBeUndefined()
    expect(cache.get("b")).toMatchObject({ etag: "2" })
  })

  it("keeps useForge() entries through GitHub App token rotation, per installation", async () => {
    const github = fakeGitHub({ "/repos/acme/web/pulls/1": { body: { number: 1 }, etag: "\"pr\"" } })
    const key = privateKey()
    const forgeFor = (installation: string) => useForge({ env: { VITEHUB_GITHUB_APP_ID: "7", VITEHUB_GITHUB_PRIVATE_KEY: key, VITEHUB_GITHUB_INSTALLATION_ID: installation, VITEHUB_GITHUB_APP_OWNER: "acme" }, fetch: github.fetch })
    const read = async (installation: string, refresh: boolean) => {
      const [error, provider] = await forgeFor(installation).provider({ refresh })
      if (error) throw error
      return await provider.request("GET", "/repos/acme/web/pulls/1")
    }

    await read("42", false)
    await read("42", true)
    await read("43", false)

    expect(github.calls.map(call => [call.authorization, call.status])).toEqual([
      ["Bearer installation-token-1", 200],
      ["Bearer installation-token-2", 304],
      ["Bearer installation-token-3", 200],
    ])
  })

  it("streams headers and chunks before EOF, skips caching oversized responses, and replays small cached bodies on 304", async () => {
    const encoder = new TextEncoder()
    const decoder = new TextDecoder()

    const createGatedFetch = (chunks: [string, string], etag: string) => {
      let releaseFinal!: () => void
      const gate = new Promise<void>((resolve) => { releaseFinal = resolve })
      const ifNoneMatches: Array<string | null> = []
      const fetcher: typeof fetch = async (_input, init) => {
        const headers = new Headers(init?.headers)
        const inm = headers.get("if-none-match")
        ifNoneMatches.push(inm)
        if (inm === etag) return new Response(null, { status: 304, headers: { etag } })
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(encoder.encode(chunks[0]))
            await gate
            controller.enqueue(encoder.encode(chunks[1]))
            controller.close()
          },
        })
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "application/json; charset=utf-8", etag },
        })
      }
      return { fetcher, ifNoneMatches, releaseFinal }
    }

    const oversizedCache = forgeMemoryCache({ maxEntrySize: 16 })
    const large = createGatedFetch(["{\"data\":\"12345678901234567890", "\"}"], "\"large-1\"")
    const largeFetch = conditionalFetch(large.fetcher, { cache: oversizedCache })

    const largeResponse = await largeFetch("https://api.github.com/large", { headers: { authorization: "Bearer token" } })
    expect(largeResponse.status).toBe(200)
    expect(largeResponse.headers.get("etag")).toBe("\"large-1\"")
    const largeReader = largeResponse.body!.getReader()
    const firstLarge = await largeReader.read()
    expect(firstLarge.done).toBe(false)
    expect(decoder.decode(firstLarge.value)).toBe("{\"data\":\"12345678901234567890")
    large.releaseFinal()
    const secondLarge = await largeReader.read()
    expect(decoder.decode(secondLarge.value)).toBe("\"}")
    expect((await largeReader.read()).done).toBe(true)

    const largeAgain = await largeFetch("https://api.github.com/large", { headers: { authorization: "Bearer token" } })
    expect(await largeAgain.text()).toBe("{\"data\":\"12345678901234567890\"}")
    expect(large.ifNoneMatches).toEqual([null, null])

    const smallCache = forgeMemoryCache({ maxEntrySize: 128 })
    const small = createGatedFetch(["{\"ok\":", "true}"], "\"small-1\"")
    const smallFetch = conditionalFetch(small.fetcher, { cache: smallCache })

    const smallResponse = await smallFetch("https://api.github.com/small", { headers: { authorization: "Bearer token" } })
    expect(smallResponse.status).toBe(200)
    expect(smallResponse.headers.get("etag")).toBe("\"small-1\"")
    const smallReader = smallResponse.body!.getReader({ mode: "byob" })
    const firstSmall = await smallReader.read(new Uint8Array(16))
    expect(firstSmall.done).toBe(false)
    expect(decoder.decode(firstSmall.value)).toBe("{\"ok\":")
    small.releaseFinal()
    const secondSmall = await smallReader.read(new Uint8Array(16))
    expect(decoder.decode(secondSmall.value)).toBe("true}")
    expect((await smallReader.read(new Uint8Array(16))).done).toBe(true)

    const replayed = await smallFetch("https://api.github.com/small", { headers: { authorization: "Bearer token" } })
    expect(replayed.status).toBe(200)
    expect(await replayed.json()).toEqual({ ok: true })
    expect(small.ifNoneMatches).toEqual([null, "\"small-1\""])
  })
})
