// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest"

import { createFakeBrowser, createFakeDisk } from "../../device/test/support.ts"
import { operationRpcFetch, operationRpcRequest, operationRpcResponse } from "./support/operation-rpc.ts"

import type { ConsoleAccount } from "../src/console/runtime/client/account.ts"

const browser = { disk: createFakeDisk(), tabs: createFakeBrowser() }
vi.mock("../../device/src/indexeddb.ts", () => ({
  openIndexedDB: () => browser.disk.open(),
  browserChannel: () => browser.tabs.channel(),
}))
const signOut = vi.fn(async (): Promise<{ error: { message: string, status: number } | null }> => ({ error: null }))
const setActive = vi.fn(async (_input: { organizationId: string }) => ({ error: null }))
vi.mock("better-auth/client", () => ({ createAuthClient: () => ({ signOut, organization: { setActive } }) }))
vi.mock("better-auth/client/plugins", () => ({ organizationClient: () => ({}) }))
vi.mock("@better-auth/passkey/client", () => ({ passkeyClient: () => ({}) }))

const linked = { id: "p-1", url: "https://app.example.com", label: "Docs", publicKey: "a".repeat(43), keyVariable: "VITEHUB_CONSOLE_KEY_CONSOLE_P1" }
const ada: ConsoleAccount = { user: { id: "u-ada", name: "Ada", email: "ada@example.com", image: null }, hasEmail: true, teams: [{ id: "t-1", name: "Personal", slug: "personal" }], teamId: "t-1", roles: ["owner"], projects: [linked] }
const bob: ConsoleAccount = { ...ada, user: { id: "u-bob", name: "Bob", email: "bob@example.com", image: null } }

afterEach(() => {
  browser.disk = createFakeDisk()
  browser.tabs = createFakeBrowser()
  vi.unstubAllGlobals()
})

function server() {
  const answers = { account: ada as ConsoleAccount | undefined, sections: ["kv", "logs"], projectStatus: 200, projectCode: "CONSOLE_ACCESS_DENIED", hold: false, holdAccount: false, navigation: true, mcpServer: false }
  const sent: string[] = []
  const mcp: unknown[] = []
  const held: (() => void)[] = []
  const fetch = vi.fn(operationRpcFetch(async (url: string, init: RequestInit) => {
    const call = url === "/api/account" ? "account" : `${operationRpcRequest(url, init.body).operation} ${url.slice(0, url.lastIndexOf("/"))}`
    if (call === "mcp-client.list /api/mcp-client") {
      mcp.push(operationRpcRequest(url, init.body).input)
      return Response.json({ ok: true, value: { connections: [], servers: answers.mcpServer ? [{ label: "Shop", url: "https://app.example.com/mcp" }] : [] } })
    }
    sent.push(call)
    const account = answers.account
    if (answers.hold || (answers.holdAccount && call === "account")) await new Promise<void>(resolve => held.push(resolve))
    if (init?.signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError")
    if (call === "account") return account ? Response.json(account) : Response.json({ code: "UNAUTHORIZED", message: "Sign in." }, { status: 401 })
    if (call === "mcp-client.complete /api/mcp-client") return Response.json({ ok: true, value: { id: "mcp_1", auth: "oauth", status: "connected" } })
    if (answers.projectStatus !== 200) return Response.json({ code: answers.projectCode, ok: false, status: answers.projectStatus }, { status: answers.projectStatus })
    return Response.json({ ok: true, value: { protocol: 1, name: "Shop", operations: [], sections: answers.sections, ...(answers.navigation ? { navigation: { sections: answers.sections } } : {}) } })
  }))
  return {
    answers,
    fetch,
    mcp,
    sent,
    release: () => {
      answers.hold = false
      answers.holdAccount = false
      for (const resolve of held.splice(0)) resolve()
    },
  }
}

async function openPage(app: ReturnType<typeof server>, at: { pathname: string, search: string } = { pathname: "/", search: "" }) {
  vi.resetModules()
  vi.doMock("@vite-hub/device", () => import("../../device/src/index.ts"))
  vi.doMock("@vite-hub/device/vue", () => import("../../device/src/vue.ts"))
  browser.tabs = createFakeBrowser()
  vi.stubGlobal("fetch", app.fetch)
  const session = await import("../src/console/runtime/client/project-session.ts")
  const sections = await import("../src/console/runtime/client/sections.ts")
  const device = await import("../../device/src/index.ts")
  const navigate = vi.fn()
  const start = () => session.startConsoleAccount({ boot: "app", home: "/", navigate, pageOrigin: "https://console.example.com", showPath: () => {}, ...at })
  return { session, sections, device, navigate, start }
}

function settles<T>(promise: Promise<T>) {
  let settled = false
  void promise.then(() => { settled = true }, () => { settled = true })
  return { promise, after: (ms: number) => new Promise<boolean>(resolve => setTimeout(() => resolve(settled), ms)) }
}

async function firstVisit(app: ReturnType<typeof server>) {
  const page = await openPage(app)
  await page.start()
  await page.session.openConsoleProject()
  expect(page.session.useConsoleProjects().gate.value).toEqual({ kind: "ready" })
  await vi.waitFor(() => expect(browser.disk.keys).toEqual(["console:account", "console:project:p-1"]))
  expect(browser.disk.meta).toMatchObject({ account: "u-ada", version: "console-1" })
  return page
}

describe("account Console with stored reads", () => {
  it("asks once for the MCP server of the app, and lists MCP only when the app announces one", async () => {
    const quiet = server()
    const none = await firstVisit(quiet)
    await vi.waitFor(() => expect(quiet.mcp).toEqual([{ origin: "https://app.example.com" }]))
    expect((await none.sections.loadConsoleNavigation("/_vitehub/api/sections"))?.sections).toEqual(["kv", "logs"])

    const announcing = server()
    announcing.answers.mcpServer = true
    const page = await firstVisit(announcing)
    await vi.waitFor(async () => expect((await page.sections.loadConsoleNavigation("/_vitehub/api/sections"))?.sections).toEqual(["kv", "mcp", "logs"]))
    expect(announcing.mcp).toEqual([{ origin: "https://app.example.com" }])
  })

  it("keeps MCP in the sections that the Console loads when the project answer has no navigation", async () => {
    const app = server()
    app.answers.navigation = false
    app.answers.mcpServer = true
    const page = await firstVisit(app)
    await vi.waitFor(() => expect(app.mcp).toHaveLength(1))
    await vi.waitFor(async () => expect((await page.sections.loadConsoleNavigation("/_vitehub/api/sections"))?.sections).toEqual(["kv", "mcp", "logs"]))
  })

  it("shows a switcher check that finishes after the stored account refreshes", async () => {
    const app = server()
    await firstVisit(app)
    app.sent.length = 0
    app.answers.holdAccount = true
    app.answers.projectStatus = 502
    app.answers.projectCode = "CONSOLE_FORWARD_UNREACHABLE"
    const page = await openPage(app, { pathname: "/home", search: "" })
    await page.start()
    const projects = page.session.useConsoleProjects()
    const list = projects.projects.value
    const check = page.session.checkConsoleProjects()
    await vi.waitFor(() => expect(app.sent[0]).toBe("account"))
    app.release()
    app.answers.hold = true
    await vi.waitFor(() => {
      expect(projects.projects.value).not.toBe(list)
      expect(app.sent).toEqual(["account", "project.get /p/p-1/_vitehub/rpc"])
    })
    app.release()
    await check
    expect(projects.statuses.value[linked.id]).toBe("unreachable")
  })

  it("keeps the app list and last check visible while concurrent retries share one request", async () => {
    const app = server()
    const page = await openPage(app, { pathname: "/home", search: "" })
    await page.start()
    const projects = page.session.useConsoleProjects()
    app.answers.projectStatus = 502
    app.answers.projectCode = "CONSOLE_FORWARD_UNREACHABLE"
    await page.session.checkConsoleProjects()
    const list = projects.projects.value
    const statuses = projects.statuses.value
    expect(statuses["p-1"]).toBe("unreachable")

    app.sent.length = 0
    app.answers.projectStatus = 200
    const retry = Promise.all([page.session.checkConsoleProjects(), page.session.checkConsoleProjects()])
    expect(projects.statuses.value).toBe(statuses)
    expect(projects.projects.value).toBe(list)
    await retry
    expect(app.sent).toEqual(["project.get /p/p-1/_vitehub/rpc"])
    const ready = projects.statuses.value
    expect(ready["p-1"]).toBe("ready")
    await page.session.checkConsoleProjects()
    expect(projects.statuses.value).toBe(ready)
    expect(app.sent).toHaveLength(2)
  })

  it("opens an invocation in another team when the active team registered the URL only for Comments", async () => {
    const app = server()
    await firstVisit(app)
    const teams = [...ada.teams, { id: "t-2", name: "Shop", slug: "shop" }]
    const project = { ...linked, id: "p-2", url: "https://shop.example.com/portal" }
    app.answers.account = { ...ada, teams, projects: [...ada.projects, { ...project, id: "p-site", publicKey: null, keyVariable: null }] }
    app.sent.length = 0
    const path = "/agents/support/invocations/abc?tab=trace#step"
    const search = `?${new URLSearchParams({ project: project.url, path })}`
    const page = await openPage(app, { pathname: "/open", search })
    const lookup = `/api/project-team?${new URLSearchParams({ project: project.url, kind: "app" })}`
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => url === lookup ? Response.json({ teamId: "t-2" }) : app.fetch(url, init))
    setActive.mockImplementationOnce(async ({ organizationId }) => {
      app.answers.account = { ...ada, teams, teamId: organizationId, roles: ["member"], projects: [project] }
      return { error: null }
    })
    expect(await page.start()).toBe(path)
    expect(setActive).toHaveBeenCalledWith({ organizationId: "t-2" })
    await page.session.openConsoleProject()
    const state = page.session.useConsoleProjects()
    expect(state.account.value).toMatchObject({ teamId: "t-2", roles: ["member"] })
    expect(state.current.value?.id).toBe("p-2")
    expect(state.gate.value.kind).toBe("ready")
    expect(app.sent).toEqual(["account", "account", "project.get /p/p-2/_vitehub/rpc"])
  })

  it("does not reopen a consumed link when another tab switches teams", async () => {
    const app = server()
    const search = `?${new URLSearchParams({ project: linked.url, path: "/kv" })}`
    const page = await openPage(app, { pathname: "/open", search })
    expect(await page.start()).toBe("/kv")
    await page.session.openConsoleProject()
    app.answers.account = { ...ada, teamId: "t-2", projects: [] }
    const { createDevice } = await import("../../device/src/device.ts")
    const other = createDevice({ openStorage: () => browser.disk.open(), channel: browser.tabs.channel() })
    await other.open({ version: "console-1" })
    await other.clear()
    await vi.waitFor(() => expect(page.navigate).toHaveBeenCalledWith("/"))
  })

  it("does not replay a warm invocation link when another tab switches teams before account validation", async () => {
    const app = server()
    await firstVisit(app)
    app.sent.length = 0
    app.answers.holdAccount = true
    const path = "/agents/support/invocations/abc"
    const search = `?${new URLSearchParams({ project: linked.url, path })}`
    const page = await openPage(app, { pathname: "/open", search })
    expect(await page.start()).toBe(path)
    void page.session.openConsoleProject()
    expect(page.session.useConsoleProjects().gate.value.kind).toBe("ready")
    expect(app.sent).toEqual(["account"])

    app.answers.account = { ...ada, teamId: "t-2", projects: [] }
    const { createDevice } = await import("../../device/src/device.ts")
    const other = createDevice({ openStorage: () => browser.disk.open(), channel: browser.tabs.channel() })
    await other.open({ version: "console-1" })
    await other.clear()
    await vi.waitFor(() => expect(app.sent.filter(call => call === "account")).toHaveLength(2))
    app.release()
    await vi.waitFor(() => expect(page.navigate.mock.calls).toEqual([["/"]]))
  })

  it("opens a warm visit from the stored account and project.get, before either answers, then refreshes them", async () => {
    const app = server()
    await firstVisit(app)
    app.sent.length = 0
    app.answers.hold = true
    const page = await openPage(app)
    await page.start()
    const projects = page.session.useConsoleProjects()
    expect(projects.account.value).toEqual(ada)
    void page.session.openConsoleProject()
    expect(projects.gate.value).toEqual({ kind: "ready" })
    expect(projects.info.value?.name).toBe("Shop")
    expect((await page.sections.loadConsoleNavigation(page.sections.consoleSectionsPath))?.sections).toEqual(["kv", "logs"])
    await page.session.consoleProjectReady()
    expect(app.sent).toEqual(["account"])
    app.release()
    await vi.waitFor(() => expect(page.device.inspectDevice()).toMatchObject({ account: "u-ada", persisted: true }))
    await vi.waitFor(() => expect(app.sent).toEqual(["account", "project.get /p/p-1/_vitehub/rpc"]))
    app.release()
    expect(page.navigate).not.toHaveBeenCalled()
    expect(projects.gate.value).toEqual({ kind: "ready" })
  })

  it("drops a section that the access lost when the answer of the visit arrives", async () => {
    const app = server()
    await firstVisit(app)
    app.answers.hold = true
    app.answers.sections = ["logs"]
    const page = await openPage(app)
    await page.start()
    void page.session.openConsoleProject()
    const shown: string[][] = []
    page.sections.subscribeConsoleNavigation(page.sections.consoleSectionsPath, navigation => shown.push(navigation.sections))
    expect(shown).toEqual([["kv", "logs"]])
    app.release()
    await vi.waitFor(() => expect(shown).toEqual([["kv", "logs"], ["logs"]]))
    const navigation = await page.sections.loadConsoleNavigation(page.sections.consoleSectionsPath)
    expect(navigation?.sections).toEqual(["logs"])
    expect(page.sections.isConsoleSectionRevoked("kv", navigation!)).toBe(true)
    expect(page.sections.isConsoleSectionRevoked("logs", navigation!)).toBe(false)
    await vi.waitFor(() => expect(JSON.parse(browser.disk.entry("console:project:p-1")!.json).info.navigation.sections).toEqual(["logs"]))
  })

  it.each([
    [401, "CONSOLE_KEY_UNKNOWN", "setup"],
    [401, "CONSOLE_SIGNATURE_ORIGIN", "problem"],
    [401, "CONSOLE_ACCESS_DENIED", "problem"],
    [403, "CONSOLE_ACCESS_DENIED", "problem"],
  ])("closes the app when project.get answers %s %s, and the next visit waits for the app", async (status, code, kind) => {
    const app = server()
    await firstVisit(app)
    app.answers.hold = true
    app.answers.projectStatus = status
    app.answers.projectCode = code
    const page = await openPage(app)
    await page.start()
    const opening = page.session.openConsoleProject()
    const projects = page.session.useConsoleProjects()
    expect(projects.gate.value).toEqual({ kind: "ready" })
    app.release()
    await opening
    expect(projects.gate.value).toMatchObject({ kind, problem: { code } })
    await vi.waitFor(() => expect(JSON.parse(browser.disk.entry("console:project:p-1")!.json).kind).not.toBe("ready"))
    app.answers.hold = true
    const next = await openPage(app)
    await next.start()
    void next.session.openConsoleProject()
    expect(next.session.useConsoleProjects().gate.value).toEqual({ kind: "opening" })
  })

  it("loads the page again without the stored answers when another person signed in", async () => {
    const app = server()
    await firstVisit(app)
    app.answers.hold = true
    app.answers.account = bob
    const written: string[] = []
    const open = browser.disk.open
    browser.disk.open = async () => {
      const storage = await open()
      return { ...storage, write: (expected, change) => {
        written.push(...change.puts.map(entry => `${expected.account} ${entry.json}`))
        return storage.write(expected, change)
      } }
    }
    const page = await openPage(app)
    await page.start()
    app.release()
    await vi.waitFor(() => expect(page.navigate).toHaveBeenCalledWith("/"))
    expect(written.filter(copy => copy.startsWith("u-ada ") && copy.includes("u-bob"))).toEqual([])
    expect(browser.disk.keys).toEqual([])
    expect(browser.disk.meta?.account).toBe("u-bob")
    app.answers.hold = true
    const next = await openPage(app)
    const starting = settles(next.start())
    await vi.waitFor(() => expect(app.sent.at(-1)).toBe("account"))
    expect(await starting.after(20)).toBe(false)
    app.release()
    await starting.promise
    expect(next.session.useConsoleProjects().account.value).toEqual(bob)
  })

  it("loads the page again when the session ended, and forgets the account", async () => {
    const app = server()
    await firstVisit(app)
    app.answers.hold = true
    app.answers.account = undefined
    const page = await openPage(app)
    await page.start()
    app.release()
    await vi.waitFor(() => expect(page.navigate).toHaveBeenCalledWith("/"))
    expect(browser.disk.keys).toEqual([])
    expect(browser.disk.meta?.account).toBeNull()
  })

  it("loads the page again when the team unlinked the open app", async () => {
    const app = server()
    await firstVisit(app)
    app.answers.hold = true
    app.answers.account = { ...ada, projects: [{ ...linked, id: "p-2", url: "https://other.example.com" }] }
    const page = await openPage(app)
    await page.start()
    expect(page.session.useConsoleProjects().current.value?.id).toBe("p-1")
    app.release()
    await vi.waitFor(() => expect(page.navigate).toHaveBeenCalledWith("/"))
    expect(browser.disk.keys).toEqual([])
  })

  it("finishes an MCP sign-in when the fresh account no longer has the stored app", async () => {
    const app = server()
    await firstVisit(app)
    app.answers.holdAccount = true
    app.answers.account = { ...ada, projects: [{ ...linked, id: "p-2", url: "https://other.example.com" }] }
    const page = await openPage(app, { pathname: "/mcp-client/callback", search: "?code=abc&state=random" })
    const starting = page.start()
    await vi.waitFor(() => expect(app.sent).toContain("account"))
    app.release()
    await starting
    app.answers.hold = true
    const finishing = page.session.finishConsoleMcpSignIn()
    await vi.waitFor(() => expect(app.sent).toContain("mcp-client.complete /api/mcp-client"))
    app.release()
    await finishing
    await vi.waitFor(() => expect(page.navigate).toHaveBeenCalledWith("/mcp-client?connection=mcp_1"))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(page.navigate.mock.calls).toEqual([["/mcp-client?connection=mcp_1"]])
    expect(app.sent.filter(call => call.startsWith("mcp-client.complete"))).toHaveLength(1)
  })

  it.each([
    { change: "the label", account: { ...ada, projects: [{ ...linked, label: "New name" }] }, allowed: true },
    { change: "the role", account: { ...ada, roles: ["member"] }, allowed: false },
    { change: "section access", account: { ...ada, projects: [{ ...linked, memberSections: ["kv"] }] }, allowed: false },
  ])("finishes a pending app read only with the same access when the account refresh changes $change", async ({ account, allowed }) => {
    const app = server()
    await firstVisit(app)
    app.answers.account = account
    app.answers.holdAccount = true
    const page = await openPage(app, { pathname: "/content/landing", search: "" })
    await page.start()
    void page.session.openConsoleProject()
    const projects = page.session.useConsoleProjects()
    const { requestConsoleOperation } = await import("../src/console/runtime/client/request.ts")
    const url = "/p/p-1/_vitehub/rpc/definitions.list"
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      if (path !== url) return app.fetch(path, init)
      app.release()
      await vi.waitFor(() => expect(projects.account.value).toEqual(account))
      return operationRpcResponse(url, { ok: true, value: { collections: [] } })
    })
    const result = requestConsoleOperation("definitions.list", { section: "content" })
    if (allowed) await expect(result).resolves.toEqual({ collections: [] })
    else await expect(result).rejects.toMatchObject({ name: "AbortError" })
  })

  it("shows a new name or role of the same account in place", async () => {
    const app = server()
    await firstVisit(app)
    app.answers.hold = true
    app.answers.account = { ...ada, roles: ["member"], projects: [{ ...linked, label: "Docs site" }] }
    const page = await openPage(app)
    await page.start()
    void page.session.openConsoleProject()
    app.release()
    const projects = page.session.useConsoleProjects()
    await vi.waitFor(() => expect(projects.account.value?.roles).toEqual(["member"]))
    expect(projects.projects.value).toEqual([{ id: "p-1", url: "https://app.example.com", label: "Docs site" }])
    expect(page.navigate).not.toHaveBeenCalled()
  })

  it("deletes the stored answers on sign-out, in every tab", async () => {
    const app = server()
    const page = await firstVisit(app)
    signOut.mockImplementationOnce(async () => {
      app.answers.account = undefined
      return { error: null }
    })
    await page.session.signOutConsole()
    expect(signOut).toHaveBeenCalled()
    await vi.waitFor(() => expect(page.navigate).toHaveBeenCalledWith("/"))
    expect(browser.disk.keys).toEqual([])
    expect(browser.disk.meta?.account).toBeNull()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(page.navigate).toHaveBeenCalledTimes(1)
  })

  it("deletes the stored answers before a team switch or a new app loads the page again", async () => {
    const app = server()
    const page = await firstVisit(app)
    page.session.reloadConsoleAccount()
    await vi.waitFor(() => expect(page.navigate).toHaveBeenCalledWith("/"))
    expect(browser.disk.keys).toEqual([])
    expect(browser.disk.meta?.account).toBe("u-ada")
  })

  it("never stores an app answer under the stored account before /api/account confirms who is signed in", async () => {
    const app = server()
    await firstVisit(app)
    app.sent.length = 0
    app.answers.account = bob
    app.answers.sections = ["logs"]
    app.answers.holdAccount = true
    const written: string[] = []
    const open = browser.disk.open
    browser.disk.open = async () => {
      const storage = await open()
      return { ...storage, write: (expected, change) => {
        written.push(...change.puts.map(entry => `${expected.account} ${entry.key} ${entry.json}`))
        return storage.write(expected, change)
      } }
    }
    const page = await openPage(app)
    await page.start()
    void page.session.openConsoleProject()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(written).toEqual([])
    expect(app.sent).toEqual(["account"])
    app.release()
    await vi.waitFor(() => expect(page.navigate).toHaveBeenCalledWith("/"))
    expect(written.filter(copy => copy.startsWith("u-ada "))).toEqual([])
    expect(browser.disk.meta?.account).toBe("u-bob")
  })

  it("loads the page again when another tab signs out while the account answers, after the read starts over", async () => {
    const app = server()
    await firstVisit(app)
    app.answers.holdAccount = true
    const page = await openPage(app)
    await page.start()
    void page.session.openConsoleProject()
    app.answers.account = undefined
    const { createDevice } = await import("../../device/src/device.ts")
    const other = createDevice({ openStorage: () => browser.disk.open(), channel: browser.tabs.channel() })
    await other.open({ version: "console-1" })
    await other.setAccount(null)
    app.release()
    await vi.waitFor(() => expect(page.navigate).toHaveBeenCalledWith("/"))
    expect(browser.disk.meta?.account).toBeNull()
    expect(browser.disk.keys).toEqual([])
  })

  it("opens the app of a ?app= link on a first visit, also when the naming starts its project.get over", async () => {
    const app = server()
    const page = await openPage(app)
    const address = await page.session.startConsoleAccount({ boot: "app", home: "/", navigate: page.navigate, pageOrigin: "https://console.example.com", pathname: "/", search: "?app=p-1", showPath: () => {} })
    expect(address).toBeUndefined()
    await page.session.openConsoleProject()
    expect(page.session.useConsoleProjects().gate.value).toEqual({ kind: "ready" })
    await vi.waitFor(() => expect(browser.disk.keys).toEqual(["console:account", "console:project:p-1"]))
  })

  it("loads the sections again when project.get of this visit has no navigation", async () => {
    const app = server()
    await firstVisit(app)
    app.answers.hold = true
    app.answers.navigation = false
    app.answers.sections = ["logs"]
    const page = await openPage(app)
    await page.start()
    void page.session.openConsoleProject()
    expect((await page.sections.loadConsoleNavigation(page.sections.consoleSectionsPath))?.sections).toEqual(["kv", "logs"])
    app.release()
    await vi.waitFor(async () => expect((await page.sections.loadConsoleNavigation(page.sections.consoleSectionsPath))?.sections).toEqual(["logs"]))
    expect(app.sent).toContain("sections.list /p/p-1/_vitehub/rpc")
  })

  it("applies a later project.get answer, such as a 403 after another tab cleared the device", async () => {
    const app = server()
    const page = await firstVisit(app)
    const projects = page.session.useConsoleProjects()
    app.answers.projectStatus = 403
    const { createDevice } = await import("../../device/src/device.ts")
    const other = createDevice({ openStorage: () => browser.disk.open(), channel: browser.tabs.channel() })
    await other.open({ version: "console-1" })
    await other.clear()
    await vi.waitFor(() => expect(projects.gate.value.kind).toBe("problem"))
  })

  it("asks project.get again when the person retries an app that refused", async () => {
    const app = server()
    app.answers.projectStatus = 403
    const page = await openPage(app)
    await page.start()
    await page.session.openConsoleProject()
    const projects = page.session.useConsoleProjects()
    expect(projects.gate.value.kind).toBe("problem")
    const asked = app.sent.filter(call => call.startsWith("project.get")).length
    app.answers.projectStatus = 200
    await page.session.openConsoleProject()
    expect(app.sent.filter(call => call.startsWith("project.get")).length).toBe(asked + 1)
    expect(projects.gate.value).toEqual({ kind: "ready" })
  })

  it("loads a signed-out page again when another tab signs in", async () => {
    const app = server()
    app.answers.account = undefined
    const page = await openPage(app)
    await page.session.startConsoleAccount({ boot: "sign-in", home: "/", navigate: page.navigate, pageOrigin: "https://console.example.com", pathname: "/", search: "", showPath: () => {} })
    expect(page.session.useConsoleProjects().gate.value.kind).toBe("account")
    app.answers.account = ada
    const { createDevice } = await import("../../device/src/device.ts")
    const other = createDevice({ openStorage: () => browser.disk.open(), channel: browser.tabs.channel() })
    await other.open({ version: "console-1" })
    await other.setAccount("u-ada")
    await vi.waitFor(() => expect(page.navigate).toHaveBeenCalledWith("/"))
    expect(page.navigate).toHaveBeenCalledTimes(1)
  })

  it("keeps following the account after a failed sign-out", async () => {
    const app = server()
    const page = await firstVisit(app)
    signOut.mockImplementationOnce(async () => ({ error: { message: "Sign out failed.", status: 500 } }))
    await expect(page.session.signOutConsole()).rejects.toThrow()
    app.answers.account = undefined
    const { createDevice } = await import("../../device/src/device.ts")
    const other = createDevice({ openStorage: () => browser.disk.open(), channel: browser.tabs.channel() })
    await other.open({ version: "console-1" })
    await other.setAccount(null)
    await vi.waitFor(() => expect(page.navigate).toHaveBeenCalledWith("/"))
  })

  it("does not open the stored app again on a retry after a refusal of this visit", async () => {
    const app = server()
    await firstVisit(app)
    app.answers.projectStatus = 403
    const page = await openPage(app)
    await page.start()
    await page.session.openConsoleProject()
    const projects = page.session.useConsoleProjects()
    expect(projects.gate.value.kind).toBe("problem")
    app.answers.hold = true
    void page.session.openConsoleProject()
    expect(projects.gate.value).toEqual({ kind: "opening" })
    app.answers.projectStatus = 200
    app.release()
    await vi.waitFor(() => expect(projects.gate.value).toEqual({ kind: "ready" }))
  })

  it("keeps an account page that the person opened when a later project.get answers", async () => {
    const app = server()
    app.answers.projectStatus = 403
    const page = await openPage(app)
    await page.start()
    await page.session.openConsoleProject()
    const projects = page.session.useConsoleProjects()
    expect(projects.gate.value.kind).toBe("problem")
    page.session.showConsoleAccountPage("settings")
    expect(projects.gate.value).toEqual({ kind: "home", page: "settings" })
    app.answers.projectStatus = 200
    const { createDevice } = await import("../../device/src/device.ts")
    const other = createDevice({ openStorage: () => browser.disk.open(), channel: browser.tabs.channel() })
    await other.open({ version: "console-1" })
    await other.clear()
    await vi.waitFor(() => expect(app.sent.filter(call => call.startsWith("project.get")).length).toBeGreaterThan(1))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(projects.gate.value).toEqual({ kind: "home", page: "settings" })
  })

  it("applies the answer of a retry once", async () => {
    const app = server()
    app.answers.navigation = false
    const page = await openPage(app)
    await page.start()
    await page.session.openConsoleProject()
    await page.sections.loadConsoleNavigation(page.sections.consoleSectionsPath)
    app.answers.projectStatus = 403
    await page.session.openConsoleProject()
    app.answers.projectStatus = 200
    const lists = app.sent.filter(call => call.startsWith("sections.list")).length
    await page.session.openConsoleProject()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(app.sent.filter(call => call.startsWith("sections.list")).length).toBe(lists + 1)
  })

  it("waits for the account on a page without a session cookie, and for a link to an app that the stored account lacks", async () => {
    const app = server()
    await firstVisit(app)
    app.answers.hold = true
    const signIn = await openPage(app)
    const starting = settles(signIn.session.startConsoleAccount({ boot: "sign-in", home: "/", navigate: vi.fn(), pageOrigin: "https://console.example.com", pathname: "/", search: "", showPath: () => {} }))
    await vi.waitFor(() => expect(app.sent.at(-1)).toBe("account"))
    expect(await starting.after(20)).toBe(false)
    app.release()
    await starting.promise

    app.answers.hold = true
    app.answers.account = { ...ada, projects: [linked, { ...linked, id: "p-2", url: "https://new.example.com" }] }
    const link = await openPage(app)
    const opening = link.session.startConsoleAccount({ boot: "app", home: "/", navigate: vi.fn(), pageOrigin: "https://console.example.com", pathname: "/", search: "?app=p-2", showPath: () => {} })
    await vi.waitFor(() => expect(app.sent.slice(-2)).toEqual(["account", "project.get /p/p-2/_vitehub/rpc"]))
    app.release()
    await opening
    expect(link.session.useConsoleProjects().current.value?.id).toBe("p-2")
  })
})
