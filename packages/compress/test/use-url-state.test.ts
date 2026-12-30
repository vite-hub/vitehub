// @vitest-environment happy-dom
import type { StandardSchemaV1 } from "@standard-schema/spec"
import type { Window } from "happy-dom"
import * as v from "valibot"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createApp, defineComponent, effectScope, h, nextTick, ref } from "vue"

import { decodeUrlState, encodeUrlState, useUrlState } from "../src/vue.ts"

const { document, history, location, window } = globalThis as unknown as Pick<Window, "document" | "history" | "location" | "window">

function createFakeRouter(initial: { fullPath?: string, hash?: string, matched?: unknown[], path: string, query?: Record<string, unknown> }, options?: { readyPromise?: Promise<void> }) {
  const currentRoute = ref({
    fullPath: initial.fullPath ?? initial.path,
    hash: initial.hash ?? "",
    matched: initial.matched,
    path: initial.path,
    query: initial.query ?? {},
  })
  const calls: { hash: string, method: "push" | "replace", query: Record<string, unknown> }[] = []
  const apply = (method: "push" | "replace", to: { hash: string, query: Record<string, unknown> }) => {
    calls.push({ hash: to.hash, method, query: { ...to.query } })
    const params = new URLSearchParams()
    for (const [k, val] of Object.entries(to.query)) {
      if (typeof val === "string") params.set(k, val)
    }
    const search = params.toString()
    currentRoute.value = {
      ...currentRoute.value,
      fullPath: `${currentRoute.value.path}${search ? `?${search}` : ""}${to.hash}`,
      hash: to.hash,
      query: { ...to.query },
    }
    return Promise.resolve()
  }
  const router = {
    currentRoute,
    isReady: () => options?.readyPromise ?? Promise.resolve(),
    push: (to: { hash: string, query: Record<string, unknown> }) => apply("push", to),
    replace: (to: { hash: string, query: Record<string, unknown> }) => apply("replace", to),
  }
  return { calls, currentRoute, router }
}

const setUrl = (url: string, state: unknown = null) => history.replaceState(state, "", url)
const queryParam = (name: string) => new URLSearchParams(location.search).get(name)

async function flush(ms = 300) {
  await nextTick()
  vi.advanceTimersByTime(ms)
  await nextTick()
}

async function settle(ms = 500) {
  vi.advanceTimersByTime(ms)
  await nextTick()
}

function openState<T>(...args: Parameters<typeof useUrlState<T>>) {
  const scope = effectScope()
  return { state: scope.run(() => useUrlState(...args))!, stop: () => scope.stop() }
}

function mountWithRouter<T>(router: ReturnType<typeof createFakeRouter>["router"], setup: () => T, options?: { attach?: boolean, render?: (value: T) => string }) {
  let result!: T
  const app = createApp(defineComponent({
    setup() {
      result = setup()
      return () => h("div", options?.render?.(result))
    },
  }))
  app.config.globalProperties.$router = router
  const root = document.createElement("div")
  if (options?.attach) document.body.append(root)
  app.mount(root)
  return {
    result,
    unmount() {
      app.unmount()
      root.remove()
    },
  }
}

describe("useUrlState", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    setUrl("/items")
  })

  afterEach(() => {
    vi.useRealTimers()
    setUrl("/")
  })

  it("reads decoded state synchronously from query and leaves corrupt URLs untouched until next write", async () => {
    setUrl(`/items?s=${encodeUrlState({ page: 3, query: "nuxt" })}&other=1#top`)
    const decoded = openState("s", { page: 1, query: "" })
    expect(decoded.state.value).toEqual({ page: 3, query: "nuxt" })
    decoded.stop()

    setUrl("/items?s=corrupt&other=1#top")
    const initial = { page: 1, tags: ["a"] }
    const corrupt = openState("s", initial)
    expect(corrupt.state.value).toEqual({ page: 1, tags: ["a"] })
    expect(corrupt.state.value).not.toBe(initial)
    expect(corrupt.state.value.tags).not.toBe(initial.tags)
    expect(location.search).toBe("?s=corrupt&other=1")

    await settle()
    expect(location.search).toBe("?s=corrupt&other=1")

    corrupt.state.value.page = 2
    await flush()
    expect(decodeUrlState(queryParam("s"))).toEqual({ page: 2, tags: ["a"] })
    expect(queryParam("other")).toBe("1")
    expect(location.hash).toBe("#top")
    expect(initial).toEqual({ page: 1, tags: ["a"] })
    corrupt.stop()
  })

  it("migrates a legacy parameter, rewrites it in the compressed format, and leaves unreadable or invalid values alone", async () => {
    const legacy = btoa(JSON.stringify({ react: "#61dafb" }))
    setUrl(`/items?colors=${legacy}&other=1`)
    const migrate = (raw: string) => JSON.parse(atob(raw))

    const migrated = openState<Record<string, string>>("colors", {}, { migrate })
    expect(migrated.state.value).toEqual({ react: "#61dafb" })
    await nextTick()
    await Promise.resolve()
    const rewritten = queryParam("colors")
    expect(rewritten).not.toBe(legacy)
    expect(decodeUrlState(rewritten)).toEqual({ react: "#61dafb" })
    expect(queryParam("other")).toBe("1")
    migrated.stop()

    setUrl("/items?colors=%%%")
    const broken = openState<Record<string, string>>("colors", {}, { migrate })
    expect(broken.state.value).toEqual({})
    await settle()
    expect(location.search).toBe("?colors=%%%")
    broken.stop()

    setUrl(`/items?colors=${btoa(JSON.stringify({ react: 5 }))}`)
    const before = location.search
    const invalid = openState("colors", {} as Record<string, string>, { migrate, schema: v.record(v.string(), v.string()) })
    expect(invalid.state.value).toEqual({})
    await settle()
    expect(location.search).toBe(before)
    invalid.stop()
  })

  it("restores compressed null on load and navigation without calling migrate", () => {
    const encoded = encodeUrlState(null)
    setUrl(`/items?s=${encoded}`)
    const migrate = vi.fn(() => "legacy")
    const { state, stop } = openState<string | null>("s", "default", { migrate })
    expect(state.value).toBeNull()

    setUrl(`/items?s=${encodeUrlState("other")}`)
    window.dispatchEvent(new window.PopStateEvent("popstate"))
    expect(state.value).toBe("other")
    setUrl(`/items?s=${encoded}`)
    window.dispatchEvent(new window.PopStateEvent("popstate"))
    expect(state.value).toBeNull()
    expect(migrate).not.toHaveBeenCalled()
    stop()
  })

  it("replaces a legacy value equal to the default after initial router navigation", async () => {
    let ready!: () => void
    const readyPromise = new Promise<void>((resolve) => { ready = resolve })
    const { calls, currentRoute, router } = createFakeRouter({ path: "/", matched: [] }, { readyPromise })
    const mounted = mountWithRouter(
      router,
      () => useUrlState("s", "default", { history: "push", migrate: raw => raw === "old" ? "default" : undefined, schema: v.string() }),
      { render: state => state.value },
    )
    try {
      currentRoute.value = { fullPath: "/items?s=old&other=1#top", path: "/items", matched: [{}], query: { s: "old", other: "1" }, hash: "#top" }
      ready()
      await nextTick()
      await nextTick()
      expect(calls).toEqual([{ method: "replace", query: { s: encodeUrlState("default"), other: "1" }, hash: "#top" }])
    }
    finally {
      mounted.unmount()
    }
  })

  it("serializes legacy rewrites for two bindings on the same route", async () => {
    const { calls, currentRoute, router } = createFakeRouter({ path: "/items", query: { first: "old", second: "old" } })
    const replace = router.replace
    let finish!: () => void
    const gate = new Promise<void>((resolve) => { finish = resolve })
    const replaceSpy = vi.spyOn(router, "replace").mockImplementationOnce(async (to) => {
      await gate
      return replace(to)
    })
    const mounted = mountWithRouter(router, () => {
      useUrlState("first", "default", { migrate: () => "first" })
      useUrlState("second", "default", { migrate: () => "second" })
    })
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(replaceSpy).toHaveBeenCalledTimes(1)
      finish()
      await vi.advanceTimersByTimeAsync(0)
      expect(calls).toHaveLength(2)
      expect(currentRoute.value.query).toEqual({ first: encodeUrlState("first"), second: encodeUrlState("second") })
    }
    finally {
      finish()
      mounted.unmount()
    }
  })

  it("coalesces a burst of 10 mutations into 1 write and removes param when returning to initial", async () => {
    setUrl("/items?tab=all#section", { kept: 42 })
    const replaceSpy = vi.spyOn(history, "replaceState")
    const { state, stop } = openState("f", { count: 0, nested: { tags: [] as string[] } })

    for (let index = 1; index <= 10; index++) {
      state.value.count = index
      await nextTick()
      vi.advanceTimersByTime(50)
    }
    expect(replaceSpy).not.toHaveBeenCalled()

    await settle(250)
    expect(replaceSpy).toHaveBeenCalledTimes(1)
    expect(history.state).toEqual({ kept: 42 })
    expect(queryParam("tab")).toBe("all")
    expect(location.hash).toBe("#section")
    expect(decodeUrlState(queryParam("f"))).toEqual({ count: 10, nested: { tags: [] } })

    state.value.nested.tags.push("vue")
    await flush()
    expect(replaceSpy).toHaveBeenCalledTimes(2)
    expect(decodeUrlState(queryParam("f"))).toEqual({ count: 10, nested: { tags: ["vue"] } })

    state.value = { count: 0, nested: { tags: [] } }
    await flush()
    expect(replaceSpy).toHaveBeenCalledTimes(3)
    expect(location.search).toBe("?tab=all")
    expect(location.hash).toBe("#section")
    expect(history.state).toEqual({ kept: 42 })

    replaceSpy.mockRestore()
    stop()
  })

  it("supports history push and popstate without pushing a phantom entry on echo", async () => {
    setUrl("/items", { slot: "a" })
    const pushSpy = vi.spyOn(history, "pushState")
    const { state, stop } = openState("p", { step: 1 }, { debounce: 100, history: "push" })

    state.value.step = 2
    await flush(100)
    expect(pushSpy).toHaveBeenCalledTimes(1)
    const step2Url = `${location.pathname}${location.search}`

    state.value.step = 3
    await flush(100)
    expect(pushSpy).toHaveBeenCalledTimes(2)

    setUrl(step2Url)
    window.dispatchEvent(new window.PopStateEvent("popstate"))
    await nextTick()
    expect(state.value).toEqual({ step: 2 })
    await settle()
    expect(pushSpy).toHaveBeenCalledTimes(2)

    setUrl("/items")
    window.dispatchEvent(new window.PopStateEvent("popstate"))
    await nextTick()
    expect(state.value).toEqual({ step: 1 })
    await settle()
    expect(pushSpy).toHaveBeenCalledTimes(2)

    pushSpy.mockRestore()
    stop()
  })

  it("supports hash mode with other hash params, query preservation, and hashchange", async () => {
    setUrl(`/play?lang=ts#other=1&s=${encodeUrlState({ code: "console.log(1)" })}`)
    const { state, stop } = openState("s", { code: "" }, { debounce: 50, hash: true })
    expect(state.value).toEqual({ code: "console.log(1)" })

    state.value.code = "console.log(2)"
    await flush(50)
    expect(location.search).toBe("?lang=ts")
    const hashParams = new URLSearchParams(location.hash.slice(1))
    expect(hashParams.get("other")).toBe("1")
    expect(decodeUrlState(hashParams.get("s"))).toEqual({ code: "console.log(2)" })

    setUrl(`/play?lang=ts#other=1&s=${encodeUrlState({ code: "from-hashchange" })}`)
    window.dispatchEvent(new window.HashChangeEvent("hashchange"))
    await nextTick()
    expect(state.value).toEqual({ code: "from-hashchange" })

    state.value.code = ""
    await flush(50)
    expect(location.hash).toBe("#other=1")
    expect(location.search).toBe("?lang=ts")
    stop()
  })

  it("validates with synchronous Standard Schema and throws COMPRESS_URL_SCHEMA_ASYNC for async schema", () => {
    const schema = v.object({
      page: v.pipe(v.number(), v.minValue(1)),
      sort: v.picklist(["asc", "desc"]),
    })

    setUrl(`/items?s=${encodeUrlState({ page: 5, sort: "desc" })}`)
    const valid = openState("s", { page: 1, sort: "asc" as const }, { schema })
    expect(valid.state.value).toEqual({ page: 5, sort: "desc" })
    valid.stop()

    setUrl(`/items?s=${encodeUrlState({ page: -1, sort: "invalid" })}`)
    const invalid = openState("s", { page: 1, sort: "asc" as const }, { schema })
    expect(invalid.state.value).toEqual({ page: 1, sort: "asc" })
    expect(location.search).toContain("s=")
    invalid.stop()

    const asyncSchema: StandardSchemaV1<unknown, { page: number }> = {
      "~standard": {
        validate: async (input) => ({ value: input as { page: number } }),
        vendor: "test",
        version: 1,
      },
    }
    setUrl(`/items?s=${encodeUrlState({ page: 2 })}`)
    const asyncScope = effectScope()
    expect(() => asyncScope.run(() => useUrlState("s", { page: 1 }, { schema: asyncSchema }))).toThrow(expect.objectContaining({ code: "COMPRESS_URL_SCHEMA_ASYNC" }))
    asyncScope.stop()
  })

  it("integrates with a fake $router, handles array query values, and awaits isReady", async () => {
    let releaseReady!: () => void
    const readyPromise = new Promise<void>((resolve) => { releaseReady = resolve })
    const { calls, currentRoute, router } = createFakeRouter({ hash: "#keep", matched: [], path: "/", query: {} }, { readyPromise })
    const mounted = mountWithRouter(
      router,
      () => useUrlState("f", { filter: "all" }, { debounce: 50 }),
      { attach: true, render: state => state.value.filter },
    )
    expect(mounted.result.value).toEqual({ filter: "all" })

    const encoded = encodeUrlState({ filter: "open" })
    currentRoute.value = {
      fullPath: `/issues?f=${encoded}&team=core#keep`,
      hash: "#keep",
      matched: [{}],
      path: "/issues",
      query: { f: [encoded, "ignored"], team: "core" },
    }
    releaseReady()
    await readyPromise
    await nextTick()
    expect(mounted.result.value).toEqual({ filter: "open" })
    expect(calls).toHaveLength(0)

    mounted.result.value.filter = "closed"
    await nextTick()
    vi.advanceTimersByTime(50)
    await Promise.resolve()
    await nextTick()
    expect(calls).toHaveLength(1)
    expect(calls[0]?.method).toBe("replace")
    expect(calls[0]?.hash).toBe("#keep")
    expect(calls[0]?.query.team).toBe("core")
    expect(decodeUrlState(String(calls[0]?.query.f))).toEqual({ filter: "closed" })

    mounted.unmount()
  })

  it("cancels pending writes on dispose without flushing and ignores path changes", async () => {
    const replaceSpy = vi.spyOn(history, "replaceState")
    const { state, stop } = openState("k", { text: "" }, { debounce: 200 })
    state.value.text = "unsaved"
    await nextTick()
    stop()

    await settle()
    expect(replaceSpy).not.toHaveBeenCalled()
    expect(location.search).toBe("")
    replaceSpy.mockRestore()

    const encoded = encodeUrlState({ text: "stay" })
    const { calls, currentRoute, router } = createFakeRouter({
      fullPath: `/search?k=${encoded}`,
      hash: "",
      matched: [{}],
      path: "/search",
      query: { k: encoded },
    })
    const mounted = mountWithRouter(
      router,
      () => useUrlState("k", { text: "" }, { debounce: 100 }),
      { attach: true, render: s => s.value.text },
    )
    expect(mounted.result.value).toEqual({ text: "stay" })

    mounted.result.value.text = "pending"
    await nextTick()
    currentRoute.value = { fullPath: "/about", hash: "", matched: [{}], path: "/about", query: {} }
    await nextTick()
    expect(mounted.result.value).toEqual({ text: "pending" })

    vi.advanceTimersByTime(300)
    await Promise.resolve()
    await nextTick()
    expect(calls).toHaveLength(0)

    mounted.unmount()
  })
})
