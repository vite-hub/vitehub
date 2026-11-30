import { createSSRApp } from "vue"
import { renderToString } from "vue/server-renderer"
import { describe, expect, it, vi } from "vitest"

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
vi.mock("../src/console/runtime/client/toast", () => ({ useConsoleToast: () => ({ show: vi.fn() }) }))
import AccountSnippet from "../src/console/runtime/components/console-account-snippet.vue"

async function renderSnippet(): Promise<{ html: string, tabs: string[] }> {
  const html = await renderToString(createSSRApp(AccountSnippet))
  const tabs = [...html.replaceAll(/<!--.*?-->/gs, "").matchAll(/<span[^>]*data-slot="label"[^>]*>([^<]*)<\/span>/g)].map(match => match[1]!.trim())
  return { html, tabs }
}

describe("Link app snippet", () => {
  it("shows the config for Nuxt, Vite and Nitro", async () => {
    const { html, tabs } = await renderSnippet()
    expect(tabs).toEqual(["Nuxt", "Vite", "Nitro"])
    expect(html).toContain("import { nitro } from &#39;nitro/vite&#39;")
    expect(html).toContain("}), nitro()],")
  })

  it("tells Node.js users to configure the origin and link the full URL", async () => {
    const { html } = await renderSnippet()
    expect(html).toMatch(/On Node\.js, set <code[^>]*>publicUrl<\/code> to the app origin \(for example, <code[^>]*>https:\/\/app\.example\.com<\/code>\) and build again\./)
    expect(html).toMatch(/Keep the base path in the App URL you link \(for example, <code[^>]*>https:\/\/app\.example\.com\/portal<\/code>\)\./)
  })
})
