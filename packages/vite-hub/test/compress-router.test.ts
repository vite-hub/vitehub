// @vitest-environment happy-dom
import type { Window } from "happy-dom"
import { describe, expect, it, vi } from "vitest"
import { createApp, defineComponent, h } from "vue"
import { createRouter, createWebHistory, RouterView } from "vue-router"

import { decodeUrlState, encodeUrlState, useUrlState } from "../../compress/src/vue.ts"

const { document, history, location } = globalThis as unknown as Pick<Window, "document" | "history" | "location">

describe("useUrlState with Vue Router", () => {
  it.each([false, true])("composes independent writes and preserves escaped fragments (hash: %s)", async (hash) => {
    history.replaceState(null, "", "/items?tab=open#other=a%26b%3Dc&literal=a%2Bb")
    const routerHistory = createWebHistory()
    const router = createRouter({ history: routerHistory, routes: [{ path: "/items", component: { render: () => null } }] })
    let first!: ReturnType<typeof useUrlState<number>>
    let second!: ReturnType<typeof useUrlState<number>>
    const app = createApp({
      setup() {
        first = useUrlState("first", 0, { debounce: 0, hash })
        second = useUrlState("second", 0, { debounce: 0, hash })
        return () => null
      },
    })
    try {
      app.use(router).mount(document.createElement("div"))
      await router.isReady()
      const historyLength = history.length
      first.value = 1
      second.value = 2
      await vi.waitFor(() => {
        const url = new URL(location.href)
        const fragment = new URLSearchParams(url.hash.slice(1))
        const params = hash ? fragment : url.searchParams
        expect(decodeUrlState(params.get("first"))).toBe(1)
        expect(decodeUrlState(params.get("second"))).toBe(2)
        expect(first.value).toBe(1)
        expect(second.value).toBe(2)
        expect(fragment.get("other")).toBe("a&b=c")
        expect(fragment.get("literal")).toBe("a+b")
        expect(fragment.has("b")).toBe(false)
        expect(url.searchParams.get("tab")).toBe("open")
        expect(history.length).toBe(historyLength)
      })
    }
    finally {
      app.unmount()
      routerHistory.destroy()
      history.replaceState(null, "", "/")
    }
  })

  it("waits for pending initial navigation, writes through router, and syncs on back and forward", async () => {
    const initialEncoded = encodeUrlState({ page: 2, tag: "vue" })
    history.replaceState(null, "", `/items?tab=open&f=${initialEncoded}#top`)

    const routerHistory = createWebHistory()
    const router = createRouter({
      history: routerHistory,
      routes: [
        { path: "/", component: { render: () => null } },
        { path: "/items", component: { render: () => h("h1", "Items") } },
        { path: "/about", component: { render: () => h("h1", "About") } },
      ],
    })

    let release!: () => void
    const waiting = new Promise<void>((resolve) => { release = resolve })
    let gated = true
    router.beforeEach(async () => {
      if (gated) {
        gated = false
        await waiting
      }
    })

    let state!: ReturnType<typeof useUrlState<{ page: number, tag: string }>>
    const Controls = defineComponent({
      setup() {
        state = useUrlState("f", { page: 1, tag: "" }, { debounce: 20, history: "push" })
        return () => h("p", { id: "state" }, `${state.value.page}:${state.value.tag}`)
      },
    })

    const root = document.createElement("div")
    document.body.append(root)
    const app = createApp({ render: () => [h(RouterView), h(Controls)] })

    try {
      app.use(router).mount(root)
      expect(router.currentRoute.value.fullPath).toBe("/")
      expect(state.value).toEqual({ page: 1, tag: "" })

      release()
      await router.isReady()
      await vi.waitFor(() => expect(state.value).toEqual({ page: 2, tag: "vue" }))
      expect(root.querySelector("#state")?.textContent).toBe("2:vue")

      state.value.page = 3
      const expectedStep3 = `/items?tab=open&f=${encodeUrlState({ page: 3, tag: "vue" })}#top`
      await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe(expectedStep3))
      expect(`${location.pathname}${location.search}${location.hash}`).toBe(expectedStep3)
      expect(decodeUrlState(String(router.currentRoute.value.query.f))).toEqual({ page: 3, tag: "vue" })

      router.back()
      await vi.waitFor(() => expect(state.value).toEqual({ page: 2, tag: "vue" }))
      expect(router.currentRoute.value.fullPath).toBe(`/items?tab=open&f=${initialEncoded}#top`)

      router.forward()
      await vi.waitFor(() => expect(state.value).toEqual({ page: 3, tag: "vue" }))
      expect(router.currentRoute.value.fullPath).toBe(expectedStep3)

      await router.push("/about")
      expect(state.value).toEqual({ page: 3, tag: "vue" })
    }
    finally {
      release()
      app.unmount()
      routerHistory.destroy()
      root.remove()
      history.replaceState(null, "", "/")
    }
  })
})
