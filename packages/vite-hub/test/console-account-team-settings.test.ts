// @vitest-environment happy-dom
import { Window } from "happy-dom"
import type { HTMLElement, HTMLInputElement } from "happy-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createApp, defineComponent, nextTick } from "vue"

import { useConsoleProjects } from "../src/console/runtime/client/project-session"
import ConsoleAccountTeamSettings from "../src/console/runtime/components/console-account-team-settings.vue"
import { stubOperationFetch } from "./support/operation-rpc.ts"

const { document, Event } = new Window()
const projects = useConsoleProjects()
const account = projects.account
const sent: unknown[] = []
let release: (() => void) | undefined
let failing = false
let app: ReturnType<typeof createApp> | undefined

function answer(body: unknown, wait: boolean) {
  sent.push(body)
  const reply = () => failing
    ? new Response(JSON.stringify({ ok: false, error: { status: 500, message: "The database is busy." } }), { status: 500, headers: { "content-type": "application/json" } })
    : new Response(JSON.stringify({ ok: true, value: { team: { id: "t1" } } }), { headers: { "content-type": "application/json" } })
  return wait ? new Promise<Response>((resolve) => { release = () => resolve(reply()) }) : Promise.resolve(reply())
}

function mount(wait = false, hasLogo = true) {
  stubOperationFetch(async (_path: string, init: RequestInit) => answer(JSON.parse(String(init.body)), wait))
  account.value = {
    user: { id: "user", name: "Ada", email: "ada@example.com" },
    hasEmail: true,
    teams: [{ id: "t1", name: "Acme  Platform", slug: "acme", ...(hasLogo ? { logo: "https://logos.example.com/acme.svg" } : {}) }],
    teamId: "t1",
    roles: ["owner"],
    projects: [],
  }
  const root = document.createElement("div")
  app = createApp(ConsoleAccountTeamSettings)
  for (const name of ["UCheckbox", "UDropdownMenu"]) app.component(name, defineComponent({ render: () => null }))
  app.mount(root)
  return root
}

async function type(input: HTMLInputElement, value: string) {
  input.value = value
  input.dispatchEvent(new Event("input"))
  await nextTick()
}

function buttons(root: HTMLElement) {
  const all = [...root.querySelectorAll("button")]
  return { save: all.find(button => button.textContent === "Save"), discard: all.find(button => button.textContent === "Discard") }
}

beforeEach(() => {
  sent.length = 0
  failing = false
})

afterEach(() => {
  app?.unmount()
  vi.unstubAllGlobals()
})

describe("Team settings", () => {
  it("starts clean when the saved name has a double space, and offers no Discard", () => {
    const root = mount()
    const [name] = [...root.querySelectorAll("input")]
    expect(name?.value).toBe("Acme  Platform")
    expect(buttons(root).save?.disabled).toBe(true)
    expect(buttons(root).discard).toBeUndefined()
  })

  it("sends only the changed field, in one request", async () => {
    const root = mount()
    const [name, logo] = [...root.querySelectorAll("input")]
    await type(name!, "  Acme  Cloud  ")
    await type(logo!, "")
    root.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }))
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toEqual({ team: "t1", name: "Acme Cloud", logoUrl: null })
    await vi.waitFor(() => expect(account.value?.teams[0]).toEqual({ id: "t1", name: "Acme Cloud", slug: "acme" }))
  })

  it("takes a logo from the refreshed account without adding it to a name save", async () => {
    const root = mount(false, false)
    const [name, logo] = [...root.querySelectorAll("input")]
    expect(logo?.value).toBe("")
    await type(name!, "Acme Cloud")
    account.value = { ...account.value!, teams: [{ ...account.value!.teams[0]!, logo: "https://logos.example.com/new.svg" }] }
    await nextTick()
    expect(logo?.value).toBe("https://logos.example.com/new.svg")
    expect(name?.value).toBe("Acme Cloud")
    expect(sent).toHaveLength(0)
    root.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }))
    await vi.waitFor(() => expect(sent).toEqual([{ team: "t1", name: "Acme Cloud" }]))
  })

  it("keeps a field dirty that changed while the request ran", async () => {
    const root = mount(true)
    const [name] = [...root.querySelectorAll("input")]
    await type(name!, "Acme Cloud")
    root.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }))
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    await type(name!, "Acme Cloud 2")
    release?.()
    await vi.waitFor(() => expect(account.value?.teams[0]?.name).toBe("Acme Cloud"))
    await nextTick()
    expect(name?.value).toBe("Acme Cloud 2")
    expect(buttons(root).save?.disabled).toBe(false)
    expect(root.textContent).toContain("You have unsaved changes.")
  })

  it("keeps a field dirty that went back to its old value while the request ran", async () => {
    const root = mount(true)
    const [name] = [...root.querySelectorAll("input")]
    await type(name!, "Acme Cloud")
    root.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }))
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    await type(name!, "Acme  Platform")
    release?.()
    await vi.waitFor(() => expect(account.value?.teams[0]?.name).toBe("Acme Cloud"))
    await nextTick()
    expect(name?.value).toBe("Acme  Platform")
    expect(root.textContent).toContain("You have unsaved changes.")
  })

  it("takes a logo saved elsewhere during a failed name save, so the retry sends only the name", async () => {
    const root = mount(true)
    const [name, logo] = [...root.querySelectorAll("input")]
    await type(name!, "Acme Cloud")
    failing = true
    root.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }))
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    account.value = { ...account.value!, teams: [{ ...account.value!.teams[0]!, logo: "https://logos.example.com/new.svg" }] }
    release?.()
    await vi.waitFor(() => expect(root.textContent).toContain("The database is busy."))
    expect(logo?.value).toBe("https://logos.example.com/new.svg")
    expect(name?.value).toBe("Acme Cloud")
    failing = false
    root.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }))
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]).toEqual({ team: "t1", name: "Acme Cloud" })
  })

  it("rejects a logo that is not https without calling the server", async () => {
    const root = mount()
    const [, logo] = [...root.querySelectorAll("input")]
    await type(logo!, "http://example.com/logo.png")
    root.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }))
    await nextTick()
    expect(sent).toHaveLength(0)
    expect(root.textContent).toContain("Use an address that starts with https://.")
  })
})
