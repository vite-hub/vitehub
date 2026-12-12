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

describe("useUrlState", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    history.replaceState(null, "", "/items")
  })

  afterEach(() => {
    vi.useRealTimers()
    history.replaceState(null, "", "/")
  })

  it("reads decoded state synchronously from query and leaves corrupt URLs untouched until next write", async () => {
    const encoded = encodeUrlState({ page: 3, query: "nuxt" })
    history.replaceState(null, "", `/items?s=${encoded}&other=1#top`)

    const scope = effectScope()
    const state = scope.run(() => useUrlState("s", { page: 1, query: "" }))!
    expect(state.value).toEqual({ page: 3, query: "nuxt" })
    scope.stop()

    history.replaceState(null, "", "/items?s=corrupt&other=1#top")
    const initial = { page: 1, tags: ["a"] }
    const corruptScope = effectScope()
    const fallback = corruptScope.run(() => useUrlState("s", initial))!
    expect(fallback.value).toEqual({ page: 1, tags: ["a"] })
    expect(fallback.value).not.toBe(initial)
    expect(fallback.value.tags).not.toBe(initial.tags)
    expect(location.search).toBe("?s=corrupt&other=1")

    vi.advanceTimersByTime(500)
    await nextTick()
    expect(location.search).toBe("?s=corrupt&other=1")

    fallback.value.page = 2
    await nextTick()
    vi.advanceTimersByTime(300)
    await nextTick()
    expect(decodeUrlState(new URLSearchParams(location.search).get("s"))).toEqual({ page: 2, tags: ["a"] })
    expect(new URLSearchParams(location.search).get("other")).toBe("1")
    expect(location.hash).toBe("#top")
    expect(initial).toEqual({ page: 1, tags: ["a"] })
    corruptScope.stop()
  })

  it("migrates a legacy parameter, rewrites it in the compressed format, and leaves unreadable or invalid values alone", async () => {
    const legacy = btoa(JSON.stringify({ react: "#61dafb" }))
    history.replaceState(null, "", `/items?colors=${legacy}&other=1`)
    const migrate = (raw: string) => JSON.parse(atob(raw))

    const scope = effectScope()
    const colors = scope.run(() => useUrlState<Record<string, string>>("colors", {}, { migrate }))!
    expect(colors.value).toEqual({ react: "#61dafb" })
    await nextTick()
    await Promise.resolve()
    const rewritten = new URLSearchParams(location.search).get("colors")
    expect(rewritten).not.toBe(legacy)
    expect(decodeUrlState(rewritten)).toEqual({ react: "#61dafb" })
    expect(new URLSearchParams(location.search).get("other")).toBe("1")
    scope.stop()

    history.replaceState(null, "", "/items?colors=%%%")
    const brokenScope = effectScope()
    const broken = brokenScope.run(() => useUrlState<Record<string, string>>("colors", {}, { migrate }))!
    expect(broken.value).toEqual({})
    vi.advanceTimersByTime(500)
    await nextTick()
    expect(location.search).toBe("?colors=%%%")
    brokenScope.stop()

    history.replaceState(null, "", `/items?colors=${btoa(JSON.stringify({ react: 5 }))}`)
    const before = location.search
    const invalidScope = effectScope()
    const invalid = invalidScope.run(() => useUrlState("colors", {} as Record<string, string>, { migrate, schema: v.record(v.string(), v.string()) }))!
    expect(invalid.value).toEqual({})
    vi.advanceTimersByTime(500)
    await nextTick()
    expect(location.search).toBe(before)
    invalidScope.stop()
  })

  it("restores compressed null on load and navigation without calling migrate", () => {
    const encoded = encodeUrlState(null)
    history.replaceState(null, "", `/items?s=${encoded}`)
    const migrate = vi.fn(() => "legacy")
    const scope = effectScope()
    const state = scope.run(() => useUrlState<string | null>("s", "default", { migrate }))!
    expect(state.value).toBeNull()

    history.replaceState(null, "", `/items?s=${encodeUrlState("other")}`)
    window.dispatchEvent(new window.PopStateEvent("popstate"))
    expect(state.value).toBe("other")
    history.replaceState(null, "", `/items?s=${encoded}`)
    window.dispatchEvent(new window.PopStateEvent("popstate"))
    expect(state.value).toBeNull()
    expect(migrate).not.toHaveBeenCalled()
    scope.stop()
  })

  it("replaces a legacy value equal to the default after initial router navigation", async () => {
    let ready!: () => void
    const readyPromise = new Promise<void>((resolve) => { ready = resolve })
    const { calls, currentRoute, router } = createFakeRouter({ path: "/", matched: [] }, { readyPromise })
    const Host = defineComponent({
      setup() {
        const state = useUrlState("s", "default", {
          history: "push",
          migrate: raw => raw === "old" ? "default" : undefined,
          schema: v.string(),
        })
        return () => h("div", state.value)
      },
    })
    const app = createApp(Host)
    app.config.globalProperties.$router = router
    app.mount(document.createElement("div"))
    try {
      currentRoute.value = { fullPath: "/items?s=old&other=1#top", path: "/items", matched: [{}], query: { s: "old", other: "1" }, hash: "#top" }
      ready()
      await nextTick()
      await nextTick()
      expect(calls).toEqual([{ method: "replace", query: { s: encodeUrlState("default"), other: "1" }, hash: "#top" }])
    }
    finally {
      app.unmount()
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
    const Host = defineComponent({
      setup() {
        useUrlState("first", "default", { migrate: () => "first" })
        useUrlState("second", "default", { migrate: () => "second" })
        return () => h("div")
      },
    })
    const app = createApp(Host)
    app.config.globalProperties.$router = router
    app.mount(document.createElement("div"))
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
      app.unmount()
    }
  })

  it("coalesces a burst of 10 mutations into 1 write and removes param when returning to initial", async () => {
    history.replaceState({ kept: 42 }, "", "/items?tab=all#section")
    const replaceSpy = vi.spyOn(history, "replaceState")

    const scope = effectScope()
    const state = scope.run(() => useUrlState("f", { count: 0, nested: { tags: [] as string[] } }))!

    for (let index = 1; index <= 10; index++) {
      state.value.count = index
      await nextTick()
      vi.advanceTimersByTime(50)
    }
    expect(replaceSpy).not.toHaveBeenCalled()

    vi.advanceTimersByTime(250)
    await nextTick()
    expect(replaceSpy).toHaveBeenCalledTimes(1)
    expect(history.state).toEqual({ kept: 42 })
    expect(new URLSearchParams(location.search).get("tab")).toBe("all")
    expect(location.hash).toBe("#section")
    expect(decodeUrlState(new URLSearchParams(location.search).get("f"))).toEqual({ count: 10, nested: { tags: [] } })

    state.value.nested.tags.push("vue")
    await nextTick()
    vi.advanceTimersByTime(300)
    await nextTick()
    expect(replaceSpy).toHaveBeenCalledTimes(2)
    expect(decodeUrlState(new URLSearchParams(location.search).get("f"))).toEqual({ count: 10, nested: { tags: ["vue"] } })

    state.value = { count: 0, nested: { tags: [] } }
    await nextTick()
    vi.advanceTimersByTime(300)
    await nextTick()
    expect(replaceSpy).toHaveBeenCalledTimes(3)
    expect(location.search).toBe("?tab=all")
    expect(location.hash).toBe("#section")
    expect(history.state).toEqual({ kept: 42 })

    replaceSpy.mockRestore()
    scope.stop()
  })

  it("supports history push and popstate without pushing a phantom entry on echo", async () => {
    history.replaceState({ slot: "a" }, "", "/items")
    const pushSpy = vi.spyOn(history, "pushState")

    const scope = effectScope()
    const state = scope.run(() => useUrlState("p", { step: 1 }, { debounce: 100, history: "push" }))!

    state.value.step = 2
    await nextTick()
    vi.advanceTimersByTime(100)
    await nextTick()
    expect(pushSpy).toHaveBeenCalledTimes(1)
    const step2Url = `${location.pathname}${location.search}`

    state.value.step = 3
    await nextTick()
    vi.advanceTimersByTime(100)
    await nextTick()
    expect(pushSpy).toHaveBeenCalledTimes(2)

    history.replaceState(null, "", step2Url)
    window.dispatchEvent(new window.PopStateEvent("popstate"))
    await nextTick()
    expect(state.value).toEqual({ step: 2 })

    vi.advanceTimersByTime(500)
    await nextTick()
    expect(pushSpy).toHaveBeenCalledTimes(2)

    history.replaceState(null, "", "/items")
    window.dispatchEvent(new window.PopStateEvent("popstate"))
    await nextTick()
    expect(state.value).toEqual({ step: 1 })

    vi.advanceTimersByTime(500)
    await nextTick()
    expect(pushSpy).toHaveBeenCalledTimes(2)

    pushSpy.mockRestore()
    scope.stop()
  })

  it("supports hash mode with other hash params, query preservation, and hashchange", async () => {
    const encoded = encodeUrlState({ code: "console.log(1)" })
    history.replaceState(null, "", `/play?lang=ts#other=1&s=${encoded}`)

    const scope = effectScope()
    const state = scope.run(() => useUrlState("s", { code: "" }, { debounce: 50, hash: true }))!
    expect(state.value).toEqual({ code: "console.log(1)" })

    state.value.code = "console.log(2)"
    await nextTick()
    vi.advanceTimersByTime(50)
    await nextTick()
    expect(location.search).toBe("?lang=ts")
    const hashParams = new URLSearchParams(location.hash.slice(1))
    expect(hashParams.get("other")).toBe("1")
    expect(decodeUrlState(hashParams.get("s"))).toEqual({ code: "console.log(2)" })

    const updated = encodeUrlState({ code: "from-hashchange" })
    history.replaceState(null, "", `/play?lang=ts#other=1&s=${updated}`)
    window.dispatchEvent(new window.HashChangeEvent("hashchange"))
    await nextTick()
    expect(state.value).toEqual({ code: "from-hashchange" })

    state.value.code = ""
    await nextTick()
    vi.advanceTimersByTime(50)
    await nextTick()
    expect(location.hash).toBe("#other=1")
    expect(location.search).toBe("?lang=ts")
    scope.stop()
  })

  it("validates with synchronous Standard Schema and throws COMPRESS_URL_SCHEMA_ASYNC for async schema", () => {
    const schema = v.object({
      page: v.pipe(v.number(), v.minValue(1)),
      sort: v.picklist(["asc", "desc"]),
    })

    history.replaceState(null, "", `/items?s=${encodeUrlState({ page: 5, sort: "desc" })}`)
    const validScope = effectScope()
    const validState = validScope.run(() => useUrlState("s", { page: 1, sort: "asc" as const }, { schema }))!
    expect(validState.value).toEqual({ page: 5, sort: "desc" })
    validScope.stop()

    history.replaceState(null, "", `/items?s=${encodeUrlState({ page: -1, sort: "invalid" })}`)
    const invalidScope = effectScope()
    const invalidState = invalidScope.run(() => useUrlState("s", { page: 1, sort: "asc" as const }, { schema }))!
    expect(invalidState.value).toEqual({ page: 1, sort: "asc" })
    expect(location.search).toContain("s=")
    invalidScope.stop()

    const asyncSchema: StandardSchemaV1<unknown, { page: number }> = {
      "~standard": {
        validate: async (input) => ({ value: input as { page: number } }),
        vendor: "test",
        version: 1,
      },
    }
    history.replaceState(null, "", `/items?s=${encodeUrlState({ page: 2 })}`)
    const asyncScope = effectScope()
    expect(() => asyncScope.run(() => useUrlState("s", { page: 1 }, { schema: asyncSchema }))).toThrow(expect.objectContaining({ code: "COMPRESS_URL_SCHEMA_ASYNC" }))
    asyncScope.stop()
  })

  it("integrates with a fake $router, handles array query values, and awaits isReady", async () => {
    let releaseReady!: () => void
    const readyPromise = new Promise<void>((resolve) => { releaseReady = resolve })
    const { calls, currentRoute, router } = createFakeRouter({
      hash: "#keep",
      matched: [],
      path: "/",
      query: {},
    }, { readyPromise })

    let exposed!: ReturnType<typeof useUrlState<{ filter: string }>>
    const Host = defineComponent({
      setup() {
        exposed = useUrlState("f", { filter: "all" }, { debounce: 50 })
        return () => h("div", exposed.value.filter)
      },
    })

    const root = document.createElement("div")
    document.body.append(root)
    const app = createApp(Host)
    app.config.globalProperties.$router = router
    app.mount(root)
    expect(exposed.value).toEqual({ filter: "all" })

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
    expect(exposed.value).toEqual({ filter: "open" })
    expect(calls).toHaveLength(0)

    exposed.value.filter = "closed"
    await nextTick()
    vi.advanceTimersByTime(50)
    await Promise.resolve()
    await nextTick()
    expect(calls).toHaveLength(1)
    expect(calls[0]?.method).toBe("replace")
    expect(calls[0]?.hash).toBe("#keep")
    expect(calls[0]?.query.team).toBe("core")
    expect(decodeUrlState(String(calls[0]?.query.f))).toEqual({ filter: "closed" })

    app.unmount()
    root.remove()
  })

  it("cancels pending writes on dispose without flushing and ignores path changes", async () => {
    const replaceSpy = vi.spyOn(history, "replaceState")
    const scope = effectScope()
    const state = scope.run(() => useUrlState("k", { text: "" }, { debounce: 200 }))!
    state.value.text = "unsaved"
    await nextTick()
    scope.stop()

    vi.advanceTimersByTime(500)
    await nextTick()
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

    let routedState!: ReturnType<typeof useUrlState<{ text: string }>>
    const Host = defineComponent({
      setup() {
        routedState = useUrlState("k", { text: "" }, { debounce: 100 })
        return () => h("div", routedState.value.text)
      },
    })
    const root = document.createElement("div")
    document.body.append(root)
    const app = createApp(Host)
    app.config.globalProperties.$router = router
    app.mount(root)
    expect(routedState.value).toEqual({ text: "stay" })

    routedState.value.text = "pending"
    await nextTick()
    currentRoute.value = { fullPath: "/about", hash: "", matched: [{}], path: "/about", query: {} }
    await nextTick()
    expect(routedState.value).toEqual({ text: "pending" })

    vi.advanceTimersByTime(300)
    await Promise.resolve()
    await nextTick()
    expect(calls).toHaveLength(0)

    app.unmount()
    root.remove()
  })
})
