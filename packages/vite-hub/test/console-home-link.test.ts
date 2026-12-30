// @vitest-environment happy-dom
import { mount } from "@vue/test-utils"
import { afterEach, describe, expect, it, vi } from "vitest"
import { h } from "vue"

vi.hoisted(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }))
  vi.stubGlobal("fetch", async () => Response.json({ github: true }))
})

import SignIn from "../src/console/runtime/components/console-account-sign-in.vue"
import Sidebar from "../src/console/runtime/components/console-sidebar.vue"
import { autoUnmount } from "./support/console-harness.ts"

afterEach(() => {
  document.head.replaceChildren()
  document.body.replaceChildren()
})

function setHomeLink(): void {
  const meta = document.createElement("meta")
  meta.name = "vitehub-console-home-link"
  meta.content = "Team home"
  meta.dataset.href = "https://example.com/"
  document.head.append(meta)
}

const views = {
  sidebar: () => autoUnmount(mount(Sidebar, { attachTo: document.body, props: { homeHref: "/", homeLabel: "Apps", search: false }, slots: { footer: () => h("button", "Account") } })),
  "sign-in page": () => autoUnmount(mount(SignIn, { attachTo: document.body })),
}

describe.each(Object.entries(views))("home link on the %s", (_name, render) => {
  it("shows the link that the page has", () => {
    setHomeLink()
    const link = render().get('a[href="https://example.com/"]')
    expect(link.text()).toBe("Team home")
  })

  it("shows none without it", () => {
    expect(render().find('a[href="https://example.com/"]').exists()).toBe(false)
  })
})
