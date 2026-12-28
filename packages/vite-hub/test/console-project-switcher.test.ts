// @vitest-environment happy-dom
import { openDevice, setDeviceAccount } from "@vite-hub/device"
import { flushPromises, mount } from "@vue/test-utils"
import { afterEach, expect, it, vi } from "vitest"

import { favoriteAccountProjects, startConsoleProjects } from "../src/console/runtime/client/project-session"
import { memoryProjectStorage } from "../src/console/runtime/client/projects"
import Switcher from "../src/console/runtime/components/console-project-switcher.vue"
import { stubOperationFetch } from "./support/operation-rpc.ts"

async function open() {
  await openDevice()
  await setDeviceAccount("ada")
  const navigate = vi.fn()
  const state = startConsoleProjects({ base: "", home: "/", mode: "account", navigate, pageOrigin: "https://console.example.com", storage: memoryProjectStorage() })
  const teams = ["Personal", "Shop", "Studio"].map(name => ({ name, id: name, slug: name.toLowerCase() }))
  state.account.value = { user: { id: "ada", name: "Ada", email: "ada@example.com" }, hasEmail: true, teams, teamId: "Personal", roles: ["owner"], projects: [] }
  const wrapper = mount(Switcher, { attachTo: document.body, global: { stubs: {
    ConsoleTooltip: { inheritAttrs: false, template: "<slot />" }, Icon: true, ConsoleAccountLink: true,
    Dialog: { props: ["open"], template: "<div v-if='open'><slot /></div>" },
    DialogContent: { template: "<section><slot /></section>" }, DialogTitle: true, DialogDescription: true, DialogBackdrop: true, DialogClose: true,
  } } })
  await wrapper.get(".vitehub-app-tile").trigger("click")
  const team = (name: string) => wrapper.findAll("nav button").find(button => button.text().includes(name))!
  return { wrapper, team, navigate, state }
}

function deferredResponse() {
  let resolve!: (value: Response) => void
  const promise = new Promise<Response>(done => { resolve = done })
  return { promise, resolve }
}

function answer(id: string, label: string | null) {
  return Response.json({ ok: true, output: { team: { id, role: "member" }, apps: [{ id: "app-" + id, url: "https://app.example.com", label }] } })
}

afterEach(async () => {
  await vi.dynamicImportSettled()
  await setDeviceAccount(null)
  vi.unstubAllGlobals()
  localStorage.clear()
})

it("moves to the nearest row without measuring distant apps and keeps the selected status fresh", async () => {
  const { wrapper, state } = await open()
  state.projects.value = Array.from({ length: 20 }, (_, index) => ({ id: String(index), label: `App ${String(index).padStart(2, "0")}`, url: `https://app${index}.example.com` }))
  await flushPromises()
  const input = wrapper.get("input")
  const options = wrapper.findAll("[role=option]")
  const measure = vi.fn((index: number) => new DOMRect(index % 3 * 200, Math.floor(index / 3) * 50, 196, 46))
  for (const [index, option] of options.entries()) option.element.getBoundingClientRect = () => measure(index)
  await options[1]!.trigger("pointermove")
  await input.trigger("keydown", { key: "ArrowDown" })
  expect(input.attributes("aria-activedescendant")).toBe(options[4]!.attributes("id"))
  expect(measure).not.toHaveBeenCalledWith(19)
  state.statuses.value = { 4: "unreachable" }
  await flushPromises()
  expect(wrapper.get('[aria-selected="true"]').attributes("aria-label")).toContain("Unreachable")
  await input.trigger("keydown", { key: "ArrowUp" })
  expect(wrapper.findAll('[aria-selected="true"]').map(option => option.attributes("id"))).toEqual([options[1]!.attributes("id")])
  await input.trigger("keydown", { key: "ArrowUp" })
  expect(input.attributes("aria-activedescendant")).toBeUndefined()
  options[1]!.element.getBoundingClientRect = () => new DOMRect(200, 0, 196, 45.5)
  await options[3]!.trigger("pointermove")
  await input.trigger("keydown", { key: "ArrowUp" })
  expect(input.attributes("aria-activedescendant")).toBe(options[0]!.attributes("id"))
  await input.setValue("App 19")
  expect(wrapper.get('[aria-selected="true"]').text()).toContain("App 19")
  wrapper.unmount()
})

it("browses teams in one dialog and refreshes the selected team's apps without changing the session", async () => {
  const { wrapper, team, navigate, state } = await open()
  const slow = deferredResponse()
  const fresh = deferredResponse()
  const list = vi.fn().mockReturnValueOnce(slow.promise).mockResolvedValueOnce(answer("Studio", "News")).mockReturnValueOnce(fresh.promise)
  const fetch = vi.fn((path: string, init: RequestInit) => {
    if (path.endsWith("apps.check")) return Response.json({ ok: true, output: { linked: true, status: 200 } })
    if (JSON.parse(String(init.body)).team === "Personal") return answer("Personal", "New app")
    return list()
  })
  stubOperationFetch(fetch)
  const panel = wrapper.get(".vitehub-switcher").element
  await team("Shop").trigger("pointerenter")
  await team("Shop").trigger("click")
  expect(wrapper.get(".vitehub-switcher").element).toBe(panel)
  expect(wrapper.get("input").attributes("placeholder")).toBe("Search apps in Shop")
  expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/operations/apps.list", expect.objectContaining({ body: JSON.stringify({ team: "Shop" }) }))
  await team("Studio").trigger("click")
  await flushPromises()
  slow.resolve(answer("Shop", "Store"))
  await flushPromises()
  expect(wrapper.get("[role=option]").text()).toContain("News")
  expect(wrapper.text()).not.toContain("Link app")
  expect(wrapper.get("input").attributes("placeholder")).toBe("Search 1 app in Studio")
  await wrapper.get(".vitehub-switcher__star").trigger("click")
  expect(favoriteAccountProjects("Studio")).toEqual(["app-Studio"])
  await team("Personal").trigger("click")
  await flushPromises()
  expect(wrapper.get("[role=option]").text()).toContain("New app")
  await team("Studio").trigger("click")
  expect(wrapper.get("[role=option]").text()).toContain("News")
  fresh.resolve(answer("Studio", "Press"))
  await flushPromises()
  expect(wrapper.get("[role=option]").text()).toContain("Press")
  expect(state.account.value?.teamId).toBe("Personal")
  expect(fetch.mock.calls.map(([url]) => url)).not.toContain("/api/auth/organization/set-active")
  expect(navigate).not.toHaveBeenCalled()
  await team("Personal").trigger("click")
  await flushPromises()
  await wrapper.get("[role=option]").trigger("click")
  expect(navigate).toHaveBeenCalledWith("/?app=app-Personal")
  wrapper.unmount()
})

it("uses the completed prefetch and discards a stored result when the team refuses a refresh", async () => {
  const { wrapper, team } = await open()
  const list = vi.fn().mockResolvedValueOnce(answer("Shop", null)).mockResolvedValueOnce(answer("Studio", "News")).mockResolvedValueOnce(Response.json({}, { status: 403 }))
  const fetch = vi.fn((path: string) => path.endsWith("apps.check") ? Response.json({ ok: true, output: { linked: true, answer: { name: "Books" }, status: 200 } }) : list())
  stubOperationFetch(fetch)
  await team("Shop").trigger("focus")
  await flushPromises()
  expect(fetch).toHaveBeenCalledTimes(1)
  await team("Shop").trigger("click")
  await vi.dynamicImportSettled()
  expect(list).toHaveBeenCalledTimes(1)
  expect(fetch).toHaveBeenCalledWith("/api/operations/apps.check", expect.objectContaining({ body: JSON.stringify({ team: "Shop", id: "app-Shop" }) }))
  expect(wrapper.get("[role=option]").text()).toContain("Books")
  await team("Studio").trigger("click")
  await team("Shop").trigger("click")
  await flushPromises()
  expect(wrapper.find("[role=option]").exists()).toBe(false)
  expect(wrapper.get("[role=alert]").text()).toContain("access")
  wrapper.unmount()
})

it.each([
  { status: 500, code: "CONSOLE_KEY_NOT_CONFIGURED", label: "Setup needed" },
  { status: 404, code: "NOT_FOUND", label: "Not connected" },
  { status: 502, code: "CONSOLE_FORWARD_UNREACHABLE", label: "Unreachable" },
])("shows $label for a browsed app reporting $code", async ({ status, code, label }) => {
  const { wrapper, team } = await open()
  stubOperationFetch((path: string) => path.endsWith("apps.check")
    ? Response.json({ ok: true, output: { linked: false, status, answer: { code } } })
    : answer("Shop", "Store"))
  await team("Shop").trigger("click")
  await vi.waitFor(() => expect(wrapper.get("[role=option] .vitehub-switcher__status").text()).toBe(label))
  wrapper.unmount()
})

it("activates a team only when Enter opens an app in it", async () => {
  vi.stubGlobal("location", { origin: "https://console.example.com" })
  const { wrapper, team, navigate } = await open()
  const rows = deferredResponse()
  const activation = deferredResponse()
  const fetch = vi.fn((url: string | URL) => {
    if (String(url).endsWith("apps.list")) return rows.promise
    if (String(url).endsWith("apps.check")) return Response.json({ ok: true, output: { linked: true, status: 200 } })
    return activation.promise
  })
  stubOperationFetch(fetch)
  await team("Shop").trigger("click")
  await wrapper.get("input").setValue("Store")
  rows.resolve(answer("Shop", "Store"))
  await flushPromises()
  await wrapper.get("input").trigger("keydown", { key: "Enter" })
  expect(wrapper.get(".vitehub-app-tile").attributes("disabled")).toBeDefined()
  expect(navigate).not.toHaveBeenCalled()
  activation.resolve(Response.json({ id: "Shop" }))
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith("/?app=app-Shop"))
  expect(fetch).toHaveBeenCalledWith(expect.objectContaining({ pathname: "/api/auth/organization/set-active" }), expect.objectContaining({ body: JSON.stringify({ organizationId: "Shop" }) }))
  wrapper.unmount()
})
