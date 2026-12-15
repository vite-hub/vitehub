// @vitest-environment happy-dom
import { Window } from "happy-dom"
import { afterEach, describe, expect, it, vi } from "vitest"
import { createApp, defineComponent, nextTick, shallowRef } from "vue"

import type { ConsoleAccount, ConsoleAccountProject } from "../src/console/runtime/client/account"
import { consoleProjectHost } from "../src/console/runtime/client/projects"
import ConsoleAccountHome from "../src/console/runtime/components/console-account-home.vue"

vi.mock("@vite-hub/ui", () => ({ agentPrompt: () => "Add the Console to the app.", useCopy: () => ({ copy: vi.fn() }) }))
vi.mock("../src/console/runtime/components/console-account-snippet.vue", () => ({ default: defineComponent({ render: () => null }) }))
vi.mock("../src/console/runtime/client/account", async importOriginal => ({
  ...await importOriginal<typeof import("../src/console/runtime/client/account")>(),
  loadConsoleTeam: async () => undefined,
}))
vi.mock("../src/console/runtime/client/project-session", () => ({
  useConsoleProjects: () => ({ account }),
  canManageConsoleProjects: () => false,
  accountProjectPath: (id: string) => `/?app=${id}`,
  consoleProjectDisplayName: (project: ConsoleAccountProject) => project.label ?? consoleProjectHost(project),
}))

const account = shallowRef<ConsoleAccount>()
const { document, Event } = new Window()
let app: ReturnType<typeof createApp> | undefined

function mount(projects: ConsoleAccountProject[]) {
  account.value = { user: { id: "user", name: "Ada", email: "ada@example.com" }, hasEmail: true, teams: [], roles: ["member"], projects }
  const root = document.createElement("div")
  app = createApp(ConsoleAccountHome, { status: {} })
  for (const name of ["UCheckbox", "UDropdownMenu"]) {
    app.component(name, defineComponent({ render: () => null }))
  }
  app.mount(root)
  return root
}

afterEach(() => {
  app?.unmount()
  account.value = undefined
})

describe("Console Apps list", () => {
  it("shows members their shared apps without asking them to set up a deployment", async () => {
    const root = mount([])
    expect(root.textContent).toContain("No apps shared with you yet")
    expect(root.textContent).not.toContain("Link your first app")
    account.value = { ...account.value!, projects: [{ id: "shop", label: "Shop", url: "https://shop.example.com", publicKey: "key", keyVariable: "SHOP" }] }
    await nextTick()
    expect(root.querySelector("tbody a")?.textContent).toContain("Shop")
    expect(root.querySelector('[aria-label="Setup steps"]')).toBeNull()
  })

  it("keeps an active filter editable when the account refreshes below eight apps", async () => {
    const projects = Array.from({ length: 8 }, (_, index) => ({
      id: `app-${index + 1}`, url: `https://app-${index + 1}.example.com`, label: `App ${index + 1}`, publicKey: null, keyVariable: null,
    }))
    const root = mount(projects)
    const input = root.querySelector("input")!
    const filterBy = async (query: string) => {
      input.value = query
      input.dispatchEvent(new Event("input"))
      await nextTick()
    }
    await filterBy("App 1")
    expect(root.querySelectorAll("tbody tr")).toHaveLength(1)

    account.value = { ...account.value!, projects: projects.slice(0, 7) }
    await nextTick()
    expect(root.querySelector("input")).toBe(input)
    expect(root.querySelectorAll("tbody tr")).toHaveLength(1)

    await filterBy("")
    expect(root.querySelector("input")).toBeNull()
    expect(root.querySelectorAll("tbody tr")).toHaveLength(7)
  })

  it("lets the single hostname line wrap on phones for an unnamed Hosted Comments app", () => {
    const host = "portal-preview.customer-success.example.com"
    const root = mount([{ id: "site", url: `https://${host}`, label: null, publicKey: null, keyVariable: null }])
    const lines = [...root.querySelectorAll("tbody a span")].filter(line => line.textContent === host)
    expect(lines).toHaveLength(1)
    expect(lines[0]?.classList.contains("max-sm:wrap-anywhere")).toBe(true)
    expect(lines[0]?.classList.contains("sm:truncate")).toBe(true)
  })
})
