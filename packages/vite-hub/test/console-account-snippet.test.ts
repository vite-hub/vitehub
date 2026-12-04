// @vitest-environment happy-dom
import { Window } from "happy-dom"
import { afterEach, describe, expect, it, vi } from "vitest"
import { createApp, nextTick } from "vue"

vi.mock("@vite-hub/ui", async () => {
  const { defineComponent, h } = await import("vue")
  const passThrough = defineComponent({ setup: (_, { slots }) => () => h("div", slots.default?.()) })
  return {
    CodeBlock: passThrough,
    CodeBlockActions: passThrough,
    CodeBlockContent: passThrough,
    CodeBlockCopyButton: defineComponent({ props: { value: String }, setup: () => () => null }),
    CodeBlockHeader: passThrough,
  }
})
vi.mock("../src/console/runtime/components/console-tabs.vue", async () => {
  const { defineComponent, h } = await import("vue")
  return {
    default: defineComponent({
      props: { items: { type: Array as () => { label: string, value: string }[], default: () => [] } },
      emits: ["update:modelValue"],
      setup: (props, { emit }) => () => props.items.map(item =>
        h("button", { onClick: () => emit("update:modelValue", item.value) }, item.label)),
    }),
  }
})
vi.mock("../src/console/runtime/client/toast", () => ({ useConsoleToast: () => ({ show: vi.fn() }) }))
import AccountSnippet from "../src/console/runtime/components/console-account-snippet.vue"

let app: ReturnType<typeof createApp> | undefined

function mountSnippet() {
  const root = new Window().document.createElement("div")
  app = createApp(AccountSnippet)
  app.mount(root)
  return root
}

afterEach(() => app?.unmount())

describe("Link app snippet", () => {
  it("renders only the selected Nuxt, Vite or Nitro config", async () => {
    const root = mountSnippet()
    const tabs = [...root.querySelectorAll("button")]
    expect(tabs.map(tab => tab.textContent)).toEqual(["Nuxt", "Vite", "Nitro"])
    const config = () => {
      const blocks = root.querySelectorAll(".vitehub-account-snippet__code")
      expect(blocks).toHaveLength(1)
      return blocks[0]?.textContent
    }
    expect(config()).toContain("defineNuxtConfig")
    tabs[1]?.click()
    await nextTick()
    expect(config()).toContain("import { defineConfig } from 'vite'")
    expect(config()).not.toContain("nitro/vite")
    tabs[2]?.click()
    await nextTick()
    expect(config()).toContain("import { nitro } from 'nitro/vite'")
    expect(config()).toContain("}), nitro()],")
  })

  it("tells Node.js users to configure the origin and link the full URL", () => {
    const html = mountSnippet().innerHTML
    expect(html).toMatch(/On Node\.js, set <code[^>]*>publicUrl<\/code> to the app origin \(for example, <code[^>]*>https:\/\/app\.example\.com<\/code>\) and build again\./)
    expect(html).toMatch(/Keep the base path in the App URL you link \(for example, <code[^>]*>https:\/\/app\.example\.com\/portal<\/code>\)\./)
  })
})
