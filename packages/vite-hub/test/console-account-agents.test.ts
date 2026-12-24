// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils"
import { afterEach, describe, expect, it, vi } from "vitest"

import { useConsoleProjects } from "../src/console/runtime/client/project-session"
import ConsoleAccountAgents from "../src/console/runtime/components/console-account-agents.vue"
import { stubOperationFetch } from "./support/operation-rpc.ts"

const projects = useConsoleProjects()
const url = `${projects.pageOrigin}/mcp/account`

async function render(response: Response) {
  projects.account.value = { user: { id: "ada", name: "Ada", email: "ada@example.com" }, hasEmail: true, roles: [], teams: [], projects: [] }
  stubOperationFetch(async () => response)
  const wrapper = mount(ConsoleAccountAgents, { global: { stubs: { Icon: true } } })
  await flushPromises()
  return wrapper
}

afterEach(() => {
  projects.account.value = undefined
  vi.unstubAllGlobals()
})

describe("Connect your AI in Account settings", () => {
  it("leads with one prompt and keeps the manual URL closed", async () => {
    const wrapper = await render(Response.json({ ok: true, output: { connections: [] } }))
    expect(wrapper.get("h2").text()).toBe("Connect your AI")
    expect(wrapper.get('[data-slot="copy-prompt-text"]').text()).toContain(url)
    expect(wrapper.get("details").attributes("open")).toBeUndefined()
    expect(wrapper.get("details .vitehub-settings-value").text()).toBe(url)
    expect(wrapper.get("details").find('button[aria-label="Copy mcp server url"]').exists()).toBe(true)
    expect(wrapper.findAll("li")).toHaveLength(0)
    wrapper.unmount()
  })

  it("shows connections first and distinguishes first connection from last use", async () => {
    const connections = ["Claude Code", "Review Agent"].map((name, i) => ({ clientId: name, name, connectedAt: 1, lastUsedAt: i ? 2 : null }))
    const wrapper = await render(Response.json({ ok: true, output: { connections } }))
    const rows = wrapper.findAll("li")
    expect(rows.map(row => row.get("button").attributes("aria-label"))).toEqual(["Disconnect Claude Code", "Disconnect Review Agent"])
    expect(rows[0]?.text()).toContain("Connected ")
    expect(rows[1]?.text()).toContain("Last used ")
    expect(wrapper.text()).not.toContain(url)
    await wrapper.get('button[aria-expanded="false"]').trigger("click")
    expect(wrapper.get('[data-slot="copy-prompt-text"]').text()).toContain(url)
    await wrapper.get('button[aria-expanded="true"]').trigger("click")
    expect(wrapper.text()).not.toContain(url)
    wrapper.unmount()
  })

  it("shows a new connection when the user returns from setup", async () => {
    const wrapper = await render(Response.json({ ok: true, output: { connections: [] } }))
    const connections = [{ clientId: "review", name: "Review Agent", connectedAt: 1, lastUsedAt: null }]
    stubOperationFetch(async () => Response.json({ ok: true, output: { connections } }))
    const window: EventTarget = Reflect.get(globalThis, "window")
    window.dispatchEvent(new Event("focus"))
    await flushPromises()
    expect(wrapper.get("li").text()).toContain("Review Agent")
    expect(wrapper.text()).not.toContain(url)
    wrapper.unmount()
  })

  it.each([200, 503])("ignores a superseded focus refresh (status %s)", async (status) => {
    const empty = () => Response.json({ ok: true, output: { connections: [] } })
    const connections = [{ clientId: "review", name: "Review Agent", connectedAt: 1, lastUsedAt: null }]
    const connected = () => Response.json({ ok: true, output: { connections } })
    const wrapper = await render(empty())
    try {
      let resolveStale!: (response: Response) => void
      const stale = new Promise<Response>((resolve) => { resolveStale = resolve })
      const fetch = vi.fn<() => Promise<Response>>().mockReturnValueOnce(stale).mockImplementationOnce(async () => connected())
      stubOperationFetch(fetch)
      const window: EventTarget = Reflect.get(globalThis, "window")
      window.dispatchEvent(new Event("focus"))
      window.dispatchEvent(new Event("focus"))
      await flushPromises()
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(wrapper.get("li").text()).toContain("Review Agent")

      resolveStale(status === 200 ? empty() : new Response(null, { status }))
      await flushPromises()
      expect(wrapper.get("li").text()).toContain("Review Agent")
      expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    }
    finally {
      wrapper.unmount()
    }
  })

  it("keeps setup available when the connection list fails", async () => {
    const wrapper = await render(new Response(null, { status: 503 }))
    expect(wrapper.get('[role="alert"]').text()).toContain("Retry")
    expect(wrapper.get('[data-slot="copy-prompt-text"]').text()).toContain(url)
    wrapper.unmount()
  })
})
