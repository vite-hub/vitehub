import { afterEach, expect, it, onTestFinished, vi } from "vitest"
import { nextTick, ref, watchEffect, type Ref } from "vue"

import { loadRuntimeModule } from "./support/vue-vm.ts"

const state = new Map<string, Ref<unknown>>()
const { docsSidebarToggleIds, useDocsSidebarToggle } = loadRuntimeModule<{
  docsSidebarToggleIds: Record<"show" | "hide", string>
  useDocsSidebarToggle: () => { expanded: Ref<boolean>, toggle: (open: boolean) => void, focusMounted: () => void }
}>("composables/tutorial.ts", {
  "vue": { nextTick },
  "#docs/navigation": { docsTutorialNavigationCookie: "vh-tutorial-navigation" },
  "#imports": {
    useCookie: () => ref(false),
    useState: (key: string, init: () => unknown) => {
      if (!state.has(key)) state.set(key, ref(init()))
      return state.get(key)
    },
  },
}, {
  get document() { return globalThis.document },
})

afterEach(() => {
  vi.unstubAllGlobals()
  state.clear()
})

it("focuses the opposite toggle after a mounted rail updates, in both directions", async () => {
  const { expanded, toggle } = useDocsSidebarToggle()
  let button = { id: "", focus: vi.fn() }
  const stop = watchEffect(() => {
    button = { id: docsSidebarToggleIds[expanded.value ? "hide" : "show"], focus: vi.fn() }
  })
  onTestFinished(stop)
  vi.stubGlobal("document", { getElementById: (id: string) => button.id === id ? button : null })
  for (const open of [true, false]) {
    toggle(open)
    await nextTick()
    expect(button.id).toBe(docsSidebarToggleIds[open ? "hide" : "show"])
    expect(button.focus).toHaveBeenCalledOnce()
  }
})

it("does not carry a missing focus target into a later unrelated mount", async () => {
  const getElementById = vi.fn(() => null)
  vi.stubGlobal("document", { getElementById })
  const { toggle } = useDocsSidebarToggle()
  toggle(true)
  await nextTick()
  expect(getElementById).toHaveBeenCalledWith(docsSidebarToggleIds.hide)
  useDocsSidebarToggle().focusMounted()
  await nextTick()
  expect(getElementById).toHaveBeenCalledTimes(1)
})
