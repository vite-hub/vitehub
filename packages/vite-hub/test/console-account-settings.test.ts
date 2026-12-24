// @vitest-environment happy-dom
import type { HTMLButtonElement, Window } from "happy-dom"
import { afterEach, describe, expect, it, vi } from "vitest"
import { createApp, nextTick } from "vue"

import { useConsoleProjects } from "../src/console/runtime/client/project-session"
import ConsoleAccountSettings from "../src/console/runtime/components/console-account-settings.vue"
import { stubOperationFetch } from "./support/operation-rpc.ts"

const window: Window = Reflect.get(globalThis, "window")
const { document, Event } = window
const { account } = useConsoleProjects()
let app: ReturnType<typeof createApp> | undefined

function showAccount(name: string) {
  account.value = {
    user: { id: "user", name, email: "ada@example.com" },
    hasEmail: true,
    teams: [],
    roles: [],
    projects: [],
  }
}

function render() {
  showAccount("Ada")
  const root = document.createElement("div")
  app = createApp(ConsoleAccountSettings)
  app.mount(root)
  return root
}

function mount() {
  let resolveRename!: (response: Response) => void
  const rename = new Promise<Response>((resolve) => { resolveRename = resolve })
  const send = vi.fn(() => rename)
  stubOperationFetch((path: string, init?: RequestInit) => path === "/api/operations/account.update" && init?.method === "POST"
    ? send()
    : Promise.resolve(new Response(null, { status: 503 })))
  const root = render()
  const form = root.querySelector("form")!
  const name = form.querySelector("input")!
  const save = root.querySelector<HTMLButtonElement>('button[form="vitehub-settings-name"][type="submit"]')!
  return {
    root,
    name,
    save,
    send,
    type: async (value: string) => {
      name.value = value
      name.dispatchEvent(new Event("input"))
      await nextTick()
    },
    submit: () => form.dispatchEvent(new Event("submit", { cancelable: true })),
    finish: () => resolveRename(Response.json({ ok: true, output: {} })),
  }
}

afterEach(() => {
  app?.unmount()
  window.history.replaceState(null, "", "/")
  account.value = undefined
  vi.unstubAllGlobals()
})

it("opens the API keys link from the CLI approval page", async () => {
  window.history.replaceState(null, "", "/settings#vitehub-settings-api-keys")
  stubOperationFetch(async () => new Response(null, { status: 503 }))
  expect(render().querySelector("h2")?.textContent).toBe("API keys")
})

it("switches between profile, AI and API keys without losing the name draft", async () => {
  const form = mount()
  await form.type("Ada Byron")
  const headings = () => Array.from(form.root.querySelectorAll("h2"), heading => heading.textContent)
  const select = async (label: string) => {
    Array.from(form.root.querySelectorAll("a")).find(link => link.textContent === label)!.click()
    await nextTick()
  }
  await select("AI tools")
  expect(window.location.hash).toBe("#connect-ai")
  expect(headings()).toEqual(["Connect your AI"])
  await select("API keys")
  expect(window.location.hash).toBe("#vitehub-settings-api-keys")
  expect(headings()).toEqual(["API keys"])
  await select("Profile")
  expect(window.location.hash).toBe("")
  expect(headings()).toEqual(["Name", "Sign-in methods"])
  expect(form.root.querySelector("input")?.value).toBe("Ada Byron")
})

describe("Account name settings", () => {
  it.each([undefined, " Ada  "])("takes a fresh name without enabling Save (draft: %s)", async (draft) => {
    const form = mount()
    expect(form.name.value).toBe("Ada")
    if (draft) await form.type(draft)
    expect(form.save.disabled).toBe(true)
    showAccount("Ada Lovelace")
    await nextTick()
    expect(form.name.value).toBe("Ada Lovelace")
    expect(form.save.disabled).toBe(true)
  })

  it("keeps a local edit when the account refreshes", async () => {
    const form = mount()
    await form.type("Ada Byron")
    showAccount("Ada Lovelace")
    await nextTick()
    expect(form.name.value).toBe("Ada Byron")
    expect(form.save.disabled).toBe(false)
  })

  it("shows the saved name with normalized spaces when the draft did not change", async () => {
    const form = mount()
    await form.type("Ada  Lovelace")
    form.submit()
    await vi.waitFor(() => expect(form.send).toHaveBeenCalledOnce())
    form.finish()
    await vi.waitFor(() => expect(account.value?.user.name).toBe("Ada Lovelace"))
    expect(form.name.value).toBe("Ada Lovelace")
    expect(form.save.disabled).toBe(true)
  })

  it("keeps a later edit even if it matches the old saved name", async () => {
    const form = mount()
    await form.type("Ada Lovelace")
    form.submit()
    await vi.waitFor(() => expect(form.send).toHaveBeenCalledOnce())
    await form.type("Ada")
    showAccount("Ada Byron")
    await nextTick()
    form.finish()
    await vi.waitFor(() => expect(account.value?.user.name).toBe("Ada Lovelace"))
    expect(form.name.value).toBe("Ada")
    expect(form.save.disabled).toBe(false)
  })
})
