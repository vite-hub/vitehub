import { afterEach, describe, expect, it, vi } from "vitest"
import { createSSRApp, defineComponent, h } from "vue"
import { renderToString } from "vue/server-renderer"

import { consoleProject, isRemoteProject, setConsoleProject } from "../src/console/runtime/client/project.ts"
import { consoleAuthorAvatarUrl, consoleProjectBuildOf, consoleProjectProblem, probeConsoleProject } from "../src/console/runtime/client/project-link.ts"
import { consoleProjectHost, consoleProjectsStorageKey, createConsoleProjectStore, memoryProjectStorage, normalizeProjectUrl, orderSwitcherProjects } from "../src/console/runtime/client/projects.ts"
import { consoleRpcHeader } from "../src/console/runtime/rpc.ts"
import { operationRpcFetch, operationRpcRequest } from "./support/operation-rpc.ts"

const pageProject = consoleProject()
afterEach(() => {
  setConsoleProject(pageProject)
  vi.unstubAllGlobals()
  vi.resetModules()
})

const target = { origin: "https://app.example.com", base: "/portal" }
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  operationRpcFetch(async () => Response.json(body, { headers, status }))
const withAccount = (account: () => unknown, app: (url: string, init: RequestInit) => Promise<Response>) =>
  operationRpcFetch(async (url: string, init: RequestInit) => {
    if (url !== "/api/account") return await app(url, init)
    const session = account()
    return session ? Response.json(session) : Response.json({ code: "UNAUTHORIZED", message: "Sign in." }, { status: 401 })
  })
const projectGet = { ok: true, value: { protocol: 1, name: "Shop", vitehub: "0.1.0", sections: ["kv", "logs"], operations: ["kv.list"] } }
const signatureRejection = { code: "CONSOLE_KEY_UNKNOWN", message: "The request was signed with the key `CONSOLE_P1`, and this app has no `VITEHUB_CONSOLE_KEY_CONSOLE_P1`.", ok: false, status: 401 }

function pendingResponse() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>((done) => { resolve = done })
  return { promise, resolve }
}

describe("project URLs", () => {
  it.each([
    ["https://app.example.com", "https://app.example.com", ""],
    ["https://app.example.com/", "https://app.example.com", ""],
    ["https://app.example.com/portal/", "https://app.example.com", "/portal"],
    ["app.example.com/portal", "https://app.example.com", "/portal"],
    ["localhost:5173", "http://localhost:5173", ""],
    ["127.0.0.1:4100/", "http://127.0.0.1:4100", ""],
    ["https://app.example.com/portal/_vitehub/kv?store=default#top", "https://app.example.com", "/portal"],
    ["  https://APP.example.com:443/_vitehub  ", "https://app.example.com", ""],
    ["https://app.example.com/_vitehub-app", "https://app.example.com", "/_vitehub-app"],
    ["https://app.example.com/portal/_vitehub-assets/", "https://app.example.com", "/portal/_vitehub-assets"],
    ["https://app.example.com/_vitehub-app/_vitehub/kv", "https://app.example.com", "/_vitehub-app"],
    ["https://app.example.com/portal/_vitehub-tools/_vitehub/kv", "https://app.example.com", "/portal/_vitehub-tools"],
  ])("reads %s as origin and base", (input, origin, base) => {
    expect(normalizeProjectUrl(input)).toEqual({ target: { origin, base, url: `${origin}${base}` } })
  })

  it.each([
    ["", "Enter the URL of the app"],
    ["ftp://app.example.com", "Use an https:// URL"],
    ["https://user:secret@app.example.com", "Remove the user name and password"],
    ["https://exa mple.com", "is not a URL"],
    ["comark ui", "is not a URL"],
  ])("rejects %j with a fix", (input, message) => {
    const result = normalizeProjectUrl(input)
    expect("error" in result && result.error).toContain(message)
  })

  it("shows the host and mount", () => {
    expect(consoleProjectHost({ url: "https://app.example.com/portal" })).toBe("app.example.com/portal")
  })
})

describe("app switcher order", () => {
  const apps = ["Strata", "loadsheet.dev", "Brief", "Wiki", "Bot", "Sorted", "Agent", "Docs"].map((name, index) => ({ id: `p-${index}`, name }))

  it("puts the starred apps first, then the others, each by name", () => {
    const { favorites, others } = orderSwitcherProjects(apps, ["p-3", "gone", "p-0"], app => app.name)
    expect(favorites.map(app => app.name)).toEqual(["Strata", "Wiki"])
    expect(others.map(app => app.name)).toEqual(["Agent", "Bot", "Brief", "Docs", "loadsheet.dev", "Sorted"])
  })

  it("lists every app by name when none is starred", () => {
    const { favorites, others } = orderSwitcherProjects(apps.slice(0, 3), [], app => app.name)
    expect(favorites).toEqual([])
    expect(others.map(app => app.name)).toEqual(["Brief", "loadsheet.dev", "Strata"])
  })
})

describe("project store", () => {
  it("saves and selects a project when randomUUID is unavailable on HTTP", () => {
    vi.stubGlobal("crypto", { getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto) })
    const store = createConsoleProjectStore(memoryProjectStorage())
    const project = store.save({ url: "http://app.example.com" })
    store.select(project.id)
    expect(project.id).toBeTruthy()
    expect(store.active()).toEqual(project)
    expect(store.save({ url: project.url, label: "Shop" }).id).toBe(project.id)
    expect(store.save({ url: "http://other.example.com" }).id).not.toBe(project.id)
  })

  it("links, updates, selects, and forgets projects in one storage key", () => {
    const storage = memoryProjectStorage()
    const store = createConsoleProjectStore(storage)

    const a = store.save({ url: "https://a.example.com", label: "A" })
    const b = store.save({ url: "https://b.example.com/portal" })
    store.select(b.id)
    expect(store.list().map(project => project.url)).toEqual(["https://a.example.com", "https://b.example.com/portal"])
    expect(store.active()?.id).toBe(b.id)

    expect(store.save({ url: "https://a.example.com", label: "Shop" })).toEqual({ id: a.id, url: "https://a.example.com", label: "Shop" })
    expect(store.list()).toHaveLength(2)

    expect(createConsoleProjectStore(storage).find("https://b.example.com/portal")?.id).toBe(b.id)

    store.forget(b.id)
    expect(store.list().map(project => project.id)).toEqual([a.id])
    expect(store.active()?.id).toBe(a.id)
    store.forget(a.id)
    expect(store.active()).toBeUndefined()
    expect(JSON.parse(storage.getItem(consoleProjectsStorageKey) ?? "")).toEqual({ projects: [] })
  })

  it("drops stored entries that are not projects", () => {
    const storage = memoryProjectStorage()
    storage.setItem(consoleProjectsStorageKey, JSON.stringify({
      active: "gone",
      projects: [
        { id: "a", url: "https://a.example.com/", label: " A " },
        { id: "a", url: "https://other.example.com" },
        { id: "b", url: "javascript:alert(1)" },
        { url: "https://c.example.com" },
        "text",
      ],
    }))
    const store = createConsoleProjectStore(storage)
    expect(store.list()).toEqual([{ id: "a", url: "https://a.example.com", label: "A" }])
    expect(store.active()).toBeUndefined()

    storage.setItem(consoleProjectsStorageKey, "{not json")
    expect(store.list()).toEqual([])
  })
})

describe("project.get probe", () => {
  it("calls project.get without cookies and without authorization", async () => {
    const fetch = vi.fn(json(200, projectGet))
    const probe = await probeConsoleProject(target, { fetch })
    expect(probe).toEqual({ kind: "ready", info: { protocol: 1, name: "Shop", vitehub: "0.1.0", sections: ["kv", "logs"], operations: ["kv.list"] } })
    const [url, init] = fetch.mock.calls[0]! as unknown as [string, RequestInit]
    expect(url).toBe("https://app.example.com/portal/_vitehub/rpc/project.get")
    expect(init.credentials).toBe("same-origin")
    expect(init.headers).toEqual({ "content-type": "application/json", [consoleRpcHeader]: "1" })
    expect(operationRpcRequest(url, init.body)).toEqual({ operation: "project.get", input: {} })
  })

  it("reads the build of the project, and drops a build without a valid time", async () => {
    const commit = { author: "Ada", branch: "main", message: "feat: ship", sha: "4f9c2e1" }
    const built = await probeConsoleProject(target, { fetch: json(200, { ok: true, value: { ...projectGet.value, build: { commit: { ...commit, extra: 1 }, time: "2026-11-14T10:00:00.000Z" } } }) })
    expect(built).toMatchObject({ kind: "ready", info: { build: { commit, time: "2026-11-14T10:00:00.000Z" } } })
    const broken = await probeConsoleProject(target, { fetch: json(200, { ok: true, value: { ...projectGet.value, build: { commit, time: "yesterday" } } }) })
    expect(broken.kind === "ready" && broken.info).not.toHaveProperty("build")
    expect(consoleProjectBuildOf({ commit: { message: "no sha" }, time: "2026-11-14T10:00:00.000Z" })).toEqual({ time: "2026-11-14T10:00:00.000Z" })
  })

  it("reads the host, the framework, and the author login of the build, and drops values it does not know", () => {
    const time = "2026-11-14T10:00:00.000Z"
    expect(consoleProjectBuildOf({
      commit: { login: "ada", sha: "4f9c2e1" },
      framework: { name: "nuxt", version: "5.0.2" },
      host: { name: "cloudflare", preset: "cloudflare-module" },
      time,
    })).toEqual({ commit: { login: "ada", sha: "4f9c2e1" }, framework: { name: "nuxt", version: "5.0.2" }, host: { name: "cloudflare", preset: "cloudflare-module" }, time })
    expect(consoleProjectBuildOf({ commit: { login: "mona-cat_octo", sha: "4f9c2e1" }, time })?.commit?.login).toBe("mona-cat_octo")
    expect(consoleProjectBuildOf({ commit: { login: "dependabot[bot]", sha: "4f9c2e1" }, time })?.commit?.login).toBeUndefined()
    expect(consoleProjectBuildOf({
      commit: { login: "../../evil?x=", sha: "4f9c2e1" },
      framework: { name: "remix" },
      host: { name: "toString", preset: "x" },
      time,
    })).toEqual({ commit: { sha: "4f9c2e1" }, time })
    expect(consoleProjectBuildOf({ framework: { name: "nitro" }, host: { name: "node" }, time })).toEqual({ framework: { name: "nitro" }, time })
    expect(consoleAuthorAvatarUrl("ada")).toBe("https://github.com/ada.png?size=40")
  })

  it("keeps the name, the build, and the open comments of a connected app from the check of the Console server", async () => {
    const build = { commit: { sha: "4f9c2e1" }, time: "2026-11-14T10:00:00.000Z" }
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: true, output: { answer: { ...projectGet.value, build, comments: { open: 3 } }, linked: true, status: 200 } })))
    const { checkConsoleAccountProject } = await import("../src/console/runtime/client/account.ts")
    expect(await checkConsoleAccountProject("p-1")).toEqual({ build, code: 200, comments: { open: 3 }, name: "Shop", sections: ["kv", "logs"], status: "connected" })
  })

  it.each([
    [404, { code: "NOT_FOUND", message: "The app answered 404." }, "unconfigured", "No ViteHub app answers at https://app.example.com."],
    [401, { code: "CONSOLE_SIGNATURE_ORIGIN", message: "The request was signed for another origin." }, "unconfigured", "The request was signed for another origin."],
    [502, { code: "CONSOLE_FORWARD_UNREACHABLE" }, "unreachable", "app.example.com did not answer this Console."],
  ] as const)("keeps the app's %s diagnostic in a connection check", async (status, answer, appStatus, message) => {
    vi.stubGlobal("fetch", async () => Response.json({ ok: true, output: { answer, linked: false, status } }))
    const { checkConsoleAccountProject } = await import("../src/console/runtime/client/account.ts")
    const checked = await checkConsoleAccountProject("p-1")
    expect(checked.status).toBe(appStatus)
    expect(checked.probe && consoleProjectProblem(checked.probe, { host: "app.example.com", url: "https://app.example.com" }).message).toContain(message)
  })

  it.each([
    { section: "comments", comments: {} },
    { section: "logs", comments: undefined },
  ])("uses the $section section to check Comments availability when there is no count", async ({ section, comments }) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: true, output: { answer: { sections: [section] }, linked: true, status: 200 } })))
    const { checkConsoleAccountProject } = await import("../src/console/runtime/client/account.ts")
    expect((await checkConsoleAccountProject("p-1")).comments).toEqual(comments)
  })

  it("uses the Site access operation, not the Comments section, to detect support for signed visits", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: true, output: { answer: { sections: ["comments", "site"], operations: ["site.access"] }, linked: true, status: 200 } })))
    const { checkConsoleAccountProject } = await import("../src/console/runtime/client/account.ts")
    expect(await checkConsoleAccountProject("p-1")).toMatchObject({ siteAccess: true })
  })

  it("reads the open comments of a project, and drops a count that is not a whole number", async () => {
    const counted = await probeConsoleProject(target, { fetch: json(200, { ok: true, value: { ...projectGet.value, comments: { open: 4 } } }) })
    expect(counted).toMatchObject({ kind: "ready", info: { comments: { open: 4 } } })
    for (const open of [-1, 1.5, "4"]) {
      const broken = await probeConsoleProject(target, { fetch: json(200, { ok: true, value: { ...projectGet.value, comments: { open } } }) })
      expect(broken.kind === "ready" && broken.info).not.toHaveProperty("comments")
    }
  })

  it("reads a refused signature by its code, and any other 401 as a refused signature", async () => {
    const missing = { code: "CONSOLE_SIGNATURE_MISSING", fix: "Open the app from the ViteHub Console.", message: "This request is not signed.", ok: false, status: 401 }
    expect(await probeConsoleProject(target, { fetch: json(401, missing) })).toEqual({ kind: "signed", code: "CONSOLE_SIGNATURE_MISSING", fix: "Open the app from the ViteHub Console.", message: "This request is not signed." })
    expect(await probeConsoleProject(target, { fetch: json(401, signatureRejection, { "www-authenticate": "VitehubSignature realm=\"vitehub-console\"" }) })).toMatchObject({ kind: "signed", code: "CONSOLE_KEY_UNKNOWN" })
    expect(await probeConsoleProject(target, { fetch: json(401, { message: "Sign in." }) })).toEqual({ kind: "signed", code: "CONSOLE_SIGNATURE_INVALID", message: "Sign in." })
    expect(consoleProjectProblem({ kind: "signed", code: "CONSOLE_SIGNATURE_MISSING" }, { host: "app.example.com", url: "https://app.example.com" }).message)
      .toBe("This app takes only signed Console requests, and this request is not signed.")
  })

  it("reads a fetch TypeError as unreachable", async () => {
    const probe = await probeConsoleProject(target, { fetch: async () => { throw new TypeError("Failed to fetch") } })
    expect(probe).toEqual({ kind: "unreachable" })
    expect(consoleProjectProblem({ kind: "unreachable" }, { host: "app.example.com/portal", url: "https://app.example.com/portal" }).message)
      .toBe("app.example.com/portal did not answer this Console. Check that the app is online at https://app.example.com/portal.")
  })

  it("reads the Console server's answer for an app that did not answer as unreachable", async () => {
    const answer = { code: "CONSOLE_FORWARD_UNREACHABLE", message: "The Console could not reach app.example.com.", ok: false, status: 502 }
    expect(await probeConsoleProject(target, { fetch: json(502, answer) })).toEqual({ kind: "unreachable" })
  })

  it("lets an abort through", async () => {
    const abort = new DOMException("Aborted", "AbortError")
    await expect(probeConsoleProject(target, { fetch: async () => { throw abort } })).rejects.toBe(abort)
  })

  it("blocks another protocol", async () => {
    const newer = await probeConsoleProject(target, { fetch: json(200, { ok: true, value: { protocol: 2, vitehub: "0.4.0" } }) })
    expect(newer).toEqual({ kind: "protocol", protocol: 2, vitehub: "0.4.0" })
    const context = { host: "app.example.com", url: "https://app.example.com" }
    if (newer.kind !== "protocol") throw new Error("Expected a protocol probe")
    expect(consoleProjectProblem(newer, context).message).toBe("This project runs vite-hub 0.4.0. This Console needs protocol 1. Update vite-hub.")

    expect(consoleProjectProblem({ kind: "protocol" }, context).message).toBe("This project answers with another protocol. This Console needs protocol 1. Update vite-hub.")
  })

  it("names a URL without a Console and a server error with its fix", async () => {
    expect(await probeConsoleProject(target, { fetch: async () => new Response("Not found", { status: 404 }) })).toEqual({ kind: "missing" })
    const unset = await probeConsoleProject(target, { fetch: json(500, { code: "CONSOLE_KEY_NOT_CONFIGURED", message: "The app needs a VITEHUB_CONSOLE_KEY_<NAME> variable in the server environment, and none is set.", fix: "Set VITEHUB_CONSOLE_KEY_<NAME>.", ok: false, status: 500 }) })
    expect(unset).toEqual({ kind: "failed", status: 500, code: "CONSOLE_KEY_NOT_CONFIGURED", message: "The app needs a VITEHUB_CONSOLE_KEY_<NAME> variable in the server environment, and none is set.", fix: "Set VITEHUB_CONSOLE_KEY_<NAME>." })
    if (unset.kind !== "failed") throw new Error("expected a failed probe")
    expect(consoleProjectProblem(unset, { host: "app.example.com", url: "https://app.example.com" })).toEqual({
      kind: "failed",
      code: "CONSOLE_KEY_NOT_CONFIGURED",
      title: "app.example.com answered with an error",
      message: "The app needs a VITEHUB_CONSOLE_KEY_<NAME> variable in the server environment, and none is set.",
      fix: "Set VITEHUB_CONSOLE_KEY_<NAME>.",
      docs: "https://vitehub.dev/docs/console/signed-requests",
    })
  })

  it("links the docs of every problem", () => {
    const context = { host: "app.example.com", url: "https://app.example.com" }
    const docs = (probe: Parameters<typeof consoleProjectProblem>[0]) => consoleProjectProblem(probe, context).docs
    expect(docs({ kind: "signed", code: "CONSOLE_KEY_UNKNOWN" })).toBe("https://vitehub.dev/docs/console/get-started#link-a-deployed-app")
    expect(docs({ kind: "missing" })).toBe("https://vitehub.dev/docs/console/get-started#link-a-deployed-app")
    expect(docs({ kind: "protocol" })).toBe("https://vitehub.dev/docs/cli/project#update-vitehub-packages")
    expect(docs({ kind: "unreachable" })).toBe("https://vitehub.dev/docs/console/limits-and-errors#fix-common-failures")
    expect(docs({ kind: "failed", status: 403, code: "CONSOLE_ACCESS_DENIED" })).toBe("https://vitehub.dev/docs/console/access#who-can-call-the-endpoint")
    expect(docs({ kind: "failed", status: 500, code: "OWNER_FAILED" })).toBe("https://vitehub.dev/docs/console/limits-and-errors#error-codes")
  })
})

describe("account Console", () => {
  const linked = { id: "p-1", url: "https://app.example.com/portal", label: "Docs", publicKey: "a".repeat(43), keyVariable: "VITEHUB_CONSOLE_KEY_CONSOLE_P1" }

  async function account(fetch: (url: string, init: RequestInit) => Promise<Response>, project: { id: string, url: string, label: string | null, publicKey: string, keyVariable: string } = linked) {
    vi.stubGlobal("fetch", operationRpcFetch(fetch))
    const module = await import("../src/console/runtime/client/project-session.ts")
    const storage = memoryProjectStorage()
    storage.setItem(consoleProjectsStorageKey, JSON.stringify({ active: project.id, projects: [{ id: project.id, url: project.url, label: project.label }] }))
    const state = module.startConsoleProjects({ base: "", home: "/", mode: "account", navigate: vi.fn(), pageOrigin: "https://console.example.com", storage })
    state.account.value = { user: { id: "u", name: "Ada", email: "ada@example.com" }, hasEmail: true, teams: [{ id: "t", name: "Personal", slug: "personal-u" }], teamId: "t", roles: ["owner"], projects: [project] }
    return { module, state }
  }

  it("leaves the Env values page of the team when switching to an app", async () => {
    const { module, state } = await account(async () => Response.json(projectGet))
    state.gate.value = { kind: "home", page: "env-values" }
    module.switchConsoleProject(linked.id)
    expect(state.navigate).toHaveBeenCalledWith(`/?app=${linked.id}`)
  })

  it("opens Connect your AI from an app, after sign-in and within the account", async () => {
    const { module, state } = await account(async () => Response.json(projectGet))
    state.gate.value = { kind: "ready" }
    module.showConsoleAccountPage("settings", "connect-ai")
    expect(state.navigate).toHaveBeenCalledWith("/settings#connect-ai")

    const boot = { home: "/", navigate: vi.fn(), pageOrigin: "https://console.example.com", pathname: "/settings", hash: "#connect-ai", showPath: vi.fn() }
    vi.stubGlobal("fetch", withAccount(() => undefined, async () => Response.json(projectGet)))
    await module.startConsoleAccount(boot)
    expect(module.consoleSignInReturnPath()).toBe("/settings#connect-ai")
    module.finishConsoleSignIn()
    expect(boot.navigate).toHaveBeenCalledWith("/settings#connect-ai")
    await module.startConsoleAccount({ ...boot, hash: "#vitehub-settings-api-keys" })
    expect(module.consoleSignInReturnPath()).toBe("/settings#vitehub-settings-api-keys")

    vi.stubGlobal("fetch", withAccount(() => state.account.value, async () => Response.json(projectGet)))
    await module.startConsoleAccount(boot)
    module.showConsoleAccountPage("settings", "connect-ai")
    expect(boot.showPath).toHaveBeenLastCalledWith("/settings#connect-ai")
    expect(module.useConsoleProjects().gate.value).toEqual({ kind: "home", page: "settings" })
    module.showConsoleAccountPage("settings")
    expect(boot.showPath).toHaveBeenLastCalledWith("/settings")
  })

  it.each([["/invite/other", "1"], ["/", null]] as const)("marks only direct invitations on passkey sign-in from %s", async (pathname, flag) => {
    const { startConsoleAccount } = await import("../src/console/runtime/client/project-session.ts")
    const { signInWithPasskey } = await import("../src/console/runtime/client/account.ts")
    const pageOrigin = "https://console.example.com"
    vi.stubGlobal("location", { origin: pageOrigin })
    vi.stubGlobal("PublicKeyCredential", class {})
    const data = new ArrayBuffer(1)
    vi.stubGlobal("navigator", { credentials: { get: async () => ({
      id: "key", rawId: data, type: "public-key", getClientExtensionResults: () => ({}),
      response: { authenticatorData: data, clientDataJSON: data, signature: data },
    }) } })
    let verification: Headers | undefined
    vi.stubGlobal("fetch", withAccount(() => undefined, async (url, init) => {
      if (String(url).endsWith("/passkey/verify-authentication")) verification = new Headers(init.headers)
      return Response.json({ challenge: "AQ" })
    }))
    await startConsoleAccount({ home: "/", navigate: vi.fn(), pageOrigin, pathname, showPath: vi.fn() })
    await signInWithPasskey()
    expect(verification?.get("x-vitehub-invitation")).toBe(flag)
  })

  it("offers the default team invitation once after sign-in and keeps explicit destinations", async () => {
    const { module, state } = await account(async () => Response.json(projectGet))
    const existing = state.account.value
    const invited = { ...existing, defaultTeamInvitation: { id: "studio", teamName: "Studio" } }
    const boot = { home: "/", navigate: vi.fn(), pageOrigin: "https://console.example.com", pathname: "/", showPath: vi.fn() }
    vi.stubGlobal("fetch", withAccount(() => undefined, async () => Response.json(projectGet)))
    await module.startConsoleAccount(boot)
    expect(module.consoleSignInReturnPath()).toBe("/?welcome")

    vi.stubGlobal("fetch", withAccount(() => existing, async () => Response.json(projectGet)))
    expect(await module.startConsoleAccount({ ...boot, search: "?welcome" })).toBe("/home")
    expect(module.useConsoleProjects().gate.value).toEqual({ kind: "home", page: "home" })
    vi.stubGlobal("fetch", withAccount(() => invited, async () => Response.json(projectGet)))
    const gate = () => module.useConsoleProjects().gate.value
    expect(await module.startConsoleAccount({ ...boot, search: "?welcome" })).toBe("/")
    expect(gate()).toEqual({ kind: "account", invitation: "studio" })
    await module.startConsoleAccount(boot)
    expect(gate()).toEqual({ kind: "opening" })
    await module.startConsoleAccount({ ...boot, pathname: "/invite/other" })
    expect(gate()).toEqual({ kind: "account", invitation: "other" })
    await module.startConsoleAccount({ ...boot, search: "?app=p-1" })
    expect(gate()).toEqual({ kind: "opening" })
  })

  it("carries the Invite action through app navigation and consumes it on Members", async () => {
    const { module, state } = await account(async () => Response.json(projectGet))
    vi.stubGlobal("fetch", withAccount(() => state.account.value, async () => Response.json(projectGet)))
    state.gate.value = { kind: "ready" }
    module.showConsoleAccountPage("team", "invite")
    expect(state.navigate).toHaveBeenCalledWith("/team?invite=1")
    expect(module.consoleInviteRequested.value).toBe(false)

    const boot = { home: "/", navigate: vi.fn(), pageOrigin: "https://console.example.com", pathname: "/team", showPath: vi.fn() }
    expect(await module.startConsoleAccount({ ...boot, search: "?invite=1" })).toBe("/team")
    expect(module.useConsoleProjects().gate.value).toEqual({ kind: "home", page: "team" })
    expect(module.consoleInviteRequested.value).toBe(true)

    await module.startConsoleAccount(boot)
    expect(module.consoleInviteRequested.value).toBe(false)
    module.showConsoleAccountPage("team", "invite")
    expect(module.consoleInviteRequested.value).toBe(true)
    module.showConsoleAccountPage("team")
    expect(module.consoleInviteRequested.value).toBe(false)
  })

  it("opens the page of a hostedConsoleUrl() link in the app of the team with that URL", async () => {
    const { consoleOpenLink } = await import("../src/console/runtime/client/project-session.ts")
    const { hostedConsoleUrl } = await import("@vite-hub/runtime")
    const projects = [linked, { id: "p-2", url: "https://other.example.com" }]
    const search = (project: string, path: string) => new URL(hostedConsoleUrl(project, path, "https://console.example.com")).search
    expect(new URL(hostedConsoleUrl("https://app.example.com/portal", "/kv", "https://console.example.com")).pathname).toBe("/open")
    expect(consoleOpenLink(search("https://app.example.com/portal/", "/agents/bot/invocations/abc?tab=trace"), projects)).toEqual({ id: "p-1", path: "/agents/bot/invocations/abc?tab=trace" })
    const site = [{ id: "p-site", url: "https://docs.example.com", publicKey: null }]
    expect(consoleOpenLink(search(site[0]!.url, "/agents/bot/invocations/abc"), site)).toBeUndefined()
    expect(consoleOpenLink(`${search(site[0]!.url, "/")}&app=p-site`, site)).toEqual({ id: "p-site", path: "/" })
    expect(consoleOpenLink(search("https://other.example.com", "/_vitehub/kv"), projects)).toEqual({ id: "p-2", path: "/kv" })
    expect(consoleOpenLink(search("https://unknown.example.com", "/kv"), projects)).toBeUndefined()
    for (const path of ["//evil.example", "https://evil.example", "/\\evil.example"])
      expect(consoleOpenLink(`?project=${encodeURIComponent(linked.url)}&path=${encodeURIComponent(path)}`, projects), path).toBeUndefined()
  })

  it("opens the app that a site link names when two apps have the same URL", async () => {
    const { consoleOpenLink, consoleOpenReturnPath } = await import("../src/console/runtime/client/project-session.ts")
    const projects = [linked, { id: "p-2", url: linked.url }]
    const search = `?project=${encodeURIComponent(linked.url)}&site=%2F&visit=abc&app=p-2`
    expect(consoleOpenLink(search, projects)).toEqual({ id: "p-2", path: "/" })
    expect(consoleOpenLink(`?project=${encodeURIComponent(linked.url)}&app=p-3`, projects)).toBeUndefined()
    expect(consoleOpenReturnPath("/", search)).toContain("&app=p-2")
  })

  it("keeps a hostedConsoleUrl() link through GitHub and passkey sign-in, then opens its page", async () => {
    const { hostedConsoleUrl } = await import("@vite-hub/runtime")
    const link = new URL(hostedConsoleUrl("https://app.example.com/portal", "/agents/bot/invocations/abc", "https://console.example.com"))
    let session: import("../src/console/runtime/client/account.ts").ConsoleAccount | undefined
    vi.stubGlobal("fetch", vi.fn(async () => session ? Response.json(session) : Response.json({ code: "UNAUTHORIZED", message: "Sign in." }, { status: 401 })))
    const module = await import("../src/console/runtime/client/project-session.ts")
    const navigate = vi.fn()
    const boot = { home: "/", navigate, pageOrigin: "https://console.example.com", pathname: link.pathname, search: link.search, showPath: () => {} }
    expect(await module.startConsoleAccount(boot)).toBeUndefined()
    const returnTo = `/open?project=${encodeURIComponent("https://app.example.com/portal")}&path=${encodeURIComponent("/agents/bot/invocations/abc")}`
    expect(module.useConsoleProjects().gate.value).toEqual({ kind: "account", returnTo })
    expect(module.consoleSignInReturnPath()).toBe(returnTo)
    module.finishConsoleSignIn()
    expect(navigate).toHaveBeenLastCalledWith(returnTo)
    session = { user: { id: "u", name: "Ada", email: "ada@example.com" }, hasEmail: true, teams: [{ id: "t", name: "Personal", slug: "personal-u" }], teamId: "t", roles: ["owner"], projects: [linked] }
    const back = new URL(returnTo, "https://console.example.com")
    expect(await module.startConsoleAccount({ ...boot, pathname: back.pathname, search: back.search })).toBe("/agents/bot/invocations/abc")
    session = undefined
    await module.startConsoleAccount({ ...boot, search: `?project=${encodeURIComponent(linked.url)}&path=${encodeURIComponent("//evil.example")}` })
    expect(module.consoleSignInReturnPath()).toBe("/home")
  })

  it("signs the browser in to the app of a /_vitehub link and goes back to the page, through a sign-in", async () => {
    const state = "s".repeat(43)
    const search = `?project=${encodeURIComponent("https://app.example.com/portal")}&site=${encodeURIComponent("/runs/42")}&state=${state}`
    let session: import("../src/console/runtime/client/account.ts").ConsoleAccount | undefined
    const fetch = vi.fn(json(200, { ok: true, value: { url: `https://app.example.com/portal/_vitehub/rpc?ticket=vt1_${"t".repeat(43)}`, expiresAt: "2026-11-14T00:00:00.000Z" } }))
    vi.stubGlobal("fetch", withAccount(() => session, fetch))
    const replace = vi.fn()
    vi.stubGlobal("location", { replace })
    const module = await import("../src/console/runtime/client/project-session.ts")
    const boot = { home: "/", navigate: vi.fn(), pageOrigin: "https://console.example.com", pathname: "/open", search, showPath: () => {} }
    await module.startConsoleAccount(boot)
    const returnTo = module.consoleSignInReturnPath()
    expect(new URL(returnTo, "https://console.example.com").searchParams.get("site")).toBe("/runs/42")
    expect(new URL(returnTo, "https://console.example.com").searchParams.get("state")).toBe(state)
    session = { user: { id: "u", name: "Ada", email: "ada@example.com" }, hasEmail: true, teams: [{ id: "t", name: "Personal", slug: "personal-u" }], teamId: "t", roles: ["owner"], projects: [linked] }
    const back = new URL(returnTo, "https://console.example.com")
    await module.startConsoleAccount({ ...boot, search: back.search })
    expect(module.useConsoleProjects().gate.value).toEqual({ kind: "site", page: "/runs/42", state })
    await module.openConsoleSite()
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe("/p/p-1/_vitehub/rpc/site.link")
    expect(JSON.parse(String(init.body))).toMatchObject({ path: "/runs/42", state })
    expect(replace).toHaveBeenCalledWith(`https://app.example.com/portal/_vitehub/rpc?ticket=vt1_${"t".repeat(43)}`)
  })

  it("signs a Site access token in the Console for a /visit link, through a sign-in", async () => {
    const hash = "h".repeat(43)
    const token = `vst1.CONSOLE_P1.${"c".repeat(40)}.${"s".repeat(86)}`
    const search = `?project=${encodeURIComponent("https://app.example.com/portal")}&site=${encodeURIComponent("/runs/42")}&visit=${hash}`
    let session: import("../src/console/runtime/client/account.ts").ConsoleAccount | undefined
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => Response.json({ url: `https://app.example.com/portal/_vitehub/site?token=${token}` }))
    vi.stubGlobal("fetch", withAccount(() => session, fetch))
    const replace = vi.fn()
    vi.stubGlobal("location", { replace })
    const module = await import("../src/console/runtime/client/project-session.ts")
    const boot = { home: "/", navigate: vi.fn(), pageOrigin: "https://console.example.com", pathname: "/open", search, showPath: () => {} }
    await module.startConsoleAccount(boot)
    const back = new URL(module.consoleSignInReturnPath(), "https://console.example.com")
    expect([back.searchParams.get("visit"), back.searchParams.get("state")]).toEqual([hash, null])
    session = { user: { id: "u", name: "Ada", email: "ada@example.com" }, hasEmail: true, teams: [{ id: "t", name: "Personal", slug: "personal-u" }], teamId: "t", roles: ["owner"], projects: [linked] }
    await module.startConsoleAccount({ ...boot, search: back.search })
    expect(module.useConsoleProjects().gate.value).toEqual({ kind: "site", page: "/runs/42", state: hash, visit: true })
    await module.openConsoleSite()
    const [url, init] = fetch.mock.calls.find(([called]) => called !== "/api/account")!
    expect([url, init.method, JSON.parse(String(init.body))]).toEqual(["/api/projects/p-1/site/token", "POST", { path: "/runs/42", state: hash }])
    expect(replace).toHaveBeenCalledWith(`https://app.example.com/portal/_vitehub/site?token=${token}`)
  })

  it("follows only a Site access token link of the app that it opened", async () => {
    const { siteTokenRedirect } = await import("../src/console/runtime/client/project-session.ts")
    const token = `vst1.CONSOLE_P1.${"c".repeat(40)}.${"s".repeat(86)}`
    expect(siteTokenRedirect(`https://app.example.com/portal/_vitehub/site?token=${token}`, linked.url)).toBe(`https://app.example.com/portal/_vitehub/site?token=${token}`)
    for (const url of [
      `https://evil.example/portal/_vitehub/site?token=${token}`,
      `https://app.example.com/_vitehub/site?token=${token}`,
      `https://app.example.com/portal/_vitehub/rpc?token=${token}`,
      "https://app.example.com/portal/_vitehub/site?token=vst1.bad",
      42,
    ]) expect(siteTokenRedirect(url, linked.url), String(url)).toBeUndefined()
  })

  it("manages Site access of the open project through the Console operations, not the app", async () => {
    const calls: [string, unknown][] = []
    const { state } = await account(async (url, init) => {
      const name = decodeURIComponent(url.slice("/api/operations/".length))
      calls.push([name, JSON.parse(String(init.body))])
      if (name === "access.site-invite") return Response.json({ ok: false, failure: { code: "CONSOLE_SITE_INVITE_INVALID", why: "An invite lasts 1, 7, 30 days.", status: 400 } }, { status: 400 })
      if (name === "access.site-list") return Response.json({ ok: true, output: { sessions: [], invites: [], grants: [{ id: "comments-read", label: "Read comments" }] } })
      if (name === "access.site-phone-link") return Response.json({ ok: true, output: { url: "https://console.example.com/go/x", expiresAt: "2026-11-23T00:10:00.000Z" } })
      return Response.json({ ok: true, output: { revoked: true } })
    })
    state.info.value = { protocol: 1, name: "Shop", sections: ["kv"], operations: ["kv.list", "site.access"] }
    const site = await import("../src/console/runtime/client/site-access.ts")
    expect(await site.readSiteAccess()).toEqual({ sessions: [], invites: [], grants: [{ id: "comments-read", label: "Read comments" }] })
    expect(await site.phoneLink()).toEqual(expect.objectContaining({ url: "https://console.example.com/go/x" }))
    const refused = await site.inviteGuest({ name: "Grace", grants: ["comments-read"], expiresInDays: 7 }).catch((error: unknown) => error)
    expect(site.isSiteAccessProblem(refused) && [refused.status, refused.code, refused.message]).toEqual([400, "CONSOLE_SITE_INVITE_INVALID", "An invite lasts 1, 7, 30 days."])
    await site.revokeSession("g/1")
    await site.revokeInvite("i-1")
    const team = state.account.value?.teamId
    expect(calls).toEqual([
      ["access.site-list", { team, id: "p-1" }],
      ["access.site-phone-link", { team, id: "p-1" }],
      ["access.site-invite", { team, id: "p-1", name: "Grace", grants: ["comments-read"], expiresInDays: 7 }],
      ["access.site-revoke-session", { team, id: "p-1", session: "g/1", confirm: true }],
      ["access.site-revoke-invite", { team, id: "p-1", invite: "i-1", confirm: true }],
    ])
  })

  it("keeps Site access on the project routes when the Console runs inside an app", async () => {
    const urls: string[] = []
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(url)
      return Response.json({ sessions: [], invites: [], grants: [] })
    })
    const session = await import("../src/console/runtime/client/project-session.ts")
    const state = session.startConsoleProjects({ base: "/_vitehub/", home: "/_vitehub/", mode: "embedded", navigate: vi.fn(), pageOrigin: "http://localhost", storage: memoryProjectStorage() })
    state.current.value = linked
    state.info.value = { protocol: 1, name: "Shop", sections: [], operations: ["site.access"] }
    const site = await import("../src/console/runtime/client/site-access.ts")
    await site.readSiteAccess()
    expect(urls).toEqual(["/api/projects/p-1/site"])
  })

  it("keeps the site.* operations of an app that does not answer site.access", async () => {
    const sent: [string, string, unknown][] = []
    const { state } = await account(async (url, init) => {
      const { operation, input } = operationRpcRequest(url, init.body)
      sent.push([url.slice(0, url.lastIndexOf("/")), operation, input])
      if (operation === "site.sessions") return Response.json({ ok: false, code: "AUTH_CONSOLE_UNAVAILABLE", message: "Auth could not list site browsers.", status: 409 }, { status: 409 })
      return Response.json({ ok: true, value: { invites: [], grants: [{ id: "comments-read", label: "Read comments" }], url: "https://app.example.com/portal/_vitehub/rpc?ticket=x", expiresAt: "2026-11-23T00:10:00.000Z" } })
    })
    state.info.value = { protocol: 1, name: "Shop", sections: ["kv"], operations: ["kv.list"] }
    const site = await import("../src/console/runtime/client/site-access.ts")
    expect(site.usesConsoleSiteAccess()).toBe(false)
    const read = await site.readSiteAccess()
    expect([read.sessions, read.grants, read.sessionsError?.code]).toEqual([[], [{ id: "comments-read", label: "Read comments" }], "AUTH_CONSOLE_UNAVAILABLE"])
    expect(await site.phoneLink()).toEqual(expect.objectContaining({ url: "https://app.example.com/portal/_vitehub/rpc?ticket=x" }))
    await site.revokeSession("g/1")
    await site.revokeInvite("i-1")
    expect(sent.sort()).toEqual([
      ["/p/p-1/_vitehub/rpc", "site.grants", {}],
      ["/p/p-1/_vitehub/rpc", "site.invites", {}],
      ["/p/p-1/_vitehub/rpc", "site.link", { qr: true }],
      ["/p/p-1/_vitehub/rpc", "site.revoke-invite", { id: "i-1" }],
      ["/p/p-1/_vitehub/rpc", "site.revoke-session", { id: "g/1" }],
      ["/p/p-1/_vitehub/rpc", "site.sessions", {}],
    ])
  })

  it("keeps the hash of the app page, which the browser kept through the /_vitehub redirect", async () => {
    const state = "s".repeat(43)
    vi.stubGlobal("fetch", withAccount(() => undefined, json(500, {})))
    const module = await import("../src/console/runtime/client/project-session.ts")
    const search = `?project=${encodeURIComponent("https://app.example.com/portal")}&site=${encodeURIComponent("/runs/42?tab=logs")}&visit=${state}`
    await module.startConsoleAccount({ home: "/", navigate: vi.fn(), pageOrigin: "https://console.example.com", pathname: "/open", search, hash: "#step-3", showPath: () => {} })
    expect(new URL(module.consoleSignInReturnPath(), "https://console.example.com").searchParams.get("site")).toBe("/runs/42?tab=logs#step-3")
  })

  it("says why a /_vitehub link did not sign the browser in", async () => {
    const state = "s".repeat(43)
    const session = { user: { id: "u", name: "Ada", email: "ada@example.com" }, hasEmail: true, teams: [{ id: "t", name: "Personal", slug: "personal-u" }], teamId: "t", roles: ["owner"], projects: [linked] }
    const fetch = vi.fn(json(403, { code: "CONSOLE_SITE_FORBIDDEN", message: "Only members of the team open the site from the Console." }))
    vi.stubGlobal("fetch", withAccount(() => session, fetch))
    const module = await import("../src/console/runtime/client/project-session.ts")
    const boot = { home: "/", navigate: vi.fn(), pageOrigin: "https://console.example.com", pathname: "/open", showPath: () => {} }
    await module.startConsoleAccount({ ...boot, search: `?project=${encodeURIComponent("https://unknown.example.com")}&site=%2F&visit=${state}` })
    expect(module.useConsoleProjects().gate.value).toEqual({ kind: "site-refused", url: "https://unknown.example.com", page: "/", linked: false })
    await module.startConsoleAccount({ ...boot, search: `?project=${encodeURIComponent(linked.url)}&site=%2Fdocs&visit=${state}` })
    await module.openConsoleSite()
    expect(module.useConsoleProjects().gate.value).toMatchObject({ kind: "site-refused", url: linked.url, page: "/docs", linked: true, message: expect.stringContaining("Only members of the team") })
    expect(module.consoleSiteLink(`?project=${encodeURIComponent(linked.url)}&site=%2F&visit=short`)).toBeUndefined()
    expect(module.consoleSiteLink(`?project=${encodeURIComponent(linked.url)}&site=${encodeURIComponent("//evil.example")}&visit=${state}`)).toBeUndefined()
    expect(module.consoleSiteLink(`?project=${encodeURIComponent(linked.url)}&site=%2F&state=short`)).toBeUndefined()
  })

  it("boots with one account read that matches the HTML preload, and sends project.get of a linked app at the same time", async () => {
    const { consoleAccountPath: preloadPath } = await import("../../console/src/page.ts")
    const session = { user: { id: "u", name: "Ada", email: "ada@example.com", image: null }, hasEmail: true, teams: [{ id: "t", name: "Personal", slug: "personal-u" }], teamId: "t", roles: ["owner"], projects: [linked] }
    const navigation = { sections: ["kv"], projectName: "Docs" }
    const account = pendingResponse()
    const sent: string[] = []
    const fetch = vi.fn(operationRpcFetch(async (url: string, init: RequestInit) => {
      if (url === preloadPath) {
        sent.push(`account ${JSON.stringify(init)}`)
        return account.promise
      }
      const { operation } = operationRpcRequest(url, init.body)
      sent.push(`${operation} ${url.slice(0, url.lastIndexOf("/"))}`)
      return Response.json({ ok: true, value: { ...projectGet.value, navigation } })
    }))
    vi.stubGlobal("fetch", fetch)
    const module = await import("../src/console/runtime/client/project-session.ts")
    const starting = module.startConsoleAccount({ boot: "app", home: "/", navigate: vi.fn(), pageOrigin: "https://console.example.com", pathname: "/", search: `?app=${linked.id}`, showPath: () => {} })
    await vi.waitFor(() => expect(sent).toContain("project.get /p/p-1/_vitehub/rpc"))
    expect(sent).toContain(`account ${JSON.stringify({ credentials: "same-origin" })}`)
    account.resolve(Response.json(session))
    await starting
    const state = module.useConsoleProjects()
    expect(state.account.value).toEqual(session)
    expect(state.gate.value).toEqual({ kind: "opening" })
    await module.openConsoleProject()
    expect(state.gate.value).toEqual({ kind: "ready" })
    const sections = await import("../src/console/runtime/client/sections.ts")
    expect((await sections.loadConsoleNavigation(sections.consoleSectionsPath))?.sections).toEqual(["kv"])
    expect(sent.filter(call => !call.startsWith("account"))).toEqual(["project.get /p/p-1/_vitehub/rpc"])
  })

  it("reads sections.list from an app that does not send them, and opens the same app next time", async () => {
    const stored = new Map<string, string>()
    vi.stubGlobal("localStorage", { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) })
    const session = { user: { id: "u", name: "Ada", email: "ada@example.com", image: null }, hasEmail: true, teams: [], teamId: "t", roles: ["owner"], projects: [linked] }
    const sent: string[] = []
    vi.stubGlobal("fetch", vi.fn(operationRpcFetch(async (url: string, init: RequestInit) => {
      if (url === "/api/account") return Response.json(session)
      const { operation } = operationRpcRequest(url, init.body)
      sent.push(`${operation} ${url.slice(0, url.lastIndexOf("/"))}`)
      return Response.json(operation === "project.get" ? projectGet : { ok: true, value: { sections: ["logs"] } })
    })))
    const module = await import("../src/console/runtime/client/project-session.ts")
    await module.startConsoleAccount({ boot: "app", home: "/", navigate: vi.fn(), pageOrigin: "https://console.example.com", pathname: "/", search: "", showPath: () => {} })
    await module.openConsoleProject()
    expect(module.useConsoleProjects().gate.value).toEqual({ kind: "ready" })
    const sections = await import("../src/console/runtime/client/sections.ts")
    expect((await sections.loadConsoleNavigation(sections.consoleSectionsPath))?.sections).toEqual(["logs"])
    expect(sent).toEqual(["project.get /p/p-1/_vitehub/rpc", "sections.list /p/p-1/_vitehub/rpc"])
    expect(stored.get("vitehub-console:account-project:t")).toBe("p-1")
  })

  it.each([
    ["no section list", undefined, ["kv", "logs"], []],
    ["mcp-client", ["kv", "mcp-client"], ["kv", "logs"], []],
    ["mcp-client:read", ["kv", "mcp-client:read"], ["kv", "logs"], []],
    ["no mcp-client", ["kv", "logs"], ["kv", "logs"], []],
  ])("keeps the account MCP client out of project navigation with %s", async (_name, memberSections, shown, readOnly) => {
    const project = { ...linked, ...(memberSections ? { memberSections } : {}) }
    const session = { user: { id: "u", name: "Ada", email: "ada@example.com", image: null }, hasEmail: true, teams: [], teamId: "t", roles: ["member"], projects: [project] }
    vi.stubGlobal("fetch", vi.fn(operationRpcFetch(async (url: string) => {
      if (url === "/api/account") return Response.json(session)
      return Response.json({ ok: true, value: { ...projectGet.value, navigation: { sections: ["kv", "logs"] } } })
    })))
    const module = await import("../src/console/runtime/client/project-session.ts")
    await module.startConsoleAccount({ boot: "app", home: "/", navigate: vi.fn(), pageOrigin: "https://console.example.com", pathname: "/", search: "", showPath: () => {} })
    await module.openConsoleProject()
    const transport = await import("../src/console/runtime/client/project.ts")
    expect(transport.consoleProject()).toMatchObject({ base: "/p/p-1", remote: true, ...(memberSections ? { memberSections } : {}) })
    const sections = await import("../src/console/runtime/client/sections.ts")
    const navigation = await sections.loadConsoleNavigation(sections.consoleSectionsPath)
    expect(navigation?.sections).toEqual(shown)
    expect(navigation?.readOnly).toEqual(readOnly)
  })

  it("reopens the app of this tab after a reload, when another tab opened another app since", async () => {
    const storageOf = (map: Map<string, string>) => ({ getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value) })
    const browser = new Map([["vitehub-console:account-project:t", "p-2"]])
    const tab = new Map([["vitehub-console:account-project:t", "p-1"]])
    vi.stubGlobal("localStorage", storageOf(browser))
    vi.stubGlobal("sessionStorage", storageOf(tab))
    const other = { ...linked, id: "p-2", url: "https://other.example.com", label: "Shop" }
    const session = { user: { id: "u", name: "Ada", email: "ada@example.com", image: null }, hasEmail: true, teams: [], teamId: "t", roles: ["owner"], projects: [other, linked] }
    vi.stubGlobal("fetch", vi.fn(operationRpcFetch(async (url: string) => url === "/api/account" ? Response.json(session) : Response.json(projectGet))))
    const module = await import("../src/console/runtime/client/project-session.ts")
    await module.startConsoleAccount({ boot: "app", home: "/", navigate: vi.fn(), pageOrigin: "https://console.example.com", pathname: "/", search: "", showPath: () => {} })
    expect(module.useConsoleProjects().current.value?.id).toBe("p-1")

    await module.startConsoleAccount({ boot: "app", home: "/", navigate: vi.fn(), pageOrigin: "https://console.example.com", pathname: "/", search: "?app=p-2", showPath: () => {} })
    expect(tab.get("vitehub-console:account-project:t")).toBe("p-2")
    expect(browser.get("vitehub-console:account-project:t")).toBe("p-2")
  })

  describe("with a saved app", () => {
    const key = "vitehub-console:account-project:t"
    const other = { ...linked, id: "p-2", url: "https://other.example.com", label: "Shop" }

    async function bootAccount(tabId: string, setItem: Storage["setItem"], getItem = () => tabId) {
      const browser = new Map([[key, linked.id]])
      vi.stubGlobal("localStorage", { getItem: (key: string) => browser.get(key) ?? null, setItem: (key: string, value: string) => void browser.set(key, value) })
      vi.stubGlobal("sessionStorage", { getItem, setItem })
      const session = { user: { id: "u", name: "Ada", email: "ada@example.com", image: null }, hasEmail: true, teams: [], teamId: "t", roles: ["owner"], projects: [other, linked] }
      vi.stubGlobal("fetch", withAccount(() => session, async () => Response.json(projectGet)))
      const module = await import("../src/console/runtime/client/project-session.ts")
      const navigate = vi.fn()
      const boot = (search = "") => module.startConsoleAccount({ boot: "app", home: "/", navigate, pageOrigin: "https://console.example.com", pathname: "/", search, showPath: () => {} })
      return { module, browser, navigate, boot }
    }

    const fullTab = () => { throw new DOMException("Tab storage is full", "QuotaExceededError") }

    it("honors an app link and saves it to browser storage when tab storage is full", async () => {
      const { module, browser, boot } = await bootAccount(linked.id, fullTab)
      await boot("?app=p-2")
      expect(module.useConsoleProjects().current.value?.id).toBe(other.id)
      expect(browser.get(key)).toBe(other.id)
    })

    it.each(["switchConsoleProject", "openAccountProject"] as const)("carries the explicit choice through %s when tab storage is full", async (open) => {
      const { module, browser, navigate, boot } = await bootAccount(linked.id, fullTab)
      await boot()
      await module.openConsoleProject()
      expect(module.useConsoleProjects().gate.value.kind).toBe("ready")
      module[open](other.id)
      expect(navigate).toHaveBeenCalledWith("/?app=p-2")
      expect(browser.get(key)).toBe(other.id)
      await boot("?app=p-2")
      expect(module.useConsoleProjects().current.value?.id).toBe(other.id)
    })

    it("uses the browser preference if the saved tab app has been unlinked", async () => {
      const { module, boot } = await bootAccount("unlinked", vi.fn())
      await boot()
      expect(module.useConsoleProjects().current.value?.id).toBe(linked.id)
    })

    it("uses the browser preference if tab storage cannot be read", async () => {
      const { module, boot } = await bootAccount(linked.id, vi.fn(), () => { throw new DOMException("Tab storage is blocked", "SecurityError") })
      await boot()
      expect(module.useConsoleProjects().current.value?.id).toBe(linked.id)
    })
  })

  it("keeps the starred apps of each team in this browser", async () => {
    const stored = new Map<string, string>([["vitehub-console:favorite-projects:other", "not json"]])
    vi.stubGlobal("localStorage", { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) })
    const module = await import("../src/console/runtime/client/project-session.ts")
    expect(module.toggleFavoriteAccountProject("t", "p-1")).toEqual(["p-1"])
    expect(module.toggleFavoriteAccountProject("t", "p-2")).toEqual(["p-1", "p-2"])
    expect(module.toggleFavoriteAccountProject("t", "p-1")).toEqual(["p-2"])
    expect(module.favoriteAccountProjects("t")).toEqual(["p-2"])
    expect(module.favoriteAccountProjects("other")).toEqual([])
    expect(module.favoriteAccountProjects(undefined)).toEqual([])
  })

  it("sends the project's calls to the Console server, with the page cookies and no token", async () => {
    const fetch = vi.fn(json(200, { ok: true, value: { protocol: 1, name: "Docs", operations: [], sections: [] } }))
    const { module, state } = await account(fetch)
    await module.openConsoleProject()
    expect(state.gate.value).toEqual({ kind: "ready" })
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe("/p/p-1/_vitehub/rpc/project.get")
    expect(init.credentials).toBe("same-origin")
    expect(new Headers(init.headers).has("authorization")).toBe(false)
    const transport = await import("../src/console/runtime/client/project.ts")
    expect(transport.consoleProject()).toMatchObject({ origin: "", base: "/p/p-1", remote: true })
    expect(transport.isRemoteProject()).toBe(true)
  })

  it("names an app by the label of its link before the name that the app reports", async () => {
    const { module, state } = await account(json(200, { ok: true, value: { protocol: 1, name: "vitehub-docs", operations: [], sections: [] } }))
    await module.openConsoleProject()
    expect(state.info.value?.name).toBe("vitehub-docs")
    expect(module.consoleProjectDisplayName(linked)).toBe("Docs")
    const { useConsoleApp } = await import("../src/console/runtime/client/app-identity.ts")
    expect(useConsoleApp().value).toMatchObject({ name: "Docs", nameSource: "label" })
    expect(module.consoleProjectDisplayName({ ...linked, label: null })).toBe("vitehub-docs")
    expect(module.consoleProjectDisplayName({ id: "p-2", label: null, url: "https://other.example.com" })).toBe("other.example.com")
  })

  it("says that the app reports the name when its link has no label, and that the address is shown without a name", async () => {
    const unlabeled = { ...linked, label: null }
    const { module, state } = await account(json(200, { ok: true, value: { protocol: 1, name: "vitehub-docs", operations: [], sections: [] } }), unlabeled)
    await module.openConsoleProject()
    const { setConsoleNavigationName, useConsoleApp } = await import("../src/console/runtime/client/app-identity.ts")
    const app = useConsoleApp()
    expect(app.value).toMatchObject({ name: "vitehub-docs", nameSource: "app" })
    state.info.value = undefined
    expect(app.value).toMatchObject({ name: "vitehub-docs", nameSource: "app" })
    state.names.value = {}
    expect(app.value.name).toBe("app.example.com/portal")
    expect(app.value.nameSource).toBeUndefined()
    setConsoleNavigationName("from-navigation")
    expect(app.value).toMatchObject({ name: "from-navigation", nameSource: "app" })
  })

  it("renames an app", async () => {
    vi.doUnmock("../src/console/runtime/client/account.ts")
    const fetch = vi.fn(json(200, { ok: true, output: { app: { ...linked, label: "Handbook" } } }))
    const { module } = await account(fetch)
    await module.renameAccountProject(linked.id, "  Handbook ")
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe("/api/operations/apps.rename")
    expect(init.method).toBe("POST")
    expect(JSON.parse(String(init.body))).toMatchObject({ id: "p-1", label: "Handbook" })
    await module.renameAccountProject(linked.id, " ")
    expect(JSON.parse(String((fetch.mock.calls[1] as unknown as [string, RequestInit])[1].body))).toMatchObject({ id: "p-1", label: "" })
  })

  it("keeps media links on the app while forwarding data requests", async () => {
    const { module } = await account(json(200, { ok: true, value: { protocol: 1, name: "Docs", operations: [], sections: [] } }))
    await module.openConsoleProject()
    const media = await import("../src/console/runtime/client/media-library.ts")
    const transport = await import("../src/console/runtime/client/project.ts")
    expect(media.consoleMediaUrl("/portal/images/", "photo.png")).toBe("https://app.example.com/portal/images/photo.png")
    expect(transport.projectAppUrl("/mcp")).toBe("https://app.example.com/portal/mcp")
    expect(transport.projectUrl("/_vitehub/rpc")).toBe("/p/p-1/_vitehub/rpc")
  })

  it.each([
    ["CONSOLE_KEY_NOT_CONFIGURED", json(500, { code: "CONSOLE_KEY_NOT_CONFIGURED", message: "not set", ok: false, status: 500 }), "set the"],
    ["CONSOLE_KEY_MALFORMED", json(500, { code: "CONSOLE_KEY_MALFORMED", message: "malformed", ok: false, status: 500 }), "replace the"],
    ["console: true", operationRpcFetch(async () => new Response("<!doctype html><title>404</title>", { headers: { "content-type": "text/html" }, status: 404 })), "redeploy the app"],
    ["console: true", operationRpcFetch(async () => new Response("error code: 1042", { status: 404 })), "redeploy the app"],
    ["CONSOLE_KEY_UNKNOWN", json(401, { code: "CONSOLE_KEY_UNKNOWN", message: "unknown", ok: false, status: 401 }), "set the"],
    ["CONSOLE_SIGNATURE_INVALID", json(401, { code: "CONSOLE_SIGNATURE_INVALID", message: "refused", ok: false, status: 401 }), "replace the"],
  ] as const)("renders linked app setup for %s", async (diagnostic, answer, instruction) => {
    const { module, state } = await account(answer)
    await module.openConsoleProject()
    const gate = state.gate.value
    expect(gate).toMatchObject({ kind: "setup", project: linked })
    if (gate.kind !== "setup") throw new Error("Expected linked app setup")
    const { default: ConsoleAccountSetup } = await import("../src/console/runtime/components/console-account-setup.vue")
    const app = createSSRApp(ConsoleAccountSetup, { project: gate.project, problem: gate.problem })
    app.component("UButton", defineComponent({ props: { label: String }, setup: props => () => h("button", props.label) }))
    const html = await renderToString(app)
    const prompt = /data-slot="copy-prompt-text">([^<]*)<\/p>/.exec(html)?.[1]
    expect(prompt).toContain(diagnostic)
    expect(prompt).toContain(instruction)
    expect(prompt).toContain(gate.problem?.kind === "missing" ? linked.keyVariable : "VITEHUB_CONSOLE_KEY_&lt;NAME&gt;")
    expect(prompt).not.toContain(linked.publicKey)
    expect(html).toContain("Copy prompt")
    expect(html).toContain('aria-label="Copy the variable"')
    expect(html).toContain(`${linked.keyVariable}=${linked.publicKey}`)
    expect(html).toContain("Check connection")
    if (diagnostic === "console: true") expect(html).toContain(`No ViteHub app answers at ${linked.url}.`)
  })

  it.each([
    [404, "CONSOLE_PROJECT_NOT_FOUND", "There is no such project, or VITEHUB_CONSOLE_SECRET changed since it was linked.", "Cannot open the project link", undefined],
    [401, "CONSOLE_SIGNATURE_ORIGIN", "The request was signed for another origin.", "app.example.com/portal takes signed requests only", "VITEHUB_PUBLIC_URL"],
    [401, "CONSOLE_SIGNATURE_STALE", "The request expired.", "app.example.com/portal takes signed requests only", "Sync the clock"],
  ] as const)("keeps the diagnostic for %s %s instead of showing key setup", async (status, code, message, title, fix) => {
    const { module, state } = await account(json(status, { code, message, ok: false, status }))
    await module.openConsoleProject()
    const gate = state.gate.value
    expect(gate).toMatchObject({ kind: "problem", problem: { code, message, title } })
    if (gate.kind === "problem" && fix) expect(gate.problem.fix).toContain(fix)
  })

  it("shows why an app did not answer instead of the setup step", async () => {
    const { module, state } = await account(json(502, { code: "CONSOLE_FORWARD_UNREACHABLE", message: "The Console could not reach app.example.com.", ok: false, status: 502 }))
    await module.openConsoleProject()
    expect(state.gate.value).toMatchObject({ kind: "problem", problem: { title: "Cannot reach app.example.com/portal" } })
  })

  it("keeps the problem page when the app's server fails with a page that is not JSON", async () => {
    const { module, state } = await account(operationRpcFetch(async () => new Response("<!doctype html><title>502 Bad Gateway</title>", { headers: { "content-type": "text/html" }, status: 502 })))
    await module.openConsoleProject()
    expect(state.gate.value).toMatchObject({ kind: "problem" })
  })

  it("starts with the empty state when the team has no project", async () => {
    vi.stubGlobal("fetch", vi.fn())
    const module = await import("../src/console/runtime/client/project-session.ts")
    const state = module.startConsoleProjects({ base: "", home: "/", mode: "account", navigate: vi.fn(), pageOrigin: "https://console.example.com", storage: memoryProjectStorage() })
    expect(state.gate.value).toEqual({ kind: "empty" })
  })

  it("shows an account page in place before a project opens, and loads it from an open project", async () => {
    vi.stubGlobal("sessionStorage", { setItem: vi.fn() })
    const { module, state } = await account(json(200, { ok: true, value: { protocol: 1, name: "Docs", operations: [], sections: [] } }))
    state.gate.value = { kind: "empty" }
    module.showConsoleAccountPage("team")
    expect(state.gate.value).toEqual({ kind: "home", page: "team" })
    expect(state.navigate).not.toHaveBeenCalled()

    await module.openConsoleProject()
    expect(state.gate.value).toEqual({ kind: "ready" })
    module.showConsoleAccountPage("settings")
    expect(state.navigate).toHaveBeenCalledWith("/settings")

    module.openAccountProject(linked.id)
    expect(state.navigate).toHaveBeenLastCalledWith("/")
  })

  it("opens the account page that the path names, such as /team-settings", async () => {
    const session = { user: { id: "u", name: "Ada", email: "ada@example.com" }, hasEmail: true, teams: [{ id: "t", name: "Personal", slug: "personal-u" }], teamId: "t", roles: ["owner"], projects: [linked] }
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(session)))
    const module = await import("../src/console/runtime/client/project-session.ts")
    const boot = { home: "/", navigate: vi.fn(), pageOrigin: "https://console.example.com", search: "", showPath: () => {} }
    await module.startConsoleAccount({ ...boot, pathname: "/team-settings" })
    expect(module.useConsoleProjects().gate.value).toEqual({ kind: "home", page: "team-settings" })
    await module.startConsoleAccount({ ...boot, pathname: "/team-settings-old" })
    expect(module.useConsoleProjects().gate.value).not.toEqual(expect.objectContaining({ kind: "home" }))
  })

  it("opens the app's Env section at /env, and the team's Env values at /env-values", async () => {
    const session = { user: { id: "u", name: "Ada", email: "ada@example.com" }, hasEmail: true, teams: [{ id: "t", name: "Personal", slug: "personal-u" }], teamId: "t", roles: ["owner"], projects: [linked] }
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(session)))
    const module = await import("../src/console/runtime/client/project-session.ts")
    const boot = { home: "/", navigate: vi.fn(), pageOrigin: "https://console.example.com", search: "", showPath: () => {} }
    await module.startConsoleAccount({ ...boot, pathname: "/env" })
    expect(module.useConsoleProjects().gate.value).not.toEqual(expect.objectContaining({ kind: "home" }))
    await module.startConsoleAccount({ ...boot, pathname: "/env-values" })
    expect(module.useConsoleProjects().gate.value).toEqual({ kind: "home", page: "env-values" })
  })

  it("names no account page like a section of an app, so a page load opens what a click opened", async () => {
    const { consoleAccountPages } = await import("../src/console/runtime/client/project-session.ts")
    const { consoleBuiltinSectionIds } = await import("../src/console/runtime/sections.ts")
    const appPaths = [...consoleBuiltinSectionIds, "app-settings", "auth", "comments", "connections", "content", "email", "forms", "queues", "rate-limits", "schedules", "served-skills", "webhooks", "workflows", "workspaces"]
    expect(consoleAccountPages.filter(page => appPaths.includes(page))).toEqual([])
  })

  describe.each(["home", "team", "team-settings", "env-values", "settings"] as const)("while %s is selected", (page) => {
    it.each([200, 401])("ignores a late %s app response", async (status) => {
      const pending = pendingResponse()
      const { module, state } = await account(() => pending.promise)
      state.openingView = "shell"
      const opening = module.openConsoleProject()
      expect(state.gate.value).toEqual({ kind: "opening" })

      module.showConsoleAccountPage(page)
      pending.resolve(Response.json(status === 200 ? projectGet : signatureRejection, { status }))
      await opening

      expect(state.gate.value).toEqual({ kind: "home", page })
      expect(state.info.value).toBeUndefined()
      expect(state.navigate).not.toHaveBeenCalled()
    })
  })

  it.each([200, 401])("uses a late %s app response when the user stays on the opening view", async (status) => {
    const pending = pendingResponse()
    const { module, state } = await account(() => pending.promise)
    state.openingView = "shell"
    const opening = module.openConsoleProject()
    expect(state.gate.value).toEqual({ kind: "opening" })

    pending.resolve(Response.json(status === 200 ? projectGet : signatureRejection, { status }))
    await opening

    expect(state.gate.value).toMatchObject(status === 200 ? { kind: "ready" } : {
      kind: "setup", project: linked, problem: { kind: "signed", code: "CONSOLE_KEY_UNKNOWN" },
    })
  })
})

describe("MCP sign-in callback of an account Console", () => {
  const appB = { id: "p-b", url: "https://b.example.com", label: null, publicKey: "b".repeat(43), keyVariable: "VITEHUB_CONSOLE_KEY_CONSOLE_PB" }
  const search = `?code=abc&state=random&iss=${encodeURIComponent("https://auth.example.com")}`
  const connected = { ok: true, value: { id: "mcp_1", auth: "oauth", status: "connected" } }

  afterEach(() => {
    vi.doUnmock("../src/console/runtime/client/account.ts")
  })

  async function boot(team: { teamId: string, projects: unknown[] }, answer: unknown, query = search) {
    const session = { user: { id: "u", name: "Ada", email: "ada@example.com" }, hasEmail: true, teams: [{ id: "t-a", name: "A", slug: "a" }, { id: "t-b", name: "B", slug: "b" }], roles: ["owner"], ...team }
    const calls: Array<{ input: unknown, operation: string, url: string }> = []
    vi.stubGlobal("fetch", operationRpcFetch(async (url: string, init: RequestInit) => {
      if (url === "/api/account") return Response.json(session)
      calls.push({ url: url.slice(0, url.lastIndexOf("/")), ...operationRpcRequest(url, init.body) })
      return Response.json(answer)
    }))
    const switchConsoleTeam = vi.fn(async () => {})
    vi.doMock("../src/console/runtime/client/account.ts", async importOriginal => ({ ...await importOriginal<object>(), switchConsoleTeam }))
    const module = await import("../src/console/runtime/client/project-session.ts")
    const navigate = vi.fn()
    const address = await module.startConsoleAccount({ boot: "app", home: "/", navigate, pageOrigin: "https://console.example.com", pathname: "/mcp-client/callback", search: query, showPath: () => {} })
    return { address, calls, module, navigate, switchConsoleTeam }
  }

  it.each([
    ["a team with a ready app", [appB]],
    ["a team without apps", []],
  ])("finishes a sign-in in %s without a project, then opens the connection", async (_, projects) => {
    const { address, calls, module, navigate, switchConsoleTeam } = await boot({ teamId: "t-b", projects }, connected)
    expect(address).toBe("/mcp-client/callback")
    expect(module.useConsoleProjects().gate.value).toEqual({ kind: "mcp-callback", search })

    await module.finishConsoleMcpSignIn()
    expect(calls).toEqual([{ url: "/api/mcp-client", operation: "mcp-client.complete", input: { code: "abc", iss: "https://auth.example.com", state: "random" } }])
    expect(switchConsoleTeam).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith("/mcp-client?connection=mcp_1"))
  })

  it("returns a sign-in that began in the MCP page of a project to that project, and only to a project of the person", async () => {
    const tab = new Map<string, string>()
    vi.stubGlobal("sessionStorage", { getItem: (key: string) => tab.get(key) ?? null, removeItem: (key: string) => tab.delete(key), setItem: (key: string, value: string) => tab.set(key, value) })
    tab.set("vitehub-console:mcp-return:random", appB.id)
    const first = await boot({ teamId: "t-b", projects: [appB] }, connected)
    await first.module.finishConsoleMcpSignIn()
    await vi.waitFor(() => expect(first.navigate).toHaveBeenCalledWith("/mcp?connection=mcp_1"))
    expect(tab.has("vitehub-console:mcp-return:random")).toBe(false)

    tab.set("vitehub-console:mcp-return:random", "https://evil.example.com")
    const second = await boot({ teamId: "t-b", projects: [appB] }, connected)
    await second.module.finishConsoleMcpSignIn()
    await vi.waitFor(() => expect(second.navigate).toHaveBeenCalledWith("/mcp-client?connection=mcp_1"))
  })

  it("says why the sign-in did not finish, with the way back", async () => {
    const refused = { ok: false, code: "CONSOLE_MCP_AUTHORIZATION_FAILED", message: "This sign-in is not known.", status: 404 }
    const { module, navigate } = await boot({ teamId: "t-b", projects: [appB] }, refused)
    await module.finishConsoleMcpSignIn()
    expect(module.useConsoleProjects().gate.value).toMatchObject({ kind: "mcp-callback", problem: { title: "Couldn't finish the sign-in", message: expect.stringContaining("This sign-in is not known.") } })
    expect(navigate).not.toHaveBeenCalled()
  })
})

describe("embedded Console", () => {
  async function embedded(fetch: (url: string, init: RequestInit) => Promise<Response>) {
    vi.stubGlobal("fetch", operationRpcFetch(fetch))
    const module = await import("../src/console/runtime/client/project-session.ts")
    const state = module.startConsoleProjects({ base: "/portal", home: "/portal/_vitehub/", mode: "embedded", navigate: () => {}, pageOrigin: "https://app.example.com", storage: memoryProjectStorage() })
    return { module, state }
  }

  it("calls its own origin without authorization and opens the app", async () => {
    const fetch = vi.fn(async () => Response.json(projectGet))
    const { module, state } = await embedded(fetch)
    await module.openConsoleProject()
    await module.consoleProjectReady()
    expect(state.gate.value).toEqual({ kind: "ready" })
    expect(state.info.value?.name).toBe("Shop")
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe("/portal/_vitehub/rpc/project.get")
    expect(new Headers(init.headers).has("authorization")).toBe(false)
  })

  it("opens the app when it refuses the call, so its sections show the error", async () => {
    const { module, state } = await embedded(async () => Response.json(signatureRejection, { status: 401 }))
    await module.openConsoleProject()
    expect(state.gate.value).toEqual({ kind: "ready" })
  })
})

describe("remote project links", () => {
  it.each([
    ["", false],
    ["https://app.example.com", false],
    ["https://other.example.com", true],
    ["http://app.example.com", true],
    ["https://app.example.com:8443", true],
  ])("classifies project origin %j against the page origin", (origin, remote) => {
    vi.stubGlobal("location", new URL("https://app.example.com/console/"))
    setConsoleProject({ origin, base: "/portal" })
    expect(isRemoteProject()).toBe(remote)
  })

  it("tells when the Console shows a project on another origin", () => {
    expect(isRemoteProject()).toBe(false)
    setConsoleProject({ origin: "https://app.example.com", base: "/portal" })
    expect(isRemoteProject()).toBe(true)
  })
})
