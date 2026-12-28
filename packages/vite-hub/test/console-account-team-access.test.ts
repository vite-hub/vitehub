// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { useConsoleProjects } from "../src/console/runtime/client/project-session"
import { useConsoleToast } from "../src/console/runtime/client/toast"
import ConsoleSelect from "../src/console/runtime/components/console-select.vue"
import ConsoleRadioGroup from "../src/console/runtime/components/console-radio-group.vue"
import Team from "../src/console/runtime/components/console-account-team.vue"
import { stubOperationFetch } from "./support/operation-rpc.ts"

const sent: { name: string, input: unknown }[] = []
const account = useConsoleProjects().account
const access = { access: "apps", projectIds: ["p1"], projectSections: { p1: ["comments:read"] } }
const invitation = { id: "i1", invitee: "grace@example.com", status: "pending", role: "member", expiresAt: new Date(Date.now() + 86_400_000 * 3).toISOString(), link: "https://console.example.com/invite/i1", ...access }
const responses: Record<string, unknown> = {
  "members.list": { members: [
    { id: "m1", role: "owner", userId: "u1", name: "Ada", email: "ada@example.com", access: "write", projectIds: null },
    { id: "m2", role: "member", userId: "u2", name: "Bob", email: "bob@example.com", ...access },
    { id: "m3", role: "member", userId: "u3", name: "Cy", email: "cy@example.com", access: "read", projectIds: null },
  ] },
  "invitations.list": { invitations: [invitation] },
  "invitations.create": { created: false, invitation },
  "invitations.resend": { invitation },
  "apps.check": { linked: true, status: 200, answer: { sections: ["comments", "site"] } },
  "members.update": { member: { access: "apps", projectIds: [] } },
}

function inputs(operation: string) {
  return sent.filter(call => call.name === operation).map(call => call.input)
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  stubOperationFetch(async (url: string, init?: RequestInit) => {
    const path = new URL(url, "https://console.example.com").pathname
    if (path === "/api/sign-in-methods") return Response.json({ github: true })
    const name = decodeURIComponent(path.slice("/api/operations/".length))
    sent.push({ name, input: JSON.parse(String(init?.body)) })
    return Response.json({ ok: true, output: responses[name] })
  })
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn(async () => {}) } })
  account.value = {
    hasEmail: true,
    roles: ["owner"],
    teamId: "t1",
    teams: [{ id: "t1", name: "Ocean", slug: "ocean" }, { id: "t2", name: "River", slug: "river" }],
    user: { id: "u1", name: "Ada", email: "ada@example.com" },
    projects: [{ id: "p1", label: "Docs", url: "https://docs.example.com", publicKey: "key", keyVariable: "KEY" }, { id: "h1", label: "Notes", url: "https://notes.example.com", publicKey: null, keyVariable: null }],
  }
})

afterEach(() => {
  vi.unstubAllGlobals()
  sent.length = 0
  document.body.innerHTML = ""
})

async function render() {
  const wrapper = mount(Team, { attachTo: document.body })
  await flushPromises()
  return wrapper
}

function roleSelect(wrapper: Awaited<ReturnType<typeof render>>, name: string) {
  return wrapper.findAllComponents(ConsoleSelect).find(select => select.vm.$attrs["aria-label"] === `Role of ${name}`)!
}

describe("Members page app access", () => {
  it("shows the apps and section limits of members and pending invites, and none for owners", async () => {
    const wrapper = await render()
    const row = (name: string) => wrapper.findAll("li").find(item => item.text().includes(name))!.text()
    expect(row("Bob")).toContain("Docs · Section limits")
    expect(row("Cy")).toContain("All apps · Read")
    expect(row("Ada")).not.toContain("apps")
    expect(wrapper.text()).toContain("member · Docs · Section limits · Expires")
    expect(wrapper.find("[aria-label='Edit the apps and sections of Bob']").exists()).toBe(true)
    expect(wrapper.find("[aria-label='Edit the apps and sections of Ada']").exists()).toBe(false)
  })

  it("asks before a new role removes a member's limits, and not when the member has every app", async () => {
    const wrapper = await render()
    roleSelect(wrapper, "Bob").vm.$emit("update:modelValue", "admin")
    await flushPromises()
    expect(inputs("members.update")).toEqual([])
    expect(document.body.textContent).toContain("Make Bob admin?")
    expect(document.body.textContent).toContain("the Console removes these limits")

    roleSelect(wrapper, "Cy").vm.$emit("update:modelValue", "admin")
    await flushPromises()
    expect(inputs("members.update")).toEqual([{ id: "m3", role: "admin", team: "t1" }])
  })

  it("asks for app access before creating a member link and starts with read access to every app", async () => {
    const wrapper = await render()
    const submit = () => wrapper.get("form[novalidate]").trigger("submit")
    await wrapper.get("#vitehub-team-invite-email").setValue("new@example.com")
    expect(wrapper.get("#vitehub-team-invite-access-value").text()).toBe("Choose access")
    await submit()
    await flushPromises()
    expect(inputs("invitations.create")).toEqual([])
    document.querySelector<HTMLButtonElement>('button[form="vitehub-member-access"]')!.click()
    await flushPromises()
    expect(wrapper.get("#vitehub-team-invite-access-value").text()).toBe("All apps · Read")
    await submit()
    await flushPromises()
    expect(inputs("invitations.create")).toEqual([{ email: "new@example.com", role: "member", team: "t1", access: "read" }])
  })

  it("renews by id even if the pending invite expires after the form shows Keep current", async ({ onTestFinished }) => {
    const wrapper = await render()
    await wrapper.get("#vitehub-team-invite-email").setValue("grace@example.com")
    expect(wrapper.text()).toContain("grace@example.com has a pending invite with Docs · Section limits. Create link renews it and keeps that access.")
    expect(wrapper.text()).toContain("Keep current")
    vi.useFakeTimers({ toFake: ["Date"] })
    onTestFinished(() => { vi.useRealTimers() })
    vi.setSystemTime(new Date(invitation.expiresAt))
    await wrapper.get("form[novalidate]").trigger("submit")
    await flushPromises()
    expect(inputs("invitations.create")).toEqual([])
    expect(inputs("invitations.resend")).toEqual([{ id: invitation.id, team: "t1" }])
    expect(useConsoleToast().toasts.value.at(-1)?.title).toContain("Invite renewed and link copied. Send it to grace@example.com. It gives Docs · Section limits.")
  })

  it("prevents a renewal that would silently keep a different role", async () => {
    const wrapper = await render()
    await wrapper.get("#vitehub-team-invite-email").setValue("grace@example.com")
    wrapper.getComponent(ConsoleSelect).vm.$emit("update:modelValue", "admin")
    await flushPromises()
    await wrapper.get("form[novalidate]").trigger("submit")
    await flushPromises()
    expect(inputs("invitations.create")).toEqual([])
    expect(wrapper.text()).toContain("The pending invite is for the member role")
  })

  it("saves a member's apps and sections through members.update", async () => {
    const wrapper = await render()
    await wrapper.get("[aria-label='Edit the apps and sections of Bob']").trigger("click")
    await flushPromises()
    expect(document.body.textContent).toContain("Apps and sections of Bob")
    const save = [...document.body.querySelectorAll("button")].find(button => button.textContent?.trim() === "Save access")
    expect(save?.disabled).toBe(true)
    const checkbox = document.body.querySelector<HTMLButtonElement>("[data-console=checkbox-base]")
    checkbox?.click()
    await flushPromises()
    expect(save?.disabled).toBe(false)
    save?.click()
    await flushPromises()
    expect(inputs("members.update")).toEqual([{ id: "m2", team: "t1", projectIds: [], projectSections: {} }])
  })

  it("gives a member who reads every app write access to every app through members.update", async () => {
    const wrapper = await render()
    await wrapper.get("[aria-label='Edit the apps and sections of Cy']").trigger("click")
    await flushPromises()
    const scope = wrapper.findAllComponents(ConsoleRadioGroup).find(group => group.vm.$attrs["aria-label"] === "Apps")!
    expect(scope.vm.$.props.modelValue).toBe("read")
    scope.vm.$emit("update:modelValue", "write")
    await flushPromises()
    const save = [...document.body.querySelectorAll("button")].find(button => button.textContent?.trim() === "Save access")
    expect(save?.disabled).toBe(false)
    save?.click()
    await flushPromises()
    expect(inputs("members.update")).toEqual([{ id: "m3", team: "t1", access: "write" }])
  })

  it("loads the new team and drops the invite access and open dialogs when the team changes", async () => {
    const wrapper = await render()
    await wrapper.get("[aria-label='Edit the apps and sections of Bob']").trigger("click")
    await flushPromises()
    expect(inputs("members.list")).toEqual([{ team: "t1" }])
    account.value = { ...account.value!, teamId: "t2" }
    await flushPromises()
    expect(inputs("members.list")).toEqual([{ team: "t1" }, { team: "t2" }])
    expect(document.body.textContent).not.toContain("Apps and sections of Bob")
  })

  it("shows which limits the app supports for both a member and a pending invitation", async ({ onTestFinished }) => {
    const previous = responses["apps.check"]
    onTestFinished(() => { responses["apps.check"] = previous })
    const answer = { sections: ["content", "comments"], supportedSectionLimits: ["content:read", "content", "comments:read"] }
    responses["apps.check"] = { linked: true, status: 200, answer }
    const wrapper = await render()
    const group = (name: string) => wrapper.findAllComponents(ConsoleRadioGroup).find(item => String(item.vm.$attrs["aria-labelledby"]).endsWith(`-p1-${name}`))!
    await wrapper.get("[aria-label='Edit the apps and sections of Bob']").trigger("click")
    await flushPromises()
    expect(group("content").props()).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ value: "edit", disabled: true })]) })
    expect(group("comments").props()).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ value: "full", disabled: true })]) })
    expect(group("comments").props()).toMatchObject({ modelValue: "read" })
    const cancel = [...document.body.querySelectorAll("button")].find(button => button.textContent?.trim() === "Cancel")!
    cancel.click()
    await flushPromises()
    answer.supportedSectionLimits.push("content:edit")
    await wrapper.get("#vitehub-team-invite-email").setValue("grace@example.com")
    await wrapper.get("[aria-labelledby^='vitehub-team-invite-access ']").trigger("click")
    await flushPromises()
    expect(document.body.textContent).toContain("Apps and sections of the invite")
    expect(group("content").props()).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ value: "edit", disabled: false })]) })
    group("content").vm.$emit("update:modelValue", "edit")
    await flushPromises()
    document.querySelector<HTMLButtonElement>('button[form="vitehub-member-access"]')!.click()
    await flushPromises()
    await wrapper.get("form[novalidate]").trigger("submit")
    await flushPromises()
    expect(inputs("invitations.create")).toMatchObject([{ projectSections: { p1: ["comments:read", "content:edit"] } }])
  })

  it("offers Console-stored Env when the linked app does not report Env", async () => {
    const previous = responses["apps.check"]
    responses["apps.check"] = { linked: true, status: 200, answer: { sections: ["comments"] }, consoleEnvValues: true }
    try {
      const wrapper = await render()
      await wrapper.get("[aria-label='Edit the apps and sections of Bob']").trigger("click")
      await flushPromises()
      const env = wrapper.findAllComponents(ConsoleRadioGroup).find(group => String(group.vm.$attrs["aria-labelledby"]).endsWith("-p1-env"))
      expect(env).toBeDefined()
      env?.vm.$emit("update:modelValue", "read")
      await flushPromises()
      const save = [...document.body.querySelectorAll("button")].find(button => button.textContent?.trim() === "Save access")
      save?.click()
      await flushPromises()
      expect(inputs("members.update")).toEqual([{ id: "m2", team: "t1", projectIds: ["p1"], projectSections: { p1: ["comments:read", "env:read"] } }])
    }
    finally {
      responses["apps.check"] = previous
    }
  })
})
