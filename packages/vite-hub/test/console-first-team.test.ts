// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { ConsoleTrashItem } from "../src/console/runtime/client/account"
import { startConsoleProjects } from "../src/console/runtime/client/project-session"
import { memoryProjectStorage } from "../src/console/runtime/client/projects"
import FirstTeam from "../src/console/runtime/components/console-first-team.vue"
import { stubOperationFetch } from "./support/operation-rpc.ts"

const navigate = vi.fn()
const { account } = startConsoleProjects({ base: "", home: "/", mode: "account", navigate, pageOrigin: "https://console.example.com", storage: memoryProjectStorage() })
const team: ConsoleTrashItem = { kind: "team", id: "t1", name: "Acme", url: null, team: { id: "t1", name: "Acme" }, archivedAt: Date.UTC(2026, 0, 1), archivedBy: { id: "owner", name: "Grace" }, purgeable: false }
const sent: { body: unknown, path: string }[] = []
let items: ConsoleTrashItem[] = []

enableAutoUnmount(afterEach)

beforeEach(() => {
  items = [team]
  stubOperationFetch(async (url: string | URL | Request, init?: RequestInit) => {
    const request = url instanceof Request ? url : new Request(new URL(String(url), "https://console.example.com"), init)
    const path = new URL(request.url).pathname
    sent.push({ path, body: await request.json() })
    return Response.json(path === "/api/operations/trash.list" ? { ok: true, output: { items } } : { ok: true, output: {} })
  })
  account.value = { user: { id: "user", name: "Ada", email: "ada@example.com" }, hasEmail: true, teams: [], roles: [], projects: [] }
})

afterEach(() => {
  vi.unstubAllGlobals()
  sent.length = 0
  navigate.mockClear()
  document.body.innerHTML = ""
})

async function render() {
  const wrapper = mount(FirstTeam, { attachTo: document.body })
  await flushPromises()
  return wrapper
}

describe("First team", () => {
  it("shows no Trash when the person has no team in Trash", async () => {
    items = []
    const wrapper = await render()
    expect(sent).toEqual([{ path: "/api/operations/trash.list", body: {} }])
    expect(wrapper.text()).not.toContain("Trash")
  })

  it("restores a team in Trash, opens it, then loads the Console again", async () => {
    const wrapper = await render()
    await wrapper.get("[aria-label='Restore Acme']").trigger("click")
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith("/"))
    expect(sent.slice(1)).toEqual([
      { path: "/api/operations/trash.restore", body: { kind: "team", id: "t1" } },
      { path: "/api/auth/organization/set-active", body: { organizationId: "t1" } },
    ])
  })
})
