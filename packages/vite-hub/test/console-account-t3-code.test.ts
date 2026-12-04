// @vitest-environment happy-dom
import { Window } from "happy-dom"
import { createApp, defineComponent, h, nextTick, shallowRef } from "vue"
import { describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ connections: [] as Array<{ clientId: string, connectedAt: number | null, lastUsedAt: number | null, name: string | null }> }))
vi.mock("../src/console/runtime/client/account", () => ({
  listConsoleMcpConnections: async () => state.connections,
  revokeConsoleMcpConnection: async () => undefined,
}))
vi.mock("../src/console/runtime/client/project-session", () => ({ useConsoleProjects: () => ({ pageOrigin: "https://console.test", account: shallowRef({ roles: [] }) }) }))
vi.mock("../src/console/runtime/client/toast", () => ({ useConsoleToast: () => ({ show: () => {} }) }))
vi.mock("../src/console/runtime/components/console-copy-prompt.vue", () => ({ default: defineComponent({ setup: () => () => h("div", { "data-prompt": "" }) }) }))
vi.mock("../src/console/runtime/components/console-settings-card.vue", () => ({ default: defineComponent({ setup: (_props, { slots }) => () => h("section", slots.default?.()) }) }))
vi.mock("../src/console/runtime/components/console-icon.vue", () => ({ default: defineComponent({ render: () => null }) }))

import ConsoleAccountT3Code from "../src/console/runtime/components/console-account-t3-code.vue"

async function render() {
  const root = new Window().document.createElement("div")
  const app = createApp(ConsoleAccountT3Code)
  app.config.warnHandler = () => {}
  app.mount(root)
  await new Promise(resolve => setTimeout(resolve, 0))
  await nextTick()
  const seen = { prompt: root.querySelectorAll("[data-prompt]").length, rows: root.querySelectorAll("li").length }
  app.unmount()
  return seen
}

describe("Console account T3 Code card", () => {
  it("shows the setup prompt with no connections", async () => {
    state.connections = []
    expect(await render()).toEqual({ prompt: 1, rows: 0 })
  })

  it("keeps the setup prompt next to the connections of other MCP clients", async () => {
    state.connections = [{ clientId: "claude", connectedAt: 1, lastUsedAt: null, name: "Claude Code" }]
    expect(await render()).toEqual({ prompt: 1, rows: 1 })
  })
})
