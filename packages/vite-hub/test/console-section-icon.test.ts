// @vitest-environment happy-dom
import { Window } from "happy-dom"
import { createApp } from "vue"
import { describe, expect, it, vi } from "vitest"

vi.mock("../src/console/runtime/components/console-icon.vue", async () => {
  const { defineComponent, h } = await import("vue")
  return { default: defineComponent({
    props: { name: { required: true, type: String } },
    setup(props) { return () => h("span", { "data-icon-name": props.name }) },
  }) }
})

import SectionIcon from "../src/console/runtime/components/console-section-icon.vue"
import { consolePrimitives } from "../src/console/runtime/sections"

function render(icon: string) {
  const root = new Window().document.createElement("div")
  const app = createApp(SectionIcon, { class: "size-4", icon })
  app.mount(root)
  return { app, root }
}

describe("Console section icon", () => {
  it.each(consolePrimitives.map(entry => [entry.id, entry.icon]))("renders the inline ViteHub icon for %s", (_section, name) => {
    const { app, root } = render(name)
    try {
      const icon = root.querySelector("svg")
      expect(icon?.getAttribute("data-icon")).toBe(name.replace(/^i-vitehub-/, ""))
      expect(icon?.getAttribute("aria-hidden")).toBe("true")
      expect(icon?.classList.contains("size-4")).toBe(true)
      expect(root.querySelector("[data-icon-name]")).toBeNull()
    }
    finally { app.unmount() }
  })

  it("keeps the descriptor icon of a contributed section outside the set", () => {
    const { app, root } = render("i-lucide-sparkles")
    try {
      expect(root.querySelector("svg")).toBeNull()
      expect(root.querySelector("[data-icon-name]")?.getAttribute("data-icon-name")).toBe("i-lucide-sparkles")
    }
    finally { app.unmount() }
  })

  it.each([
    '<svg id="currentColor" fill="red"/>',
    '<svg><style>/* fill: currentColor */ path { fill: red }</style><path/></svg>',
  ])("keeps a colored logo with a non-paint mention of currentColor in %s", (svg) => {
    const { app, root } = render(`data:image/svg+xml,${encodeURIComponent(svg)}`)
    try { expect(root.querySelector("img.vh-section-logo")).toBeTruthy() }
    finally { app.unmount() }
  })

  it.each([["currentColor", "span"], ["currentcolor", "span"], ["%23f00", "img"]])("renders a logo filled with %s as a %s", (fill, element) => {
    const { app, root } = render(`data:image/svg+xml,%3Csvg%20fill%3D%22${fill}%22%2F%3E`)
    try { expect(root.querySelector(".vh-section-logo")?.tagName.toLowerCase()).toBe(element) }
    finally { app.unmount() }
  })
})
