export const frameworks = ["Nuxt", "Vite"] as const
export type Framework = typeof frameworks[number]

const comarkKey = "comark-tabs:framework"
const nuxtUiKey = "tabs-framework"
const tabSelector = '.ct[data-tabs-sync="framework"] > .ct-list > [role=tab]'

export function isFramework(value: unknown): value is Framework {
  return frameworks.some(framework => framework === value)
}

export function migrateSavedFramework() {
  try {
    const label = localStorage.getItem(comarkKey)
    const index = localStorage.getItem(nuxtUiKey)
    if (!isFramework(label)) {
      if (label === "Nitro" || index === "1" || index === "2") localStorage.setItem(comarkKey, "Vite")
      else if (index === "0") localStorage.setItem(comarkKey, "Nuxt")
    }
    if (index === "2") localStorage.setItem(nuxtUiKey, "1")
  }
  catch {
    // The choice still applies to this page.
  }
}

function readSaved(): Framework | undefined {
  try {
    migrateSavedFramework()
    const label = localStorage.getItem(comarkKey)
    if (isFramework(label)) return label
    const index = Number(localStorage.getItem(nuxtUiKey))
    return frameworks[index]
  }
  catch {
    return undefined
  }
}

let listening = false

export function useFramework() {
  const state = useState<Framework | null>("vitehub-framework", () => null)
  onMounted(() => {
    state.value ??= readSaved() ?? null
    if (listening) return
    listening = true
    const follow = (event: Event) => {
      if (!(event.target instanceof Element) || !event.target.closest(tabSelector)) return
      queueMicrotask(() => {
        const saved = readSaved()
        if (saved) state.value = saved
      })
    }
    document.addEventListener("click", follow)
    document.addEventListener("keyup", follow)
  })
  return computed<Framework>({
    get: () => state.value ?? frameworks[0],
    set(framework) {
      state.value = framework
      const tab = [...document.querySelectorAll<HTMLElement>(tabSelector)].find(tab => tab.textContent?.trim() === framework)
      if (tab) {
        if (tab.getAttribute("aria-selected") !== "true") tab.click()
        return
      }
      try {
        localStorage.setItem(comarkKey, framework)
        localStorage.setItem(nuxtUiKey, String(frameworks.indexOf(framework)))
      }
      catch {
        // The choice still applies to this page.
      }
    },
  })
}
