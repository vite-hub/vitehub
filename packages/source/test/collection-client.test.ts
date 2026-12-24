import { effectScope, nextTick, ref } from "vue"
import { describe, expect, it, onTestFinished, vi } from "vitest"
import * as v from "valibot"
import { normalizeRuntimeDiagnosticError } from "@vite-hub/runtime"

import { defineCollection } from "../src/index.ts"
import { CollectionAccessError, useCollection } from "../src/client.ts"

import type { CollectionPage } from "../src/index.ts"
import type { CollectionRequester, UseCollectionReturn } from "../src/client.ts"

const definition = defineCollection(async () => [] as Array<{ id: number }>, {
  access: "public",
  cursor: (item: { id: number }) => item.id,
  cursorSchema: v.number(),
  querySchema: v.object({ search: v.optional(v.string()) }),
})

declare global {
  interface ViteHubCollectionMap {
    "*/specials": typeof definition
    items: typeof definition
  }
}

interface RequestCall {
  endpoint: string
  options: Parameters<CollectionRequester>[1]
  reject: (error: unknown) => void
  resolve: (value: unknown) => void
}

function controlledRequester() {
  const calls: RequestCall[] = []
  const request: CollectionRequester = (endpoint, options) =>
    new Promise<unknown>((resolve, reject) => {
      const call: RequestCall = { endpoint, options, reject, resolve }
      options.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true })
      calls.push(call)
    })
  return { calls, request }
}

function mount(name: "items" | "*/specials", options: Record<string, unknown>) {
  const scope = effectScope()
  onTestFinished(() => scope.stop())
  let collection!: UseCollectionReturn<typeof definition>
  scope.run(() => {
    collection = useCollection(name, options)
  })
  return collection
}

function mountCollection(name: "items" | "*/specials", options: Record<string, unknown> = {}) {
  const { calls, request } = controlledRequester()
  return { calls, collection: mount(name, { request, ...options }) }
}

function page(items: Array<{ id: number }>, nextCursor: string | null): CollectionPage<{ id: number }> {
  return { items, nextCursor }
}

async function settle() {
  await Promise.resolve()
  await nextTick()
  await Promise.resolve()
}

describe("useCollection", () => {
  it("fetches the first page and appends cursor pages", async () => {
    const { calls, collection } = mountCollection("items", {
      immediate: false,
      limit: 2,
    })

    const firstRequest = collection.refresh()
    expect(calls[0]).toMatchObject({
      endpoint: "/api/items",
      options: { query: { cursor: undefined, limit: 2 } },
    })
    calls[0]!.resolve(page([{ id: 1 }, { id: 2 }], "next"))
    await firstRequest
    expect(collection.items.value).toEqual([{ id: 1 }, { id: 2 }])
    expect(collection.hasMore.value).toBe(true)

    const nextRequest = collection.loadMore()
    expect(calls[1]!.options.query).toMatchObject({ cursor: "next", limit: 2 })
    calls[1]!.resolve(page([{ id: 3 }], null))
    await nextRequest
    expect(collection.items.value).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }])
    expect(collection.hasMore.value).toBe(false)
  })

  it("exposes total and facets from the latest page", async () => {
    const { calls, collection } = mountCollection("items", { immediate: false })
    expect(collection.total.value).toBeUndefined()
    expect(collection.facets.value).toBeUndefined()

    const first = collection.refresh()
    calls[0]!.resolve({ ...page([{ id: 1 }], "next"), facets: { kind: [{ count: 3, value: "a" }] }, total: 3 })
    await expect(first).resolves.toEqual({ facets: { kind: [{ count: 3, value: "a" }] }, items: [{ id: 1 }], nextCursor: "next", total: 3 })
    expect(collection.total.value).toBe(3)
    expect(collection.facets.value).toEqual({ kind: [{ count: 3, value: "a" }] })

    const next = collection.loadMore()
    calls[1]!.resolve({ ...page([{ id: 2 }], null), facets: { kind: [{ count: 2, value: "a" }] }, total: 2 })
    await next
    expect(collection.total.value).toBe(2)
    expect(collection.facets.value).toEqual({ kind: [{ count: 2, value: "a" }] })
  })

  it("rejects malformed total and facets", async () => {
    for (const body of [{ total: -1 }, { total: "3" }, { facets: { kind: [{ value: 1, count: 1 }] } }, { facets: { kind: [{ value: "a", count: -1 }] } }, { facets: [] }]) {
      const { calls, collection } = mountCollection("items", { immediate: false })
      const refresh = collection.refresh()
      calls[0]!.resolve({ ...page([], null), ...body })
      await refresh
      expect(collection.error.value).toMatchObject({ code: "SOURCE_R0002" })
    }
  })

  it("prefixes the generated endpoint with the application base URL", async () => {
    vi.stubGlobal("__VITEHUB_APP_BASE_URL__", "/portal/")
    onTestFinished(() => {
      vi.unstubAllGlobals()
    })
    const { calls, collection } = mountCollection("items", { immediate: false })

    const refresh = collection.refresh()
    expect(calls[0]!.endpoint).toBe("/portal/api/items")
    calls[0]!.resolve(page([], null))
    await refresh
  })

  it("escapes literal wildcard Collection route segments", async () => {
    const { calls, collection } = mountCollection("*/specials", { immediate: false })

    const refresh = collection.refresh()
    expect(calls[0]!.endpoint).toBe("/api/%2A/specials")
    calls[0]!.resolve(page([], null))
    await refresh
  })

  it.each(["", "./", "../", "https://cdn.example.com/", "//cdn.example.com/"])(
    "anchors the non-root-relative application base %j at the deployment root",
    async baseURL => {
      vi.stubGlobal("__VITEHUB_APP_BASE_URL__", baseURL)
      onTestFinished(() => {
        vi.unstubAllGlobals()
      })
      const { calls, collection } = mountCollection("items", { immediate: false })

      const refresh = collection.refresh()
      expect(calls[0]!.endpoint).toBe("/api/items")
      calls[0]!.resolve(page([], null))
      await refresh
    },
  )

  it("loads every cursor page with one stable filter", async () => {
    const { calls, collection } = mountCollection("items", {
      all: true,
      filter: { search: "Ada" },
      immediate: false,
      limit: 2,
    })

    const refresh = collection.refresh()
    expect(calls[0]!.options.query).toEqual({
      cursor: undefined,
      limit: 2,
      search: "Ada",
    })
    calls[0]!.resolve(page([{ id: 1 }, { id: 2 }], "next"))
    await settle()
    expect(collection.items.value).toEqual([])
    expect(calls[1]!.options.query).toEqual({ cursor: "next", limit: 2, search: "Ada" })
    calls[1]!.resolve(page([{ id: 3 }], null))
    await refresh

    expect(collection.items.value).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }])
    expect(collection.hasMore.value).toBe(false)
  })

  it("preserves total when later all-pages responses omit it", async () => {
    const { calls, collection } = mountCollection("items", { all: true, immediate: false })

    const refresh = collection.refresh()
    calls[0]!.resolve({ ...page([{ id: 1 }], "next"), total: 2 })
    await settle()
    calls[1]!.resolve(page([{ id: 2 }], null))
    await expect(refresh).resolves.toMatchObject({ items: [{ id: 1 }, { id: 2 }], total: 2 })
    expect(collection.total.value).toBe(2)
  })

  it("preserves facets when later all-pages responses omit them", async () => {
    const { calls, collection } = mountCollection("items", { all: true, immediate: false })

    const refresh = collection.refresh()
    const facets = { category: [{ value: "guide", count: 1 }] }
    calls[0]!.resolve({ ...page([{ id: 1 }], "next"), facets })
    await settle()
    calls[1]!.resolve(page([{ id: 2 }], null))
    await expect(refresh).resolves.toMatchObject({ items: [{ id: 1 }, { id: 2 }], facets })
    expect(collection.facets.value).toEqual(facets)
  })

  it("stops an all-pages load when the server repeats a cursor", async () => {
    const { calls, collection } = mountCollection("items", { all: true, immediate: false })

    const refresh = collection.refresh()
    calls[0]!.resolve(page([{ id: 1 }], "repeat"))
    await settle()
    calls[1]!.resolve(page([{ id: 2 }], "repeat"))
    await refresh

    expect(collection.items.value).toEqual([])
    expect(collection.error.value).toMatchObject({
      code: "SOURCE_R0003",
      message: "[vitehub] Collection returned the same cursor twice.",
    })
  })

  it("rejects a cursor that does not advance during loadMore", async () => {
    const { calls, collection } = mountCollection("items", { immediate: false })

    const refresh = collection.refresh()
    calls[0]!.resolve(page([{ id: 1 }], "repeat"))
    await refresh

    const loadMore = collection.loadMore()
    expect(calls[1]!.options.query).toMatchObject({ cursor: "repeat" })
    calls[1]!.resolve(page([{ id: 2 }], "repeat"))
    await loadMore

    expect(collection.items.value).toEqual([{ id: 1 }])
    expect(collection.error.value).toMatchObject({
      code: "SOURCE_R0003",
      message: "[vitehub] Collection returned the same cursor twice.",
    })
  })

  it("retains cursor history across loadMore calls", async () => {
    const { calls, collection } = mountCollection("items", { immediate: false })

    const refresh = collection.refresh()
    calls[0]!.resolve(page([{ id: 1 }], "cursor-a"))
    await refresh

    const firstLoadMore = collection.loadMore()
    calls[1]!.resolve(page([{ id: 2 }], "cursor-b"))
    await firstLoadMore
    expect(collection.items.value).toEqual([{ id: 1 }, { id: 2 }])

    const secondLoadMore = collection.loadMore()
    calls[2]!.resolve(page([{ id: 3 }], "cursor-a"))
    await secondLoadMore

    expect(collection.items.value).toEqual([{ id: 1 }, { id: 2 }])
    expect(collection.error.value).toMatchObject({
      code: "SOURCE_R0003",
      message: "[vitehub] Collection returned the same cursor twice.",
    })
  })

  it("prevents pagination after a failed filter reset", async () => {
    const filter = ref({ search: "first" })
    const { calls, collection } = mountCollection("items", { filter })

    calls[0]!.resolve(page([{ id: 1 }], "old-next"))
    await settle()
    filter.value = { search: "second" }
    await nextTick()
    expect(collection.hasMore.value).toBe(false)
    const failure = new Error("filtered request failed")
    calls[1]!.reject(failure)
    await settle()

    expect(collection.items.value).toEqual([{ id: 1 }])
    expect(collection.error.value).toBe(failure)
    await expect(collection.loadMore()).resolves.toBeUndefined()
    expect(calls).toHaveLength(2)
  })

  it.each([
    { status: 401, statusField: "status" },
    { status: 401, statusField: "statusCode" },
    { status: 403, statusField: "status" },
    { status: 403, statusField: "statusCode" },
  ] as const)("preserves a $status $statusField response in public CollectionAccessError JSON", async ({ status, statusField }) => {
    const { calls, collection } = mountCollection("items")

    const failure = Object.assign(new Error(`[GET] "/api/items": ${status}`), { [statusField]: status, token: "private-request-token" })
    calls[0]!.reject(failure)
    await settle()

    expect(collection.error.value).toBeInstanceOf(CollectionAccessError)
    expect(collection.error.value).toMatchObject({ cause: failure, code: "SOURCE_R0026", name: "CollectionAccessError", status })
    const serialized: unknown = JSON.parse(JSON.stringify(collection.error.value))
    expect(serialized).toEqual({
      code: "SOURCE_R0026",
      docs: "https://vitehub.dev/docs/source/diagnostics/source_r0026",
      fix: expect.stringContaining("`authorize`"),
      name: "CollectionAccessError",
      status,
      why: status === 401
        ? "[vitehub] Collection requires a signed-in session."
        : "[vitehub] Collection access is forbidden.",
    })
    expect(normalizeRuntimeDiagnosticError(serialized)?.code).toBe("SOURCE_R0026")
    expect(collection.items.value).toEqual([])
    expect(collection.pending.value).toBe(false)
  })

  it("refreshes when typed filter input changes and aborts the old request", async () => {
    const filter = ref({ search: "first" })
    const { calls, collection } = mountCollection("items", { filter })

    filter.value = { search: "second" }
    await nextTick()
    expect(calls[0]!.options.signal.aborted).toBe(true)
    expect(collection.pending.value).toBe(true)
    calls[1]!.resolve(page([{ id: 2 }], null))
    await settle()
    expect(collection.items.value).toEqual([{ id: 2 }])
    expect(collection.error.value).toBeNull()
  })
})

describe("useCollection default requester", () => {
  it("sends the query with fetch and reads the JSON page", async () => {
    const fetch = vi.fn(async (_input: string, _init: RequestInit) => Response.json(page([{ id: 1 }], null)))
    vi.stubGlobal("fetch", fetch)
    onTestFinished(() => void vi.unstubAllGlobals())
    const filter = ref({ search: "a b", tags: ["x", "y"], range: { from: 1 }, empty: null })
    const collection = mount("items", { filter, immediate: false, limit: 2 })

    await collection.refresh()
    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe("/api/items?search=a+b&tags=x&tags=y&range=%7B%22from%22%3A1%7D&empty=&limit=2")
    expect(init.signal).toBeInstanceOf(AbortSignal)
    expect(new Headers(init.headers).get("accept")).toBe("application/json")
    expect(collection.items.value).toEqual([{ id: 1 }])
  })

  it.each([401, 403] as const)("turns a %s response into CollectionAccessError", async (status) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ message: "no" }, { status })))
    onTestFinished(() => void vi.unstubAllGlobals())
    const collection = mount("items", { immediate: false })

    await collection.refresh()
    expect(collection.error.value).toBeInstanceOf(CollectionAccessError)
    expect(collection.error.value).toMatchObject({ status })
  })

  it("reports other error statuses with the status", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("down", { status: 503 })))
    onTestFinished(() => void vi.unstubAllGlobals())
    const collection = mount("items", { immediate: false })

    await collection.refresh()
    expect(collection.error.value).toBeInstanceOf(Error)
    expect(collection.error.value).toMatchObject({
      code: "SOURCE_R0034",
      docs: "https://vitehub.dev/docs/source/diagnostics/source_r0034",
      fix: expect.stringContaining("server logs"),
      name: "CollectionRequestError",
      status: 503,
      why: "[vitehub] Collection request to /api/items failed with status 503.",
    })
  })
})
