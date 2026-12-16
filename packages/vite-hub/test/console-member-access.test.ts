// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils"
import { describe, expect, it, vi } from "vitest"
import { h, shallowRef } from "vue"

import { accessInput, accessProblem, accessSummary, offeredSections, sameAccess, withSectionMode } from "../src/console/runtime/client/member-access"
import ConsoleCheckbox from "../src/console/runtime/components/console-checkbox.vue"
import ConsoleMemberAccess from "../src/console/runtime/components/console-member-access.vue"
import ConsoleRadioGroup from "../src/console/runtime/components/console-radio-group.vue"

import type { ConsoleAccessApp, ConsoleAccessReport, ConsoleMemberAccess as Access } from "../src/console/runtime/client/member-access"

const apps: ConsoleAccessApp[] = [{ id: "p1", name: "Docs", hosted: false }, { id: "h1", name: "Notes", hosted: true }]

function render(access: Access, loadSections = vi.fn(async (): Promise<ConsoleAccessReport> => ({ sections: ["env", "comments", "site"], supportedSectionLimits: ["comments:read", "comments", "site:read", "site", "env:read", "env"] }))) {
  const selected = shallowRef(access)
  const wrapper = mount({
    render: () => h(ConsoleMemberAccess, { apps, loadSections, modelValue: selected.value, "onUpdate:modelValue": (value: Access) => { selected.value = value } }),
  }, { attachTo: document.body })
  const model = () => selected.value
  const radio = (label: string) => wrapper.findAllComponents(ConsoleRadioGroup).find(group => group.vm.$attrs["aria-label"] === label)
  return { wrapper, model, radio, loadSections }
}

describe("member access values", () => {
  it("sends an empty section map with a list, so a save clears old limits, and read or write for every app", () => {
    expect(accessInput({ projectIds: ["p1"], projectSections: {} })).toEqual({ projectIds: ["p1"], projectSections: {} })
    expect(accessInput({ projectIds: ["p1"], projectSections: { p1: ["site"], gone: ["env"] } })).toEqual({ projectIds: ["p1"], projectSections: { p1: ["site"] } })
    expect(accessInput({ projectIds: null, projectSections: { p1: ["site"] } })).toEqual({ access: "read" })
    expect(accessInput({ projectIds: null, projectSections: {}, write: true })).toEqual({ access: "write" })
  })

  it("summarizes every app to read or write, no app, and section limits", () => {
    expect(accessSummary({ projectIds: null, projectSections: {} }, apps)).toBe("All apps · Read")
    expect(accessSummary({ projectIds: null, projectSections: {}, write: true }, apps)).toBe("All apps · Write")
    expect(accessSummary({ projectIds: [], projectSections: {} }, apps)).toBe("No apps")
    expect(accessSummary({ projectIds: ["p1", "h1", "old"], projectSections: { h1: ["comments:read"] } }, apps)).toBe("Docs, Notes +1 · Section limits")
  })

  it("sets one section to off, read, or full and keeps the others", () => {
    expect(withSectionMode(["env", "site"], "site", "read")).toEqual(["env", "site:read"])
    expect(withSectionMode(["env", "site:read"], "site", "off")).toEqual(["env"])
    expect(withSectionMode([], "comments", "full")).toEqual(["comments"])
  })

  it("offers only Comments in a Hosted Comments app, and keeps sections that the limits already name", () => {
    expect(offeredSections({ hosted: true }, ["env"], [])).toEqual(["comments"])
    expect(offeredSections({ hosted: false }, ["env", "site"], ["legacy:read"])).toEqual(["env", "site", "legacy"])
    expect(offeredSections({ hosted: false }, undefined, ["site:read", "mcp-client:read"])).toEqual(["site"])
  })

  it("refuses an app with every section off, and compares access without order", () => {
    expect(accessProblem({ projectIds: ["p1"], projectSections: { p1: [] } }, apps)).toContain("Docs has every section off")
    expect(accessProblem({ projectIds: ["p1"], projectSections: { p1: ["env"] } }, apps)).toBeUndefined()
    expect(accessProblem({ projectIds: ["p1"], projectSections: { p1: ["mcp-client:read"] } }, apps)).toContain("Select an app section")
    expect(sameAccess({ projectIds: ["p1", "h1"], projectSections: { p1: ["site", "env"] } }, { projectIds: ["h1", "p1"], projectSections: { p1: ["env", "site"] } })).toBe(true)
    expect(sameAccess({ projectIds: null, projectSections: {} }, { projectIds: null, projectSections: {}, write: true })).toBe(false)
  })
})

describe("the member access editor", () => {
  it("shows read, write, and selected apps, and switches between read and write every app", async () => {
    const { wrapper, model, radio } = render({ projectIds: null, projectSections: {} })
    expect(radio("Apps")!.vm.$.props.modelValue).toBe("read")
    expect(wrapper.text()).toContain("Read all apps")
    expect(wrapper.text()).toContain("Write all apps")
    radio("Apps")!.vm.$emit("update:modelValue", "write")
    await flushPromises()
    expect(model()).toEqual({ projectIds: null, projectSections: {}, write: true })
    radio("Apps")!.vm.$emit("update:modelValue", "read")
    await flushPromises()
    expect(model()).toEqual({ projectIds: null, projectSections: {} })
    wrapper.unmount()
  })

  it("starts Selected apps with no app, and drops an app's limits when the app is unchecked", async () => {
    const { wrapper, model, radio } = render({ projectIds: null, projectSections: {} })
    radio("Apps")!.vm.$emit("update:modelValue", "some")
    await flushPromises()
    expect(model()).toEqual({ projectIds: [], projectSections: {} })

    const [docs] = wrapper.findAllComponents(ConsoleCheckbox)
    docs!.vm.$emit("update:modelValue", true)
    await flushPromises()
    radio("Sections of Docs")!.vm.$emit("update:modelValue", "pick")
    await flushPromises()
    expect(model()).toEqual({ projectIds: ["p1"], projectSections: { p1: [] } })

    docs!.vm.$emit("update:modelValue", false)
    await flushPromises()
    expect(model()).toEqual({ projectIds: [], projectSections: {} })
    wrapper.unmount()
  })

  it("asks the app for its sections only when they are opened, and shows sections the limits already name", async () => {
    const { wrapper, model, radio, loadSections } = render({ projectIds: ["p1"], projectSections: {} })
    expect(loadSections).not.toHaveBeenCalled()
    radio("Sections of Docs")!.vm.$emit("update:modelValue", "pick")
    await flushPromises()
    expect(loadSections).toHaveBeenCalledWith("p1")
    expect(wrapper.text()).toContain("Comments")
    expect(wrapper.text()).toContain("Site access")

    const comments = wrapper.findAllComponents(ConsoleRadioGroup).find(group => String(group.vm.$attrs["aria-labelledby"]).endsWith("-p1-comments"))
    comments!.vm.$emit("update:modelValue", "read")
    await flushPromises()
    expect(model()).toEqual({ projectIds: ["p1"], projectSections: { p1: ["comments:read"] } })
    wrapper.unmount()

    const kept = render({ projectIds: ["p1"], projectSections: { p1: ["legacy:read"] } })
    await flushPromises()
    expect(kept.loadSections).toHaveBeenCalledTimes(1)
    expect(kept.wrapper.text()).toContain("Legacy · Not in the app now")
    kept.wrapper.unmount()
  })

  it("offers Edit only on Content and replaces the grant when an admin changes access", async () => {
    const { wrapper, model } = render({ projectIds: ["p1"], projectSections: { p1: ["comments", "content:edit"] } }, vi.fn(async () => ({ sections: ["content", "comments"], supportedSectionLimits: ["content:read", "content:edit", "content", "comments:read", "comments"] })))
    await flushPromises()
    const groups = wrapper.findAllComponents(ConsoleRadioGroup)
    const content = groups.find(group => String(group.vm.$attrs["aria-labelledby"]).endsWith("-p1-content"))!
    expect(content.props()).toMatchObject({ modelValue: "edit" })
    expect(groups.filter(group => group.text().includes("Edit"))).toHaveLength(1)
    content.vm.$emit("update:modelValue", "full")
    await flushPromises()
    expect(model().projectSections.p1).toEqual(["comments", "content"])
    content.vm.$emit("update:modelValue", "edit")
    await flushPromises()
    expect(model().projectSections.p1).toEqual(["comments", "content:edit"])
    wrapper.unmount()
  })

  it("keeps a saved Edit limit on an older app and prevents a new one until support is known", async () => {
    const { wrapper, model } = render({ projectIds: ["p1"], projectSections: { p1: ["content:edit"] } }, vi.fn(async () => ({ sections: ["content"] })))
    await flushPromises()
    expect(wrapper.text()).toContain("Docs does not report which limits it supports")
    const content = wrapper.findAllComponents(ConsoleRadioGroup).find(group => String(group.vm.$attrs["aria-labelledby"]).endsWith("-p1-content"))!
    expect(content.props()).toMatchObject({ modelValue: "edit" })
    expect(content.props()).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ value: "edit", disabled: true })]) })
    expect(model().projectSections.p1).toEqual(["content:edit"])
    content.vm.$emit("update:modelValue", "read")
    await flushPromises()
    content.vm.$emit("update:modelValue", "edit")
    await flushPromises()
    expect(model().projectSections.p1).toEqual(["content:read"])
    wrapper.unmount()
  })

  it("keeps the existing limits while the app is offline and checks them again on retry", async () => {
    const load = vi.fn(async () => ({ sections: ["comments"], supportedSectionLimits: ["comments:read"] })).mockRejectedValueOnce(new Error("Docs is offline."))
    const { wrapper, model } = render({ projectIds: ["p1"], projectSections: { p1: ["comments"] } }, load)
    await flushPromises()
    expect(wrapper.text()).toContain("Docs is offline.")
    expect(wrapper.text()).not.toContain("reports no sections")
    expect(wrapper.text()).not.toContain("does not report")
    const comments = wrapper.findAllComponents(ConsoleRadioGroup).find(group => String(group.vm.$attrs["aria-labelledby"]).endsWith("-p1-comments"))!
    expect(comments.props()).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ value: "read", disabled: true })]) })
    await wrapper.get("[role=alert] button").trigger("click")
    await flushPromises()
    expect(wrapper.text()).toContain("Docs does not support Full for Comments")
    expect(comments.props()).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ value: "read", disabled: false })]) })
    expect(model().projectSections.p1).toEqual(["comments"])
    wrapper.unmount()
  })

  it("offers a Hosted Comments app only Comments, without asking it", async () => {
    const { wrapper, radio, loadSections } = render({ projectIds: ["h1"], projectSections: {} })
    radio("Sections of Notes")!.vm.$emit("update:modelValue", "pick")
    await flushPromises()
    expect(loadSections).not.toHaveBeenCalled()
    const labels = wrapper.findAll("[id*='-h1-']").map(label => label.text())
    expect(labels).toEqual(["Comments"])
    expect(wrapper.text()).toContain("Notes has every section off")
    wrapper.unmount()
  })

  it("explains how Comments limits apply on the site and who controls guest invites", () => {
    const { wrapper } = render({ projectIds: null, projectSections: {} })
    expect(wrapper.text()).toContain("Each app can give a member less access")
    expect(wrapper.text()).toContain("Older apps block members with section limits")
    expect(wrapper.text()).toContain("The Comments setting also applies on the site")
    expect(wrapper.text()).toContain("Site access controls guest invites")
    wrapper.unmount()
  })
})
