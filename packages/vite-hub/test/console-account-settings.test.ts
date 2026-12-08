// @vitest-environment happy-dom
import { Window, type HTMLButtonElement } from "happy-dom"
import { afterEach, describe, expect, it, vi } from "vitest"
import { createApp, nextTick } from "vue"

import { useConsoleProjects } from "../src/console/runtime/client/project-session"
import ConsoleAccountSettings from "../src/console/runtime/components/console-account-settings.vue"

const { document, Event } = new Window()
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

function mount() {
  let resolveRename!: (response: Response) => void
  const rename = new Promise<Response>((resolve) => { resolveRename = resolve })
  const send = vi.fn(() => rename)
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) => path === "/api/operations/account.update" && init?.method === "POST"
    ? send()
    : Promise.resolve(new Response(null, { status: 503 })))
  showAccount("Ada")
  const root = document.createElement("div")
  app = createApp(ConsoleAccountSettings)
  app.mount(root)
  const form = root.querySelector("form")!
  const name = form.querySelector("input")!
  const save = root.querySelector<HTMLButtonElement>('button[form="vitehub-settings-name"][type="submit"]')!
  return {
    name,
    save,
    send,
    type: async (value: string) => {
      name.value = value
      name.dispatchEvent(new Event("input"))
      await nextTick()
    },
    submit: () => form.dispatchEvent(new Event("submit", { cancelable: true })),
    finish: () => resolveRename(Response.json({ ok: true, value: {} })),
  }
}

afterEach(() => {
  app?.unmount()
  account.value = undefined
  vi.unstubAllGlobals()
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
