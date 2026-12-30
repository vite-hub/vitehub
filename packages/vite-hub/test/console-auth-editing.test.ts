import { describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ read: vi.fn(), change: vi.fn() }))
vi.mock("../src/console/runtime/client/auth-management", () => ({ readAuthConsole: mocks.read, changeAuthConsole: mocks.change }))
vi.mock("../src/console/runtime/sections", () => ({ rememberConsoleSection() {} }))
vi.mock("../src/console/runtime/components/console-frame.vue", () => ({ default: {} }))
vi.mock("../src/console/runtime/components/console-search.vue", () => ({ default: {} }))
vi.mock("../src/console/runtime/components/console-auth-detail.vue", () => ({ default: {} }))
import Action from "../src/console/runtime/components/console-auth-action.vue"
import Auth from "../src/console/runtime/components/console-auth.vue"
import { memoryRouter, mountHeadless } from "./support/console-harness.ts"

interface AuthState {
  openOrganization: (id: string, offset?: number) => Promise<void>
  closeOrganization: () => void
  retryOrganization: () => Promise<void>
  orgOffset: number
  selectedOrgId?: string
  orgLoading: boolean
  selectedOrg?: { id: string }
  selectedUser?: string
  orgError?: unknown
}

async function mountAuth() {
  const pending: Array<{ resolve: (value: unknown) => void; reject: (error: Error) => void }> = []
  mocks.read.mockReset().mockImplementation((operation) => operation === "organization"
    ? new Promise((resolve, reject) => pending.push({ resolve, reject }))
    : Promise.resolve({ storage: { enabled: false } }))
  const router = await memoryRouter([{ path: "/", component: {} }], "/")
  const { app, state } = mountHeadless<AuthState>(Auth, { sectionsBase: "/sections" }, { plugins: [router] })
  return { app, pending, router, state }
}

describe("Auth Console editing", () => {
  it.each(["string", "number", "boolean", "date", "string[]", "number[]"])("unsets an optional %s field", async (type) => {
    mocks.change.mockReset().mockResolvedValue({})
    const { state } = mountHeadless<{ unset: boolean; submit: () => Promise<void> }>(Action, {
      action: "editField", userId: "user", field: { key: "extra", type, required: false },
    })
    state.unset = true
    await state.submit()
    expect(mocks.change).toHaveBeenCalledWith({ action: "editField", userId: "user", field: "extra", value: null })
  })

  it("opens the organization drawer before its data loads and opens a member's user drawer", async () => {
    const { pending, router, state } = await mountAuth()
    await router.push("/?org=org")
    await new Promise(resolve => setTimeout(resolve))
    expect(state.selectedOrgId).toBe("org")
    expect(state.orgLoading).toBe(true)
    expect(state.selectedOrg).toBeUndefined()
    pending[0]!.resolve({ id: "org" })
    await new Promise(resolve => setTimeout(resolve))
    expect(state.orgLoading).toBe(false)
    expect(state.selectedOrg?.id).toBe("org")
    state.selectedUser = "user-1"
    await router.isReady()
    await new Promise(resolve => setTimeout(resolve))
    expect(router.currentRoute.value.query.user).toBe("user-1")
    expect(state.selectedOrgId).toBe("org")
    const nextPage = state.openOrganization("org", 25)
    pending[1]!.reject(new Error("network"))
    await nextPage
    expect(state.orgOffset).toBe(0)
    const retry = state.retryOrganization()
    expect(mocks.read).toHaveBeenLastCalledWith("organization", { id: "org", query: { offset: 25, limit: 25 } }, expect.any(AbortSignal))
    pending[2]!.resolve({ id: "org" })
    await retry
    expect(state.orgOffset).toBe(25)
    state.closeOrganization()
    await new Promise(resolve => setTimeout(resolve))
    expect(state.selectedOrgId).toBeUndefined()
    expect(state.orgLoading).toBe(false)
  })

  it("ignores stale organization successes and errors after selection, closing, and unmount", async () => {
    const { app, pending, state } = await mountAuth()
    const first = state.openOrganization("first")
    const second = state.openOrganization("second")
    pending[1]!.resolve({ id: "second" })
    await second
    pending[0]!.resolve({ id: "first" })
    await first
    expect(state.selectedOrg?.id).toBe("second")
    const page = state.openOrganization("second", 25)
    state.closeOrganization()
    pending[2]!.resolve({ id: "second" })
    await page
    expect(state.selectedOrg).toBeUndefined()
    expect(state.orgOffset).toBe(0)
    const failed = state.openOrganization("third")
    state.closeOrganization()
    pending[3]!.reject(new Error("stale"))
    await failed
    expect(state.orgError).toBeUndefined()
    const last = state.openOrganization("last")
    app.unmount()
    pending[4]!.resolve({ id: "last" })
    await last
    expect(state.selectedOrg).toBeUndefined()
  })
})
