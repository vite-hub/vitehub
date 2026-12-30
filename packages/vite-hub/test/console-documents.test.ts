import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { ownModule } from "@vite-hub/internal/build/paths"
import { createViteHubConsoleActionError } from "@vite-hub/internal/console"
import { operationAccessAllows, operationSection } from "@vite-hub/internal/operations"
import { github } from "@vite-hub/source"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { historyWorkspace } from "../../content/test/history-workspace.ts"
import { documents as documentCollection } from "../../content/src/collections.ts"
import { defineContent } from "../../content/src/index.ts"
import { contentOperations, installContentModule } from "../../content/src/operations.ts"
import { createContentConsoleActions } from "../../content/src/runtime/console.ts"
import { discoverConsoleBuildCatalog, withConsoleDocumentEditorSections } from "../src/console/build.ts"
import { consoleDocumentEditorSectionIds, describeConsoleDocumentEditors } from "../src/console/contributions.ts"
import { consoleStateKey } from "../src/console/internal.ts"
import { writeConsoleAppModule } from "../src/console/app-module.ts"
import { consoleRpcHeader } from "../src/console/runtime/rpc.ts"
import { insertConsoleSection } from "../src/console/runtime/sections.ts"
import { installConsoleDevelopment } from "../src/console/runtime/server/development.ts"
import { consoleOperationAccess, installConsoleAccess, readConsoleOperationUser, withConsoleAccess } from "../src/console/runtime/server/access.ts"
import { installConsoleDocuments } from "../src/console/runtime/server/documents.ts"
import { installConsoleOperations } from "../src/console/runtime/server/operation-contributions.ts"
import { consoleOperationRegistry, handleConsoleRpcRequest } from "../src/console/runtime/server/rpc.ts"
import { installConsoleSections } from "../src/console/runtime/server/sections.ts"
import { installConsoleDefinitions } from "../src/console/runtime/server/definitions.ts"

import { installViteHubConsoleOperations } from "./support/console-operations.ts"
import { signedConsoleAccess, signedRpcRequest } from "./support/console-signature.ts"
import type { ConsoleDocumentActions } from "../src/console/runtime/server/documents.ts"
import { requestEvent } from "./console-event.ts"
import { generatedModules } from "../src/internal/generated-modules.ts"
import { operationResultOf, operationRpcResponseResult } from "./support/operation-rpc.ts"

const contentConsoleModule = ownModule(new URL("../../content/package.json", import.meta.url).href, "runtime/console")

const policyKey = Symbol.for("vitehub.console.access")
const roots: string[] = []

afterEach(async () => {
  for (const key of [consoleStateKey, policyKey]) {
    Reflect.deleteProperty(globalThis, key)
  }
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vitehub-console-documents-"))
  roots.push(root)
  return root
}

function fakeActions(overrides: Partial<ConsoleDocumentActions> = {}): ConsoleDocumentActions {
  const unused = () => {
    throw new Error("unused")
  }
  return {
    collections: () => [{ access: { publish: true, read: true, write: true }, label: "Posts", name: "posts", path: "posts/**/*.md", schema: { type: "object" } }],
    get: unused,
    list: unused,
    mediaAccess: () => ({ manage: true, read: true, write: true }),
    overview: unused,
    preview: unused,
    publish: unused,
    raw: unused,
    references: unused,
    remove: unused,
    rename: unused,
    resolve: unused,
    restore: unused,
    revisions: unused,
    save: unused,
    schedule: unused,
    search: unused,
    session: unused,
    sessions: unused,
    purge: unused,
    trash: unused,
    unschedule: unused,
    ...overrides,
  }
}

function install(actions: ConsoleDocumentActions, sections: readonly string[] = ["content", "kv"]): void {
  installConsoleSections("/app", sections)
  installConsoleDocuments("/app", { content: { actions: () => actions, load: async () => ({}) } })
  installConsoleDefinitions("/app", { content: { collections: [], kind: "document-editor" } }, [])
}

let signAs: ((request: Request) => Promise<Request>) | undefined

async function call(operation: string, input: Record<string, unknown>, headers: Record<string, string> = {}): Promise<{ body: Record<string, unknown>, status: number }> {
  const unsigned = new Request(`http://localhost/_vitehub/rpc/${operation}`, {
    body: JSON.stringify(input),
    headers: { "content-type": "application/json", [consoleRpcHeader]: "1", ...headers },
    method: "POST",
  })
  const request = signAs ? await signAs(unsigned) : unsigned
  const response = await withConsoleAccess((_event, access) => handleConsoleRpcRequest(request, { access }), { anySection: true })(requestEvent(request, { remoteAddress: "127.0.0.1" }))
  const body: Record<string, unknown> = Object(await operationRpcResponseResult(response))
  return { body, status: response.status }
}

const documents = (action: string, body: unknown, headers?: Record<string, string>) =>
  call("documents.action", { action, body, section: "content" }, headers)

beforeEach(async () => {
  await installViteHubConsoleOperations()
})

describe("Console document editor route", () => {
  it("runs an owner action as the person that the Console signed", async () => {
    const save = vi.fn((input: unknown, context: { user: Record<string, unknown> | null }) => ({ input, user: context.user }))
    const signer = await signedConsoleAccess()
    signAs = request => signer.sign(request, { email: "ada@example.com", id: "ada" })
    try {
      install(fakeActions({ save }))
      const sections = await call("sections.list", {})
      expect(sections.status).toBe(200)
      expect(sections.body.value).not.toHaveProperty("scoped")
      const result = await documents("save", { collection: "posts", id: "hello" })
      expect(result).toEqual({ body: { ok: true, value: { input: { collection: "posts", id: "hello" }, user: { email: "ada@example.com", id: "ada" } } }, status: 200 })
    }
    finally {
      signAs = undefined
      signer.restore()
      installConsoleAccess({ mode: "open" })
    }
  })

  it("lets a checked local developer edit and publish but never gives that grant to an Agent or production request", async ({ onTestFinished }) => {
    const cleanup: Array<() => Promise<void> | void> = []
    const workspace = await historyWorkspace(cleanup)
    const content = defineContent({
      authorize: "console",
      collections: { posts: documentCollection({ path: "posts/*.md", fields: {} }) },
      workspace,
    })
    onTestFinished(async () => {
      await content.dispose()
      for (const dispose of cleanup.reverse()) await dispose()
    })
    installConsoleDevelopment("/app", true)
    installConsoleAccess({ mode: "token" })
    const actions = createContentConsoleActions({ default: content })
    const input = { collection: "posts", id: "hello", body: "Hello", data: {}, ifDigest: null }
    install(fakeActions({ save: (_, context) => actions.save(input, context) }))
    const save = () => documents("save", input)
    await expect(save()).resolves.toMatchObject({ status: 200 })
    const posts = content.collection("posts")
    await expect(posts.get("hello")).resolves.toBeNull()
    const draft = await posts.get("hello", { ref: "draft" })
    const reviewed = { collection: "posts", expect: [{ id: "hello", digest: draft!.digest }] }
    install(fakeActions({ save: (_, context) => actions.save(input, context), publish: (_, context) => actions.publish(reviewed, context) }))
    const publish = () => documents("publish", reviewed)
    installConsoleAccess({ mode: "open", authorize: () => ({ sections: ["content:read", "content:edit"] }) })
    await expect(publish()).resolves.toMatchObject({ status: 403 })
    installConsoleAccess({ mode: "local" })
    const agent = await consoleOperationAccess({ app: { access: { mode: "agent", sections: "all" }, user: null, development: true }, caller: "agent" })
    await expect(content.can({ user: await readConsoleOperationUser(agent), action: "publish", collection: "posts" })).resolves.toBe(false)
    await expect(content.can({ user: { id: "local", name: "You" }, action: "publish", collection: "posts" })).resolves.toBe(false)
    await expect(publish()).resolves.toMatchObject({ status: 200 })
    expect((await posts.get("hello"))?.body).toContain("Hello")
    installConsoleDevelopment("/app", false)
    installConsoleAccess({ mode: "open" })
    await expect(save()).resolves.toMatchObject({ status: 403 })
  })

  it("uses only the signed member's effective Content grant for the console policy", async ({ onTestFinished }) => {
    const content = defineContent({
      authorize: "console",
      collections: { posts: documentCollection({ path: "posts/*.md", fields: {} }) },
      workspace: "site",
    })
    onTestFinished(() => content.dispose())
    const actions = createContentConsoleActions({ default: content })
    install(fakeActions({ get: (_, context) => actions.collections(context) }))
    const signer = await signedConsoleAccess()
    onTestFinished(() => {
      signAs = undefined
      signer.restore()
    })
    const user = { id: "ada", email: "ada@example.com" }
    await expect(content.can({ user, action: "read-draft", collection: "posts" })).resolves.toBe(false)
    const permissions = () => documents("get", { collection: "posts", id: "hello" })
    signAs = request => signer.sign(request)
    await expect(permissions()).resolves.toMatchObject({ body: { value: [] } })
    const sign = (section: string, ...others: string[]) => {
      signAs = async request => signedRpcRequest({
        body: await request.text(), key: signer.key, url: request.url.slice(0, request.url.lastIndexOf("/")), operation: request.url.slice(request.url.lastIndexOf("/") + 1), caller: { via: "console", user, sections: [section, ...others] },
      })
    }
    sign("kv")
    await expect(permissions()).resolves.toMatchObject({ status: 403 })
    sign("content:read")
    const read = { body: { value: [{ access: { read: true, write: false, publish: false } }] } }
    await expect(permissions()).resolves.toMatchObject(read)
    sign("content:edit", "content", "content:read")
    await expect(permissions()).resolves.toMatchObject(read)
    sign("content:edit", "content")
    const edit = { body: { value: [{ access: { read: true, write: true, publish: false } }] } }
    await expect(permissions()).resolves.toMatchObject(edit)
    installConsoleAccess({ mode: "token", authorize: () => ({ sections: ["content:read"] }) })
    await expect(permissions()).resolves.toMatchObject(read)
    sign("content")
    installConsoleAccess({ mode: "token", authorize: () => ({ sections: ["content:edit"] }) })
    await expect(permissions()).resolves.toMatchObject(edit)
    installConsoleAccess({ mode: "token", authorize: () => true })
    await expect(permissions()).resolves.toMatchObject({ body: { value: [{ access: { read: true, write: true, publish: true } }] } })
    installConsoleAccess({ mode: "token", authorize: () => ({ sections: ["content:read"] }) })
    await expect(permissions()).resolves.toMatchObject(read)
  })

  it("lets a draft editor save and preview but never publish through a custom editor", async () => {
    const change = vi.fn(() => "done")
    install(fakeActions({ save: change, remove: change, preview: change, publish: change, schedule: change, unschedule: change }))
    installConsoleAccess({ mode: "open", authorize: () => ({ sections: ["content:edit"] }) })
    await expect(call("definitions.list", { section: "content" })).resolves.toMatchObject({
      body: { value: { collections: [{ access: { read: true, write: true, publish: false } }] } },
    })
    for (const action of ["save", "remove", "preview"]) expect((await documents(action, {})).status).toBe(200)
    for (const action of ["publish", "schedule", "unschedule"]) expect((await documents(action, {})).status).toBe(403)
    expect(change).toHaveBeenCalledTimes(3)
  })

  it("limits the Content operations of a draft editor to reads and draft changes", () => {
    const access = { mode: "token", sections: ["content:read", "content:edit"] } as const
    const changes = contentOperations.filter(operation => operation.kind !== "read" && operationAccessAllows(access, operationSection(operation, {}), operation))
    expect(changes.map(operation => operation.name).sort()).toEqual(["content.rebase", "content.remove", "content.rename", "content.restore", "content.revert", "content.save"])
  })

  it("passes a null user when the access mode has none", async () => {
    installConsoleAccess({ mode: "open" })
    const get = vi.fn((_input: unknown, context: { user: unknown }) => ({ user: context.user }))
    install(fakeActions({ get }))
    await expect(documents("get", { collection: "posts", id: "a" })).resolves.toEqual({ body: { ok: true, value: { user: null } }, status: 200 })
  })

  it("passes the picked tenant to the owner actions and lists the tenants of the user", async () => {
    installConsoleAccess({ mode: "open" })
    const tenantOf = (_input: unknown, context: { tenant?: string }) => context.tenant ?? null
    install(fakeActions({
      collections: context => [{ access: { publish: true, read: true, write: true }, label: context.tenant ?? "base", name: "posts", path: "posts/**/*.md", schema: { type: "object" } }],
      get: tenantOf,
      save: tenantOf,
      tenants: context => context.tenant === undefined ? ["a", "b"] : [],
    }))
    await expect(call("documents.action", { action: "get", body: {}, section: "content", tenant: "a" })).resolves.toMatchObject({ body: { value: "a" } })
    await expect(call("documents.action", { action: "save", section: "content", tenant: "b" })).resolves.toMatchObject({ body: { value: "b" } })
    await expect(documents("save", {})).resolves.toMatchObject({ body: { value: null } })
    await expect(call("definitions.list", { section: "content", tenant: "a" })).resolves.toMatchObject({ body: { value: { collections: [{ label: "a" }], tenants: ["a", "b"] } } })
    await expect(call("definitions.list", { section: "content" })).resolves.toMatchObject({ body: { value: { collections: [{ label: "base" }], tenants: ["a", "b"] } } })
  })

  it("refuses a picked tenant whose content the user cannot read", async ({ onTestFinished }) => {
    const cleanup: Array<() => Promise<void> | void> = []
    const content = defineContent({
      authorize: ({ user, tenant }) => user?.id === `editor-${tenant}`,
      collections: { posts: documentCollection({ path: "posts/*.md", fields: {} }) },
      tenants: true,
      workspace: await historyWorkspace(cleanup),
    })
    onTestFinished(async () => {
      await content.dispose()
      for (const dispose of cleanup.reverse()) await dispose()
    })
    await content.tenant("a").collection("posts").save("hello", { body: "Hello", data: {} })
    await content.tenant("b").collection("posts").save("hello", { body: "Hello", data: {} })
    const signer = await signedConsoleAccess()
    signAs = request => signer.sign(request, { id: "editor-a" })
    onTestFinished(() => {
      signAs = undefined
      signer.restore()
    })
    const actions = createContentConsoleActions({ default: content })
    install(fakeActions({
      collections: context => actions.collections(context),
      list: (_, context) => actions.list({ collection: "posts" }, context),
      tenants: context => actions.tenants?.(context) ?? [],
    }))
    const list = (tenant: string) => call("documents.action", { action: "list", body: {}, section: "content", tenant })
    await expect(list("a")).resolves.toMatchObject({ body: { value: { items: [{ id: "hello" }] } }, status: 200 })
    await expect(list("b")).resolves.toMatchObject({ body: { ok: false, code: "CONTENT_FORBIDDEN" }, status: 403 })
    await expect(call("definitions.list", { section: "content", tenant: "b" })).resolves.toMatchObject({ status: 403 })
    await expect(call("definitions.list", { section: "content" })).resolves.toMatchObject({ body: { value: { collections: [], tenants: ["a"] } } })
  })

  it("returns 403 when the access scope leaves out the document section", async () => {
    installConsoleAccess({ authorize: () => ({ sections: ["kv"] }), mode: "open" })
    const save = vi.fn()
    install(fakeActions({ save }))
    await expect(documents("save", {})).resolves.toMatchObject({ body: { ok: false, status: 403 }, status: 403 })
    await expect(call("definitions.list", { section: "content" })).resolves.toMatchObject({ status: 403 })
    expect(save).not.toHaveBeenCalled()
  })

  it("serves only Content to an access scoped to Content", async () => {
    installConsoleAccess({ authorize: () => ({ sections: ["content"] }), mode: "open" })
    install(fakeActions({ list: () => ({ changes: [], items: [], nextCursor: null, states: { changed: 0, deleted: 0, draft: 0, published: 0 }, total: 0 }) }))
    await expect(documents("list", { collection: "posts" })).resolves.toMatchObject({ status: 200 })
    await expect(call("sections.list", {})).resolves.toMatchObject({ body: { value: { scoped: true, sections: ["content"] } } })
    for (const method of ["agents.list", "env.get"]) {
      await expect(call(method, {}), method).resolves.toMatchObject({ status: 403 })
    }
    await expect(call("definitions.list", { section: "kv" })).resolves.toMatchObject({ status: 403 })
  })

  it("limits the editor to the section grant without changing the owner policy", async () => {
    const collections = await fakeActions().collections({ user: null })
    install(fakeActions({ collections: () => collections }))
    for (const writable of [false, true]) {
      installConsoleAccess({ authorize: () => ({ sections: [writable ? "content" : "content:read"] }), mode: "open" })
      await expect(call("definitions.list", { section: "content" })).resolves.toMatchObject({
        body: { value: { collections: [{ access: { read: true, write: writable, publish: writable } }] } },
      })
    }
  })

  it("tells the client which visible sections it may only read", async () => {
    install(fakeActions())
    installConsoleAccess({ authorize: () => ({ sections: ["content", "kv:read", "blob:read", "blob"] }), mode: "open" })
    await expect(call("sections.list", {})).resolves.toMatchObject({ body: { value: { readOnly: ["kv"], scoped: true } } })
    installConsoleAccess({ authorize: () => true, mode: "open" })
    expect((await call("sections.list", {})).body.value).not.toHaveProperty("readOnly")
  })

  it("requires a write grant to acquire or take over an edit lease", async () => {
    const session = vi.fn(() => ({ available: true }))
    install(fakeActions({ session }))
    const input = { collection: "posts", id: "hello", session: "viewer" }
    const agent = async (action: string) => operationResultOf(await consoleOperationRegistry().call("documents.action", { action: "session", body: { ...input, action }, section: "content" }, {
      app: { access: { mode: "agent", sections: "all" }, user: { id: "viewer" } }, caller: "agent",
    }))

    installConsoleAccess({ authorize: () => ({ sections: ["content:read"] }), mode: "open" })
    for (const action of ["report", "release"]) {
      await expect(documents("session", { ...input, action })).resolves.toMatchObject({ status: 200 })
      await expect(agent(action)).resolves.toMatchObject({ ok: true })
    }
    session.mockClear()
    for (const action of ["acquire", "takeover"]) {
      await expect(documents("session", { ...input, action })).resolves.toMatchObject({ status: 403 })
      await expect(agent(action)).resolves.toMatchObject({ ok: false, status: 403 })
    }
    expect(session).not.toHaveBeenCalled()

    installConsoleAccess({ authorize: () => ({ sections: ["content"] }), mode: "open" })
    for (const action of ["acquire", "takeover"]) {
      await expect(documents("session", { ...input, action })).resolves.toMatchObject({ status: 200 })
      await expect(agent(action)).resolves.toMatchObject({ ok: true })
    }
    expect(session).toHaveBeenCalledTimes(4)
  })

  it("serves the dashboard and search actions of every section page with the section access", async () => {
    installConsoleAccess({ authorize: () => ({ sections: ["content"] }), mode: "open" })
    const overview = vi.fn(() => ({ activity: [], collections: [] }))
    const search = vi.fn((input: unknown) => ({ items: [], input }))
    install(fakeActions({ overview, search }))
    await expect(documents("overview", {})).resolves.toEqual({ body: { ok: true, value: { activity: [], collections: [] } }, status: 200 })
    await expect(documents("search", { query: "launch" })).resolves.toMatchObject({ body: { ok: true, value: { input: { query: "launch" } } }, status: 200 })

    installConsoleAccess({ authorize: () => ({ sections: ["kv"] }), mode: "open" })
    await expect(documents("overview", {})).resolves.toMatchObject({ status: 403 })
    await expect(documents("search", { query: "launch" })).resolves.toMatchObject({ status: 403 })
    expect(overview).toHaveBeenCalledOnce()
    expect(search).toHaveBeenCalledOnce()
  })

  it("reads the collections that the owner allows through the definitions route", async () => {
    installConsoleAccess({ mode: "open" })
    install(fakeActions())
    await expect(call("definitions.list", { section: "content" })).resolves.toMatchObject({
      body: { ok: true, value: { collections: [{ name: "posts" }], kind: "document-editor", section: "content" } },
      status: 200,
    })
  })

  it("merges the build-time and runtime setup hints of the owner", async () => {
    installConsoleAccess({ mode: "open" })
    installConsoleSections("/app", ["content"])
    installConsoleDocuments("/app", { content: { actions: () => fakeActions({ collections: () => [], setup: () => ({ access: { message: "Add `authorize`.", docs: "https://vitehub.dev/docs/content/configure#access" } }) }), load: async () => ({}) } })
    installConsoleDefinitions("/app", { content: { collections: [], kind: "document-editor", setup: { schedule: { message: "Add a runner." } } } }, [])
    await expect(call("definitions.list", { section: "content" })).resolves.toMatchObject({
      body: { ok: true, value: { collections: [], kind: "document-editor", section: "content", setup: { access: { message: "Add `authorize`.", docs: "https://vitehub.dev/docs/content/configure#access" }, schedule: { message: "Add a runner." } } } },
      status: 200,
    })
  })

  it("returns owner failures with their code and details", async () => {
    installConsoleAccess({ mode: "open" })
    install(fakeActions({
      save: () => {
        throw createViteHubConsoleActionError({ code: "CONTENT_INVALID", details: { issues: [{ field: "title", message: "Required", path: [] }] }, message: "Some fields are invalid.", status: 422 })
      },
      remove: () => {
        throw createViteHubConsoleActionError({ code: "WORKSPACE_CONFLICT", details: { actual: "b", expected: "a" }, message: "Changed.", status: 409 })
      },
      publish: () => {
        throw createViteHubConsoleActionError({ code: "CONTENT_FORBIDDEN", message: "You cannot publish this collection.", status: 403 })
      },
    }))
    await expect(documents("save", {})).resolves.toEqual({
      body: { code: "CONTENT_INVALID", details: { issues: [{ field: "title", message: "Required", path: [] }] }, message: "Some fields are invalid.", ok: false, status: 422 },
      status: 422,
    })
    await expect(documents("remove", {})).resolves.toMatchObject({ body: { code: "WORKSPACE_CONFLICT", details: { actual: "b", expected: "a" } }, status: 409 })
    await expect(documents("publish", {})).resolves.toMatchObject({ body: { code: "CONTENT_FORBIDDEN", message: "You cannot publish this collection." }, status: 403 })
  })

  it("hides other action errors behind a fixed 500", async () => {
    installConsoleAccess({ mode: "open" })
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined)
    install(fakeActions({
      get: () => {
        throw Object.assign(new Error("secret database path /var/app.db"), { code: "SECRET", details: { leak: true } })
      },
    }))
    const result = await documents("get", {})
    expect(result).toEqual({ body: { code: "CONSOLE_REQUEST_FAILED", docs: expect.any(String), fix: expect.any(String), message: "The document action failed. Check the server log.", ok: false, status: 500 }, status: 500 })
    expect(log).toHaveBeenCalled()
  })

  it("rejects unknown actions and sections that are not installed", async () => {
    installConsoleAccess({ mode: "open" })
    install(fakeActions())
    await expect(documents("collections", {})).resolves.toMatchObject({ status: 400 })
    await expect(documents("mediaAccess", {})).resolves.toMatchObject({ status: 400 })
    await expect(call("documents.action", { action: "get", body: {}, section: "kv" })).resolves.toMatchObject({ status: 404 })
  })

  it("reports a module that fails to load as unavailable and retries it", async () => {
    installConsoleAccess({ mode: "open" })
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    installConsoleSections("/app", ["content"])
    let attempts = 0
    installConsoleDocuments("/app", {
      content: {
        actions: () => fakeActions({ get: () => ({ ok: attempts }) }),
        load: async () => {
          attempts++
          if (attempts === 1) throw new Error("syntax error in server/content.ts")
          return {}
        },
      },
    })
    await expect(documents("get", {})).resolves.toMatchObject({ body: { message: "The document editor is unavailable. Check the server log." }, status: 503 })
    await expect(documents("get", {})).resolves.toEqual({ body: { ok: true, value: { ok: 2 } }, status: 200 })
  })

  it("accepts a document body larger than the ordinary request limit", async () => {
    installConsoleAccess({ mode: "open" })
    const save = vi.fn((input: { body: string }) => ({ length: input.body.length }))
    install(fakeActions({ save: save as never }))
    const body = "x".repeat(200 * 1024)
    await expect(documents("save", { body })).resolves.toEqual({ body: { ok: true, value: { length: body.length } }, status: 200 })
    await expect(call("env.get", { search: "x".repeat(200 * 1024) })).resolves.toMatchObject({ status: 413 })
  })
})

describe("Console document editor discovery", () => {
  it("adds the Content section when server/content.ts defines document collections", async () => {
    const root = await temporaryRoot()
    const empty = await discoverConsoleBuildCatalog({ discoveryRoot: root, projectRoot: root, sections: ["kv"] })
    expect(empty.documents).toEqual({})
    expect(withConsoleDocumentEditorSections(["kv"], empty)).toEqual(["kv"])

    await mkdir(join(root, "server"), { recursive: true })
    await writeFile(join(root, "server/content.ts"), `import { defineContent } from "vite-hub/content"\nexport default defineContent({ source: "content" })\n`)
    const sourcesOnly = await discoverConsoleBuildCatalog({ discoveryRoot: root, projectRoot: root, sections: ["kv"] })
    expect(sourcesOnly.documents).toEqual({})

    await writeFile(join(root, "server/content.ts"), `import { defineContent } from "vite-hub/content"\nimport { documents } from "vite-hub/content/collections"\nexport default defineContent({ workspace: "site", collections: { posts: documents({ path: "posts/*.md", fields: {} }) } })\n`)
    const catalog = await discoverConsoleBuildCatalog({ discoveryRoot: root, projectRoot: root, sections: ["env", "kv"] })
    expect(catalog.documents).toEqual({ content: join(root, "server/content.ts") })
    expect(catalog.content.content).toEqual({ collections: [], kind: "document-editor", setup: { schedule: expect.objectContaining({ message: expect.stringContaining("Enable Schedule") }) } })
    expect(withConsoleDocumentEditorSections(["env", "kv"], catalog)).toEqual(["content", "env", "kv"])
    expect(consoleDocumentEditorSectionIds).toEqual(["content"])
  })

  it("adds the Content route for GitHub Sources and reads their heads with a read grant", async () => {
    const root = await temporaryRoot()
    const entry = join(root, "server/content.ts")
    const plugin = join(root, "console.mjs")
    await mkdir(join(root, "server"), { recursive: true })
    await writeFile(entry, `import { defineContent } from "vite-hub/content"\nimport { github } from "vite-hub/source"\nexport default defineContent({ access: "public", sources: { docs: github({ repo: "acme/docs", ref: "main" }) } })\n`)
    const catalog = await discoverConsoleBuildCatalog({ discoveryRoot: root, projectRoot: root, sections: ["kv"] })
    const sections = withConsoleDocumentEditorSections(["kv"], catalog)
    expect(sections).toEqual(["content", "kv"])
    expect(catalog.content.content).toMatchObject({ setup: { sourceHeadsOnly: true } })

    await writeConsoleAppModule({ file: plugin, projectRoot: root, sections, catalog, blobStores: [] })
    const generated = await readFile(plugin, "utf8")
    expect(generated).toContain(`installConsoleDocuments(${JSON.stringify(root)}, { "content": { loadActions: async () => { const { createContentConsoleActions: vitehubConsoleDocumentActions0 } = await import(${JSON.stringify(contentConsoleModule)}).then(({ createContentConsoleActions }) => ({ createContentConsoleActions })); return vitehubConsoleDocumentActions0 }, load: () => import(${JSON.stringify(pathToFileURL(entry).href)}) } })`)

    vi.stubEnv("VITEHUB_GITHUB_TOKEN", "")
    const content = defineContent({ access: "public", sources: { docs: github({ repo: "acme/docs", ref: "main" }) }, logger: false })
    try {
      installConsoleAccess({ mode: "open", authorize: () => ({ sections: ["content:read"] }) })
      installConsoleSections(root, sections)
      installConsoleDocuments(root, {
        content: {
          actions(module) {
            const actions = createContentConsoleActions(module)
            return fakeActions({ overview: (_input, context) => actions.overview({}, context) })
          },
          load: async () => ({ default: content }),
        },
      })
      installContentModule(async () => ({ default: content }))
      await installViteHubConsoleOperations([{ operations: contentOperations }])
      await expect(call("content.head", {})).resolves.toMatchObject({ status: 200, body: { ok: true, value: { heads: [{ source: "docs", live: false }] } } })
      await expect(documents("overview", {})).resolves.toMatchObject({ status: 200, body: { ok: true, value: { activity: [], collections: [] } } })
    }
    finally {
      installConsoleOperations()
      Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module"))
      vi.unstubAllEnvs()
      await content.dispose()
    }
  })

  it("reads whether a Schedule Definition runs scheduled Content publishes", async () => {
    const root = await temporaryRoot()
    await mkdir(join(root, "server/schedules"), { recursive: true })
    await writeFile(join(root, "server/content.ts"), `import { defineContent } from "vite-hub/content"\nimport { documents } from "vite-hub/content/collections"\nexport default defineContent({ workspace: "site", collections: { posts: documents({ path: "posts/*.md", fields: {} }) } })\n`)
    await writeFile(join(root, "server/schedules/cleanup.ts"), `import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ cron: "0 * * * *", run: () => {} })\n`)
    const without = await discoverConsoleBuildCatalog({ discoveryRoot: root, projectRoot: root, sections: ["schedules"] })
    expect(without.content.content).toMatchObject({ setup: { schedule: { message: "Nothing publishes scheduled documents. Add a Schedule Definition that calls `content.publishDue()`." } } })

    await writeFile(join(root, "server/schedules/content-publish.ts"), `import { defineSchedule } from "vite-hub/schedule"\nimport content from "../content"\nexport default defineSchedule({ cron: "* * * * *", run: () => content.publishDue() })\n`)
    const withRunner = await discoverConsoleBuildCatalog({ discoveryRoot: root, projectRoot: root, sections: ["schedules"] })
    expect(withRunner.content.content).toEqual({ collections: [], kind: "document-editor" })
  })

  it("leads its navigation group", () => {
    expect(insertConsoleSection(["agents", "blob", "kv"], "content")).toEqual(["content", "agents", "blob", "kv"])
    expect(insertConsoleSection(["agents"], "content")).toEqual(["content", "agents"])
    expect(insertConsoleSection(["content", "kv"], "content")).toEqual(["content", "kv"])
  })

  it("imports the owner actions and loads the application module on first use", async () => {
    const root = await temporaryRoot()
    const plugin = join(root, "console.mjs")
    const entry = join(root, "server/content.ts")
    await writeConsoleAppModule({ file: plugin, projectRoot: root, sections: ["kv"], catalog: { agents: [], content: { content: { collections: [], kind: "document-editor" } }, documents: { content: entry } }, blobStores: [] })
    const source = await readFile(plugin, "utf8")

    expect(describeConsoleDocumentEditors(["content"], { content: entry })).toEqual([
      { entry, export: "createContentConsoleActions", module: contentConsoleModule, section: "content" },
    ])
    expect(source).not.toMatch(/^import .*documents/m)
    expect(source).not.toMatch(/^import .*createContentConsoleActions/m)
    expect(source).toContain(`import(${JSON.stringify(generatedModules.consoleDocuments)})`)
    expect(source).toContain(`import(${JSON.stringify(contentConsoleModule)})`)
    expect(source).toContain(`installConsoleDocuments(${JSON.stringify(root)}, { "content": { loadActions: async () => { const { createContentConsoleActions: vitehubConsoleDocumentActions0 } = await import(${JSON.stringify(contentConsoleModule)}).then(({ createContentConsoleActions }) => ({ createContentConsoleActions })); return vitehubConsoleDocumentActions0 }, load: () => import(${JSON.stringify(pathToFileURL(entry).href)}) } })`)
    expect(source).toContain(`installConsoleSections(${JSON.stringify(root)}, ["content","kv"])`)
    expect(source).toContain(`"id":"content"`)

    await writeConsoleAppModule({ file: plugin, projectRoot: root, sections: ["kv"], catalog: { agents: [], content: {} }, blobStores: [] })
    const without = await readFile(plugin, "utf8")
    expect(without).not.toContain("installConsoleDocuments")
    expect(without).toContain(`installConsoleSections(${JSON.stringify(root)}, ["kv"])`)
  })
})

describe("Console access user", () => {
  it("reads the signed person, and never the user of an access that the check did not create", async () => {
    const signer = await signedConsoleAccess()
    try {
      const { readConsoleAccessUser } = await import("../src/console/runtime/server/access.ts")
      const request = await signer.sign(new Request("http://localhost/_vitehub/rpc/sections.list", { body: "{}", method: "POST" }), { id: "ada" })
      const route = withConsoleAccess(async (_event, access) => readConsoleAccessUser(access), { anySection: true })
      await expect(route(requestEvent(request))).resolves.toEqual({ id: "ada" })
      expect(readConsoleAccessUser(Object.freeze({ mode: "token", sections: "all", user: { id: "forged" } }) as never)).toBeUndefined()
    }
    finally {
      signer.restore()
      installConsoleAccess({ mode: "open" })
    }
  })
})
