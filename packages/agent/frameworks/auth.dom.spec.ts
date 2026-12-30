import { afterEach, describe, expect, it, vi } from "vitest"

import { ada, adasPost, backend, grace } from "./auth-framework.ts"
import { react } from "./auth-react.tsx"
import { svelte } from "./auth-svelte.ts"
import { vue } from "./auth-vue.ts"

import type { AuthFramework, Page } from "./auth-framework.ts"

const pages: Page[] = []
const mounted = (page: Page) => (pages.push(page), page)

function wakeListeners() {
  const add = vi.spyOn(window, "addEventListener")
  const remove = vi.spyOn(window, "removeEventListener")
  const online = (calls: unknown[][]) => calls.filter(call => call[0] === "online").length
  return () => online(add.mock.calls) - online(remove.mock.calls)
}

afterEach(() => {
  for (const page of pages.splice(0)) page.unmount()
  vi.restoreAllMocks()
})

describe.each<AuthFramework>([vue, react, svelte])("Auth hooks in $name", (framework) => {
  it("is pending, then shows the session of one read in every component", async () => {
    const { options, state } = backend(ada)
    const page = mounted(framework.mount({ client: framework.createClient(options), components: 3 }))

    expect(page.text()).toBe("pending pending pending")
    expect(page.session.ready).toBe(false)
    await vi.waitFor(() => expect(page.text()).toBe("Ada can edit Ada can edit Ada can edit"))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(state.reads).toBe(1)
    expect(page.session.loggedIn).toBe(true)
  })

  it("starts settled with the session that the page passed, without a request", async () => {
    const { options, state } = backend(ada)
    const page = mounted(framework.mount({ client: framework.createClient(options), components: 2, session: ada }))

    expect(page.text()).toBe("Ada can edit Ada can edit")
    expect(page.session.ready).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(state.reads).toBe(0)
  })

  it("starts settled and signed out when the page passed no session", () => {
    const page = mounted(framework.mount({ client: framework.createClient(backend(null).options), session: null }))

    expect(page.text()).toBe("signed out denied:signed-out")
    expect(page.session.loggedIn).toBe(false)
  })

  it("listens once for a session that can change, and stops when the last component unmounts", () => {
    const listeners = wakeListeners()
    const page = framework.mount({ client: framework.createClient(backend(ada).options), components: 2, session: ada })

    expect(listeners()).toBe(1)
    page.unmount()
    expect(listeners()).toBe(0)
  })

  it("reads the session again when the network comes back", async () => {
    const { options, state } = backend(grace)
    const page = mounted(framework.mount({ client: framework.createClient(options), session: ada }))

    window.dispatchEvent(new Event("online"))

    await vi.waitFor(() => expect(page.text()).toBe("Grace denied:not-author"))
    expect(state.reads).toBe(1)
  })

  it("shows a sign-out in every component at once, and waits for the onSignOut() listeners", async () => {
    const { options, state } = backend(ada)
    const page = mounted(framework.mount({ client: framework.createClient(options), components: 2, session: ada }))
    let release!: () => void
    const stop = framework.onSignOut(() => new Promise<void>(resolve => (release = resolve)))
    let done = false

    const signedOut = page.session.signOut().then(() => (done = true))

    await vi.waitFor(() => expect(page.text()).toBe("signed out denied:signed-out signed out denied:signed-out"))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(done).toBe(false)
    release()
    await signedOut
    stop()
    expect(state.signOuts).toBe(1)
  })

  it("shares one read between refresh() callers, and returns the session", async () => {
    const { options, state } = backend(ada)
    const page = mounted(framework.mount({ client: framework.createClient(options) }))
    await vi.waitFor(() => expect(page.session.ready).toBe(true))
    await new Promise(resolve => setTimeout(resolve, 20))
    const before = state.reads

    const [first, second] = await Promise.all([page.session.refresh(), page.session.refresh()])

    expect(first).toMatchObject({ user: { name: "Ada" } })
    expect(second).toBe(first)
    expect(state.reads).toBe(before + 1)
  })

  it("answers abilities once the session is known, and refuses with the server's error", async () => {
    const page = mounted(framework.mount({ client: framework.createClient(backend(ada).options) }))

    expect(page.ability.can("posts.edit", adasPost)).toBeUndefined()
    expect(page.ability.cannot("posts.edit", adasPost)).toBeUndefined()
    await vi.waitFor(() => expect(page.ability.ready).toBe(true))
    expect(page.ability.can("posts.edit", adasPost)).toBe(true)
    expect(page.ability.can("posts.edit", { authorId: "u2", published: false })).toBe(false)
    expect(page.ability.cannot("posts.edit", { authorId: "u2", published: false })).toBe(true)
    await expect(page.ability.authorize("posts.edit", adasPost)).resolves.toBeUndefined()
    await expect(page.ability.authorize("posts.edit", { authorId: "u2", published: false })).rejects.toMatchObject({ status: 403 })
  })
})
