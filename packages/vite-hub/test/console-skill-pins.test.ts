// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils"
import { expect, it, vi } from "vitest"
import { createMemoryHistory, createRouter } from "vue-router"
import * as requests from "../src/console/runtime/client/request.ts"
import ConsoleSkillPin from "../src/console/runtime/components/console-skill-pin.vue"
import ConsoleSelect from "../src/console/runtime/components/console-select.vue"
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

it("waits for Apply and sends rollback through the same revision check", async () => {
  const change = vi.spyOn(requests, "requestConsoleOperation").mockResolvedValue({})
  const pin = { name: "review", path: "skills/review", revision: "v2", previous: "v1", choices: ["v1", "v2", "v3"] }
  const wrapper = mount(ConsoleSkillPin, { props: { agent: "preview", pin }, global: { stubs: { Icon: true } } })
  try {
    expect(wrapper.text()).toContain("Roll back to v1")
    const select = wrapper.findComponent(ConsoleSelect)
    select.vm.$emit("update:modelValue", "v3")
    await flushPromises()
    expect(change).not.toHaveBeenCalled()
    change.mockRejectedValueOnce(new Error("private library detail"))
    await wrapper.get("button:last-child").trigger("click")
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain("Could not change")
    expect(wrapper.emitted("refresh")).toBeUndefined()
    expect(change).toHaveBeenCalledWith("skills.select", { agent: "preview", path: pin.path, expected: "v2", revision: "v3" })
    expect(select.props()).toMatchObject({ modelValue: "v2" })
    await wrapper.get("button:last-child").trigger("click")
    await flushPromises()
    expect(change).toHaveBeenLastCalledWith("skills.select", { agent: "preview", path: pin.path, expected: "v2", revision: "v1" })
    expect(wrapper.emitted("refresh")).toHaveLength(1)
  } finally {
    wrapper.unmount()
    change.mockRestore()
  }
})
