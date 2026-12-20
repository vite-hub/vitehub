import { afterEach, describe, expect, it } from "vitest"
import { z } from "zod"

import { registerWorkspacePlugin, openWorkspaceFiles } from "@vite-hub/workspace/internal/files"

import { documents, singleton } from "../../content/src/collections.ts"
import { defineContent, reference } from "../../content/src/index.ts"
import { runAgentWithContext } from "../src/internal/agent-run.ts"
import { historyWorkspace } from "../../content/test/history-workspace.ts"
import { content } from "../src/capabilities.ts"
import { resolveChatTriggerInvoker } from "../src/chat-message-input.ts"
import { webChat } from "../src/channels.ts"
import { codexDriver, defineAgent, defineAgentInvoker } from "../src/index.ts"
import { createAgentInspectionMetadata } from "../src/workspace-agent.ts"
import { createChannelChatRouteHandler } from "../src/server/internal.ts"
import { applyAgentToolPolicies } from "../src/tool-runtime.ts"

import type { ContentAuthorize } from "../../content/src/index.ts"
import type { ContentCapabilityOptions } from "../src/capabilities.ts"
import type { AgentInvoker, AgentCapabilityDefinition, AgentToolDefinition } from "../src/types.ts"

const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

const editor: AgentInvoker = { id: "user_1", kind: "authUser", label: "editor@example.com", meta: { authUserId: "user_1" } }
const viewer: AgentInvoker = { id: "user_2", kind: "authUser", label: "viewer@example.com", meta: { authUserId: "user_2" } }
const anonymous: AgentInvoker = { id: "anonymous:http", kind: "anonymous" }

const authUsers: Record<string, Record<string, unknown>> = {
  user_1: { email: "editor@example.com", id: "user_1", role: "editor" },
  user_2: { email: "viewer@example.com", id: "user_2", role: "viewer" },
}
const auth = {
  user: async (actor: AgentInvoker | undefined) => {
    const id = actor?.meta?.authUserId
    return String(id) === id ? authUsers[id] ?? null : null
  },
}

const editorsOnly: ContentAuthorize = ({ user, action }) => user?.role === "editor" || (action === "read-draft" && Boolean(user))

const fields = {
  title: z.string().min(1),
  date: z.coerce.date(),
  tags: z.array(z.string()).default([]),
}

async function setup({ authorize = editorsOnly, sessions = false, workspace }: { authorize?: ContentAuthorize | null, sessions?: boolean, workspace?: string } = {}) {
  workspace ??= await historyWorkspace(cleanup, { sessions })
  const runtime = defineContent({
    workspace,
    collections: {
      posts: documents({ path: "posts/**/*.md", fields }),
      pages: documents({ path: "pages/*.md", fields: { title: z.string() } }),
    },
    ...(authorize ? { authorize } : {}),
    logger: false,
  })
  cleanup.push(() => runtime.dispose())
  return runtime
}

async function setupMixed() {
  const runtime = defineContent({
    workspace: await historyWorkspace(cleanup),
    collections: {
      posts: documents({ path: "posts/*.md", fields: { title: z.string().min(1) } }),
      authors: documents({ path: "authors/*.yaml", fields: { name: z.string().min(1) }, label: { singular: "Author", plural: "People" } }),
      settings: singleton({ path: "settings.json", fields: { title: z.string().min(1), tagline: z.string().optional() } }),
    },
    authorize: editorsOnly,
    logger: false,
  })
  cleanup.push(() => runtime.dispose())
  return runtime
}

async function tools(
  capability: AgentCapabilityDefinition,
  runtime: unknown,
  actor: AgentInvoker = editor,
  primitives: Record<string, unknown> = { auth },
): Promise<Record<string, AgentToolDefinition>> {
  if (!(capability.tools instanceof Function)) throw new Error("content() must resolve tools from the Invocation context")
  return await capability.tools({
    invoker: actor,
    agentIdentity: { name: "editor" },
    capabilities: { ...primitives, content: runtime },
    context: new Map(),
  } as never) as Record<string, AgentToolDefinition>
}

async function run(tool: AgentToolDefinition | undefined, input: unknown): Promise<any> {
  if (!tool?.execute) throw new Error("expected an executable tool")
  return await tool.execute(input as never, {})
}

async function rejection(promise: Promise<unknown>): Promise<any> {
  try {
    await promise
  }
  catch (error) {
    return error
  }
  throw new Error("Expected the promise to reject.")
}

const hello = { title: "Hello", date: "2026-10-14", tags: ["vue"] }
const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString()

describe("content capability", () => {
  it("defines a write Capability over the content primitive and rejects invalid options", () => {
    expect(content()).toMatchObject({
      id: "content",
      metadata: { approval: ["content_publish", "content_schedule", "content_unschedule"], collections: "all", operations: ["read", "write", "publish"] },
      mode: "write",
      requires: [{ primitive: "content" }],
    })
    expect(content().metadata).not.toHaveProperty("lease")
    expect(content({ lease: "override" }).metadata).toMatchObject({ lease: "override" })
    expect(content({ operations: ["read"] })).toMatchObject({ metadata: { approval: [], operations: ["read"] }, mode: "read" })
    expect(content({ collections: ["posts"], policy: "allow" })).toMatchObject({ metadata: { approval: "allow", collections: ["posts"] } })
    expect(content({ policy: () => "deny" }).metadata).toMatchObject({ approval: "custom" })
    for (const options of [
      { operations: [] },
      { operations: ["delete"] },
      { collections: [] },
      { collections: ["posts", "posts"] },
      { policy: "maybe" },
      { user: "editor" },
      { lease: "always" },
      { mode: "write" },
    ]) {
      expect(() => content(options as ContentCapabilityOptions), JSON.stringify(options)).toThrow(expect.objectContaining({ code: "AGENT_C0012" }))
    }
  })

  it("derives tool input schemas from each collection's fields", async () => {
    const runtime = await setup()
    const all = await tools(content(), runtime)
    expect(Object.keys(all).sort()).toEqual([
      "content_get_document",
      "content_list_collections",
      "content_list_documents",
      "content_list_schedules",
      "content_publish",
      "content_save_draft",
      "content_schedule",
      "content_status",
      "content_unschedule",
    ])
    const save = all.content_save_draft!.inputSchema as any
    expect(save.type).toBe("object")
    expect(save.anyOf).toBeUndefined()
    expect(save.required).toEqual(["body", "collection", "data", "id", "ifDigest"])
    expect(save.properties.collection.enum).toEqual(["posts", "pages"])
    expect(save.properties.data.anyOf.map((schema: any) => schema.title)).toEqual(["posts", "pages"])
    expect(save.properties.data.anyOf[0]).toMatchObject({
      properties: { tags: { items: { type: "string" }, type: "array" }, title: { minLength: 1, type: "string" } },
      required: ["title", "date"],
      type: "object",
    })
    expect((all.content_publish!.inputSchema as any).properties.documents.items.required).toEqual(["collection", "digest", "id"])
    expect((all.content_schedule!.inputSchema as any).required).toEqual(["at", "documents"])
    expect((all.content_unschedule!.inputSchema as any).required).toEqual(["schedule"])

    const posts = await tools(content({ collections: ["posts"] }), runtime)
    const postsSave = posts.content_save_draft!.inputSchema as any
    expect(postsSave.properties.collection.enum).toEqual(["posts"])
    expect(postsSave.properties.data).toMatchObject({ required: ["title", "date"], type: "object" })
    expect(postsSave.properties.data.anyOf).toBeUndefined()

    expect(Object.keys(await tools(content({ operations: ["read"] }), runtime)).sort()).toEqual([
      "content_get_document",
      "content_list_collections",
      "content_list_documents",
      "content_list_schedules",
      "content_status",
    ])
    expect(await rejection(tools(content({ collections: ["drafts"] }), runtime))).toMatchObject({ code: "AGENT_R1012" })
    expect(await rejection(tools(content(), { collections: () => [] }))).toMatchObject({ code: "AGENT_R1011" })
    expect(await rejection(tools(content(), undefined))).toMatchObject({ code: "AGENT_R0104" })
  })

  it("requires approval to publish, schedule, and unschedule by default and lets policy replace the defaults", async () => {
    const runtime = await setup()
    const guarded = applyAgentToolPolicies(await tools(content(), runtime))!
    const saved = await run(guarded.content_save_draft, { collection: "posts", id: "hello", data: hello, body: "# Hello\n", ifDigest: null })
    expect(saved).toMatchObject({ ok: true, document: { collection: "posts", id: "hello" } })
    const reviewed = { documents: [{ collection: "posts", digest: saved.document.digest, id: "hello" }] }
    expect(await rejection(run(guarded.content_publish, reviewed))).toMatchObject({ code: "APPROVAL_REQUIRED" })
    expect(await rejection(run(guarded.content_schedule, { ...reviewed, at: inAnHour() }))).toMatchObject({ code: "APPROVAL_REQUIRED" })
    expect(await runtime.collection("posts").get("hello")).toBeNull()
    expect(await runtime.schedules()).toEqual([])
    const scheduled = await runtime.schedule({ at: inAnHour(), expect: [{ collection: "posts", id: "hello", digest: saved.document.digest }] })
    expect(await rejection(run(guarded.content_unschedule, { schedule: scheduled.id }))).toMatchObject({ code: "APPROVAL_REQUIRED" })
    expect(await runtime.schedules()).toHaveLength(1)

    const approving = applyAgentToolPolicies(await tools(content({ policy: "require-approval" }), runtime))!
    expect(await rejection(run(approving.content_save_draft, { collection: "posts", id: "next", data: hello, body: "", ifDigest: null }))).toMatchObject({ code: "APPROVAL_REQUIRED" })

    const unattended = applyAgentToolPolicies(await tools(content({ policy: "allow" }), runtime))!
    expect(await run(unattended.content_unschedule, { schedule: scheduled.id })).toEqual({ ok: true, schedule: scheduled.id })
    expect(await run(unattended.content_publish, reviewed)).toMatchObject({
      ok: true,
      documents: [{ change: "add", collection: "posts", id: "hello" }],
    })
    expect(await runtime.collection("posts").get("hello")).toMatchObject({ data: { title: "Hello" } })
  })

  it("lists, reads, saves, compares, and publishes documents on the Blob + Database Store", async () => {
    const runtime = await setup()
    const editorTools = await tools(content({ collections: ["posts"] }), runtime)

    expect(await run(editorTools.content_list_collections, {})).toEqual({
      collections: [{
        access: { publish: true, read: true, write: true },
        fields: ["title", "date", "tags"],
        format: "markdown",
        kind: "documents",
        label: "Posts",
        name: "posts",
        path: "posts/**/*.md",
        titleField: "title",
      }],
    })
    const created = await run(editorTools.content_save_draft, { collection: "posts", id: "2026/hello", data: hello, body: "# Hello\n", ifDigest: null })
    expect(created).toMatchObject({ ok: true, document: { collection: "posts", id: "2026/hello", path: "posts/2026/hello.md", data: { tags: ["vue"], title: "Hello" } } })
    expect(created.document.body).toBeUndefined()
    expect(created.issues).toBeUndefined()

    expect(await run(editorTools.content_get_document, { collection: "posts", id: "2026/hello" })).toMatchObject({ ok: false, error: { code: "CONTENT_NOT_FOUND" } })
    const draft = await run(editorTools.content_get_document, { collection: "posts", id: "2026/hello", ref: "draft" })
    expect(draft).toMatchObject({ ok: true, ref: "draft", document: { body: "# Hello\n", digest: created.document.digest, updatedAt: expect.any(String) } })
    expect(draft.document).not.toHaveProperty("nodes")

    const updated = await run(editorTools.content_save_draft, {
      collection: "posts", id: "2026/hello", data: { ...hello, title: "Hello again" }, body: "# Hello again\n", ifDigest: draft.document.digest,
    })
    expect(updated).toMatchObject({ ok: true, document: { data: { title: "Hello again" } } })
    expect(await run(editorTools.content_list_documents, { collection: "posts", ref: "draft", search: "again" })).toMatchObject({
      items: [{ id: "2026/hello" }], nextCursor: null, ref: "draft", total: 1,
    })
    expect(await run(editorTools.content_list_documents, { collection: "posts" })).toMatchObject({ items: [], ref: "published", total: 0 })
    expect(await run(editorTools.content_status, { collection: "posts" })).toEqual({
      collection: "posts",
      documents: [{ collection: "posts", draft: updated.document.digest, id: "2026/hello", published: null, state: "draft" }],
    })

    const published = await run(editorTools.content_publish, { documents: [{ collection: "posts", digest: updated.document.digest, id: "2026/hello" }] })
    expect(published).toMatchObject({ ok: true, documents: [{ change: "add", id: "2026/hello" }], revision: expect.any(String) })
    expect(await run(editorTools.content_list_documents, { collection: "posts", filter: { tags: "vue" } })).toMatchObject({ items: [{ id: "2026/hello" }], total: 1 })
    expect(await run(editorTools.content_status, { collection: "posts", id: "2026/hello" })).toMatchObject({ documents: [{ state: "published" }] })

    const revisions = await runtime.revisions("posts", "2026/hello")
    expect(revisions.revisions[0]!.metadata).toMatchObject({ agent: { actor: "user_1", name: "editor" } })
    expect(revisions.revisions[1]!.metadata).toMatchObject({ agent: { actor: "user_1", name: "editor" } })
  })

  it("discovers Comark components and edits their Markdown without overwriting another draft or a reference", async () => {
    const banner = {
      description: "A heading and a link.",
      template: "## **First steps**\n\n[Read the guide](/guide)",
      content: { headline: { from: "heading", required: true, unwrap: true } },
      children: { note: { required: false } },
      props: {
        tone: { type: "string", options: ["info", "quiet"], default: "info" },
        ":speaker": { type: "string", format: "reference", default: "frontmatter.author" },
      },
    } as const
    const runtime = defineContent({
      workspace: await historyWorkspace(cleanup),
      collections: {
        authors: documents({ path: "authors/*.md", fields: { name: z.string() } }),
        posts: documents({
          path: "posts/*.md",
          fields: { author: reference("authors") },
          components: { banner },
        }),
      },
      authorize: editorsOnly,
      logger: false,
    })
    cleanup.push(() => runtime.dispose())
    const posts = runtime.collection("posts")
    const target = { collection: "posts", id: "guide" }
    const body = '::banner{tone="info" :speaker="frontmatter.author"}\n## **First steps**\n\n[Read the guide](/guide)\n::\n\n::other\nKeep this.\n::\n'
    await runtime.collection("authors").save("lee", { data: { name: "Lee" } })
    await posts.save(target.id, { data: { author: "lee" }, body })
    await runtime.publish()

    const capability = content({ collections: ["posts"], operations: ["read", "write"] })
    const agent = defineAgent({
      runtime: false,
      capabilities: [capability],
      invoker: defineAgentInvoker({ resolve: () => editor }),
      driver: { async run(context) {
        const catalog = await run(context.tools?.content_list_collections, {})
        expect(catalog.collections).toMatchObject([{ name: "posts", components: { banner: { kind: "block", ...banner } } }])
        const { document } = await run(context.tools?.content_get_document, { ...target, ref: "draft" })
        const edit = { ...target, data: document.data, body: document.body.replace("Read", "Open"), ifDigest: document.digest }
        const saved = await run(context.tools?.content_save_draft, edit)
        expect(saved.ok).toBe(true)
        expect(await run(context.tools?.content_save_draft, { ...edit, body })).toMatchObject({ ok: false, error: { code: "WORKSPACE_CONFLICT" } })
        return "Updated the link."
      } },
    })
    await runAgentWithContext(agent, {
      runtime: "unknown", waitUntil: () => {},
      capabilities: { auth, content: runtime },
    }, { prompt: "Change Read to Open in the banner link." })
    const draft = await posts.get(target.id, { ref: "draft" })
    expect(draft).toMatchObject({ body: body.replace("Read", "Open"), data: { author: "lee" } })
    expect((await posts.get(target.id))?.body).toBe(body)
    const reader = await tools(capability, runtime, viewer)
    await expect(run(reader.content_save_draft, { ...target, data: draft!.data, body, ifDigest: draft!.digest })).rejects.toMatchObject({ code: "CAPABILITY_DENIED" })
    const visitor = await tools(capability, runtime, anonymous)
    expect((await run(visitor.content_list_collections, {})).collections[0]).not.toHaveProperty("components")
  })

  it("saves drafts with field issues and refuses to publish or schedule them", async () => {
    const runtime = await setup()
    const editorTools = await tools(content({ policy: "allow" }), runtime)

    const invalid = await run(editorTools.content_save_draft, { collection: "posts", id: "hello", data: { title: "", tags: "vue" }, body: "", ifDigest: null })
    expect(invalid).toMatchObject({ ok: true, document: { id: "hello" }, hint: expect.stringContaining("cannot be published") })
    expect(invalid.issues.map((issue: { field: string }) => issue.field).sort()).toEqual(["date", "tags", "title"])
    expect(await run(editorTools.content_status, { collection: "posts", id: "hello" })).toMatchObject({ documents: [{ id: "hello", issues: 3 }] })
    expect(await run(editorTools.content_get_document, { collection: "posts", id: "hello", ref: "draft" })).toMatchObject({
      ok: true, document: { issues: expect.any(Array) }, hint: expect.stringContaining("field issues"),
    })

    const pinned = { documents: [{ collection: "posts", digest: invalid.document.digest, id: "hello" }] }
    const refused = await run(editorTools.content_publish, pinned)
    expect(refused).toMatchObject({
      ok: false,
      error: { code: "CONTENT_INVALID", documents: [{ collection: "posts", id: "hello", path: "posts/hello.md", issues: expect.any(Array) }], hint: expect.stringContaining("content_save_draft") },
    })
    expect(await run(editorTools.content_schedule, { ...pinned, at: inAnHour() })).toMatchObject({
      ok: false, error: { code: "CONTENT_INVALID", documents: [{ collection: "posts", id: "hello" }] },
    })
    expect(await runtime.collection("posts").get("hello")).toBeNull()
    expect(await runtime.schedules()).toEqual([])

    const fixed = await run(editorTools.content_save_draft, { collection: "posts", id: "hello", data: hello, body: "", ifDigest: invalid.document.digest })
    expect(fixed).toMatchObject({ ok: true })
    expect(fixed.issues).toBeUndefined()
    expect(await run(editorTools.content_publish, { documents: [{ collection: "posts", digest: fixed.document.digest, id: "hello" }] })).toMatchObject({ ok: true })

    expect(await run(editorTools.content_save_draft, { collection: "posts", id: "broken", data: "title", body: "", ifDigest: null })).toMatchObject({
      ok: false, error: { code: "CONTENT_INVALID" },
    })
  })

  it("returns conflicts as results the model can act on", async () => {
    const runtime = await setup()
    const editorTools = await tools(content({ policy: "allow" }), runtime)

    const first = await run(editorTools.content_save_draft, { collection: "posts", id: "hello", data: hello, body: "One\n", ifDigest: null })
    await runtime.collection("posts").save("hello", { data: hello, body: "Edited by someone else\n" })
    const conflict = await run(editorTools.content_save_draft, { collection: "posts", id: "hello", data: hello, body: "Two\n", ifDigest: first.document.digest })
    const current = await runtime.collection("posts").get("hello", { ref: "draft" })
    expect(conflict).toMatchObject({ ok: false, error: { code: "WORKSPACE_CONFLICT", currentDigest: current!.digest, hint: expect.stringContaining("content_get_document") } })
    expect(await run(editorTools.content_save_draft, { collection: "posts", id: "hello", data: hello, body: "Two\n", ifDigest: conflict.error.currentDigest })).toMatchObject({ ok: true })
    expect(await run(editorTools.content_save_draft, { collection: "posts", id: "hello", data: hello, body: "Three\n", ifDigest: null })).toMatchObject({
      ok: false, error: { code: "WORKSPACE_CONFLICT" },
    })
    expect(await run(editorTools.content_save_draft, { collection: "posts", id: "hello", data: hello, ifDigest: null })).toMatchObject({
      ok: false, error: { code: "CONTENT_INVALID", issues: [{ path: ["body"] }] },
    })

    const [reviewed] = (await run(editorTools.content_status, { collection: "posts", id: "hello" })).documents
    await runtime.collection("posts").save("hello", { data: hello, body: "Saved after review\n" })
    const changed = await run(editorTools.content_publish, { documents: [{ collection: "posts", digest: reviewed.draft, id: "hello" }] })
    const latest = await runtime.collection("posts").get("hello", { ref: "draft" })
    expect(changed).toMatchObject({
      ok: false,
      error: {
        code: "WORKSPACE_CONFLICT",
        documents: [{ actual: latest!.digest, collection: "posts", expected: reviewed.draft, id: "hello" }],
        hint: expect.stringContaining("content_status"),
      },
    })
    expect(await run(editorTools.content_schedule, { at: inAnHour(), documents: [{ collection: "posts", digest: reviewed.draft, id: "hello" }] })).toMatchObject({
      ok: false, error: { code: "WORKSPACE_CONFLICT", documents: [{ collection: "posts", id: "hello" }] },
    })
    expect(await runtime.collection("posts").get("hello")).toBeNull()
    expect(await run(editorTools.content_publish, { documents: [{ collection: "posts", digest: latest!.digest, id: "hello" }] })).toMatchObject({
      ok: true, documents: [{ change: "add", id: "hello" }],
    })
    expect(await run(editorTools.content_publish, { documents: [{ collection: "posts", digest: null, id: "missing" }] })).toMatchObject({ ok: true, documents: [] })
    expect(await run(editorTools.content_publish, { documents: [] })).toMatchObject({ ok: false, error: { code: "CONTENT_INVALID" } })
    expect(await run(editorTools.content_publish, { documents: [{ collection: "posts", digest: null }] })).toMatchObject({
      ok: false, error: { code: "CONTENT_INVALID", issues: [{ path: ["documents.0.id"] }] },
    })
    expect(await run(editorTools.content_publish, {
      documents: [{ collection: "posts", digest: null, id: "hello" }, { collection: "posts", digest: null, id: "hello" }],
    })).toMatchObject({ ok: false, error: { code: "CONTENT_R0009" } })
  })

  it("returns a published document that no longer validates as text the model can repair", async () => {
    const workspace = await historyWorkspace(cleanup)
    const runtime = await setup({ workspace })
    await runtime.collection("posts").save("untagged", { data: { title: "Untagged", date: "2026-01-01" }, body: "Body\n" })
    await runtime.publish()
    const stricter = defineContent({
      workspace,
      collections: { posts: documents({ path: "posts/**/*.md", fields: { ...fields, tags: z.array(z.string()).min(1) } }) },
      authorize: editorsOnly,
      logger: false,
    })
    cleanup.push(() => stricter.dispose())
    const editorTools = await tools(content({ collections: ["posts"], policy: "allow" }), stricter)

    const invalid = await run(editorTools.content_get_document, { collection: "posts", id: "untagged" })
    const { draft } = (await stricter.collection("posts").status("untagged"))!
    expect(invalid).toMatchObject({
      ok: false,
      error: { code: "CONTENT_INVALID", digest: draft, hint: expect.stringContaining("ifDigest"), text: expect.stringContaining("title: Untagged") },
    })
    expect(await run(editorTools.content_save_draft, {
      collection: "posts", id: "untagged", data: { title: "Untagged", date: "2026-01-01", tags: ["fixed"] }, body: "Body\n", ifDigest: invalid.error.digest,
    })).toMatchObject({ ok: true })
  })

  it("reads, saves, publishes, and schedules singletons and data collections without a body", async () => {
    const runtime = await setupMixed()
    const editorTools = await tools(content({ policy: "allow" }), runtime)

    expect((await run(editorTools.content_list_collections, {})).collections).toEqual([
      expect.objectContaining({ format: "markdown", kind: "documents", label: "Posts", name: "posts", titleField: "title" }),
      expect.objectContaining({ fields: ["name"], format: "yaml", kind: "documents", label: "People", name: "authors", titleField: "name" }),
      { access: { publish: true, read: true, write: true }, fields: ["title", "tagline"], format: "json", id: "settings", kind: "singleton", label: "Settings", name: "settings", path: "settings.json", titleField: "title" },
    ])
    const save = editorTools.content_save_draft!.inputSchema as any
    expect(save.type).toBe("object")
    expect(save.required).toEqual(["body", "collection", "data", "id", "ifDigest"])
    expect(save.properties.body.description).toContain("Use null for a JSON or YAML collection")
    expect((editorTools.content_get_document!.inputSchema as any).required).toEqual(["collection", "id"])
    expect((editorTools.content_publish!.inputSchema as any).properties.documents.items.required).toEqual(["collection", "digest", "id"])

    expect(await run(editorTools.content_save_draft, { collection: "settings", data: { title: "Site" }, body: "Text", ifDigest: null })).toMatchObject({
      ok: false, error: { code: "CONTENT_INVALID", issues: [{ path: ["body"] }] },
    })
    expect(await run(editorTools.content_save_draft, { collection: "settings", id: "other", data: { title: "Site" }, ifDigest: null })).toMatchObject({
      ok: false, error: { code: "CONTENT_INVALID", issues: [{ path: ["id"] }] },
    })
    expect(await run(editorTools.content_save_draft, { collection: "posts", data: { title: "Post" }, body: "", ifDigest: null })).toMatchObject({
      ok: false, error: { code: "CONTENT_INVALID", issues: [{ path: ["id"] }] },
    })
    const saved = await run(editorTools.content_save_draft, { collection: "settings", data: { title: "Site" }, body: "", ifDigest: null })
    expect(saved).toMatchObject({ ok: true, document: { collection: "settings", id: "settings", path: "settings.json", data: { title: "Site" } } })
    expect(await run(editorTools.content_get_document, { collection: "settings", ref: "draft" })).toMatchObject({ ok: true, document: { id: "settings", body: "" } })
    expect(await run(editorTools.content_get_document, { collection: "settings", id: "settings", ref: "draft" })).toMatchObject({ ok: true })
    expect(await run(editorTools.content_status, { collection: "settings" })).toMatchObject({ documents: [{ id: "settings", state: "draft", draft: saved.document.digest }] })
    expect(await run(editorTools.content_list_documents, { collection: "settings", ref: "draft" })).toMatchObject({ items: [{ id: "settings" }], total: 1 })

    const author = await run(editorTools.content_save_draft, { collection: "authors", id: "ana", data: { name: "Ana" }, ifDigest: null })
    expect(author).toMatchObject({ ok: true, document: { path: "authors/ana.yaml" } })
    expect(await run(editorTools.content_save_draft, { collection: "authors", id: "ben", data: { name: "Ben" }, body: "Bio", ifDigest: null })).toMatchObject({
      ok: false, error: { code: "CONTENT_INVALID", issues: [{ path: ["body"] }] },
    })

    expect(await run(editorTools.content_publish, { documents: [{ collection: "settings", digest: saved.document.digest }] })).toMatchObject({
      ok: true, documents: [{ change: "add", collection: "settings", id: "settings" }],
    })
    expect(await runtime.collection("settings").get()).toMatchObject({ data: { title: "Site" } })

    const next = await run(editorTools.content_save_draft, { collection: "settings", data: { title: "Site", tagline: "Fast" }, ifDigest: saved.document.digest })
    const scheduled = await run(editorTools.content_schedule, {
      at: inAnHour(),
      documents: [{ collection: "settings", digest: next.document.digest }, { collection: "authors", id: "ana", digest: author.document.digest }],
    })
    expect(scheduled).toMatchObject({
      ok: true,
      schedule: { documents: [{ collection: "settings", id: "settings", digest: next.document.digest }, { collection: "authors", id: "ana" }], status: "pending" },
    })
    expect(await run(editorTools.content_status, { collection: "settings" })).toMatchObject({ documents: [{ schedule: { id: scheduled.schedule.id, status: "pending" } }] })
  })

  it("schedules reviewed drafts, lists schedules, and cancels them", async () => {
    const runtime = await setup()
    const editorTools = await tools(content({ policy: "allow" }), runtime)
    const saved = await run(editorTools.content_save_draft, { collection: "posts", id: "hello", data: hello, body: "Hello\n", ifDigest: null })
    const documents = [{ collection: "posts", digest: saved.document.digest, id: "hello" }]

    expect(await run(editorTools.content_schedule, { at: "2000-01-01T00:00:00Z", documents })).toMatchObject({
      ok: false, error: { code: "CONTENT_R0011", hint: expect.stringContaining("future ISO timestamp"), message: expect.stringContaining("must be in the future") },
    })
    const at = inAnHour()
    const scheduled = await run(editorTools.content_schedule, { at, documents, message: "Launch" })
    expect(scheduled).toEqual({
      ok: true,
      schedule: { at: expect.any(String), createdAt: expect.any(String), documents, id: expect.any(String), message: "Launch", status: "pending" },
    })
    expect(new Date(scheduled.schedule.at).getTime()).toBe(new Date(at).getTime())
    expect((await runtime.schedules())[0]!.metadata).toMatchObject({ agent: { actor: "user_1", name: "editor" } })
    expect(await run(editorTools.content_list_schedules, {})).toEqual({ schedules: [scheduled.schedule] })
    expect(await run(editorTools.content_list_schedules, { collection: "posts", id: "hello", status: "pending" })).toEqual({ schedules: [scheduled.schedule] })
    expect(await run(editorTools.content_list_schedules, { collection: "pages" })).toEqual({ schedules: [] })
    expect(await run(editorTools.content_status, { collection: "posts", id: "hello" })).toMatchObject({
      documents: [{ schedule: { digest: saved.document.digest, id: scheduled.schedule.id, status: "pending" } }],
    })

    const viewerTools = applyAgentToolPolicies(await tools(content(), runtime, viewer))!
    expect(await run(viewerTools.content_list_schedules, {})).toEqual({ schedules: [scheduled.schedule] })
    expect(await rejection(run(viewerTools.content_unschedule, { schedule: scheduled.schedule.id }))).toMatchObject({ code: "CAPABILITY_DENIED" })
    expect(await rejection(run(viewerTools.content_schedule, { at, documents }))).toMatchObject({ code: "CAPABILITY_DENIED" })

    const pagesOnly = await tools(content({ collections: ["pages"], policy: "allow" }), runtime)
    expect(await run(pagesOnly.content_list_schedules, {})).toEqual({ schedules: [] })
    expect(await rejection(run(pagesOnly.content_unschedule, { schedule: scheduled.schedule.id }))).toMatchObject({ code: "CAPABILITY_DENIED" })

    expect(await run(editorTools.content_unschedule, { schedule: scheduled.schedule.id })).toEqual({ ok: true, schedule: scheduled.schedule.id })
    expect(await runtime.schedules()).toEqual([])
    expect(await run(editorTools.content_unschedule, { schedule: scheduled.schedule.id })).toMatchObject({ ok: false, error: { code: "CONTENT_NOT_FOUND" } })
  })

  it("honours edit leases unless the definition opts in to override them", async () => {
    const runtime = await setup({ sessions: true })
    const saved = await runtime.collection("posts").save("hello", { data: hello, body: "Hello\n" })
    const lease = await runtime.sessions.acquire("posts", "hello", { session: "tab-ana-0001", user: { id: "ana", name: "Ana" } })
    expect(lease.editing).toBe(true)

    const honouring = await tools(content({ policy: "allow" }), runtime)
    const held = await run(honouring.content_save_draft, { collection: "posts", id: "hello", data: hello, body: "Agent\n", ifDigest: saved.digest })
    expect(held).toEqual({
      ok: false,
      error: {
        code: "CONTENT_LEASE_HELD",
        hint: expect.stringContaining("wait until the lease expires"),
        holder: { expiresAt: expect.any(String), kind: "edit", name: "Ana", since: expect.any(String) },
        message: expect.stringContaining("Ana"),
      },
    })
    expect((await runtime.collection("posts").get("hello", { ref: "draft" }))!.body).toBe("Hello\n")
    expect(await run(honouring.content_save_draft, { collection: "posts", id: "hello", data: hello, body: "Agent\n", ifDigest: saved.digest, lease: "override" })).toMatchObject({
      ok: false, error: { code: "CONTENT_LEASE_HELD" },
    })

    const overriding = await tools(content({ lease: "override", policy: "allow" }), runtime)
    expect(await run(overriding.content_save_draft, { collection: "posts", id: "hello", data: hello, body: "Agent\n", ifDigest: saved.digest })).toMatchObject({ ok: true })
    expect((await runtime.collection("posts").get("hello", { ref: "draft" }))!.body).toBe("Agent\n")
  })

  it("never shows a document that authorize hides from the user", async () => {
    const runtime = await setup({
      authorize: ({ user, action, id }) => user?.role === "editor" || (action === "read-draft" && Boolean(user) && id !== "secret"),
    })
    const posts = runtime.collection("posts")
    await posts.save("hello", { data: { ...hello, title: "Hello launch" }, body: "Hello\n" })
    await posts.save("secret", { data: { ...hello, title: "Secret launch" }, body: "Secret\n" })
    await runtime.publish()
    const visible = await posts.save("hello", { data: { ...hello, title: "Hello launch" }, body: "Hello again\n" })
    const secret = await posts.save("secret", { data: { ...hello, title: "Secret launch" }, body: "Secret again\n" })
    const extra = await runtime.collection("pages").save("about", { data: { title: "About" } })
    const both = await runtime.schedule({ at: inAnHour(), expect: [{ collection: "posts", id: "hello", digest: visible.digest }, { collection: "posts", id: "secret", digest: secret.digest }] })
    const alone = await runtime.schedule({ at: inAnHour(), expect: [{ collection: "pages", id: "about", digest: extra.digest }] })
    expect((await runtime.schedules()).map(schedule => schedule.id).sort()).toEqual([alone.id, both.id].sort())

    const viewerTools = await tools(content({ operations: ["read"] }), runtime, viewer)
    for (const ref of ["draft", "published"]) {
      const listed = await run(viewerTools.content_list_documents, { collection: "posts", ref })
      expect(listed, ref).toMatchObject({ items: [{ id: "hello" }], total: 1 })
      expect(await run(viewerTools.content_list_documents, { collection: "posts", ref, search: "launch" }), ref).toMatchObject({ items: [{ id: "hello" }], total: 1 })
      expect(await run(viewerTools.content_list_documents, { collection: "posts", ref, search: "secret" }), ref).toMatchObject({ items: [], total: 0 })
      expect(await run(viewerTools.content_list_documents, { collection: "posts", ref, filter: { id: ["secret"] } }), ref).toMatchObject({ items: [], total: 0 })
      expect(await rejection(run(viewerTools.content_get_document, { collection: "posts", id: "secret", ref })), ref).toMatchObject({ code: "CAPABILITY_DENIED" })
    }
    expect((await run(viewerTools.content_status, { collection: "posts" })).documents.map((status: { id: string }) => status.id)).toEqual(["hello"])
    expect(await rejection(run(viewerTools.content_status, { collection: "posts", id: "secret" }))).toMatchObject({ code: "CAPABILITY_DENIED" })
    expect((await run(viewerTools.content_list_schedules, {})).schedules.map((schedule: { id: string }) => schedule.id)).toEqual([alone.id])
    expect(await run(viewerTools.content_list_schedules, { collection: "posts", id: "secret" })).toEqual({ schedules: [] })
    expect(JSON.stringify(await run(viewerTools.content_list_schedules, {}))).not.toContain("secret")

    const editorTools = await tools(content({ operations: ["read"] }), runtime)
    expect(await run(editorTools.content_list_documents, { collection: "posts" })).toMatchObject({ total: 2 })
    expect((await run(editorTools.content_list_schedules, {})).schedules).toHaveLength(2)
  })

  it("denies actions through content.can() with the Auth user behind the Actor", async () => {
    const runtime = await setup()
    await runtime.collection("posts").save("hello", { data: hello, body: "Draft\n" })
    await runtime.publish()
    const unpublished = await runtime.collection("posts").save("hello", { data: { ...hello, title: "Unpublished" }, body: "Draft\n" })
    const reviewed = { documents: [{ collection: "posts", digest: unpublished.digest, id: "hello" }] }

    const viewerTools = await tools(content({ policy: "allow" }), runtime, viewer)
    expect(await run(viewerTools.content_get_document, { collection: "posts", id: "hello", ref: "draft" })).toMatchObject({ document: { data: { title: "Unpublished" } } })
    expect(await rejection(run(viewerTools.content_save_draft, { collection: "posts", id: "hello", data: hello, body: "", ifDigest: null }))).toMatchObject({
      code: "CAPABILITY_DENIED", details: { action: "write", collection: "posts", id: "hello" },
    })
    expect(await rejection(run(viewerTools.content_publish, reviewed))).toMatchObject({ code: "CAPABILITY_DENIED", details: { action: "publish", id: "hello" } })
    const guardedViewer = applyAgentToolPolicies(await tools(content(), runtime, viewer))!
    expect(await rejection(run(guardedViewer.content_publish, reviewed))).toMatchObject({ code: "CAPABILITY_DENIED" })
    expect(await rejection(run(guardedViewer.content_save_draft, { collection: "posts", id: "hello", data: hello, body: "", ifDigest: null }))).toMatchObject({ code: "CAPABILITY_DENIED" })
    expect(await run(viewerTools.content_list_collections, {})).toMatchObject({
      collections: [{ access: { publish: false, read: true, write: false }, name: "posts" }, { name: "pages" }],
    })

    const anonymousTools = await tools(content(), runtime, anonymous)
    expect(await rejection(run(anonymousTools.content_get_document, { collection: "posts", id: "hello" }))).toMatchObject({ code: "CAPABILITY_DENIED" })
    expect(await rejection(run(anonymousTools.content_get_document, { collection: "posts", id: "hello", ref: "draft" }))).toMatchObject({ code: "CAPABILITY_DENIED" })
    expect(await rejection(run(anonymousTools.content_list_documents, { collection: "posts" }))).toMatchObject({ code: "CAPABILITY_DENIED" })
    expect(await rejection(run(anonymousTools.content_status, { collection: "posts" }))).toMatchObject({ code: "CAPABILITY_DENIED" })
    expect(await run(anonymousTools.content_list_schedules, {})).toEqual({ schedules: [] })

    const withoutAuth = await tools(content({ policy: "allow" }), runtime, editor, {})
    expect(await rejection(run(withoutAuth.content_status, { collection: "posts" }))).toMatchObject({ code: "CAPABILITY_DENIED" })

    const mapped = await tools(content({ policy: "allow", user: actor => ({ id: actor.id, role: actor.id === "user_2" ? "editor" : "none" }) }), runtime, viewer)
    expect(await run(mapped.content_save_draft, { collection: "pages", id: "about", data: { title: "About" }, body: "", ifDigest: null })).toMatchObject({ ok: true })
  })

  it("passes the Auth user and the Actor to authorize", async () => {
    const decisions: unknown[] = []
    const runtime = await setup({
      authorize: (context) => {
        decisions.push(context)
        return context.actor?.kind === "authUser"
      },
    })
    await runtime.collection("pages").save("about", { data: { title: "About" } })
    const editorTools = await tools(content({ policy: "allow" }), runtime)
    await run(editorTools.content_status, { collection: "posts", id: "hello" })
    await run(editorTools.content_status, { collection: "pages" })
    expect(decisions).toEqual([
      { action: "read-draft", actor: editor, collection: "posts", id: "hello", tenant: null, user: authUsers.user_1 },
      { action: "read-draft", actor: editor, collection: "pages", tenant: null, user: authUsers.user_1 },
      { action: "read-draft", actor: editor, collection: "pages", id: "about", tenant: null, user: authUsers.user_1 },
    ])
  })

  it("denies every action without an authorize policy", async () => {
    const runtime = await setup({ authorize: null })
    const saved = await runtime.collection("posts").save("hello", { data: hello })
    const scheduled = await runtime.schedule({ at: inAnHour(), expect: [{ collection: "posts", id: "hello", digest: saved.digest }] })
    const editorTools = await tools(content({ policy: "allow" }), runtime)
    expect(await run(editorTools.content_list_collections, {})).toMatchObject({
      collections: [{ access: { publish: false, read: false, write: false } }, { access: { publish: false, read: false, write: false } }],
    })
    expect(await run(editorTools.content_list_schedules, {})).toEqual({ schedules: [] })
    for (const [name, input] of [
      ["content_list_documents", { collection: "posts" }],
      ["content_list_documents", { collection: "posts", ref: "draft" }],
      ["content_get_document", { collection: "posts", id: "hello" }],
      ["content_status", { collection: "posts" }],
      ["content_save_draft", { collection: "posts", id: "hello", data: hello, body: "", ifDigest: null }],
      ["content_publish", { documents: [{ collection: "posts", digest: null, id: "hello" }] }],
      ["content_schedule", { at: inAnHour(), documents: [{ collection: "posts", digest: null, id: "hello" }] }],
      ["content_unschedule", { schedule: scheduled.id }],
    ] as const) {
      expect(await rejection(run(editorTools[name], input)), name).toMatchObject({ code: "CAPABILITY_DENIED" })
    }
  })

  it("lists the Content tools in Agent inspection", () => {
    const inspected = createAgentInspectionMetadata(defineAgent({
      capabilities: [content({ collections: ["posts"], operations: ["read", "write"] })],
      driver: codexDriver(),
      workspace: { mode: "write" },
    }))
    expect(inspected.tools).toContainEqual(expect.objectContaining({
      commands: ["content_list_collections", "content_list_documents", "content_get_document", "content_status", "content_list_schedules", "content_save_draft"],
      description: "Read, draft, publish, and schedule documents in the posts Content collections.",
      name: "content",
    }))
  })

  it("schedules only the source locale of localized collections", async () => {
    const runtime = defineContent({
      workspace: await historyWorkspace(cleanup),
      collections: {
        docs: documents({ path: "docs/{locale}/*.md", locales: ["en", "es"], fields: { title: z.string() } }),
      },
      authorize: editorsOnly,
      logger: false,
    })
    cleanup.push(() => runtime.dispose())
    const all = await tools(content({ policy: "allow" }), runtime)
    const localeSchema = (locales: string[]) => ({
      properties: {
        documents: {
          items: { properties: { locale: { anyOf: [{ enum: locales, type: "string" }, { type: "null" }] } } },
        },
      },
    })
    expect.soft(all.content_schedule!.inputSchema).toMatchObject(localeSchema(["en"]))
    expect(all.content_publish!.inputSchema).toMatchObject(localeSchema(["en", "es"]))

    const saved = await runtime.collection("docs").save("guide", { data: { title: "Guide" } })
    const document = { collection: "docs", id: "guide", digest: saved.digest }
    for (const locale of [undefined, null, "en"]) {
      const result = await run(all.content_schedule, { at: inAnHour(), documents: [{ ...document, locale }] })
      expect(result).toMatchObject({ ok: true, schedule: { status: "pending" } })
      await runtime.unschedule(result.schedule.id)
    }
    expect(await run(all.content_schedule, { at: inAnHour(), documents: [{ ...document, locale: "es" }] }))
      .toMatchObject({ ok: false, error: { code: "CONTENT_INVALID", issues: [{ path: ["documents.0.locale"] }] } })
    expect(await runtime.schedules()).toEqual([])
  })

  it("lists missing and stale translations and saves them with locale", async () => {
    const runtime = defineContent({
      workspace: await historyWorkspace(cleanup),
      collections: {
        docs: documents({ path: "docs/{locale}/*.md", locales: ["en", "es"], fields: { title: z.string().min(1) } }),
        posts: documents({ path: "posts/*.md", fields: { title: z.string().min(1) } }),
      },
      authorize: editorsOnly,
      logger: false,
    })
    cleanup.push(() => runtime.dispose())
    const all = await tools(content(), runtime)
    expect((all.content_save_draft!.inputSchema as any).required).toEqual(["body", "collection", "data", "id", "ifDigest", "locale", "sourceDigest"])
    expect((all.content_list_translations!.inputSchema as any).properties).toMatchObject({ collection: { enum: ["docs"] }, locale: { enum: ["en", "es"] } })
    expect((await run(all.content_list_collections, {})).collections).toContainEqual(expect.objectContaining({ name: "docs", locales: ["en", "es"] }))

    const docs = runtime.collection("docs")
    await docs.save("guide", { data: { title: "Guide" }, body: "Hello.\n" })
    await docs.save("intro", { data: { title: "Intro" } })
    expect(await run(all.content_list_translations, { collection: "docs", locale: "es" })).toEqual({
      collection: "docs",
      locale: "es",
      translations: [
        { id: "guide", state: "missing" },
        { id: "intro", state: "missing" },
      ],
    })
    const read = await run(all.content_get_document, { collection: "docs", id: "guide", ref: "draft", locale: "es" })
    expect(read).toMatchObject({ ok: true, document: { locale: "en", fallback: true, source: { path: "docs/en/guide.md", digest: expect.stringMatching(/^sha256-[0-9a-f]{64}$/) } } })
    const source = read.document.source

    expect(await run(all.content_save_draft, { collection: "docs", id: "guide", data: { title: "Guía" }, body: "Hola.\n", ifDigest: null, locale: "es", sourceDigest: read.document.digest }))
      .toMatchObject({ ok: false, error: { code: "CONTENT_INVALID", issues: [{ path: ["sourceDigest"] }] } })
    expect(await run(all.content_save_draft, { collection: "docs", id: "guide", data: { title: "Guide" }, body: "Hello.\n", ifDigest: read.document.digest, locale: null, sourceDigest: source.digest }))
      .toMatchObject({ ok: false, error: { code: "CONTENT_INVALID", issues: [{ path: ["sourceDigest"] }] } })
    const saved = await run(all.content_save_draft, { collection: "docs", id: "guide", data: { title: "Guía" }, body: "Hola.\n", ifDigest: null, locale: "es", sourceDigest: source.digest })
    expect(saved).toMatchObject({ ok: true, document: { id: "guide", locale: "es", derivedFrom: source } })
    expect((await run(all.content_list_translations, { collection: "docs", locale: "es" })).translations.map((entry: any) => entry.id)).toEqual(["intro"])
    await docs.save("guide", { data: { title: "Guide" }, body: "Hello again.\n" })
    expect((await run(all.content_list_translations, { collection: "docs", locale: "es" })).translations)
      .toEqual([{ id: "guide", state: "stale" }, { id: "intro", state: "missing" }])
    const intro = await run(all.content_get_document, { collection: "docs", id: "intro", ref: "draft", locale: "es" })
    await docs.save("intro", { data: { title: "Intro 2" } })
    expect(await run(all.content_save_draft, { collection: "docs", id: "intro", data: { title: "Introducción" }, body: "", ifDigest: null, locale: "es", sourceDigest: intro.document.source.digest }))
      .toMatchObject({ ok: true, document: { derivedFrom: intro.document.source } })
    expect((await run(all.content_list_translations, { collection: "docs", locale: "es" })).translations)
      .toEqual([{ id: "guide", state: "stale" }, { id: "intro", state: "stale" }])

    expect(await run(all.content_status, { collection: "docs", locale: "es" })).toMatchObject({ documents: [{ id: "guide", locale: "es", state: "draft" }, { id: "intro", locale: "es", state: "draft" }] })
    expect(await run(all.content_save_draft, { collection: "posts", id: "x", data: { title: "X" }, body: "", ifDigest: null, locale: "es" }))
      .toMatchObject({ ok: false, error: { code: "CONTENT_INVALID", issues: [{ path: ["locale"] }] } })
    expect(await run(all.content_list_translations, { collection: "docs", locale: "en" })).toMatchObject({ ok: false, error: { code: "CONTENT_INVALID" } })
    const published = await run(applyAgentToolPolicies(await tools(content({ policy: "allow" }), runtime))!.content_publish, {
      documents: [{ collection: "docs", digest: saved.document.digest, id: "guide", locale: "es" }],
    })
    expect(published).toMatchObject({ ok: true, documents: [{ collection: "docs", id: "guide", locale: "es", change: "add" }] })
  })

  it("starts one translation for each English draft change from a write:after hook, and none for the translation", async () => {
    const workspace = await historyWorkspace(cleanup)
    const runtime = defineContent({
      workspace,
      collections: { docs: documents({ path: "docs/{locale}/**/*.md", locales: ["en", "es"], fields: { title: z.string().min(1) } }) },
      authorize: editorsOnly,
      logger: false,
    })
    cleanup.push(() => runtime.dispose())
    const queued: string[] = []
    cleanup.push(registerWorkspacePlugin(workspace, {
      id: "translate",
      hooks: {
        "write:after": ({ operation, path, ref }) => {
          const id = ref === "draft" && operation === "writeFile" ? /^docs\/en\/(.+)\.md$/.exec(path)?.[1] : undefined
          if (id) queued.push(id)
        },
      },
    }))
    const all = await tools(content({ collections: ["docs"], operations: ["read", "write"] }), runtime)
    const docs = runtime.collection("docs")
    async function job(id: string) {
      const sourceDigest = (await docs.get(id, { ref: "draft" }))!.source!.digest
      return { id, sourceDigest }
    }
    async function translate({ id, sourceDigest }: { id: string, sourceDigest: string }) {
      const spanish = await run(all.content_get_document, { collection: "docs", id, ref: "draft", locale: "es" })
      if (!spanish.document.fallback && spanish.document.derivedFrom?.digest === sourceDigest) return "translated"
      const english = await run(all.content_get_document, { collection: "docs", id, ref: "draft" })
      if (english.document.source.digest !== sourceDigest) return "moved"
      const ifDigest = spanish.document.fallback ? null : spanish.document.digest
      return await run(all.content_save_draft, { collection: "docs", id, locale: "es", data: { title: `ES ${english.document.data.title}` }, body: `ES ${english.document.body}`, ifDigest, sourceDigest })
    }

    await docs.save("guides/install", { data: { title: "Install" }, body: "Run it.\n" })
    expect(queued).toEqual(["guides/install"])
    expect(await translate(await job(queued[0]!))).toMatchObject({ ok: true, document: { locale: "es", derivedFrom: { path: "docs/en/guides/install.md" } } })
    expect(queued).toEqual(["guides/install"])
    expect((await docs.status("guides/install"))?.translations).toEqual({ es: "current" })

    const history = openWorkspaceFiles(workspace as never, { mode: "write" }).history
    const head = await history.head({ ref: "draft" })
    await history.commit({ ref: "draft", ifHead: head!.id, changes: { put: { "docs/en/guides/install.md": { content: "---\ntitle: Install\n---\nRun it twice.\n" } } } })
    expect(queued).toEqual(["guides/install", "guides/install"])
    expect((await docs.status("guides/install"))?.translations).toEqual({ es: "stale" })
    expect(await translate(await job("guides/install"))).toMatchObject({ ok: true })
    await runtime.publish()
    expect(queued).toEqual(["guides/install", "guides/install"])
    expect((await docs.status("guides/install"))?.translations).toEqual({ es: "current" })
  })

  it("lets the job of the newer English version win when two translation jobs overlap", async () => {
    const runtime = defineContent({
      workspace: await historyWorkspace(cleanup),
      collections: { docs: documents({ path: "docs/{locale}/**/*.md", locales: ["en", "es"], fields: { title: z.string().min(1) } }) },
      authorize: editorsOnly,
      logger: false,
    })
    cleanup.push(() => runtime.dispose())
    const all = await tools(content({ collections: ["docs"], operations: ["read", "write"] }), runtime)
    const docs = runtime.collection("docs")
    async function job(id: string) {
      return { id, sourceDigest: (await docs.get(id, { ref: "draft" }))!.source!.digest }
    }
    async function translate({ id, sourceDigest }: { id: string, sourceDigest: string }, between?: () => Promise<unknown>) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const spanish = await run(all.content_get_document, { collection: "docs", id, ref: "draft", locale: "es" })
        if (!spanish.document.fallback && spanish.document.derivedFrom?.digest === sourceDigest) return "translated"
        const english = await run(all.content_get_document, { collection: "docs", id, ref: "draft" })
        if (english.document.source.digest !== sourceDigest) return "moved"
        if (attempt === 0) await between?.()
        const ifDigest = spanish.document.fallback ? null : spanish.document.digest
        const saved = await run(all.content_save_draft, { collection: "docs", id, locale: "es", data: { title: `ES ${english.document.data.title}` }, body: `ES ${english.document.body}`, ifDigest, sourceDigest })
        if (saved.ok || saved.error.code !== "WORKSPACE_CONFLICT") return saved
      }
      return "gave up"
    }

    await docs.save("guide", { data: { title: "A" }, body: "Version A.\n" })
    const a = await job("guide")
    const result = await translate(a, async () => {
      const english = await docs.get("guide", { ref: "draft" })
      await docs.save("guide", { data: { title: "B" }, body: "Version B.\n" }, { ifDigest: english!.digest })
      expect(await translate(await job("guide"))).toMatchObject({ ok: true, document: { data: { title: "ES B" } } })
    })
    expect(result).toBe("moved")
    expect(await docs.get("guide", { ref: "draft", locale: "es" })).toMatchObject({ data: { title: "ES B" } })
    expect((await docs.status("guide"))?.translations).toEqual({ es: "current" })

    const late = await run(all.content_save_draft, {
      collection: "docs", id: "guide", locale: "es", data: { title: "ES A" }, body: "ES Version A.\n",
      ifDigest: (await docs.get("guide", { ref: "draft", locale: "es" }))!.digest, sourceDigest: a.sourceDigest,
    })
    expect(late).toMatchObject({ ok: true })
    expect((await docs.status("guide"))?.translations).toEqual({ es: "stale" })
  })
})

describe("content capability with the Actor of a chat", () => {
  const signedIn = defineAgentInvoker({
    resolve: ({ request }) => {
      const userId = request?.headers.get("cookie")?.match(/session=(\w+)/)?.[1]
      return userId ? { id: userId, kind: "authUser", label: "editor@example.com", meta: { authUserId: userId } } : undefined
    },
  })

  async function httpChatActor(headers: Record<string, string> = {}): Promise<AgentInvoker> {
    let actor: AgentInvoker | undefined
    const agent = defineAgent({
      channels: { portal: webChat },
      driver: { run: (context) => { actor = context.invoker; return "ok" } },
      invoker: signedIn,
    })
    const response = await createChannelChatRouteHandler(agent as never)(new Request("https://example.com/_vitehub/agents/editor/chat", {
      body: JSON.stringify({ messages: [{ id: "message-1", parts: [{ text: "Draft a post.", type: "text" }], role: "user" }] }),
      headers,
      method: "POST",
    }), { agentName: "editor" })
    expect(response.status).toBe(200)
    await response.text()
    if (!actor) throw new Error("expected the chat route to run the Agent")
    return actor
  }

  async function channelActor(invoker?: Parameters<typeof defineAgent>[0]["invoker"]): Promise<AgentInvoker> {
    let actor: AgentInvoker | undefined
    const agent = defineAgent({
      driver: { run: (context) => { actor = context.invoker; return "ok" } },
      ...(invoker ? { invoker } : {}),
    })
    const platformUser = resolveChatTriggerInvoker({
      messages: [],
      run: { channelId: "discord", origin: "discord", runId: "discord:message-1" },
      user: { id: "123", name: "Ana", username: "ana" },
    })
    await runAgentWithContext(agent, { memo: <T>(_key: string, create: () => T) => create(), runtime: "unknown", waitUntil: () => {} }, { context: { invoker: platformUser }, prompt: "Draft a post." })
    if (!actor) throw new Error("expected the Agent to run")
    return actor
  }

  async function recordedAuthorize() {
    const decisions: Array<{ actor?: AgentInvoker, user: unknown }> = []
    const runtime = await setup({
      authorize: (context) => {
        decisions.push({ actor: context.actor, user: context.user })
        return true
      },
    })
    return { decisions, runtime }
  }

  it("gives authorize the Auth user of a signed-in chat and records it as the author", async () => {
    const actor = await httpChatActor({ cookie: "session=user_1" })
    expect(actor).toEqual({ id: "user_1", kind: "authUser", label: "editor@example.com", meta: { authUserId: "user_1" } })

    const { decisions, runtime } = await recordedAuthorize()
    const editorTools = await tools(content({ policy: "allow" }), runtime, actor)
    expect(await run(editorTools.content_save_draft, { collection: "posts", id: "hello", data: hello, body: "Draft\n", ifDigest: null })).toMatchObject({ ok: true })
    expect(decisions).toEqual([{ actor, user: authUsers.user_1 }])
    expect((await runtime.revisions("posts", "hello")).revisions[0]!.metadata).toMatchObject({
      agent: { actor: "user_1", name: "editor" },
      author: { email: "editor@example.com", id: "user_1" },
    })
  })

  it("gives authorize user null for an anonymous chat and records no author", async () => {
    const actor = await httpChatActor()
    expect(actor).toMatchObject({ kind: "anonymous" })

    const { decisions, runtime } = await recordedAuthorize()
    const anonymousTools = await tools(content({ policy: "allow" }), runtime, actor)
    expect(await run(anonymousTools.content_save_draft, { collection: "posts", id: "hello", data: hello, body: "Draft\n", ifDigest: null })).toMatchObject({ ok: true })
    expect(decisions).toEqual([{ actor, user: null }])
    const metadata = (await runtime.revisions("posts", "hello")).revisions[0]!.metadata
    expect(metadata).toMatchObject({ agent: { actor: actor.id, name: "editor" } })
    expect(metadata).not.toHaveProperty("author")
  })

  it("gives authorize user null for a Channel Actor unless the Agent maps it to an Auth user", async () => {
    const unmapped = await channelActor()
    expect(unmapped).toMatchObject({ id: "discord:123", kind: "chat", meta: { id: "123" } })
    const { decisions, runtime } = await recordedAuthorize()
    await run((await tools(content(), runtime, unmapped)).content_status, { collection: "posts" })
    expect(decisions).toEqual([{ actor: unmapped, user: null }])

    const links: Record<string, string> = { "discord:123": "user_1" }
    const mapped = await channelActor(defineAgentInvoker({
      resolve: ({ defaultInvoker }) => {
        const authUserId = links[defaultInvoker.id]
        return authUserId ? { ...defaultInvoker, meta: { ...defaultInvoker.meta, authUserId } } : undefined
      },
    }))
    expect(mapped).toMatchObject({ id: "discord:123", kind: "chat", meta: { authUserId: "user_1" } })
    decisions.length = 0
    await run((await tools(content(), runtime, mapped)).content_status, { collection: "posts" })
    expect(decisions).toEqual([{ actor: mapped, user: authUsers.user_1 }])
  })
})
