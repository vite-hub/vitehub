// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils"
import { afterEach, describe, expect, it, vi } from "vitest"

import { useConsoleProjects } from "../src/console/runtime/client/project-session"
import ConsoleAccountAgents from "../src/console/runtime/components/console-account-agents.vue"

const projects = useConsoleProjects()
const url = `${projects.pageOrigin}/mcp/account`

async function render(response: Response) {
  projects.account.value = { user: { id: "ada", name: "Ada", email: "ada@example.com" }, hasEmail: true, roles: [], teams: [], projects: [] }
  vi.stubGlobal("fetch", async () => response)
  const wrapper = mount(ConsoleAccountAgents, { global: { stubs: { Icon: true } } })
  await flushPromises()
  expect(wrapper.get('[data-slot="copy-prompt-text"]').text()).toContain(url)
  expect(wrapper.get(".vitehub-settings-value").text()).toBe(url)
  expect(wrapper.find('button[aria-label="Copy mcp server url"]').exists()).toBe(true)
  return wrapper
}

afterEach(() => {
  projects.account.value = undefined
  vi.unstubAllGlobals()
})

describe("Connect your AI in Account settings", () => {
  it("offers the prompt and server URL before the first connection", async () => {
    const wrapper = await render(Response.json({ ok: true, value: { connections: [] } }))
    expect(wrapper.get("h2").text()).toBe("Connect your AI")
    expect(wrapper.text()).toContain("No agents connected yet.")
    expect(wrapper.findAll("li")).toHaveLength(0)
    wrapper.unmount()
  })

  it("lists every connected client alongside the setup instructions", async () => {
    const connections = ["Claude Code", "Review Agent"].map(name => ({ clientId: name, name, connectedAt: 1, lastUsedAt: null }))
    const wrapper = await render(Response.json({ ok: true, value: { connections } }))
    expect(wrapper.findAll("li").map(row => row.get("button").attributes("aria-label"))).toEqual(["Disconnect Claude Code", "Disconnect Review Agent"])
    wrapper.unmount()
  })

  it("keeps setup available when the connection list fails", async () => {
    const wrapper = await render(new Response(null, { status: 503 }))
    expect(wrapper.get('[role="alert"]').text()).toContain("Retry")
    expect(wrapper.text()).not.toContain("No agents connected yet.")
    wrapper.unmount()
  })
})
