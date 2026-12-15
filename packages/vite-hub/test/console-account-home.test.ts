// @vitest-environment happy-dom
import type { Window } from "happy-dom"
import { afterEach, describe, expect, it, vi } from "vitest"
import { createApp, defineComponent, nextTick, shallowRef } from "vue"

import type { ConsoleAccount, ConsoleAccountProject } from "../src/console/runtime/client/account"
import { consoleProjectHost } from "../src/console/runtime/client/projects"
import ConsoleAccountHome from "../src/console/runtime/components/console-account-home.vue"

vi.mock("@vite-hub/ui", () => ({ agentPrompt: () => "Add the Console to the app.", useCopy: () => ({ copy }) }))
vi.mock("../src/console/runtime/components/console-icon.vue", () => ({ default: defineComponent({ render: () => null }) }))
vi.mock("../src/console/runtime/client/account", async importOriginal => ({
  ...await importOriginal<typeof import("../src/console/runtime/client/account")>(),
  loadConsoleTeam: async () => undefined,
}))
vi.mock("../src/console/runtime/client/project-session", () => ({
  useConsoleProjects: () => ({ account, pageOrigin: "https://console.example.com", linkOpen }),
  canManageConsoleProjects: () => account.value?.roles.includes("owner"),
  accountProjectPath: (id: string) => `/?app=${id}`,
  consoleProjectDisplayName: (project: ConsoleAccountProject) => project.label ?? consoleProjectHost(project),
}))

const copy = vi.fn().mockResolvedValue(true)
const linkOpen = shallowRef(false)
const account = shallowRef<ConsoleAccount>()
declare const document: Window["document"]
declare const Event: Window["Event"]
let app: ReturnType<typeof createApp> | undefined

function mount(projects: ConsoleAccountProject[], owner = false) {
  account.value = { user: { id: "user", name: "Ada", email: "ada@example.com" }, hasEmail: true, teams: [], roles: [owner ? "owner" : "member"], projects }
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
  document.getElementById("vitehub-account-actions")?.remove()
  localStorage.clear()
  linkOpen.value = false
  account.value = undefined
})

describe("Console Apps list", () => {
  it("offers a first-app prompt once and keeps the setup action on Apps", async () => {
    const actions = document.createElement("div")
    actions.id = "vitehub-account-actions"
    document.body.append(actions)
    const root = mount([], true)
    const button = (label: string) => [...root.querySelectorAll("button")].find(item => item.textContent.trim() === label)!
    button("Copy prompt").click()
    expect(copy).toHaveBeenCalledWith("Add the vitehub HTTP MCP server at https://console.example.com/mcp/account. Let me sign in with OAuth, then run whoami. Confirm my team with me before helping me link my first app.")
    button("Link an app manually").click()
    expect(linkOpen.value).toBe(true)
    button("Skip to dashboard").click()
    await nextTick()
    expect(root.textContent).toContain("No apps yet")
    expect(actions.textContent).toContain("Copy setup prompt")
    app?.unmount()
    expect(mount([], true).textContent).not.toContain("Connect your AI")
    account.value = { ...account.value!, projects: [{ id: "site", url: "https://app.example.com", label: null, publicKey: null, keyVariable: null }] }
    await nextTick()
    actions.querySelector("button")!.click()
    expect(copy).toHaveBeenLastCalledWith("Add the vitehub HTTP MCP server at https://console.example.com/mcp/account. Let me sign in with OAuth, then run whoami.")
  })

  it("shows members their shared apps without asking them to set up a deployment", async () => {
    const root = mount([])
    expect(root.textContent).toContain("No apps shared with you yet")
    expect(root.textContent).not.toContain("Connect your AI")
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
