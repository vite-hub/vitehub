// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { ConsoleTrashItem } from "../src/console/runtime/client/account"
import { startConsoleProjects } from "../src/console/runtime/client/project-session"
import { memoryProjectStorage } from "../src/console/runtime/client/projects"
import Trash from "../src/console/runtime/components/console-account-trash.vue"
import { stubOperationFetch } from "./support/operation-rpc.ts"

const navigate = vi.fn()
const { account } = startConsoleProjects({ base: "", home: "/", mode: "account", navigate, pageOrigin: "https://console.example.com", storage: memoryProjectStorage() })
const trash: ConsoleTrashItem[] = [
  { kind: "app", id: "app-1", name: "Docs", url: "https://docs.example.com", team: { id: "t1", name: "Acme" }, archivedAt: Date.UTC(2026, 0, 2), archivedBy: { id: "user", name: "Ada" }, purgeable: true },
  { kind: "team", id: "t2", name: "Old team", url: null, team: { id: "t2", name: "Old team" }, archivedAt: Date.UTC(2026, 0, 1), archivedBy: { id: "gone", name: null }, purgeable: true },
]
const sent: { input: unknown, operation: string }[] = []
let items: ConsoleTrashItem[] | undefined

enableAutoUnmount(afterEach)

beforeEach(() => {
  items = [...trash]
  stubOperationFetch(async (url: string, init: RequestInit) => {
    const operation = decodeURIComponent(url.slice("/api/operations/".length))
    sent.push({ operation, input: JSON.parse(String(init.body)) })
    if (operation !== "trash.list") return Response.json({ ok: true, output: {} })
    return items
      ? Response.json({ ok: true, output: { items } })
      : Response.json({ ok: false, failure: { code: "CONSOLE_REQUEST_FAILED", why: "The database is busy." } }, { status: 500 })
  })
  account.value = {
    user: { id: "user", name: "Ada", email: "ada@example.com" },
    hasEmail: true,
    teams: [{ id: "t1", name: "Acme", slug: "acme" }],
    teamId: "t1",
    roles: ["owner"],
    projects: [],
  }
})

afterEach(() => {
  vi.unstubAllGlobals()
  sent.length = 0
  document.body.innerHTML = ""
})

async function render() {
  const wrapper = mount(Trash, { attachTo: document.body })
  await flushPromises()
  return wrapper
}

describe("Trash", () => {
  it("offers Delete forever only for an item that the person may delete", async () => {
    items = [{ ...trash[1]!, purgeable: false }]
    const wrapper = await render()
    expect(wrapper.find("[aria-label='Restore Old team']").exists()).toBe(true)
    expect(wrapper.find("[aria-label='Delete Old team forever']").exists()).toBe(false)
  })

  it("lists each item with its kind, who moved it to Trash, and when", async () => {
    const wrapper = await render()
    expect(sent).toEqual([{ operation: "trash.list", input: { team: "t1" } }])
    const [app, team] = wrapper.findAll("li")
    expect(app!.text()).toContain("Docs")
    expect(app!.text()).toContain("App")
    expect(app!.text()).toContain("Moved to Trash by you")
    expect(app!.get("time").attributes("datetime")).toBe("2026-01-02T00:00:00.000Z")
    expect(team!.text()).toContain("Old team")
    expect(team!.text()).toContain("Team")
    expect(team!.text()).toContain("Moved to Trash by a person who left")
    expect(team!.get("time").attributes("datetime")).toBe("2026-01-01T00:00:00.000Z")
  })

  it("restores an item with trash.restore, then loads the Console again on Trash", async () => {
    const wrapper = await render()
    await wrapper.get("[aria-label='Restore Old team']").trigger("click")
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith("/trash"))
    expect(sent[1]).toEqual({ operation: "trash.restore", input: { team: "t1", kind: "team", id: "t2" } })
  })

  it("deletes forever with trash.purge and confirm only after the dialog", async () => {
    const wrapper = await render()
    await wrapper.get("[aria-label='Delete Docs forever']").trigger("click")
    await flushPromises()
    const dialog = document.querySelector("[role=alertdialog]")!
    expect(dialog.textContent).toContain("Delete Docs forever?")
    expect(sent).toHaveLength(1)
    const confirm = [...dialog.querySelectorAll("button")].find(button => button.textContent.trim() === "Delete forever")!
    confirm.click()
    await vi.waitFor(() => expect(wrapper.findAll("li")).toHaveLength(1))
    expect(sent[1]).toEqual({ operation: "trash.purge", input: { team: "t1", kind: "app", id: "app-1", confirm: true } })
    expect(wrapper.find("[aria-label='Delete Docs forever']").exists()).toBe(false)
  })

  it("shows an empty state when nothing is in Trash", async () => {
    items = []
    const wrapper = await render()
    expect(wrapper.text()).toContain("Trash is empty")
    expect(wrapper.find("ul").exists()).toBe(false)
  })

  it("shows the failure with Retry when Trash does not load", async () => {
    items = undefined
    const wrapper = await render()
    expect(wrapper.get("[role=alert]").text()).toContain("The database is busy.")
    items = [...trash]
    await wrapper.get("[role=alert] button").trigger("click")
    await flushPromises()
    expect(wrapper.findAll("li")).toHaveLength(2)
  })
})
