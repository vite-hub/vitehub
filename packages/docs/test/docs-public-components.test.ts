// @vitest-environment happy-dom
import { mount } from "@vue/test-utils"
import { expect, it } from "vitest"

import { loadComponent } from "./load-component.ts"

const config = {
  site: { name: "Docs" },
  github: { url: "https://github.com/vite-hub/vitehub", stars: 1234 },
  socials: [{ label: "Discord", icon: "i-simple-icons-discord", to: "https://chat.vitehub.dev" }],
}

function mountFooterLinks(props: Record<string, unknown> = {}, docsConfig: Record<string, unknown> = config) {
  return mount(loadComponent("DocsFooterLinks", { useDocsConfig: () => docsConfig }), { props })
}

it("renders the GitHub stars and social links from the docs config", () => {
  const view = mountFooterLinks()
  expect(view.get('[aria-label="Docs on GitHub, 1.2K stars"]').text()).toBe("1.2K")
  expect(view.get('[aria-label="Discord"]').attributes("href")).toBe("https://chat.vitehub.dev")
})

it("hides the star count when stacked", () => {
  expect(mountFooterLinks({ stacked: true }).get('[aria-label="Docs on GitHub, 1.2K stars"]').text()).toBe("")
})

it("lets props replace the docs config", () => {
  const view = mountFooterLinks({ github: null, socials: [{ label: "Bluesky", to: "https://bsky.app/profile/vitehub.dev" }] })
  expect(view.find('[aria-label^="Docs on GitHub"]').exists()).toBe(false)
  expect(view.get('[aria-label="Bluesky"]').text()).toBe("Bluesky")
  expect(view.find('[aria-label="Discord"]').exists()).toBe(false)
})

it("skips the GitHub link when the docs config has none", () => {
  expect(mountFooterLinks({}, { ...config, github: false }).find('[aria-label^="Docs on GitHub"]').exists()).toBe(false)
})

it("nests the outline by heading level", () => {
  const links = [{ id: "install", text: "Install", depth: 2, children: [{ id: "npm", text: "npm", depth: 3 }] }]
  const view = mount(loadComponent("DocsOutline"), { props: { links }, global: { components: { DocsOutline: loadComponent("DocsOutline") } } })
  expect(view.findAll("a").map(a => a.attributes("href"))).toEqual(["#install", "#npm"])
  expect(view.get("li li").text()).toBe("npm")
})
