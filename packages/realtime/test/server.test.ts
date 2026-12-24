import { runInNewContext } from "node:vm"

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"
import { yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap"
import type { JSONContent } from "@tiptap/core"
import { marked } from "marked"
import * as decoding from "lib0/decoding"
import * as awarenessProtocol from "y-protocols/awareness"
import * as Y from "yjs"
import { ViteHubError } from "@vite-hub/runtime"

import { createRealtimeHandler } from "../src/internal/server.ts"
import { workspaceDocument } from "../src/server.ts"
import { applyRealtimeAwarenessUpdate, applyRealtimeSyncMessage, assertRealtimeRoomStateQuota, bindAwarenessIdentity, claimAwarenessClientIds, compactRealtimeAwareness, containsRealtimeState, createRealtimeYDoc, diffRealtimeYDoc, encodeAwarenessState, encodeSyncStep1, encodeSyncUpdate, readRealtimeRequestState, readRealtimeWorkspaceDocument, readRealtimeYDoc, realtimeRoomKey, restoreRealtimeDocument } from "../src/internal/server.ts"
import { workspaceDocument as packagedWorkspaceDocument } from "../dist/server.js"
import { realtimeMarkdownEditor } from "../src/editor.ts"
import { resolveRealtimeApplicationPath } from "../src/application-path.ts"
import { readAwarenessClientIds } from "../src/awareness.ts"
import { decodeWorkspaceChange, encodeWorkspaceChange, messageAwareness } from "../src/protocol.ts"
import type { RealtimeAuthorizeContext } from "../src/types.ts"
import { createMemoryAdapter, createStubEditor, createTestServer, nativeSqlCarrier, settle } from "./harness.ts"

const serverMocks = vi.hoisted(() => ({
  assertAuthOrigin: vi.fn(),
  getSession: vi.fn(),
  invalidateWorkspaceStore: vi.fn(),
  resolveWorkspaceStoreTarget: vi.fn(),
  openWorkspaceFiles: vi.fn(),
}))

vi.mock("@vite-hub/auth/internal/server", () => ({
  assertAuthOrigin: serverMocks.assertAuthOrigin,
}))

vi.mock("@vite-hub/workspace/internal/files", async (importOriginal) => ({
  ...await importOriginal<typeof import("@vite-hub/workspace/internal/files")>(),
  invalidateWorkspaceStore: serverMocks.invalidateWorkspaceStore,
  resolveWorkspaceStoreTarget: serverMocks.resolveWorkspaceStoreTarget,
  openWorkspaceFiles: serverMocks.openWorkspaceFiles,
}))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

beforeEach(() => {
  serverMocks.assertAuthOrigin.mockReset().mockResolvedValue({ api: { getSession: serverMocks.getSession } })
  serverMocks.getSession.mockReset()
  serverMocks.invalidateWorkspaceStore.mockReset().mockResolvedValue(undefined)
  serverMocks.resolveWorkspaceStoreTarget.mockReset().mockResolvedValue(undefined)
  serverMocks.openWorkspaceFiles.mockReset()
})

function realtimeRegistry(options: { authorize?: true | ((context: { user: unknown }) => boolean), checkpoint?: boolean, persistence?: false } = {}) {
  const definition = {
    ...options.authorize ? { authorize: options.authorize } : { access: "public" },
    document: { workspace: "test" },
    history: options.checkpoint ? { checkpoint: true } : undefined,
    persistence: options.persistence,
  }
  return {
    docs: async () => ({ default: definition }),
  } as never
}

const markdownToYDoc = (markdown: string) => createRealtimeYDoc(realtimeMarkdownEditor, { body: markdown })
const yDocToMarkdown = async (document: Y.Doc) => (await readRealtimeYDoc(realtimeMarkdownEditor, document)).body

const DOC_URL = "https://example.com/_vitehub/realtime/docs/page.md"
const WORKSPACE_EVENTS_URL = "https://example.com/_vitehub/realtime/docs/%40workspace?workspace=events"

function trackDoc(document = new Y.Doc()) {
  onTestFinished(() => {
    document.destroy()
  })
  return document
}

async function trackedMarkdownDoc(markdown: string) {
  return trackDoc(await markdownToYDoc(markdown))
}

function createTrackedAwareness(options: { clientID?: number, state?: unknown } = {}) {
  const document = trackDoc()
  if (options.clientID !== undefined) document.clientID = options.clientID
  const awareness = new awarenessProtocol.Awareness(document)
  onTestFinished(() => {
    awareness.destroy()
  })
  if ("state" in options) awareness.setLocalState(options.state as never)
  return { awareness, document }
}

function docUpdateBuffer(document: Y.Doc) {
  return Uint8Array.from(Y.encodeStateAsUpdate(document)).buffer
}

function workspaceFacade(fs: Record<string, unknown>, capabilities = { conditionalWrites: true }) {
  return { capabilities: vi.fn().mockResolvedValue(capabilities), fs }
}

function mockWorkspaceFile(
  content: string,
  options: {
    conditionalWrites?: boolean
    digest?: string
    readFile?: ReturnType<typeof vi.fn>
    writeFile?: ReturnType<typeof vi.fn>
  } = {},
) {
  const readFile = options.readFile ?? vi.fn().mockResolvedValue(content)
  const writeFile = options.writeFile ?? vi.fn()
  serverMocks.openWorkspaceFiles.mockReturnValue(workspaceFacade({
    exists: vi.fn().mockResolvedValue(true),
    readFile,
    stat: vi.fn().mockResolvedValue(options.digest === undefined ? undefined : { digest: options.digest }),
    writeFile,
  }, { conditionalWrites: options.conditionalWrites ?? true }))
  return { readFile, writeFile }
}

function runtimeRequest(url: string, runtime: unknown) {
  const request = new Request(url, {
    headers: { upgrade: "websocket" },
  }) as Request & { runtime?: unknown }
  request.runtime = runtime
  return request
}

function sqlExecSpy() {
  return vi.fn(() => ({ toArray: () => [] }))
}

async function fetchRuntimeSocket(runtime: unknown, url = DOC_URL) {
  mockEmptyWorkspace()
  return await createRealtimeHandler(realtimeRegistry()).fetch(runtimeRequest(url, runtime)) as Response & { crossws?: unknown }
}

function mockEmptyWorkspace(options: { conditionalWrites?: boolean, writeFile?: ReturnType<typeof vi.fn> } = {}) {
  const writeFile = options.writeFile ?? vi.fn()
  serverMocks.openWorkspaceFiles.mockReturnValue(workspaceFacade({
    exists: vi.fn().mockResolvedValue(false),
    readFile: vi.fn(),
    stat: vi.fn().mockResolvedValue(undefined),
    writeFile,
  }, { conditionalWrites: options.conditionalWrites ?? true }))
  return { writeFile }
}

type SocketResponse = Response & {
  crossws: { close(peer: object): void, message(peer: object, message: object): void, open(peer: object): void, upgrade?: () => Response }
}

function openSocket(handler: ReturnType<typeof createRealtimeHandler>, url: string, headers: Record<string, string> = {}) {
  return handler.fetch(new Request(url, {
    headers: { upgrade: "websocket", ...headers },
  })) as Promise<SocketResponse>
}

function createPeer() {
  return { close: vi.fn(), publish: vi.fn(), send: vi.fn(), subscribe: vi.fn(), unsubscribe: vi.fn() }
}

function createInheritedPublishPeer(publish: ReturnType<typeof vi.fn>) {
  return Object.assign(Object.create({ publish }), {
    close: vi.fn(),
    send: vi.fn(),
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
  })
}

function sendFrame(response: SocketResponse, peer: object, bytes: Uint8Array) {
  response.crossws.message(peer, { uint8Array: () => bytes })
}

async function openEmptyRoom(url = DOC_URL, options: { headers?: Record<string, string>, openPeer?: boolean, registry?: Parameters<typeof realtimeRegistry>[0] } = {}) {
  mockEmptyWorkspace()
  const handler = createRealtimeHandler(realtimeRegistry(options.registry))
  const response = await openSocket(handler, url, options.headers)
  const peer = createPeer()
  if (options.openPeer !== false) response.crossws.open(peer)
  return { handler, peer, response }
}

function postDocument(
  handler: ReturnType<typeof createRealtimeHandler>,
  url: string,
  options: { body?: BodyInit, headers?: Record<string, string>, runtime?: unknown } = {},
) {
  const request = new Request(url, {
    body: options.body,
    headers: options.headers,
    method: "POST",
  })
  if (options.runtime !== undefined) Object.assign(request, { runtime: options.runtime })
  return handler.fetch(request)
}

function streamRequest(chunk: unknown) {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(chunk)
      controller.close()
    },
  })
  return new Request("https://example.com", { body, duplex: "half", method: "POST" } as RequestInit)
}

describe("realtime server handler", () => {
  it("refuses notice subscriptions to document rooms before loading the document", async () => {
    const handler = createRealtimeHandler(realtimeRegistry())
    const response = await openSocket(handler, "https://example.com/_vitehub/realtime/docs/page.md?notices=1")

    expect(response.status).toBe(400)
    expect(serverMocks.openWorkspaceFiles).not.toHaveBeenCalled()
  })

  it.each(["", "/portal", "/nested/portal"])("accepts document and event connections below app base %s", async (base) => {
    mockEmptyWorkspace()
    const handler = createRealtimeHandler(realtimeRegistry())
    for (const room of ["page.md", "%40workspace?workspace=events", "docs/_vitehub/realtime/page.md"]) {
      const response = await openSocket(handler, `https://example.com${base}/_vitehub/realtime/docs/${room}`)
      expect(response.status).toBe(426)
      expect(response.crossws).toBeDefined()
    }
  })

  it("rejects malformed encoded room paths", async () => {
    const handler = createRealtimeHandler(realtimeRegistry())

    const response = await openSocket(handler, "https://example.com/_vitehub/realtime/docs/%E0%A4%A")

    expect(response.status).toBe(400)
  })

  it.each(["%2e%2e%2fsecret", ".vitehub/secret", "docs%5csecret.md"])("rejects unsafe Workspace room path %s", async (path) => {
    const handler = createRealtimeHandler(realtimeRegistry())

    const response = await openSocket(handler, `https://example.com/_vitehub/realtime/docs/${path}`)

    expect(response.status).toBe(400)
  })

  it("ignores inherited realtime registry entries", async () => {
    const handler = createRealtimeHandler(realtimeRegistry())

    const response = await openSocket(handler, "https://example.com/_vitehub/realtime/constructor/page.md")

    expect(response.status).toBe(404)
  })

  it("ignores inherited Cloudflare storage contexts", async () => {
    const exec = sqlExecSpy()
    const context = Object.create({ storage: { sql: { exec } } })

    const response = await fetchRuntimeSocket({ cloudflare: { env: {}, context } })

    expect(response.crossws).toBeDefined()
    expect(exec).not.toHaveBeenCalled()
  })

  it("rejects an inherited data SQL descriptor", async () => {
    const exec = sqlExecSpy()

    await fetchRuntimeSocket(
      { cloudflare: { context: { storage: Object.create({ sql: nativeSqlCarrier(exec) }) } } },
      "https://example.com/_vitehub/realtime/docs/inherited.md",
    )

    expect(exec).not.toHaveBeenCalled()
  })

  it.each(["method", "getter"])("ignores fabricated inherited SQL %s", async (kind) => {
    const exec = sqlExecSpy()
    const getter = vi.fn(() => exec)
    const prototype = Object.defineProperty({}, "exec", kind === "getter" ? { get: getter } : { value: exec })
    const sql = Object.create(prototype)

    const response = await fetchRuntimeSocket({ cloudflare: { env: {}, context: { storage: { sql } } } })

    expect(response.crossws).toBeDefined()
    expect(exec).not.toHaveBeenCalled()
    expect(getter).not.toHaveBeenCalled()
  })

  it("rejects an unrelated native sql accessor", async () => {
    const exec = sqlExecSpy()
    const storagePrototype = Object.create(null)
    Object.defineProperty(storagePrototype, "exec", { value: exec })
    Object.defineProperty(storagePrototype, "sql", Object.getOwnPropertyDescriptor(Object.prototype, "__proto__")!)
    const storage = Object.create(storagePrototype)

    const response = await fetchRuntimeSocket({ cloudflare: { env: {}, context: { storage } } })

    expect(response.crossws).toBeDefined()
    expect(exec).not.toHaveBeenCalled()
  })

  it.each(["method", "getter"])("ignores polluted Object.prototype SQL %s", async (kind) => {
    const exec = sqlExecSpy()
    const getter = vi.fn(() => exec)
    const previous = Object.getOwnPropertyDescriptor(Object.prototype, "exec")
    Object.defineProperty(Object.prototype, "exec", {
      configurable: true,
      ...kind === "getter" ? { get: getter } : { value: exec },
    })
    try {
      const response = await fetchRuntimeSocket({ cloudflare: { env: {}, context: { storage: { sql: {} } } } })

      expect(response.crossws).toBeDefined()
      expect(exec).not.toHaveBeenCalled()
      expect(getter).not.toHaveBeenCalled()
    }
    finally {
      if (previous) Object.defineProperty(Object.prototype, "exec", previous)
      else Reflect.deleteProperty(Object.prototype, "exec")
    }
  })

  it("rejects unauthenticated definitions before opening a room", async () => {
    serverMocks.getSession.mockResolvedValue(null)
    const handler = createRealtimeHandler(realtimeRegistry({ authorize: true }))

    const response = await postDocument(handler, `${DOC_URL}?history=checkpoint`, { headers: { origin: "https://example.com" } })

    expect(response.status).toBe(401)
    expect(serverMocks.openWorkspaceFiles).not.toHaveBeenCalled()
  })

  it("gives an authorize() callback the Auth session user of a same-origin request, and answers 401 when it denies a signed-out caller", async () => {
    mockEmptyWorkspace()
    const authorize = vi.fn(({ user }: { user: unknown }) => user !== null)
    const handler = createRealtimeHandler(realtimeRegistry({ authorize }))
    const refresh = (headers?: Record<string, string>) => postDocument(handler, `${DOC_URL}?document=refresh`, { headers })

    serverMocks.getSession.mockResolvedValue(null)
    expect((await refresh({ origin: "https://example.com" })).status).toBe(401)
    expect(authorize).toHaveBeenLastCalledWith(expect.objectContaining({ user: null }))

    serverMocks.getSession.mockResolvedValue({ user: { id: "ana" } })
    expect((await refresh({ origin: "https://example.com" })).status).toBe(200)
    expect(authorize).toHaveBeenLastCalledWith(expect.objectContaining({ user: { id: "ana" } }))

    serverMocks.assertAuthOrigin.mockClear()
    const server = await refresh()
    expect(server.status).toBe(401)
    expect(serverMocks.assertAuthOrigin).not.toHaveBeenCalled()
  })

  it("gives authorize() every field of the Auth session user on a socket, and keeps only public fields in the room", async () => {
    serverMocks.getSession.mockResolvedValue({ user: { email: "ana@example.com", emailVerified: true, id: "ana", image: null, name: "Ana", role: "user,owner" } })
    const memory = createMemoryAdapter({ page: { body: "Start" } })
    const hold = vi.fn(async () => {})
    const authorize = vi.fn(({ mode, user }: RealtimeAuthorizeContext) => mode === "read" || (user?.image === null && "role" in user && user.role === "user,owner"))
    const server = createTestServer({ authorize, document: Object.assign(memory.adapter, { hold }), editor: createStubEditor().editor })

    const client = await server.connect("page", { headers: { origin: "https://example.com" } })
    await settle()

    expect(client.controls[0]).toMatchObject({ type: "session", access: "write" })
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({
      mode: "write",
      user: { email: "ana@example.com", emailVerified: true, id: "ana", image: null, name: "Ana", role: "user,owner" },
    }))
    expect(hold).toHaveBeenLastCalledWith(expect.anything(), { users: [{ email: "ana@example.com", id: "ana", name: "Ana" }] })
    client.close()
  })

  it("passes the custom identity unchanged to authorize()", async () => {
    const identity = { createdAt: "2026-01-01T00:00:00Z", id: "member", name: "" }
    const authorize = vi.fn(({ user }: RealtimeAuthorizeContext) => user === identity)
    const server = createTestServer({ authorize, document: false, identify: () => identity })

    const client = await server.connect("page")

    expect(authorize.mock.calls[0]?.[0].user).toBe(identity)
    client.close()
  })

  it("does not read the Auth session for an origin accepted by origins()", async () => {
    serverMocks.getSession.mockResolvedValue({ user: { id: "ana" } })
    const authorize = vi.fn(() => false)
    const handler = createRealtimeHandler({
      docs: async () => ({ default: { authorize, document: { workspace: "test" }, origins: () => true } }),
    } as never)

    const response = await handler.fetch(new Request("https://example.com/_vitehub/realtime/docs/page.md?document=refresh", {
      headers: { origin: "https://embed.example" },
      method: "POST",
    }))

    expect(response.status).toBe(401)
    expect(serverMocks.assertAuthOrigin).not.toHaveBeenCalled()
    expect(serverMocks.getSession).not.toHaveBeenCalled()
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ user: null }))
  })

  it("uses the Auth Definition trusted-origin policy", async () => {
    serverMocks.getSession.mockResolvedValue({ user: { id: "user" } })
    mockEmptyWorkspace()
    const handler = createRealtimeHandler(realtimeRegistry({ authorize: true }))

    await handler.fetch(new Request("https://api.example.com/_vitehub/realtime/docs/page.md", {
      headers: { origin: "https://app.example.com", upgrade: "websocket" },
    }))

    expect(serverMocks.assertAuthOrigin).toHaveBeenCalledWith(expect.objectContaining({ url: "https://api.example.com/_vitehub/realtime/docs/page.md" }), expect.anything())
  })

  it("uses Auth trusted origins for authorize() when there is no custom origin or identity rule", async () => {
    serverMocks.getSession.mockResolvedValue({ user: { id: "ana" } })
    mockEmptyWorkspace()
    const authorize = vi.fn(({ user }: { user: unknown }) => user !== null)
    const handler = createRealtimeHandler(realtimeRegistry({ authorize }))
    const refresh = () => handler.fetch(new Request("https://api.example.com/_vitehub/realtime/docs/page.md?document=refresh", {
      headers: { origin: "https://app.example.com" },
      method: "POST",
    }))

    expect((await refresh()).status).toBe(200)
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ user: { id: "ana" } }))

    authorize.mockClear()
    serverMocks.getSession.mockClear()
    serverMocks.assertAuthOrigin.mockRejectedValueOnce(new Error("Origin is not trusted"))
    expect((await refresh()).status).toBe(403)
    expect(serverMocks.getSession).not.toHaveBeenCalled()
    expect(authorize).not.toHaveBeenCalled()
  })

  it("compares the identify() origin with the origin behind a TLS-terminating proxy", async () => {
    mockEmptyWorkspace()
    const identify = vi.fn(() => ({ id: "ana" }))
    const handler = createRealtimeHandler({
      docs: async () => ({ default: { access: "public", document: { workspace: "test" }, identify } }),
    } as never)
    const connect = (origin: string) => handler.fetch(new Request("http://internal:3000/_vitehub/realtime/docs/page.md", {
      headers: { origin, upgrade: "websocket", "x-forwarded-host": "site.example, proxy", "x-forwarded-proto": "https, http" },
    })) as Promise<Response & { crossws?: unknown }>

    expect((await connect("https://site.example")).crossws).toBeDefined()
    expect(identify).toHaveBeenCalledOnce()
    for (const origin of ["https://evil.example", "http://site.example", "http://internal:3000"]) {
      expect((await connect(origin)).status).toBe(403)
    }
    expect(identify).toHaveBeenCalledOnce()
  })

  it("lets in the other origins a definition's origins() accepts", async () => {
    mockEmptyWorkspace()
    const identify = vi.fn(() => ({ id: "ana" }))
    const origins = vi.fn(({ origin }: { origin: string }) => origin === "https://preview.example")
    const handler = createRealtimeHandler({
      docs: async () => ({ default: { access: "public", document: { workspace: "test" }, identify, origins } }),
    } as never)
    const connect = (origin: string) => handler.fetch(new Request("https://app.example/_vitehub/realtime/docs/page.md?ticket=t", {
      headers: { origin, upgrade: "websocket" },
    })) as Promise<Response & { crossws?: unknown }>

    expect((await connect("https://preview.example")).crossws).toBeDefined()
    expect(origins).toHaveBeenCalledWith(expect.objectContaining({ definition: "docs", origin: "https://preview.example" }))
    expect((await connect("https://evil.example")).status).toBe(403)
    expect(identify).toHaveBeenCalledOnce()
    origins.mockClear()
    expect((await connect("https://app.example")).crossws).toBeDefined()
    expect(origins).not.toHaveBeenCalled()
  })

  it("refuses every request to a definition without an access rule", async () => {
    const save = vi.fn()
    serverMocks.openWorkspaceFiles.mockReturnValue(workspaceFacade({
      exists: vi.fn().mockResolvedValue(true),
      readFile: vi.fn().mockResolvedValue("Private"),
      stat: vi.fn().mockResolvedValue({ digest: "v1" }),
      writeFile: save,
    }))
    const handler = createRealtimeHandler({
      docs: async () => ({ default: { document: { workspace: "test" }, origins: () => false } }),
    } as never)

    const socket = await openSocket(handler, "https://app.example/_vitehub/realtime/docs/page.md")
    const post = await handler.fetch(new Request("https://app.example/_vitehub/realtime/docs/page.md?document=save", {
      body: new Uint8Array([0]),
      method: "POST",
    }))

    expect(socket.status).toBe(500)
    expect(socket.crossws?.upgrade?.().status).toBe(500)
    expect(post.status).toBe(500)
    expect(serverMocks.openWorkspaceFiles).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })

  it("rejects origins not accepted by origins() or the Auth policy", async () => {
    mockEmptyWorkspace()
    const authorize = vi.fn(() => true)
    const origins = vi.fn(({ origin }: { origin: string }) => origin === "https://preview.example")
    const handler = createRealtimeHandler({
      docs: async () => ({ default: { access: "public", document: { workspace: "test" }, origins } }),
      notes: async () => ({ default: { authorize, document: { workspace: "test" } } }),
    } as never)
    const connect = (name: string, origin?: string) => handler.fetch(new Request(`https://app.example/_vitehub/realtime/${name}/page.md`, {
      headers: origin ? { origin, upgrade: "websocket" } : { upgrade: "websocket" },
    })) as Promise<Response & { crossws?: unknown }>

    expect((await connect("docs", "https://evil.example")).status).toBe(403)
    expect((await connect("docs", "https://preview.example")).crossws).toBeDefined()
    expect((await connect("docs", "https://app.example")).crossws).toBeDefined()
    expect((await connect("docs")).crossws).toBeDefined()
    serverMocks.assertAuthOrigin.mockRejectedValueOnce(new Error("Origin is not trusted"))
    expect((await connect("notes", "https://evil.example")).status).toBe(403)
    expect(authorize).not.toHaveBeenCalled()
    expect((await connect("notes", "https://app.example")).crossws).toBeDefined()
    expect(authorize).toHaveBeenCalled()
  })

  it("rejects saves when the Workspace Store cannot write conditionally", async () => {
    mockEmptyWorkspace({ conditionalWrites: false })
    const handler = createRealtimeHandler(realtimeRegistry({ checkpoint: true }))
    const client = trackDoc()

    const response = await postDocument(handler, `${DOC_URL}?document=save`, { body: docUpdateBuffer(client) })

    expect(response.status).toBe(501)
  })

  it("rejects durable saves backed by an ephemeral memory Workspace Store", async () => {
    serverMocks.resolveWorkspaceStoreTarget.mockResolvedValue({ provider: "memory" })
    const { writeFile } = mockEmptyWorkspace()
    const handler = createRealtimeHandler(realtimeRegistry({ checkpoint: true }))
    const client = trackDoc()

    const response = await postDocument(handler, `${DOC_URL}?document=save`, {
      body: docUpdateBuffer(client),
      runtime: { cloudflare: { env: {}, context: { storage: { sql: nativeSqlCarrier(vi.fn(() => ({ toArray: () => [] }))) } } } },
    })

    expect(response.status).toBe(501)
    await expect(response.json()).resolves.toMatchObject({ message: "Durable and shared realtime rooms require a durable Workspace Store." })
    expect(writeFile).not.toHaveBeenCalled()
  })

  it("rejects an unsynchronized checkpoint before writing to Workspace", async () => {
    const { writeFile } = mockWorkspaceFile("# Workspace version", { digest: "baseline" })
    const handler = createRealtimeHandler(realtimeRegistry({ checkpoint: true }))
    const client = await trackedMarkdownDoc("# Unsynchronized client version")

    const response = await postDocument(handler, `${DOC_URL}?history=checkpoint`, { body: docUpdateBuffer(client) })

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ data: { code: "REALTIME_SYNC_PENDING" } })
    expect(writeFile).not.toHaveBeenCalled()
  })

  it.each([
    { scenario: "uses the Store author by default", optIn: false, requester: "requester", authored: false },
    { scenario: "uses an approved author for the requester, not the editor", optIn: true, requester: "requester", authored: true },
    { scenario: "uses the Store author for an anonymous requester after an identified edit", optIn: true, requester: undefined, authored: false },
    { scenario: "uses the Store author for an unmapped requester", optIn: true, requester: "unmapped", authored: false },
  ])("$scenario", async ({ optIn, requester, authored }) => {
    const author = { email: "123+ana@users.noreply.github.com", name: "Ana" }
    const checkpointAuthor = vi.fn(async ({ id }: { id: string }) => id === "unmapped" ? undefined : author)
    const checkpoint = vi.fn(async () => ({ entries: { "page.md": { digest: "saved" } }, id: "snapshot-1" }))
    let markdown: string | undefined
    const writeFile = vi.fn(async (_path: string, body: string) => { markdown = body })
    serverMocks.openWorkspaceFiles.mockReturnValue({
      ...workspaceFacade({
        exists: async () => markdown !== undefined,
        readFile: async () => markdown,
        stat: async () => markdown === undefined ? undefined : { digest: "saved" },
        writeFile,
      }),
      history: { checkpoint },
    })
    const handler = createRealtimeHandler({
      docs: async () => ({ default: {
        access: "public",
        document: { workspace: "test", ...(optIn ? { checkpointAuthor } : {}) },
        history: { checkpoint: true },
        identify: ({ request }) => {
          const id = request.headers.get("x-test-user")
          return id ? { email: `${id}@example.com`, id } : null
        },
        persistence: false,
      } }),
    })
    const url = "https://example.com/_vitehub/realtime/docs/page.md"
    const connection = await openSocket(handler, url, { "x-test-user": "editor" })
    const peer = createPeer()
    const client = await markdownToYDoc("# Saved by the editor")
    const update = Y.encodeStateAsUpdate(client)
    connection.crossws.open(peer)
    connection.crossws.message(peer, { uint8Array: () => encodeSyncUpdate(update) })
    try {
      const response = await handler.fetch(new Request(`${url}?history=checkpoint`, {
        body: Uint8Array.from(update).buffer,
        headers: requester ? { "x-test-user": requester } : undefined,
        method: "POST",
      }))

      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toMatchObject({ savedBy: { id: "editor" } })
      expect(writeFile).toHaveBeenCalledOnce()
      expect(checkpoint).toHaveBeenCalledExactlyOnceWith({
        message: "docs: checkpoint page.md",
        ...(authored ? { author } : {}),
      })
      expect(checkpointAuthor.mock.calls.map(([user]) => user.id)).toEqual(optIn && requester ? [requester] : [])
    }
    finally {
      connection.crossws.close(peer)
      client.destroy()
    }
  })

  it("accepts workspace changes only on the workspace room", async () => {
    mockWorkspaceFile("")
    const handler = createRealtimeHandler(realtimeRegistry())
    const response = await openSocket(handler, DOC_URL)
    const peer = createPeer()

    response.crossws.open(peer)
    sendFrame(response, peer, encodeWorkspaceChange({ operation: "create", path: "new.md" }))

    expect(peer.close).toHaveBeenCalledWith(4400, "Workspace changes require the workspace room.")
    expect(peer.publish).not.toHaveBeenCalled()
  })

  it.each([false, true])("publishes through an inherited publisher only for a registered peer (registered: %s)", async (registered) => {
    const { response } = await openEmptyRoom(DOC_URL, { openPeer: false })
    const inheritedPublish = vi.fn()
    const peer = createInheritedPublishPeer(inheritedPublish)

    if (registered) response.crossws.open(peer)
    const client = trackDoc()
    client.getMap("default").set("value", "changed")
    sendFrame(response, peer, encodeSyncUpdate(Y.encodeStateAsUpdate(client)))

    if (registered) expect(inheritedPublish).toHaveBeenCalledOnce()
    else expect(inheritedPublish).not.toHaveBeenCalled()
  })

  it("rate-limits workspace changes from each peer", async () => {
    vi.spyOn(Date, "now").mockReturnValue(100)
    const { peer, response } = await openEmptyRoom(WORKSPACE_EVENTS_URL)

    for (let index = 0; index <= 100; index++) {
      sendFrame(response, peer, encodeWorkspaceChange({ operation: "create", path: `${index}.md` }))
    }

    expect(peer.publish).toHaveBeenCalledTimes(100)
    expect(peer.close).toHaveBeenCalledWith(4429, "Workspace change rate limit exceeded.")
  })

  it("rejects document updates in workspace event rooms", async () => {
    const { peer, response } = await openEmptyRoom(WORKSPACE_EVENTS_URL)
    const updateDocument = trackDoc()
    updateDocument.getMap("edits").set("value", true)

    sendFrame(response, peer, encodeSyncStep1(updateDocument))
    expect(peer.close).not.toHaveBeenCalled()
    sendFrame(response, peer, encodeSyncUpdate(Y.encodeStateAsUpdate(updateDocument)))

    expect(peer.close).toHaveBeenCalledWith(4400, "Document updates cannot use the workspace room.")
    response.crossws.close(peer)
  })

  it("answers a keepalive ping with a pong", async () => {
    const { peer, response } = await openEmptyRoom(WORKSPACE_EVENTS_URL)
    peer.send.mockClear()

    sendFrame(response, peer, new TextEncoder().encode("ping"))

    expect(peer.send).toHaveBeenCalledExactlyOnceWith("pong")
    expect(peer.close).not.toHaveBeenCalled()
    expect(peer.publish).not.toHaveBeenCalled()
  })

  it("closes peers that send truncated realtime frames", async () => {
    const { peer, response } = await openEmptyRoom()

    expect(() => sendFrame(response, peer, new Uint8Array())).not.toThrow()
    expect(peer.close).toHaveBeenLastCalledWith(4400, "Invalid realtime message.")

    const awarenessPeer = createPeer()
    response.crossws.open(awarenessPeer)
    expect(() => sendFrame(response, awarenessPeer, new Uint8Array([messageAwareness]))).not.toThrow()
    expect(awarenessPeer.close).toHaveBeenLastCalledWith(4400, "Invalid awareness update.")
  })

  it("holds sync updates past the burst and applies them, merged, when the budget refills", async () => {
    const { peer, response } = await openEmptyRoom()
    const client = trackDoc()
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now())

    try {
      const edit = (key: string) => {
        const before = Y.encodeStateVector(client)
        client.getMap("edits").set(key, true)
        sendFrame(response, peer, encodeSyncUpdate(Y.encodeStateAsUpdate(client, before)))
      }
      for (let index = 0; index < 40; index++) edit(`key-${index}`)
      const applied = peer.publish.mock.calls.length
      expect(applied).toBeGreaterThan(0)
      for (let index = 0; index < 5; index++) edit(`held-${index}`)
      expect(peer.publish.mock.calls.length).toBe(applied)
      now.mockRestore()

      await new Promise(resolve => setTimeout(resolve, 80))

      expect(peer.close).not.toHaveBeenCalled()
      expect(peer.publish.mock.calls.length).toBe(applied + 1)
    }
    finally {
      now.mockRestore()
    }
  })

  it("closes a peer that holds back more than one message of updates", async () => {
    const { peer, response } = await openEmptyRoom()
    const client = trackDoc()

    const text = "x".repeat(64 * 1024)
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now())
    try {
      for (let index = 0; index < 60 && !peer.close.mock.calls.length; index++) {
        const before = Y.encodeStateVector(client)
        client.getMap("edits").set(`key-${index}`, text)
        sendFrame(response, peer, encodeSyncUpdate(Y.encodeStateAsUpdate(client, before)))
      }
    }
    finally {
      now.mockRestore()
    }

    expect(peer.close).toHaveBeenCalledWith(1013, "Realtime updates are arriving too quickly.")
  })

  it("accepts only the initial sync response outside the update throttle", async () => {
    const { peer, response } = await openEmptyRoom()
    const server = trackDoc()
    const client = trackDoc()
    const syncStep2 = applyRealtimeSyncMessage(encodeSyncStep1(client), server, "server")!
    client.getMap("edits").set("first", true)

    sendFrame(response, peer, syncStep2)
    sendFrame(response, peer, encodeSyncUpdate(Y.encodeStateAsUpdate(client)))

    expect(peer.close).not.toHaveBeenCalled()
    for (let index = 0; index < 40; index++) sendFrame(response, peer, syncStep2)
    expect(peer.close).not.toHaveBeenCalled()
  })

  it("treats an @workspace path as a document without the events selector", async () => {
    const { readFile } = mockWorkspaceFile("# Workspace document", { digest: "baseline" })
    const handler = createRealtimeHandler(realtimeRegistry({ checkpoint: true }))
    const client = await trackedMarkdownDoc("# Unsynchronized client version")

    const response = await postDocument(handler, "https://example.com/_vitehub/realtime/docs/%40workspace?history=checkpoint", {
      body: docUpdateBuffer(client),
    })

    expect(response.status).toBe(409)
    expect(readFile).toHaveBeenCalledWith("@workspace", { encoding: "utf8" })
  })

  it("reclaims inactive memory rooms when the retained-room limit is reached", async () => {
    serverMocks.openWorkspaceFiles.mockReturnValue({
      fs: {
        exists: vi.fn().mockResolvedValue(true),
        readFile: vi.fn().mockResolvedValue("# Workspace document"),
        stat: vi.fn().mockResolvedValue({ digest: "baseline" }),
      },
    })
    const handler = createRealtimeHandler(realtimeRegistry())

    for (let index = 0; index <= 128; index++) {
      const response = await openSocket(handler, `https://example.com/_vitehub/realtime/docs/page-${index}.md`)
      const peer = createPeer()

      expect(response.crossws).toBeDefined()
      response.crossws!.open(peer)
      response.crossws!.close(peer)
    }
  })

  it.each(["document", "presence"] as const)("frees %s rooms whose upgrade never opens a peer", async (kind) => {
    serverMocks.openWorkspaceFiles.mockReturnValue(workspaceFacade({
      exists: vi.fn().mockResolvedValue(false),
      readFile: vi.fn(),
      stat: vi.fn().mockResolvedValue(undefined),
    }))
    const handler = createRealtimeHandler(kind === "document"
      ? realtimeRegistry()
      : { docs: async () => ({ default: { access: "public", document: false } }) } as never)
    const upgrade = (room: string) => handler.fetch(new Request(`https://example.com/_vitehub/realtime/docs/${room}`, {
      headers: { upgrade: "websocket" },
    })) as Promise<Response & { crossws: { close(peer: object): void, open(peer: object): void } }>

    for (let index = 0; index < 128; index++) await upgrade(`abandoned-${index}.md`)

    const response = await upgrade("room-129.md")
    expect(response.crossws).toBeDefined()
    const peer = { close: vi.fn(), publish: vi.fn(), send: vi.fn(), subscribe: vi.fn(), unsubscribe: vi.fn() }
    response.crossws.open(peer)
    expect(peer.close).not.toHaveBeenCalled()
    expect(peer.subscribe).toHaveBeenCalled()
  })

  it("does not evict inactive memory rooms with unsaved collaborative edits", async () => {
    mockEmptyWorkspace()
    const handler = createRealtimeHandler(realtimeRegistry({ persistence: false }))
    const updateDocument = new Y.Doc()
    updateDocument.getMap("edits").set("value", true)
    const update = encodeSyncUpdate(Y.encodeStateAsUpdate(updateDocument))

    for (let index = 0; index < 128; index++) {
      const response = await openSocket(handler, `https://example.com/_vitehub/realtime/docs/edited-${index}.md`)
      const peer = createPeer()
      response.crossws.open(peer)
      response.crossws.message(peer, { uint8Array: () => update })
      response.crossws.close(peer)
    }

    const overflow = await openSocket(handler, "https://example.com/_vitehub/realtime/docs/overflow.md")
    expect(overflow.status).toBe(503)
    updateDocument.destroy()
  })

  it("does not evict an inactive room while it is reconnecting", async () => {
    mockEmptyWorkspace()
    const handler = createRealtimeHandler(realtimeRegistry())

    for (let index = 0; index < 128; index++) {
      const response = await openSocket(handler, `https://example.com/_vitehub/realtime/docs/page-${index}.md`)
      const peer = createPeer()
      response.crossws.open(peer)
      response.crossws.close(peer)
    }

    const [reconnecting, overflow] = await Promise.all([
      handler.fetch(new Request("https://example.com/_vitehub/realtime/docs/page-0.md", {
        headers: { upgrade: "websocket" },
      })),
      handler.fetch(new Request("https://example.com/_vitehub/realtime/docs/overflow.md", {
        headers: { upgrade: "websocket" },
      })),
    ])

    expect((reconnecting as Response & { crossws?: unknown }).crossws).toBeDefined()
    expect(overflow.status).toBe(503)
  })

  it("does not retain rooms for rejected checkpoints", async () => {
    mockEmptyWorkspace()
    const handler = createRealtimeHandler(realtimeRegistry({ checkpoint: true }))

    for (let index = 0; index < 129; index++) {
      const response = await handler.fetch(new Request(`https://example.com/_vitehub/realtime/docs/rejected-${index}.md?history=checkpoint`, {
        method: "POST",
      }))
      expect(response.status).toBe(400)
    }

    const response = await openSocket(handler, "https://example.com/_vitehub/realtime/docs/valid.md")
    expect(response.crossws).toBeDefined()
  })

  it("retries room initialization after a Workspace read fails", async () => {
    const stat = vi.fn()
      .mockRejectedValueOnce(new Error("Workspace read failed"))
      .mockResolvedValue(undefined)
    const exec = sqlExecSpy()
    serverMocks.openWorkspaceFiles.mockReturnValue(workspaceFacade({
      exists: vi.fn().mockResolvedValue(false),
      readFile: vi.fn(),
      stat,
    }))
    const handler = createRealtimeHandler(realtimeRegistry())
    const request = () => runtimeRequest(DOC_URL, { cloudflare: { env: {}, context: { storage: { sql: nativeSqlCarrier(exec) } } } })

    expect((await handler.fetch(request())).status).toBe(500)
    const response = await handler.fetch(request()) as SocketResponse
    const peer = createPeer()
    response.crossws.open(peer)
    response.crossws.close(peer)

    expect(stat).toHaveBeenCalledTimes(3)
  })

  it("does not retain awareness clients from a rejected update", async () => {
    serverMocks.getSession.mockResolvedValue({ user: { id: "user" } })
    const { peer: firstPeer, response } = await openEmptyRoom(DOC_URL, {
      headers: { origin: "https://example.com" },
      registry: { authorize: true },
    })
    const secondPeer = createPeer()
    response.crossws.open(secondPeer)
    const { awareness: rejected, document: rejectedDocument } = createTrackedAwareness({ state: 42 })
    const clientId = rejectedDocument.clientID
    sendFrame(response, firstPeer, encodeAwarenessState(rejected, [clientId]))
    expect(firstPeer.close).toHaveBeenCalledWith(4400, "Invalid awareness update.")

    const { awareness: accepted } = createTrackedAwareness({ clientID: clientId, state: { cursor: { anchor: 1 } } })
    sendFrame(response, secondPeer, encodeAwarenessState(accepted, [clientId]))
    response.crossws.close(firstPeer)
    secondPeer.send.mockClear()
    sendFrame(response, secondPeer, new Uint8Array([3]))
    sendFrame(response, secondPeer, new Uint8Array([3]))

    expect(secondPeer.send).toHaveBeenCalledOnce()
  })

  it("applies the latest awareness update after the throttle window", async () => {
    const { peer, response } = await openEmptyRoom()
    const { awareness: sender, document: senderDocument } = createTrackedAwareness()

    sender.setLocalState({ cursor: { anchor: 1 } })
    sendFrame(response, peer, encodeAwarenessState(sender, [senderDocument.clientID]))
    sender.setLocalState({ cursor: { anchor: 2 } })
    sendFrame(response, peer, encodeAwarenessState(sender, [senderDocument.clientID]))

    expect(peer.publish).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(peer.publish).toHaveBeenCalledTimes(2))
    const { awareness: receiver } = createTrackedAwareness()
    const decoder = decoding.createDecoder(peer.publish.mock.calls[1]![1])
    expect(decoding.readVarUint(decoder)).toBe(messageAwareness)
    applyRealtimeAwarenessUpdate(receiver, decoding.readVarUint8Array(decoder), "server")
    expect(receiver.getStates().get(senderDocument.clientID)).toMatchObject({ cursor: { anchor: 2 } })
  })

})

describe("realtime transport boundaries", () => {
  it("copies ArrayBuffer checkpoint chunks from another realm", async () => {
    const request = streamRequest(runInNewContext("new Uint8Array([1, 2, 3]).buffer") as ArrayBuffer)

    await expect(readRealtimeRequestState(request, 4)).resolves.toEqual(Uint8Array.of(1, 2, 3))
  })

  it.each(["buffer", "byteOffset", "byteLength"])("does not read a byte chunk's own %s getter", async (key) => {
    const getter = vi.fn(() => { throw new Error("shadow getter") })
    const value = Uint8Array.of(99, 1, 2, 3, 88).subarray(1, 4)
    Object.defineProperty(value, key, { get: getter })
    const request = streamRequest(value)

    await expect(readRealtimeRequestState(request, 4)).resolves.toEqual(Uint8Array.of(1, 2, 3))
    expect(getter).not.toHaveBeenCalled()
  })

  it("copies byte views with nonzero offsets from another realm", async () => {
    const value = runInNewContext("new Uint8Array([99, 1, 2, 3, 88]).subarray(1, 4)")
    const request = streamRequest(value)

    await expect(readRealtimeRequestState(request, 4)).resolves.toEqual(Uint8Array.of(1, 2, 3))
  })

  it("uses the intrinsic width when subclasses shadow BYTES_PER_ELEMENT", async () => {
    class ShadowedBytes extends Uint8Array {}
    Object.defineProperty(ShadowedBytes.prototype, "BYTES_PER_ELEMENT", { value: 2 })
    class ShadowedWide extends Uint16Array {}
    Object.defineProperty(ShadowedWide.prototype, "BYTES_PER_ELEMENT", { value: 1 })
    const validValue = new ShadowedBytes([1, 2, 3])
    const invalidValue = new ShadowedWide(0)

    const validRequest = streamRequest(validValue)
    await expect(readRealtimeRequestState(validRequest, 4)).resolves.toEqual(Uint8Array.of(1, 2, 3))

    const invalidRequest = streamRequest(invalidValue)
    await expect(readRealtimeRequestState(invalidRequest)).rejects.toMatchObject({ statusCode: 400 })
  })

  it("rejects spoofed and non-byte checkpoint chunks", async () => {
    const chunks = [
      { [Symbol.toStringTag]: "ArrayBuffer" },
      new Uint16Array([1, 2]),
      new Uint16Array(0),
      new Float32Array(0),
    ]
    for (const value of chunks) {
      const request = streamRequest(value)

      await expect(readRealtimeRequestState(request)).rejects.toMatchObject({ statusCode: 400 })
    }
  })

  it("stops reading a streamed checkpoint body at the room quota", async () => {
    let pulls = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls++
        controller.enqueue(new Uint8Array(3))
        if (pulls === 3) controller.close()
      },
    })
    const request = new Request("https://example.com", { body, duplex: "half", method: "POST" } as RequestInit)

    await expect(readRealtimeRequestState(request, 4)).rejects.toMatchObject({ statusCode: 413 })
    expect(pulls).toBeLessThanOrEqual(2)
  })

  it("rejects sync updates that exceed the cumulative room quota", () => {
    const room = trackDoc()
    const updateDocument = trackDoc()
    updateDocument.getMap("ignored").set("payload", "x".repeat(1024))
    const message = encodeSyncUpdate(Y.encodeStateAsUpdate(updateDocument))

    expect(() => applyRealtimeSyncMessage(message, room, "peer", { maxStateBytes: 512 })).toThrow("room quota")
    expect(room.getMap("ignored").size).toBe(0)
  })

  it("rejects oversized room state during initialization", () => {
    const room = trackDoc()
    room.getMap("content").set("payload", "x".repeat(1024))

    expect(() => assertRealtimeRoomStateQuota(room, 512)).toThrow("room quota")
  })
})

describe("realtime Workspace documents", () => {
  it("destroys a document when stored durable state cannot be restored", async () => {
    const destroy = vi.spyOn(Y.Doc.prototype, "destroy")

    await expect(restoreRealtimeDocument("", "baseline", {
      baseline_digest: "baseline",
      update_blob: new Uint8Array([255]).buffer,
    })).rejects.toThrow()
    expect(destroy).toHaveBeenCalledOnce()
  })

  it("restores durable Yjs identities only for the matching Workspace version", async () => {
    const original = await trackedMarkdownDoc("# Shared draft")
    const stored = {
      baseline_digest: "baseline",
      update_blob: docUpdateBuffer(original),
    }
    const restored = trackDoc(await restoreRealtimeDocument("# Shared draft", "baseline", stored))
    const replaced = trackDoc(await restoreRealtimeDocument("# Workspace replacement", "changed", stored))

    expect(Y.encodeStateVector(restored)).toEqual(Y.encodeStateVector(original))
    expect(await yDocToMarkdown(replaced)).toBe("# Workspace replacement")
  })

  it("restores durable state from a cross-realm ArrayBuffer", async () => {
    const original = await trackedMarkdownDoc("# Shared draft")
    const bytes = Y.encodeStateAsUpdate(original)
    const update: unknown = runInNewContext("Uint8Array.from(bytes).buffer", { bytes: [...bytes] })
    const restored = trackDoc(await restoreRealtimeDocument("# Fallback", "baseline", {
      baseline_digest: "baseline",
      update_blob: update,
    }))

    expect(Y.encodeStateVector(restored)).toEqual(Y.encodeStateVector(original))
    expect(await yDocToMarkdown(restored)).toBe("# Shared draft")
  })

  it("falls back to Markdown for spoofed durable buffers", async () => {
    const restored = trackDoc(await restoreRealtimeDocument("# Fallback", "baseline", {
      baseline_digest: "baseline",
      update_blob: { [Symbol.toStringTag]: "ArrayBuffer" },
    }))

    expect(await yDocToMarkdown(restored)).toBe("# Fallback")
  })

  it("ignores shadowed metadata on durable views", async () => {
    const original = await trackedMarkdownDoc("# Durable")
    const view = new Uint8Array(Y.encodeStateAsUpdate(original)) as Uint8Array & Record<string, unknown>
    Object.defineProperties(view, {
      buffer: { value: new ArrayBuffer(0) },
      byteOffset: { value: 0 },
      byteLength: { value: 0 },
    })
    const restored = trackDoc(await restoreRealtimeDocument("# Fallback", "baseline", {
      baseline_digest: "baseline",
      update_blob: view,
    }))
    expect(await yDocToMarkdown(restored)).toBe("# Durable")
  })

  it("bases generated assets on the writable store", async () => {
    const result = await readRealtimeWorkspaceDocument(
      { fs: { exists: vi.fn().mockResolvedValue(true), readFile: vi.fn().mockResolvedValue("# Generated asset") } } as never,
      { fs: { stat: vi.fn().mockResolvedValue(undefined) } } as never,
      "generated.md",
    )

    expect(result).toEqual({ baselineDigest: undefined, markdown: "# Generated asset" })
  })

  it("reads hosted documents from the writable store when readonly assets are unavailable", async () => {
    const result = await readRealtimeWorkspaceDocument(
      { fs: { exists: vi.fn().mockResolvedValue(false), readFile: vi.fn() } } as never,
      {
        fs: {
          readFile: vi.fn().mockResolvedValue("# Hosted document"),
          stat: vi.fn().mockResolvedValue({ digest: "hosted" }),
        },
      } as never,
      "hosted.md",
    )

    expect(result).toEqual({ baselineDigest: "hosted", markdown: "# Hosted document" })
  })

  it("retries when the Workspace digest changes during the initial read", async () => {
    const result = await readRealtimeWorkspaceDocument(
      {
        fs: {
          exists: vi.fn().mockResolvedValue(true),
          readFile: vi.fn().mockResolvedValueOnce("# Stale").mockResolvedValue("# Current"),
        },
      } as never,
      {
        fs: {
          stat: vi.fn()
            .mockResolvedValueOnce({ digest: "old" })
            .mockResolvedValue({ digest: "current" }),
        },
      } as never,
      "page.md",
    )

    expect(result).toEqual({ baselineDigest: "current", markdown: "# Current" })
  })

  it("retries when the Workspace document disappears during the initial read", async () => {
    const exists = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false)
    const readFile = vi.fn().mockRejectedValueOnce(new Error("not found"))
    const stat = vi.fn()
      .mockResolvedValueOnce({ digest: "before" })
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)

    await expect(readRealtimeWorkspaceDocument(
      { fs: { exists, readFile } } as never,
      { fs: { stat } } as never,
      "deleted.md",
    )).resolves.toEqual({ baselineDigest: undefined, markdown: "" })
  })
})

describe("realtime application paths", () => {
  it("prefixes endpoints with the configured application base URL", () => {
    vi.stubGlobal("__VITEHUB_APP_BASE_URL__", "/wiki/")

    expect(resolveRealtimeApplicationPath("/_vitehub/realtime/docs"))
      .toBe("/wiki/_vitehub/realtime/docs")
  })
})

describe("tiptap-markdown documents", () => {
  it("round-trips Markdown through the shared Yjs document", async () => {
    const markdown = "# Shared page\n\n![Diagram](https://example.com/diagram.png)\n\n| Name | Value |\n| --- | --- |\n| One | Two |"
    const normalized = await yDocToMarkdown(await markdownToYDoc(markdown))

    expect(normalized).toContain("# Shared page")
    expect(normalized).toContain("![Diagram](https://example.com/diagram.png)")
    expect(normalized).toContain("| One  | Two")
    expect(await yDocToMarkdown(await markdownToYDoc(normalized))).toBe(normalized)
  })

  it("preserves frontmatter independently of its first YAML token", async () => {
    const documents = [
      "---\n---",
      "---\n---\n\n# Page",
      "---\n\n---\n\n# Page",
      "---\n# comment\nname: docs\n---\n\n# Page",
      "---\n\nname: docs\n---\n\n# Page",
      "---\n\"navigation.order\": 1\n---\n\n# Page",
      "---\n- docs\n- api\n---\n\n# Page",
    ]

    for (const markdown of documents) {
      expect(await yDocToMarkdown(await markdownToYDoc(markdown))).toBe(markdown)
    }
  })

  it("does not register frontmatter tokenizers on the shared Markdown parser", async () => {
    const extensions = marked.defaults.extensions

    for (let index = 0; index < 5; index++) {
      await yDocToMarkdown(await markdownToYDoc("---\nname: docs\n---\n\n# Page"))
    }

    expect(marked.defaults.extensions).toBe(extensions)
  })

  it("recognizes frontmatter only as the first document block", async () => {
    const leading = yXmlFragmentToProsemirrorJSON((await markdownToYDoc("---\r\nname: docs\r\n---\r\n\r\n# Page")).getXmlFragment("body"))
    const later = yXmlFragmentToProsemirrorJSON((await markdownToYDoc("# Page\n\n---\nname: section\n---")).getXmlFragment("body"))
    const nested = "> ---\n> name: quoted\n> ---"

    expect(leading.content?.map((node: JSONContent) => node.type)).toEqual(["frontmatter", "heading"])
    expect(later.content?.map((node: JSONContent) => node.type)).not.toContain("frontmatter")
    expect(await yDocToMarkdown(await markdownToYDoc(nested))).toBe(nested)
  })

  it("conditionally writes the live document through the Workspace adapter", async () => {
    const calls: unknown[][] = []
    const workspace = {
      capabilities: async () => ({ conditionalWrites: true }),
      fs: {
        exists: async () => true,
        readFile: async () => "# Shared draft",
        async stat() {
          return { digest: "written", mediaType: "text/markdown", metadata: { title: "Shared" }, type: "file" }
        },
        async writeFile(path: string, content: string, options: object) {
          calls.push([path, content, options])
          return path
        },
      },
    }
    serverMocks.openWorkspaceFiles.mockReturnValue(workspace)

    await expect(workspaceDocument("docs").save(
      { authority: "memory", definition: "docs", documentId: "docs/page.md" },
      { body: "# Shared draft", fields: {} },
      { editors: [], ifDigest: "baseline", reason: "idle" },
    )).resolves.toEqual({ digest: "written", stored: { body: "# Shared draft" } })
    expect(calls).toEqual([
      ["docs/page.md", "# Shared draft", {
        ifDigest: "baseline",
        mediaType: "text/markdown",
        metadata: { title: "Shared" },
        preservePath: true,
      }],
    ])
  })

  it.each([
    ["source", workspaceDocument],
    ["packaged", packagedWorkspaceDocument],
  ] as const)("preserves non-document save errors through the %s Workspace adapter", async (_entry, createAdapter) => {
    const errors = [
      new ViteHubError("WORKSPACE_NOT_FOUND", "[vitehub] This Workspace has been deleted. Use a new workspace identity.", { details: { workspace: "docs" } }),
      new ViteHubError("WORKSPACE_NOT_FOUND", '[vitehub] Workspace "docs" is not registered.', { details: { name: "docs" } }),
      new ViteHubError("WORKSPACE_NOT_FOUND", "[vitehub] Workspace revision does not exist: revision-1."),
      new ViteHubError("WORKSPACE_FAILED", "[vitehub] Workspace storage is unavailable."),
    ]
    for (const operation of ["stat", "writeFile"] as const) {
      for (const error of errors) {
        const fs = {
          stat: vi.fn().mockResolvedValue({ digest: "baseline", type: "file" }),
          writeFile: vi.fn(),
        }
        fs[operation].mockRejectedValue(error)
        serverMocks.openWorkspaceFiles.mockReturnValue(workspaceFacade(fs))

        await expect(createAdapter("docs").save(
          { authority: "memory", definition: "docs", documentId: "docs/page.md" },
          { body: "# Edited" },
          { editors: [], ifDigest: "baseline", reason: "idle" },
        )).rejects.toBe(error)
        if (operation === "stat") expect(fs.writeFile).not.toHaveBeenCalled()
      }
    }
  })

  it("merges a normalized stored form without losing concurrent edits", async () => {
    const submitted = await markdownToYDoc("# Shared draft")
    const document = new Y.Doc()
    Y.applyUpdate(document, Y.encodeStateAsUpdate(submitted))
    const client = new Y.Doc()
    Y.applyUpdate(client, Y.encodeStateAsUpdate(document))
    Y.applyUpdate(document, await diffRealtimeYDoc(realtimeMarkdownEditor, document, { body: "# Shared draft\n\nConcurrent edit" }))

    const update = await diffRealtimeYDoc(realtimeMarkdownEditor, submitted, { body: "# Normalized draft" })
    Y.applyUpdate(document, update)
    Y.applyUpdate(client, update)

    expect(await yDocToMarkdown(document)).toBe("# Normalized draft\n\nConcurrent edit")
    expect(await yDocToMarkdown(client)).toBe("# Normalized draft")
  })

  it("only saves a document state the server has received", async () => {
    const client = await trackedMarkdownDoc("# Shared draft")
    const server = trackDoc()
    Y.applyUpdate(server, Y.encodeStateAsUpdate(client))

    expect(containsRealtimeState(server, Y.encodeStateAsUpdate(client))).toBe(true)
    client.getMap("pending").set("change", true)
    expect(containsRealtimeState(server, Y.encodeStateAsUpdate(client))).toBe(false)

    const text = client.getText("deletion")
    text.insert(0, "pending deletion")
    Y.applyUpdate(server, Y.encodeStateAsUpdate(client))
    text.delete(0, text.length)
    expect(Y.encodeStateVector(server)).toEqual(Y.encodeStateVector(client))
    expect(containsRealtimeState(server, Y.encodeStateAsUpdate(client))).toBe(false)

    Y.applyUpdate(server, Y.encodeStateAsUpdate(client))
    server.getMap("later").set("edit", true)
    expect(containsRealtimeState(server, Y.encodeStateAsUpdate(client))).toBe(true)
  })

  it("answers read-only sync frames without applying the room state quota", async () => {
    const document = await trackedMarkdownDoc("# Shared draft")
    const client = trackDoc()

    expect(applyRealtimeSyncMessage(encodeSyncStep1(client), document, "peer", { maxStateBytes: 0 })).toBeDefined()
  })
})

describe("workspace changes", () => {
  it("round-trips typed filesystem changes and rejects malformed payloads", () => {
    expect(decodeWorkspaceChange(encodeWorkspaceChange({ operation: "create", path: "docs/new.md" })))
      .toEqual({ operation: "create", path: "docs/new.md" })
    expect(decodeWorkspaceChange(encodeWorkspaceChange({ operation: "move", from: "docs/old.md", to: "docs/new.md" })))
      .toEqual({ operation: "move", from: "docs/old.md", to: "docs/new.md" })
    expect(decodeWorkspaceChange(encodeWorkspaceChange({ operation: "create", path: "nested/.vitehub/config" })))
      .toEqual({ operation: "create", path: "nested/.vitehub/config" })
    expect(decodeWorkspaceChange(encodeWorkspaceChange({ operation: "create", path: "nested/.VITEHUB/config" })))
      .toEqual({ operation: "create", path: "nested/.VITEHUB/config" })
    for (const path of [
      "../secret",
      ".VITEHUB/config",
      ".ViteHub/config",
      ".vitehub./config",
      ".vitehub /config",
      ".VITEHUB::$INDEX_ALLOCATION/config",
      "VITEHU~1/config",
      "docs/.GIT/config",
      "docs/.git /config",
      "docs/.GIT /config",
      "docs/.git. /config",
      "docs/.git:$DATA/config",
      "docs/.git::$INDEX_ALLOCATION/config",
      "docs/.git:stream",
      "docs/.git:stream/config",
      "docs/.git ",
      "docs/git~1",
      "nested/git~1/config",
      "C:outside",
      "docs/.. ",
      "docs/..:stream/config",
      "docs/.:stream/config",
    ]) {
      expect(decodeWorkspaceChange(encodeWorkspaceChange({ operation: "create", path }))).toBeUndefined()
      expect(decodeWorkspaceChange(encodeWorkspaceChange({ operation: "delete", path }))).toBeUndefined()
      expect(decodeWorkspaceChange(encodeWorkspaceChange({ operation: "move", from: path, to: "docs/new.md" }))).toBeUndefined()
      expect(decodeWorkspaceChange(encodeWorkspaceChange({ operation: "move", from: "docs/old.md", to: path }))).toBeUndefined()
    }
    expect(decodeWorkspaceChange(new Uint8Array([4, 1, 123]))).toBeUndefined()
  })

  it("encodes definition and document room keys without delimiter collisions", () => {
    expect(realtimeRoomKey("public", "private:secret.md"))
      .not.toBe(realtimeRoomKey("public:private", "secret.md"))
  })
})

describe("realtime awareness", () => {
  it("compacts metadata for departed awareness clients", () => {
    const { awareness, document } = createTrackedAwareness({ state: null })
    const { awareness: sender, document: senderDocument } = createTrackedAwareness({ state: { user: { id: "departed" } } })
    awarenessProtocol.applyAwarenessUpdate(awareness, awarenessProtocol.encodeAwarenessUpdate(sender, [senderDocument.clientID]), "peer")
    awarenessProtocol.removeAwarenessStates(awareness, [senderDocument.clientID], "peer")

    const compacted = compactRealtimeAwareness(awareness)
    onTestFinished(() => {
      compacted.destroy()
    })

    expect(compacted.getStates().size).toBe(0)
    expect([...compacted.meta.keys()]).toEqual([document.clientID])
  })

  it("prevents a peer from claiming another peer's client id", () => {
    const owners = new Map<number, object>()
    const firstPeer = {}
    const secondPeer = {}

    claimAwarenessClientIds(owners, firstPeer, [1])

    expect(() => claimAwarenessClientIds(owners, secondPeer, [1])).toThrow(expect.objectContaining({ code: "REALTIME_AWARENESS_OWNERSHIP_CONFLICT" }))
    expect(owners.get(1)).toBe(firstPeer)
  })

  it("limits the cumulative awareness clients owned by one peer", () => {
    const owners = new Map<number, object>()
    const peer = {}
    claimAwarenessClientIds(owners, peer, Array.from({ length: 1024 }, (_, index) => index))

    expect(() => claimAwarenessClientIds(owners, peer, [1024]))
      .toThrow(expect.objectContaining({ code: "REALTIME_TOO_MANY_AWARENESS_CLIENTS" }))
    expect(owners.has(1024)).toBe(false)
  })

  it("reports newly claimed awareness clients for rollback", () => {
    const owners = new Map<number, object>()
    const peer = {}

    expect(claimAwarenessClientIds(owners, peer, [1, 2])).toEqual([1, 2])
    expect(claimAwarenessClientIds(owners, peer, [2, 3])).toEqual([3])
  })

  it("reads the clients represented by a Yjs awareness update", () => {
    const { awareness, document } = createTrackedAwareness()
    awareness.setLocalStateField("user", { color: "#2563EB", id: "user-1", name: "Max" })

    const update = awarenessProtocol.encodeAwarenessUpdate(awareness, [document.clientID])

    expect(readAwarenessClientIds(update)).toEqual([document.clientID])
  })

  it("replaces authenticated identity before broadcasting awareness", () => {
    const { awareness, document } = createTrackedAwareness({ state: { cursor: { anchor: 1 }, user: { id: "forged", name: "Forged" } } })
    const update = awarenessProtocol.encodeAwarenessUpdate(awareness, [document.clientID])
    const secured = bindAwarenessIdentity(update, { color: "#2563EB", id: "user-1", name: "Maxi" })
    const { awareness: receiver } = createTrackedAwareness()
    awarenessProtocol.applyAwarenessUpdate(receiver, secured, "server")

    expect(receiver.getStates().get(document.clientID)).toEqual({
      cursor: { anchor: 1 },
      user: { color: "#2563EB", id: "user-1", name: "Maxi" },
    })
  })
})
