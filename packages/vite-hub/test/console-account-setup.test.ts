// @vitest-environment happy-dom
import { Window } from "happy-dom"
import { createApp, defineComponent, h, nextTick, shallowRef } from "vue"
import { describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ roles: [] as string[] }))
vi.mock("../src/console/runtime/client/project-session", async importOriginal => ({
  ...await importOriginal<typeof import("../src/console/runtime/client/project-session")>(),
  useConsoleProjects: () => ({ account: shallowRef({ roles: state.roles }) }),
}))
vi.mock("../src/console/runtime/components/console-hosted-comments-embed.vue", () => ({ default: defineComponent({ render: () => null }) }))
vi.mock("../src/console/runtime/components/console-account-unlink.vue", () => ({
  default: defineComponent({ props: { name: String }, setup: props => () => h("div", { "data-dialog": `Move ${props.name} to Trash?` }) }),
}))

import ConsoleAccountSetup from "../src/console/runtime/components/console-account-setup.vue"
import { buttonLabel } from "./console-button"

const slot = defineComponent({ setup: (_props, { slots }) => () => h("div", slots.default?.()) })
const stubs = {
  CodeBlock: slot,
  CodeBlockActions: slot,
  CodeBlockContent: slot,
  CodeBlockCopyButton: slot,
  CodeBlockHeader: slot,
  CodeBlockTitle: slot,
}

async function render(roles: string[], publicKey: string | null) {
  state.roles = roles
  const root = new Window().document.createElement("div")
  const app = createApp(ConsoleAccountSetup, { project: { id: "p-1", url: "https://docs.example.com", label: null, publicKey, keyVariable: publicKey && "VITEHUB_CONSOLE_KEY_CONSOLE_P1" } })
  for (const [name, stub] of Object.entries(stubs)) app.component(name, stub)
  app.config.warnHandler = () => {}
  app.mount(root)
  await nextTick()
  const seen = {
    buttons: [...root.querySelectorAll("[data-slot=button]")].map(buttonLabel),
    dialogs: [...root.querySelectorAll("[data-dialog]")].map(dialog => dialog.getAttribute("data-dialog")),
  }
  app.unmount()
  return seen
}

describe("Console app setup", () => {
  it.each([["key", "pk"], ["hosted Comments", null]])("shows Move to Trash to owners and admins only, on the %s setup", async (_kind, publicKey) => {
    for (const roles of [["owner"], ["admin"]]) {
      const { buttons, dialogs } = await render(roles, publicKey)
      expect(buttons).toContain("Move docs.example.com to Trash")
      expect(dialogs).toEqual(["Move docs.example.com to Trash?"])
    }
    const member = await render(["member"], publicKey)
    expect(member.buttons).not.toContain("Move docs.example.com to Trash")
    expect(member.dialogs).toEqual([])
  })
})
