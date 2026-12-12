import { describe, expect, it, vi } from "vitest"
import { createSSRApp, defineComponent, h, ref } from "vue"
import { renderToString } from "vue/server-renderer"

import { encodeUrlState, useUrlState } from "../src/vue.ts"

describe("useUrlState SSR", () => {
  it("renders decoded state synchronously from $router without writing", async () => {
    const encoded = encodeUrlState({ filter: "active", page: 4 })
    const replace = vi.fn()
    const push = vi.fn()
    const router = {
      currentRoute: ref({
        fullPath: `/items?s=${encoded}`,
        hash: "",
        matched: [{}],
        path: "/items",
        query: { s: encoded },
      }),
      isReady: () => Promise.resolve(),
      push,
      replace,
    }

    const App = defineComponent({
      setup() {
        const state = useUrlState("s", { filter: "all", page: 1 })
        return () => h("p", `${state.value.filter}:${state.value.page}`)
      },
    })

    const app = createSSRApp(App)
    app.config.globalProperties.$router = router
    const html = await renderToString(app)

    expect(html).toBe("<p>active:4</p>")
    expect(replace).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
  })

  it("renders initial state without router and never touches location", async () => {
    expect("location" in globalThis).toBe(false)

    const App = defineComponent({
      setup() {
        const state = useUrlState("s", { filter: "all", page: 1 })
        state.value.page = 2
        return () => h("p", `${state.value.filter}:${state.value.page}`)
      },
    })

    const html = await renderToString(createSSRApp(App))
    expect(html).toBe("<p>all:2</p>")
  })
})
