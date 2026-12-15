// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils"
import { expect, it, vi } from "vitest"
import { createMemoryHistory, createRouter } from "vue-router"
import * as requests from "../src/console/runtime/client/request.ts"
import ConsoleSkills from "../src/console/runtime/components/console-skills.vue"

it("shows pins with bundled files and clears the preview when switching to a pins-only Agent", async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/skills", component: ConsoleSkills }] })
  const path = ".agents/skills/review/SKILL.md"
  await router.push({ path: "/skills", query: { agent: "stable", path } })
  const agents = ["stable", "preview"]
  const pin = { name: "review", path: ".agents/skills/review" }
  const request = vi.spyOn(requests, "requestConsole")
    .mockResolvedValueOnce({ agent: "stable", agents, files: [{ path, size: 4 }], pins: [{ ...pin, revision: "v3" }] })
    .mockResolvedValueOnce({ path, size: 4, content: "Demo" })
    .mockResolvedValueOnce({ agent: "preview", agents, files: [], pins: [{ ...pin, revision: "v4" }] })
  const wrapper = mount(ConsoleSkills, {
    props: { agentsBase: "", definitionsBase: "", kvBase: "", searchBase: "", sectionsBase: "", skillsBase: "/_vitehub/api/skills" },
    global: { plugins: [router], stubs: { ConsolePageHeader: true, ConsoleSearch: true, ConsoleSkillTree: true, ConsoleSkillFilePreview: true } },
  })
  try {
    await flushPromises()
    expect(wrapper.text()).toContain("v3")
    expect(wrapper.text()).toContain("Bundled files")
    await router.push({ query: { agent: "preview" } })
    await flushPromises()
    expect(wrapper.text()).toContain("v4")
    expect(wrapper.text()).toContain(".agents/skills/review")
    expect(wrapper.text()).not.toContain("Bundled files")
    expect(request).toHaveBeenCalledTimes(3)
  } finally {
    wrapper.unmount()
    request.mockRestore()
  }
})
