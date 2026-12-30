// @vitest-environment happy-dom
import { Window } from "happy-dom"
import { createApp, defineComponent, h, ref, type Component } from "vue"
import { afterEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ collection: undefined as object | undefined, requestConsole: vi.fn(), refresh: vi.fn() }))
vi.mock("vite-hub/source/client", () => ({
  useCollection: () => mocks.collection ?? { error: ref(), items: ref([]), pending: ref(false), refresh: mocks.refresh },
}))
vi.mock("vue-router", () => ({
  useRoute: () => ({ name: "vitehub-console", params: {} }),
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock("../src/console/runtime/client/request", async importOriginal => ({
  ...await importOriginal<typeof import("../src/console/runtime/client/request")>(),
  requestConsole: mocks.requestConsole,
}))
vi.mock("../src/console/runtime/components/console-frame.vue", () => ({
  default: defineComponent({ setup: (_props, { slots }) => () => h("div", slots.default?.()) }),
}))
vi.mock("../src/console/runtime/components/console-app-logo.vue", () => ({ default: defineComponent({ render: () => null }) }))
vi.mock("../src/console/runtime/components/console-search.vue", () => ({ default: defineComponent({ render: () => null }) }))
vi.mock("../src/console/runtime/components/console-menu.vue", async () => {
  const { defineComponent, h } = await import("vue")
  return { default: defineComponent({
    props: { items: Array },
    setup: (props, { slots }) => () => h("div", [slots.default?.({ open: false }), ...(props.items ?? []).flat().map((item) => {
      const action = item as { label?: string, onSelect?: () => void }
      return action.onSelect ? h("button", { "data-button": action.label, onClick: action.onSelect }, action.label) : null
    })]),
  }) }
})

import { consoleProject, setConsoleProject } from "../src/console/runtime/client/project"
import { useConsoleProjects } from "../src/console/runtime/client/project-session"
import { ConsoleRequestError } from "../src/console/runtime/client/request"
import { loadConsoleNavigation } from "../src/console/runtime/client/sections"
import ConsoleHome from "../src/console/runtime/components/console-home.vue"
import ConsoleRail from "../src/console/runtime/components/console-rail.vue"
import { buttonLabel } from "./console-button"

const stubs: Record<string, Component> = {
  RouterLink: defineComponent({
    props: { to: Object },
    setup: (props, { slots }) => () => h("a", { "data-route": props.to?.name }, slots.default?.()),
  }),
}

function mount(component: Component, props: Record<string, unknown>) {
  const view = new Window()
  const root = view.document.createElement("div")
  const app = createApp(component, props)
  for (const [name, stub] of Object.entries(stubs)) app.component(name, stub)
  app.config.warnHandler = () => {}
  app.mount(root)
  const buttons = () => [...root.querySelectorAll("button")].map(button => button.getAttribute("data-button") ?? buttonLabel(button) ?? button.getAttribute("aria-label") ?? button.querySelector(".vitehub-sidebar__label")?.textContent ?? null)
  const click = (label: string) => [...root.querySelectorAll("button")].find(button => (button.getAttribute("data-button") ?? buttonLabel(button)) === label)?.dispatchEvent(new view.MouseEvent("click"))
  return { app, buttons, click, root }
}

const signedOut = () => Promise.reject(new ConsoleRequestError(401))

function stubDocument() {
  const target = new EventTarget()
  const document = Object.assign(target, { querySelector: () => null, querySelectorAll: () => [], visibilityState: "hidden" })
  vi.stubGlobal("document", document)
  return {
    document,
    show: () => {
      document.visibilityState = "visible"
      target.dispatchEvent(new Event("visibilitychange"))
    },
  }
}

const pageProject = consoleProject()

afterEach(() => {
  setConsoleProject(pageProject)
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it("refreshes session counts when the overview becomes visible again", async () => {
  const tab = stubDocument()
  mocks.requestConsole.mockResolvedValue({ sections: ["agents"] })
  const { app } = mount(ConsoleHome, {
    agentsBase: "/agents", definitionsBase: "/definitions", kvBase: "/kv", searchBase: "/search", sectionsBase: "/poll/sections",
  })
  try {
    await vi.waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce())
    tab.show()
    expect(mocks.refresh).toHaveBeenCalledTimes(2)
  }
  finally {
    app.unmount()
  }
})

it("shows no session counts until a session request succeeds", async () => {
  const error = ref<Error>()
  const pending = ref(false)
  let finish = (_failure?: Error) => {}
  mocks.collection = { error, items: ref([]), pending, refresh: async () => {
    error.value = undefined
    pending.value = true
    error.value = await new Promise<Error | undefined>((done) => { finish = done })
    pending.value = false
    return error.value ? undefined : { items: [] }
  } }
  mocks.requestConsole.mockResolvedValue({ sections: ["agents"] })
  const { app, root } = mount(ConsoleHome, {
    agentsBase: "/agents", definitionsBase: "/definitions", kvBase: "/kv", searchBase: "/search", sectionsBase: "/counts/sections",
  })
  const summary = () => root.querySelector("[aria-label=Summary]")?.textContent
  try {
    await vi.waitFor(() => expect(summary()).toContain("Primitives"))
    finish(new Error("The app is offline."))
    await vi.waitFor(() => expect(root.textContent).toContain("Could not load recent sessions."))
    const retry = [...root.querySelectorAll("button")].find(button => button.textContent?.includes("Try again"))
    retry?.click()
    await vi.waitFor(() => expect(root.textContent).not.toContain("Could not load recent sessions."))
    expect(summary()).not.toContain("Sessions running")
    finish()
    await vi.waitFor(() => expect(summary()).toContain("Sessions running"))
  }
  finally {
    app.unmount()
    mocks.collection = undefined
  }
})

it("shows the deployed commit subject in the deployment widget", async () => {
  const { info } = useConsoleProjects()
  const previous = info.value
  const subject = "Fix the app greeting"
  info.value = {
    protocol: 1,
    name: "Demo",
    sections: ["kv"],
    operations: [],
    build: {
      time: "2026-11-28T10:00:00Z",
      commit: { branch: "main", sha: "1234567890abcdef", message: subject },
    },
  }
  mocks.requestConsole.mockResolvedValue({
    sections: ["kv", "shop"],
    contributions: [{ id: "shop", label: "Shop", icon: "i-lucide-panels-top-left", description: "Shop", view: { kind: "console-app", notice: "" } }],
  })
  const { app, root } = mount(ConsoleHome, {
    agentsBase: "/agents", definitionsBase: "/definitions", kvBase: "/kv", searchBase: "/search", sectionsBase: "/build/sections",
  })
  try {
    await vi.waitFor(() => expect(root.querySelector("[aria-label=Primitives]")).not.toBeNull())
    expect(root.querySelector("main h1")?.textContent).toBe("Demo")
    expect([...root.querySelectorAll("[aria-label=Primitives] .vh-section-letter")].map(letter => letter.textContent)).toEqual(["S"])
    expect(root.querySelector(".vitehub-page-header")).toBeNull()
    expect(root.querySelector('[aria-labelledby="console-home-deployment"]')?.textContent).toContain(subject)
    expect(root.querySelector(".vitehub-overview__kpis")?.textContent).not.toContain(subject)
  }
  finally {
    app.unmount()
    info.value = previous
  }
})

it("keeps the toggle by the brand and opens the linked site from the sidebar footer", async () => {
  const { current, info } = useConsoleProjects()
  const previous = { current: current.value, info: info.value }
  const origin = "https://app.example.com"
  current.value = { id: "demo", url: `${origin}/portal` }
  info.value = { protocol: 1, operations: ["site.access"], sections: ["comments"] }
  setConsoleProject({ origin: "", base: "/p/demo", app: { origin, base: "/portal" }, remote: true })
  mocks.requestConsole.mockResolvedValue({
    sections: ["comments"],
    contributions: [{ id: "comments", label: "Comments", description: "Page comments", icon: "i-lucide-message-circle", view: { kind: "definition-catalog", notice: "Page comments" } }],
  })
  const { app, root } = mount(ConsoleRail, { sectionsBase: "/site/sections" })
  try {
    expect(root.querySelector(".vitehub-sidebar__top button[aria-expanded]")).not.toBeNull()
    const footer = root.querySelector('[data-slot="sidebar-footer-actions"]')!
    const links = () => [...footer.querySelectorAll('a[target="_blank"]')].map(link => [link.getAttribute("aria-label"), link.getAttribute("href")])
    await vi.waitFor(() => expect(links()).toEqual([
      ["Visit site", `${origin}/portal/`],
      ["Comment on site", `${origin}/portal/_vitehub/site?return=%2F%3Fvitehub%3Dcomments&project=demo`],
    ]))
    expect(footer.querySelector('button[aria-label="Preferences"]')).not.toBeNull()
    expect(footer.querySelector('[data-slot="sidebar-footer-trailing"] button[aria-label="Add primitive"]')).not.toBeNull()
  }
  finally {
    app.unmount()
    current.value = previous.current
    info.value = previous.info
  }
})

describe("Console that the app refuses", () => {
  it("gives the Overview one state with one action, and opens the Console when the person returns after a fix", async () => {
    mocks.requestConsole.mockImplementation(signedOut)
    const tab = stubDocument()
    const { app, buttons, click, root } = mount(ConsoleHome, {
      agentsBase: "/agents", definitionsBase: "/definitions", kvBase: "/kv", searchBase: "/search", sectionsBase: "/home/sections",
    })
    try {
      await vi.waitFor(() => expect(root.querySelector("h1")?.textContent).toBe("The app refused this Console"))
      expect(root.textContent).toContain("The app does not accept the signature of this Console. Set the key of the link on the app, then check again.")
      expect(root.textContent).not.toContain("ViteHub Console")
      expect(buttons()).toEqual(["Check again"])
      expect(root.querySelector("[role=status]")?.textContent).toBe("")

      click("Check again")
      await vi.waitFor(() => expect(root.querySelector("[role=status]")?.textContent).toBe("The app still refuses this Console."))
      expect(mocks.requestConsole).toHaveBeenCalledTimes(2)

      mocks.requestConsole.mockResolvedValue({ projectName: "demo", sections: ["kv"] })
      tab.show()
      await vi.waitFor(() => expect(root.querySelector("[aria-label=Primitives]")?.textContent).toContain("KV"))
      expect(root.textContent).not.toContain("The app refused this Console")
      expect(root.querySelector('[aria-label=Primitives] a[data-route="vitehub-console-kv"]')).not.toBeNull()
      expect(root.querySelector("[aria-label=Primitives]")?.textContent?.trim()).toBe("KV")
    }
    finally { app.unmount() }
  })

  it("checks again when the person came back while the first request was still waiting for its answer", async () => {
    let answerFirst: (error: unknown) => void = () => {}
    mocks.requestConsole.mockImplementationOnce(() => new Promise((_resolve, reject) => { answerFirst = reject }))
    mocks.requestConsole.mockResolvedValue({ projectName: "demo", sections: ["kv"] })
    const tab = stubDocument()
    const { app, root } = mount(ConsoleHome, {
      agentsBase: "/agents", definitionsBase: "/definitions", kvBase: "/kv", searchBase: "/search", sectionsBase: "/in-flight/sections",
    })
    try {
      await vi.waitFor(() => expect(mocks.requestConsole).toHaveBeenCalledTimes(1))
      tab.show()
      answerFirst(new ConsoleRequestError(401))
      await vi.waitFor(() => expect(root.querySelector("[aria-label=Primitives]")?.textContent).toContain("KV"))
      expect(mocks.requestConsole).toHaveBeenCalledTimes(2)
    }
    finally { app.unmount() }
  })

  it("keeps the Overview error and its retry for failures other than a refusal", async () => {
    mocks.requestConsole.mockRejectedValue(new ConsoleRequestError(503))
    const { app, buttons, root } = mount(ConsoleHome, {
      agentsBase: "/agents", definitionsBase: "/definitions", kvBase: "/kv", searchBase: "/search", sectionsBase: "/unavailable/sections",
    })
    try {
      await vi.waitFor(() => expect(root.textContent).toContain("Could not load sections"))
      expect(buttons()).toContain("Try again")
      expect(root.textContent).not.toContain("The app refused this Console")
    }
    finally { app.unmount() }
  })

  it("offers no retry in the rail while the app refuses the Console, then shows the sections once it answers", async () => {
    mocks.requestConsole.mockImplementation(signedOut)
    const base = "/rail/sections"
    const { app, buttons, root } = mount(ConsoleRail, { sectionsBase: base })
    try {
      await vi.waitFor(() => expect(root.querySelector("[data-slot=skeleton]")).toBeNull())
      expect(buttons()).not.toContain("Retry loading primitives")
      expect(root.querySelector('[aria-label="Comment on site"]')).toBeNull()
      expect(root.querySelector('[aria-label="Add primitive"]')).toBeNull()

      mocks.requestConsole.mockResolvedValue({ sections: ["kv"] })
      await loadConsoleNavigation(base)
      await vi.waitFor(() => expect(buttons()).toContain("KV"))
    }
    finally { app.unmount() }
  })

  it("keeps the rail retry for failures other than a refusal", async () => {
    mocks.requestConsole.mockRejectedValue(new ConsoleRequestError(503))
    const { app, buttons, root } = mount(ConsoleRail, { sectionsBase: "/rail-unavailable/sections" })
    try {
      await vi.waitFor(() => expect(root.querySelector("[data-slot=skeleton]")).toBeNull())
      expect(buttons()).toContain("Retry loading primitives")
    }
    finally { app.unmount() }
  })
})
