// @vitest-environment happy-dom
import { enableAutoUnmount, mount } from "@vue/test-utils"
import { afterEach, expect, it, vi } from "vitest"
import ConsoleSessionCodePreview from "../src/console/runtime/components/console-session-code-preview.vue"

enableAutoUnmount(afterEach)

const content = 'const first = "<example>"\n\nconst second = 2\n'

it("keeps the highlighted preview in the keyboard tab order", async () => {
  const preview = mount(ConsoleSessionCodePreview, { props: { content, path: "example.js" } })

  await vi.waitFor(() => expect(preview.get("pre.shiki").attributes("tabindex")).toBe("0"))
})

it("preserves source text and empty rows in the highlighted preview", async () => {
  const preview = mount(ConsoleSessionCodePreview, { props: { content, path: "example.js" } })

  await vi.waitFor(() => expect(preview.get("pre.shiki code").element.textContent).toBe(content))
  expect(preview.findAll("pre.shiki .line")).toHaveLength(4)
  expect(preview.get("pre.shiki .line:nth-child(2)").element.textContent).toBe("")
})

it("virtualizes large files while preserving accurate line numbers", async () => {
  const large = Array.from({ length: 1_000 }, (_, index) => `const value_${index} = ${index}`).join("\n")
  const preview = mount(ConsoleSessionCodePreview, { props: { content: large, path: "large.js" } })

  await vi.waitFor(() => expect(preview.find("pre.shiki .line").exists()).toBe(true))
  const lines = preview.findAll("pre.shiki .line")
  expect(lines.length).toBeLessThan(120)
  expect(lines[0]?.attributes("data-line")).toBe("1")
})
