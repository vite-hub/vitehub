// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils"
import { defineComponent, h, type Component } from "vue"
import { afterEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ github: false, hasEmail: false, signedIn: true, methods: undefined as Promise<{ github: boolean }> | undefined }))

vi.mock("../src/console/runtime/client/account", () => ({
  acceptConsoleInvitation: vi.fn(),
  cancelConsoleInvitation: vi.fn(),
  earlyConsoleTeam: { take: () => Promise.resolve({ members: [], invitations: [] }) },
  inviteConsoleMember: vi.fn(),
  linkConsoleGitHub: vi.fn(),
  loadConsoleSignInMethods: () => state.methods ?? Promise.resolve({ github: state.github }),
  loadConsoleTeam: () => Promise.resolve({ members: [], invitations: [] }),
  removeConsoleMember: vi.fn(),
  signInWithGitHub: vi.fn(),
  signInWithPasskey: vi.fn(),
  signUpWithPasskey: vi.fn(),
}))
vi.mock("../src/console/runtime/client/toast", () => ({ useConsoleToast: () => ({ show: vi.fn() }) }))
vi.mock("../src/console/runtime/client/project-session", async () => {
  const { shallowRef } = await import("vue")
  const account = () => ({
    hasEmail: state.hasEmail,
    roles: ["owner"],
    teamId: "team",
    teams: [{ id: "team", name: "Ocean" }],
    user: { name: "Owner" },
  })
  return {
    canManageConsoleProjects: () => true,
    consoleInviteRequested: shallowRef(false),
    consoleProjectDisplayName: (project: { id: string }) => project.id,
    consoleSignInReturnPath: () => "/home",
    consoleSiteLink: () => undefined,
    finishConsoleSignIn: vi.fn(),
    reloadConsoleAccount: vi.fn(),
    useConsoleProjects: () => ({ account: shallowRef(state.signedIn ? account() : undefined), pageOrigin: "http://localhost" }),
  }
})

import SignIn from "../src/console/runtime/components/console-account-sign-in.vue"
import Team from "../src/console/runtime/components/console-account-team.vue"

const UButton = defineComponent({ props: { label: String }, setup: props => () => h("button", props.label) })
const stubs = { UButton, UInput: true, USelect: true, USkeleton: true, UAvatar: true, UModal: true, UTooltip: true, Icon: true }

function deferredMethods() {
  let resolve!: (value: { github: boolean }) => void
  const promise = new Promise<{ github: boolean }>((done) => { resolve = done })
  return { promise, resolve }
}

async function render(component: Component, props: Record<string, unknown> = {}) {
  const wrapper = mount(component, { props, global: { stubs } })
  await flushPromises()
  return wrapper
}

afterEach(() => {
  state.github = false
  state.hasEmail = false
  state.signedIn = true
  state.methods = undefined
  vi.unstubAllGlobals()
})

describe("Invitations on a Console without GitHub sign-in", () => {
  it("keeps the invite form for existing accounts with an email", async () => {
    const { promise, resolve } = deferredMethods()
    state.methods = promise
    const wrapper = await render(Team)
    expect(wrapper.get("form button[type=submit]").attributes("disabled")).toBeUndefined()
    expect(wrapper.text()).not.toContain("Use their GitHub email.")
    resolve({ github: false })
    await flushPromises()
    expect(wrapper.get("form button[type=submit]").attributes("disabled")).toBeUndefined()
    expect(wrapper.text()).toContain("Use the email on their existing Console account.")
    wrapper.unmount()
  })

  it("keeps the invite form when the Console has GitHub sign-in", async () => {
    state.github = true
    const wrapper = await render(Team)
    expect(wrapper.find("form").exists()).toBe(true)
    expect(wrapper.text()).toContain("Use their GitHub email.")
    wrapper.unmount()
  })

  it("does not tell a passkey account to connect GitHub", async () => {
    const wrapper = await render(SignIn, { invitation: "invite" })
    expect(wrapper.text()).not.toContain("Connect GitHub")
    expect(wrapper.text()).toContain("this Console has no GitHub sign-in")
    wrapper.unmount()
  })

  it("tells a passkey account to connect GitHub when the Console has it", async () => {
    const { promise, resolve } = deferredMethods()
    state.methods = promise
    const wrapper = await render(SignIn, { invitation: "invite" })
    expect(wrapper.text()).not.toContain("Connect GitHub")
    resolve({ github: true })
    await flushPromises()
    expect(wrapper.text()).toContain("Connect GitHub")
    wrapper.unmount()
  })

  it("offers the public MCP URL before sign-in without showing account connections", async () => {
    state.signedIn = false
    const wrapper = await render(SignIn)
    expect(wrapper.text()).toContain("http://localhost/mcp/account")
    expect(wrapper.find('button[aria-label="Copy mcp server url"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain("Connected agents")
    wrapper.unmount()
  })

  it("explains passkey sign-in to signed-out invitees with an existing email", async () => {
    state.signedIn = false
    vi.stubGlobal("PublicKeyCredential", class {})
    const wrapper = await render(SignIn, { invitation: "invite" })
    expect(wrapper.text()).toContain("Sign in with a passkey")
    expect(wrapper.text()).toContain("already has the invited email")
    expect(wrapper.text()).not.toContain("/mcp/account")
    expect(wrapper.text()).not.toContain("Create account")
    wrapper.unmount()
  })

  it("hides Create account when the Console refuses passkey sign-up", async () => {
    state.signedIn = false
    state.methods = Promise.resolve({ github: false, passkeySignUp: false })
    vi.stubGlobal("PublicKeyCredential", class {})
    const wrapper = await render(SignIn, {})
    expect(wrapper.text()).not.toContain("Create account")
    wrapper.unmount()
  })

  it("keeps Create account when passkey sign-up is not reported", async () => {
    state.signedIn = false
    vi.stubGlobal("PublicKeyCredential", class {})
    const wrapper = await render(SignIn, {})
    expect(wrapper.text()).toContain("Create account")
    wrapper.unmount()
  })

  it("offers acceptance to signed-in accounts with an email independently of the provider check", async () => {
    state.hasEmail = true
    state.methods = new Promise(() => {})
    const wrapper = await render(SignIn, { invitation: "invite" })
    expect(wrapper.text()).toContain("Accept invitation")
    wrapper.unmount()
  })
})
