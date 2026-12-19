import { ownModule } from "@vite-hub/internal/build/paths"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { createClient } from "@libsql/client"
import { defineBlocks } from "comark-blocks"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/libsql"
import { afterEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"
import * as v from "valibot"

import { createBlobDatabaseWorkspaceStore } from "@vite-hub/workspace/blob-database"
import { createOperationRegistry, operationExpectedRootsHeader, projectRootHash } from "@vite-hub/internal/operations"
import { registerWorkspace } from "@vite-hub/workspace/test"

import { createBlobStorage } from "../../blob/src/storage.ts"
import { createDriver } from "../../blob/src/drivers/fs.ts"
import { createContentCliContributor, runContentCli } from "../src/cli.ts"
import { documents, singleton } from "../src/collections.ts"
import { contentSource, defineContent } from "../src/index.ts"
import { contentOperations } from "../src/operations.ts"
import { hubContent } from "../src/vite.ts"
import { operationRpcRequest, operationRpcResponse, operationRpcStatus } from "../../internal/test-utils/operation-rpc.ts"

import type { ContentCliOptions } from "../src/cli.ts"

const migration = [
  await readFile(new URL("../../workspace/test/fixtures/history.sql", import.meta.url), "utf8"),
  await readFile(new URL("./fixtures/sessions.sql", import.meta.url), "utf8"),
].join(";\n")
const cleanup: Array<() => Promise<void> | void> = []
let workspaces = 0
const rootDir = "/app"

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

async function tempDir(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  return root
}

async function historyWorkspace(): Promise<string> {
  const root = await tempDir("vitehub-content-cli-")
  const client = createClient({ url: `file:${join(root, "history.sqlite")}` })
  cleanup.push(() => client.close())
  const database = drizzle({ client })
  for (const statement of migration.split(";").filter(statement => statement.trim())) await database.run(sql.raw(statement))
  const blob = createBlobStorage(createDriver({ driver: "fs", base: join(root, "objects") }))
  const workspace = `site-cli-${++workspaces}`
  registerWorkspace(workspace, { store: createBlobDatabaseWorkspaceStore({ blob, database, workspace }) })
  return workspace
}

function contentOn(workspace: string, title: z.ZodType = z.string().min(1), authorize?: () => boolean) {
  const content = defineContent({
    workspace,
    ...(authorize ? { authorize } : {}),
    collections: {
      posts: documents({ path: "posts/**/*.md", fields: { title, tags: z.array(z.string()).default([]) } }),
      pages: documents({ path: "pages/*.md", fields: { title: z.string() } }),
    },
    logger: false,
  })
  cleanup.push(() => content.dispose())
  return content
}

async function setup(authorize?: () => boolean) {
  const workspace = await historyWorkspace()
  const content = contentOn(workspace, undefined, authorize)
  return { content, pages: content.collection("pages"), posts: content.collection("posts"), workspace }
}

function stream() {
  let value = ""
  return {
    output: () => value,
    write(chunk: string | Uint8Array) {
      value += String(chunk)
      return true
    },
  }
}

function devServer(content: unknown) {
  vi.stubEnv("NODE_ENV", "development")
  const registry = createOperationRegistry([{ operations: contentOperations }])
  Reflect.set(globalThis, Symbol.for("vitehub.content.module"), content === undefined ? undefined : async () => ({ default: content }))
  cleanup.push(() => { Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module")) })
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const { input, operation } = operationRpcRequest(url, init?.body)
    const result = await registry.call(operation, input, { app: { access: { mode: "local", sections: "all" }, development: true, user: null, surface: "cli" }, caller: "http" })
    return operationRpcResponse(url, result)
  })
}

function cli(content: unknown, options: ContentCliOptions = {}) {
  const fetch = devServer(content)
  const run = async (...args: string[]) => {
    const stdout = stream()
    const stderr = stream()
    const code = await runContentCli(args, { cwd: rootDir, env: { VITEHUB_DEV_SERVER_URL: "http://localhost:5173" }, rootDir, stderr, stdout }, { fetch, ...options })
    return { code, stderr: stderr.output(), stdout: stdout.output() }
  }
  return { fetch, run }
}

const hello = { data: { title: "Hello", tags: ["vue"] }, body: "# Hello\n\nFirst post.\n" }

describe("vitehub content", { timeout: 30_000 }, () => {
  it("requires a digest for MCP saves and preserves CLI saves without one", async () => {
    const { content, posts } = await setup(() => true)
    devServer(content)
    const registry = createOperationRegistry([{ operations: contentOperations }])
    const context = { app: { access: { mode: "local", sections: "all" }, development: true, user: null }, caller: "mcp" } as const
    const input = { collection: "posts", id: "hello", text: "---\ntitle: Changed\n---\nUpdated\n" }
    const first = await posts.save("hello", hello, { ifDigest: null })
    const save = (value: unknown) => registry.call("content.save", value, context)

    await expect(save(input)).resolves.toMatchObject({ failure: { status: 400, code: "CONTENT_R0009", why: expect.stringContaining("content.save requires ifDigest") }, ok: false })
    expect((await posts.raw("hello", { ref: "draft" }))?.digest).toBe(first.digest)
    await expect(save({ ...input, ifDigest: null })).resolves.toMatchObject({ failure: { status: 409 }, ok: false })
    await expect(save({ ...input, ifDigest: first.digest })).resolves.toMatchObject({ ok: true })
    await expect(save({ ...input, ifDigest: first.digest })).resolves.toMatchObject({ failure: { status: 409 }, ok: false })
    await expect(save({ ...input, id: "new", ifDigest: null })).resolves.toMatchObject({ ok: true })
    await expect(registry.call("content.save", input, { ...context, app: { ...context.app, surface: "cli" as const }, caller: "http" as const })).resolves.toMatchObject({ ok: true })
  })

  it.each([
    { paths: ["content/posts/**/*.md", "content/news/*.md"], id: "news/fresh", path: "content/news/fresh.md" },
    { paths: ["docs/pages/**/*.md", "packages/*/docs/**/*.md"], id: "packages/zoom/docs/fresh", path: "packages/zoom/docs/fresh.md" },
  ])("creates a document at $path in a multi-folder collection", async ({ paths, id, path }) => {
    const workspace = await historyWorkspace()
    const content = defineContent({ workspace, collections: { pages: documents({ path: paths, fields: { title: z.string() } }) }, logger: false })
    cleanup.push(() => content.dispose())
    const editor = vi.fn(async (file: string) => {
      expect(await readFile(file, "utf8")).toBe("---\ntitle: null\n---\n")
      await writeFile(file, "---\ntitle: Fresh\n---\n")
    })
    const { run } = cli(content, { editor })
    const template = await createOperationRegistry([{ operations: contentOperations }]).call("content.show", { collection: "pages", id, create: true }, { app: { access: { mode: "local", sections: "all" }, development: true, user: null, surface: "cli" }, caller: "http" })
    expect(template).toMatchObject({ ok: true, output: { path, digest: null, ref: "draft" } })
    expect((await run("edit", "pages", id)).code).toBe(0)
    expect(editor).toHaveBeenCalledOnce()
    expect(await content.collection("pages").raw(id, { ref: "draft" })).toMatchObject({ path, text: "---\ntitle: Fresh\n---\n" })
  })

  it("prints the pull request that a publish opened", async () => {
    const { content, posts } = await setup()
    await posts.save("hello", hello)
    const pullRequest = { number: 7, url: "https://github.com/onmax/docs/pull/7" }
    const withPullRequest = { ...content, publish: async (options: Parameters<typeof content.publish>[0]) => ({ ...await content.publish(options), pullRequest, pending: true as const }) }
    const published = await cli(withPullRequest).run("publish", "--yes")
    expect(published).toEqual({
      code: 0,
      stderr: "",
      stdout: `Opened pull request #7 for 1 document:\n  add     posts/hello\n${pullRequest.url}\nThe documents are published when it merges.\n`,
    })
    await posts.save("second", { data: { title: "Second" }, body: "" })
    const json = await cli(withPullRequest).run("publish", "--yes", "--json")
    expect(JSON.parse(json.stdout)).toMatchObject({ dryRun: false, documents: [{ id: "second", change: "add" }], pullRequest })
  })

  it("checks discovered roots but leaves explicit deployed URLs independent of the local path", async () => {
    const { content } = await setup()
    const { fetch, run } = cli(content)
    expect((await run("collections", "--url", "https://app.example.com")).code).toBe(0)
    expect(new Headers(fetch.mock.calls.at(-1)?.[1]?.headers).has(operationExpectedRootsHeader)).toBe(false)
    expect((await run("collections")).code).toBe(0)
    expect(new Headers(fetch.mock.calls.at(-1)?.[1]?.headers).get(operationExpectedRootsHeader)).toContain(projectRootHash(rootDir))
  })

  it("lists collections with fields and document states", async () => {
    const { content, posts } = await setup()
    await posts.save("hello", hello)
    await posts.save("second", { data: { title: "Second" } })
    await content.publish({ collection: "posts", ids: ["hello"] })
    const { run } = cli(content)

    expect(await run("collections")).toEqual({
      code: 0,
      stderr: "",
      stdout: [
        "posts  posts/**/*.md",
        "  Fields: title, tags",
        "  Documents: 2 (1 published, 1 draft)",
        "pages  pages/*.md",
        "  Fields: title",
        "  Documents: 0",
        "",
      ].join("\n"),
    })
    const json = await run("collections", "--json")
    expect(JSON.parse(json.stdout)).toEqual({
      collections: [
        { name: "posts", kind: "documents", label: "Posts", path: "posts/**/*.md", format: "markdown", fields: ["title", "tags"], titleField: "title", documents: 2, states: { draft: 1, published: 1, changed: 0, deleted: 0 } },
        { name: "pages", kind: "documents", label: "Pages", path: "pages/*.md", format: "markdown", fields: ["title"], titleField: "title", documents: 0, states: { draft: 0, published: 0, changed: 0, deleted: 0 } },
      ],
    })
  })

  it("prints the default sort of a collection", async () => {
    const workspace = await historyWorkspace()
    const content = defineContent({ workspace, collections: { posts: documents({ path: "posts/**/*.md", fields: { title: z.string(), date: z.string() }, sort: { field: "date", direction: "desc" } }) }, logger: false })
    cleanup.push(() => content.dispose())
    const { run } = cli(content)

    expect((await run("schema", "posts")).stdout).toContain("  Sorted by: date desc\n")
    expect(JSON.parse((await run("schema", "posts", "--json")).stdout)).toMatchObject({ sort: { field: "date", direction: "desc" } })
  })

  it("prints the fields and the JSON Schema of a collection", async () => {
    const { content } = await setup()
    const { run } = cli(content)

    expect(await run("schema", "posts")).toEqual({
      code: 0,
      stderr: "",
      stdout: [
        "title  string    required",
        "tags   string[]  optional, default []",
        "",
        "posts  documents  markdown",
        "  Path: posts/**/*.md",
        "  Title field: title",
        "",
      ].join("\n"),
    })
    const json = JSON.parse((await run("schema", "posts", "--json")).stdout)
    expect(json).toMatchObject({
      name: "posts",
      kind: "documents",
      format: "markdown",
      paths: ["posts/**/*.md"],
      titleField: "title",
      fields: [{ name: "title", type: "string", required: true }, { name: "tags", type: "string[]", required: false, default: [] }],
      schema: { type: "object", required: ["title"] },
    })
    expect(await run("schema", "missing")).toMatchObject({ code: 1, stderr: expect.stringContaining("missing") })
    expect((await run("schema", "posts", "--url", "https://app.example.com")).code).toBe(0)
  })

  it("shows the Comark pattern and prop choices to a schema reader", async () => {
    const note = {
      label: "Note",
      description: "Start with a heading.",
      template: "## **New** routes",
      content: { headline: { from: "heading", required: true, unwrap: true } },
      children: { route: { required: false } },
      slots: { headline: "Route name" },
      props: {
        tone: { type: "string", description: "Emphasis", options: ["info", "quiet"], default: "info" },
        href: { type: "string", format: "url" },
      },
    } as const
    const notes = defineBlocks({ "field-note": note })
    const content = defineContent({
      markdown: { plugins: [notes.plugin] },
      workspace: await historyWorkspace(),
      collections: {
        posts: documents({
          path: "posts/*.md",
          fields: { title: z.string() },
          components: {
            ...notes.componentInfo,
            badge: { kind: "inline" },
          },
        }),
      },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    const posts = content.collection("posts")
    const body = await notes.create("field-note")
    await posts.save("routes", { data: { title: "Routes" }, body })
    const draft = await posts.get("routes", { ref: "draft" })
    expect(draft?.body.trim()).toBe(body)
    expect(draft?.nodes?.find(node => Array.isArray(node) && node[0] === "field-note")).toMatchObject({
      1: { tone: "info" },
      2: ["template", { name: "headline" }, ["strong", {}, "New"], " routes"],
    })
    const { run } = cli(content)
    expect((await run("schema", "posts")).stdout).toContain([
      "Comark components",
      "::field-note  Note  Start with a heading.",
      '  tone  string, default "info"',
      "  href  string",
      ":badge",
    ].join("\n"))
    expect(JSON.parse((await run("schema", "posts", "--json")).stdout).components).toEqual({
      "field-note": { kind: "block", ...note },
      badge: { kind: "inline" },
    })
  })

  it("prints unions in text and JSON field summaries", async () => {
    const content = defineContent({
      workspace: await historyWorkspace(),
      collections: {
        posts: documents({
          path: "posts/*.md",
          fields: {
            tags: z.array(z.string().nullable()),
            author: z.union([z.object({ name: z.string() }), z.string()]),
            related: z.array(z.xor([z.number(), z.string()])),
          },
        }),
      },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    const { run } = cli(content)

    const result = await run("schema", "posts")
    expect(result.code).toBe(0)
    expect(result.stdout).toMatch(/^tags +\(string \| null\)\[\] +required$/m)
    expect(result.stdout).toMatch(/^author +object \| string +required$/m)
    expect(result.stdout).toMatch(/^related +\(number \| string\)\[\] +required$/m)
    const json = await run("schema", "posts", "--json")
    expect(json.code).toBe(0)
    expect(JSON.parse(json.stdout).fields).toEqual([
      { name: "tags", type: "(string | null)[]", required: true },
      { name: "author", type: "object | string", required: true },
      { name: "related", type: "(number | string)[]", required: true },
    ])
  })

  it("reports draft, published, changed, and deleted documents", async () => {
    const { content, pages, posts } = await setup()
    await posts.save("hello", hello)
    await posts.save("old", { data: { title: "Old" } })
    await posts.save("2026/kept", { data: { title: "Kept" } })
    await pages.save("about", { data: { title: "About" } })
    await content.publish()
    await posts.save("hello", { ...hello, body: "# Hello\n\nEdited.\n" })
    await posts.remove("old")
    await posts.save("new", { data: { title: "New" } })
    const { run } = cli(content)

    expect(await run("status")).toEqual({
      code: 0,
      stderr: "",
      stdout: [
        "published  posts/2026/kept",
        "changed    posts/hello",
        "draft      posts/new",
        "deleted    posts/old",
        "published  pages/about",
        "",
      ].join("\n"),
    })
    expect((await run("status", "pages")).stdout).toBe("published  pages/about\n")
    const one = JSON.parse((await run("status", "posts", "hello", "--json")).stdout)
    expect(one).toEqual({ documents: [{ collection: "posts", id: "hello", state: "changed", draft: expect.any(String), published: expect.any(String) }] })
    expect(one.documents[0].draft).not.toBe(one.documents[0].published)

    const missing = await run("status", "posts", "nope", "--json")
    expect(missing.code).toBe(1)
    expect(JSON.parse(missing.stdout)).toMatchObject({ error: { code: "CONTENT_NOT_FOUND" } })
    const unknown = await run("status", "drafts")
    expect(unknown.code).toBe(1)
    expect(unknown.stderr).toContain("Unknown Content collection \"drafts\"")
  })

  it("prints a unified diff from published to draft", async () => {
    const { content, posts } = await setup()
    await posts.save("hello", hello)
    await content.publish()
    await posts.save("hello", { data: { title: "Hello again", tags: ["vue"] }, body: "# Hello\n\nEdited.\n" })
    await posts.save("fresh", { data: { title: "Fresh" }, body: "New." })
    const { run } = cli(content)

    const changed = await run("diff", "posts", "hello")
    expect(changed.code).toBe(0)
    expect(changed.stdout).toBe([
      "--- published/posts/hello.md",
      "+++ draft/posts/hello.md",
      "@@ -1,9 +1,9 @@",
      " ---",
      "-title: Hello",
      "+title: Hello again",
      " tags:",
      "   - vue",
      " ---",
      " ",
      " # Hello",
      " ",
      "-First post.",
      "+Edited.",
      "",
    ].join("\n"))

    const added = await run("diff", "posts", "fresh")
    expect(added.stdout).toContain("--- /dev/null\n+++ draft/posts/fresh.md\n")
    expect(added.stdout).toContain("+title: Fresh\n")

    const json = JSON.parse((await run("diff", "posts", "hello", "--json")).stdout)
    expect(json).toMatchObject({
      collection: "posts",
      id: "hello",
      path: "posts/hello.md",
      state: "changed",
      published: { digest: expect.any(String), text: expect.stringContaining("title: Hello\n") },
      draft: { digest: expect.any(String), text: expect.stringContaining("title: Hello again\n") },
      diff: changed.stdout,
    })

    await content.publish()
    expect(await run("diff", "posts", "hello")).toEqual({ code: 0, stderr: "No changes: posts/hello is published as drafted.\n", stdout: "" })
    const missing = await run("diff", "posts")
    expect(missing.code).toBe(1)
    expect(missing.stderr).toContain("The diff operation requires a document id.")
  })

  it("diffs documents whose frontmatter no longer validates", async () => {
    const { content, posts, workspace } = await setup()
    await posts.save("hello", hello)
    await content.publish()
    await posts.save("hello", { ...hello, data: { title: "Renamed", tags: [] } })
    await content.dispose()
    const drifted = contentOn(workspace, z.literal("Only this title"))
    expect(await drifted.collection("posts").get("hello", { ref: "draft" })).toMatchObject({ issues: [expect.objectContaining({ field: "title" })] })
    await expect(drifted.collection("posts").get("hello", { ref: "published" })).rejects.toMatchObject({ code: "CONTENT_INVALID" })

    const diff = await cli(drifted).run("diff", "posts", "hello")
    expect(diff.code).toBe(0)
    expect(diff.stdout).toContain("-title: Hello\n-tags:\n-  - vue\n+title: Renamed\n+tags: []\n")
  })

  it("lists the revisions of one document", async () => {
    const { content, posts } = await setup()
    await posts.save("hello", hello, { message: "Write hello" })
    await posts.save("hello", { ...hello, body: "Edited." }, { message: "Edit hello" })
    await content.publish({ message: "Ship hello" })
    const { run } = cli(content)

    const drafts = await run("revisions", "posts", "hello")
    expect(drafts.code).toBe(0)
    expect(drafts.stdout.trim().split("\n").map(line => line.split("  ").slice(2))).toEqual([["save", "Edit hello"], ["save", "Write hello"]])
    const published = JSON.parse((await run("revisions", "posts", "hello", "--ref", "published", "--json")).stdout)
    expect(published).toMatchObject({ collection: "posts", id: "hello", ref: "published", revisions: [{ ref: "published", message: "Ship hello", metadata: { content: { action: "publish" } } }] })

    const page = await run("revisions", "posts", "hello", "--limit", "1")
    expect(page.stdout.trim().split("\n")).toHaveLength(1)
    expect(page.stderr).toMatch(/Next page: --cursor \S+/)
    expect((await run("revisions", "posts", "hello", "--limit", "101")).code).toBe(1)
    expect((await run("revisions", "posts", "hello", "--ref", "main")).stderr).toContain("--ref must be draft or published.")
  })

  it("publishes only after confirmation and prints the new revision", async () => {
    const { content, pages, posts } = await setup()
    const helloDigest = (await posts.save("hello", hello)).digest.slice(0, 12)
    const aboutDigest = (await pages.save("about", { data: { title: "About" } })).digest.slice(0, 12)

    const unconfirmed = await cli(content).run("publish", "--json")
    expect(unconfirmed.code).toBe(1)
    expect(JSON.parse(unconfirmed.stdout)).toMatchObject({ error: { code: "CONTENT_PUBLISH_UNCONFIRMED" } })
    expect(await posts.status("hello")).toMatchObject({ state: "draft" })

    const declined = await cli(content, { confirm: async () => false }).run("publish")
    expect(declined).toMatchObject({ code: 1, stdout: "" })
    expect(declined.stderr).toBe(`Publish 2 documents:\n  add     posts/hello  ${helloDigest}\n  add     pages/about  ${aboutDigest}\nPublish cancelled.\n`)
    expect(await posts.status("hello")).toMatchObject({ state: "draft" })

    const dryRun = await cli(content).run("publish", "--collection", "posts", "--dry-run")
    expect(dryRun).toEqual({ code: 0, stderr: "", stdout: `Would publish 1 document:\n  add     posts/hello  ${helloDigest}\n` })
    expect(JSON.parse((await cli(content).run("publish", "--collection", "posts", "--dry-run", "--json")).stdout)).toEqual({
      dryRun: true, revision: null, documents: [{ collection: "posts", id: "hello", change: "add", digest: (await posts.status("hello"))!.draft }],
    })

    const confirm = vi.fn(async () => true)
    const confirmed = await cli(content, { confirm }).run("publish", "--collection", "posts", "--id", "hello", "--message", "Ship hello")
    expect(confirm).toHaveBeenCalledWith("Publish? [y/N] ")
    expect(confirmed.code).toBe(0)
    const [revision] = (await content.revisions("posts", "hello", { ref: "published" })).revisions
    expect(revision).toMatchObject({ message: "Ship hello" })
    expect(confirmed.stdout).toBe(`Published 1 document in revision ${revision!.id}:\n  add     posts/hello\n`)
    expect(await pages.status("about")).toMatchObject({ state: "draft" })

    const all = JSON.parse((await cli(content).run("publish", "--yes", "--json")).stdout)
    expect(all).toMatchObject({ dryRun: false, revision: { ref: "published", id: expect.any(String) }, documents: [{ collection: "pages", id: "about", change: "add" }] })

    expect(await cli(content).run("publish", "--yes")).toEqual({ code: 0, stderr: "Nothing to publish: every selected document is published as drafted.\n", stdout: "" })
    const byIdWithoutCollection = await cli(content).run("publish", "--id", "hello")
    expect(byIdWithoutCollection.code).toBe(1)
    expect(byIdWithoutCollection.stderr).toContain("--id requires --collection.")
    const missing = await cli(content).run("publish", "--collection", "posts", "--id", "nope", "--yes", "--json")
    expect(JSON.parse(missing.stdout)).toMatchObject({ error: { code: "CONTENT_NOT_FOUND" } })
  })

  it("publishes exactly the confirmed drafts and names the ones saved after the list", async () => {
    const { content, pages, posts } = await setup()
    const listed = await posts.save("hello", hello)
    await pages.save("about", { data: { title: "About" } })

    let saved: Awaited<ReturnType<typeof posts.save>> | undefined
    const late = await cli(content, {
      confirm: async () => {
        saved = await posts.save("hello", { data: { title: "Hello again", tags: [] }, body: "Edited during review\n" })
        return true
      },
    }).run("publish")
    expect(late).toEqual({
      code: 1,
      stderr: expect.stringContaining([
        "Nothing was published. 1 draft changed after you confirmed:",
        `  posts/hello  draft is now ${saved!.digest.slice(0, 12)} (you confirmed ${listed.digest.slice(0, 12)})`,
        "Review them with `vitehub content diff <collection> <id>`, then run the publish again.",
        "",
      ].join("\n")),
      stdout: "",
    })
    expect(await posts.status("hello")).toMatchObject({ state: "draft", published: null })
    expect(await pages.status("about")).toMatchObject({ state: "draft", published: null })

    const removed = await cli(content, {
      confirm: async () => {
        await posts.remove("hello")
        return true
      },
    }).run("publish", "--collection", "posts", "--json")
    expect(removed.code).toBe(1)
    expect(JSON.parse(removed.stdout)).toMatchObject({
      error: { code: "WORKSPACE_CONFLICT", details: { ref: "draft", documents: [{ collection: "posts", id: "hello", expected: saved!.digest, actual: null }] } },
    })

    await posts.save("hello", hello)
    const retried = await cli(content).run("publish", "--yes", "--json")
    expect(JSON.parse(retried.stdout)).toMatchObject({ dryRun: false, documents: [{ collection: "posts", id: "hello", change: "add" }, { collection: "pages", id: "about", change: "add" }] })
  })

  it("lists and shows documents with titles and field issues", async () => {
    const { content, posts } = await setup()
    await posts.save("hello", hello)
    await posts.save("broken", { data: { title: "", tags: [] } })
    await content.publish({ collection: "posts", ids: ["hello"] })
    const { run } = cli(content)

    expect(await run("list", "posts")).toEqual({
      code: 0,
      stderr: "",
      stdout: "draft      broken  (1 issue)\npublished  hello   Hello\n",
    })
    expect(JSON.parse((await run("list", "posts", "--ref", "published", "--json")).stdout)).toMatchObject({
      collection: "posts", ref: "published", total: 1, items: [{ id: "hello", title: "Hello", state: "published" }],
    })
    expect((await run("list", "posts", "--search", "hel")).stdout).toBe("published  hello  Hello\n")

    const shown = await run("get", "posts", "broken")
    expect(shown.code).toBe(0)
    expect(shown.stdout).toBe("---\ntitle: \"\"\ntags: []\n---\n")
    expect(shown.stderr).toBe("posts/broken has 1 field issue on draft:\n  title: Too small: expected string to have >=1 characters\n")
    expect(JSON.parse((await run("get", "posts", "hello", "--ref", "published", "--json")).stdout)).toMatchObject({
      collection: "posts", id: "hello", path: "posts/hello.md", ref: "published", digest: expect.any(String), text: expect.stringContaining("title: Hello\n"), status: { state: "published" },
    })
    expect(JSON.parse((await run("get", "posts", "nope", "--json")).stdout)).toMatchObject({ error: { code: "CONTENT_NOT_FOUND" } })
    expect(JSON.parse((await run("status", "posts", "broken", "--json")).stdout)).toMatchObject({ documents: [{ id: "broken", issues: 1 }] })
    expect((await run("status", "posts")).stdout).toContain("draft      posts/broken  (1 issue)\n")
  })

  it("saves drafts from a file or an editor and reports field issues", async () => {
    const { content, posts } = await setup()
    const root = await tempDir("vitehub-content-edit-")
    const file = join(root, "hello.md")
    await writeFile(file, "---\ntitle: Hello\ntags: [vue]\n---\n\nFrom a file.\n")
    const { run } = cli(content)

    const created = await run("edit", "posts", "hello", "--file", file, "--message", "Write hello")
    expect(created.code).toBe(0)
    const saved = (await posts.get("hello", { ref: "draft" }))!
    expect(saved).toMatchObject({ data: { title: "Hello", tags: ["vue"] }, body: "From a file.\n" })
    expect(created).toEqual({ code: 0, stderr: "", stdout: `Saved posts/hello to the draft as ${saved.digest.slice(0, 12)}.\n` })
    const [revision] = (await content.revisions("posts", "hello")).revisions
    expect(revision).toMatchObject({ message: "Write hello", metadata: { source: "cli" } })

    await writeFile(file, "---\ntitle: \"\"\n---\n")
    const invalid = await run("edit", "posts", "hello", "--file", file)
    expect(invalid.code).toBe(0)
    expect(invalid.stderr).toBe("The draft has 1 field issue. Publishing refuses it until they are fixed:\n  title: Too small: expected string to have >=1 characters\n")
    expect(JSON.parse((await run("edit", "posts", "hello", "--file", file, "--json")).stdout)).toMatchObject({ collection: "posts", id: "hello", issues: [{ field: "title" }] })

    const stale = await run("edit", "posts", "hello", "--file", file, "--if-digest", saved.digest)
    expect(stale.code).toBe(1)
    expect(stale.stderr).toContain("Nothing was saved. posts/hello changed after you opened it")
    expect((await run("edit", "posts", "hello", "--if-digest", saved.digest)).stderr).toContain("--if-digest requires --file.")

    const editor = vi.fn(async (path: string) => {
      expect(path.endsWith("hello.md")).toBe(true)
      await writeFile(path, (await readFile(path, "utf8")).replace("title: \"\"", "title: Edited"))
    })
    const edited = await cli(content, { editor }).run("edit", "posts", "hello")
    expect(edited.code).toBe(0)
    expect(await posts.get("hello", { ref: "draft" })).toMatchObject({ data: { title: "Edited" } })
    expect(await cli(content, { editor: async () => {} }).run("edit", "posts", "hello")).toEqual({ code: 0, stderr: "No changes: posts/hello was not saved.\n", stdout: "" })

    const fresh = vi.fn(async (path: string) => {
      expect(await readFile(path, "utf8")).toBe("---\ntitle: null\ntags: null\n---\n")
      await writeFile(path, "---\ntitle: Fresh\n---\n")
    })
    expect((await cli(content, { editor: fresh }).run("edit", "posts", "fresh")).code).toBe(0)
    expect(await posts.get("fresh", { ref: "draft" })).toMatchObject({ data: { title: "Fresh", tags: [] } })

    const late = await cli(content, {
      editor: async (path) => {
        await posts.save("hello", { data: { title: "Elsewhere" } })
        await writeFile(path, "---\ntitle: Mine\n---\n")
      },
    }).run("edit", "posts", "hello")
    expect(late.code).toBe(1)
    const kept = /Your edit is kept in (\S+)\. Save it with `vitehub content edit posts hello --file \1`\./.exec(late.stderr)?.[1]
    expect(await readFile(kept!, "utf8")).toBe("---\ntitle: Mine\n---\n")
    await rm(join(kept!, ".."), { recursive: true, force: true })
    expect((await cli(undefined).run("edit", "posts", "hello")).stderr).toContain("needs --file <path> or an interactive terminal")
  })

  it("honours edit leases unless --override-lease", async () => {
    const { content, posts } = await setup()
    await posts.save("hello", hello)
    await content.sessions.acquire("posts", "hello", { session: "tab-ana-0001", user: { id: "ana", name: "Ana" } })
    const root = await tempDir("vitehub-content-lease-")
    const file = join(root, "hello.md")
    await writeFile(file, "---\ntitle: From the CLI\n---\n")
    const { run } = cli(content)

    const held = await run("edit", "posts", "hello", "--file", file)
    expect(held.code).toBe(1)
    expect(held.stderr).toMatch(/^Nothing was saved\. Ana holds the edit lease since \S+ on posts\/hello\.\nWait until they finish, or pass --override-lease to write anyway\.\n$/)
    expect(await posts.get("hello", { ref: "draft" })).toMatchObject({ data: { title: "Hello" } })
    expect(JSON.parse((await run("edit", "posts", "hello", "--file", file, "--json")).stdout)).toMatchObject({
      error: { code: "CONTENT_LEASE_HELD", details: { collection: "posts", id: "hello", holder: { kind: "edit", user: { id: "ana", name: "Ana" } } } },
    })

    expect((await run("edit", "posts", "hello", "--file", file, "--override-lease")).code).toBe(0)
    expect(await posts.get("hello", { ref: "draft" })).toMatchObject({ data: { title: "From the CLI" } })
  })

  it("deletes a draft only after confirmation, and the next publish deletes it from the site", async () => {
    const { content, posts } = await setup()
    const saved = await posts.save("hello", hello)
    await content.publish({ expect: [{ collection: "posts", id: "hello", digest: saved.digest }] })

    const unconfirmed = await cli(content).run("delete", "posts", "hello", "--json")
    expect(JSON.parse(unconfirmed.stdout)).toMatchObject({ error: { code: "CONTENT_DELETE_UNCONFIRMED" } })
    const declined = await cli(content, { confirm: async () => false }).run("delete", "posts", "hello")
    expect(declined).toMatchObject({ code: 1, stderr: "Delete posts/hello from the draft. The next publish deletes it from the site.\nDelete cancelled.\n" })
    expect(await posts.get("hello", { ref: "draft" })).not.toBeNull()

    const confirm = vi.fn(async () => true)
    const deleted = await cli(content, { confirm }).run("delete", "posts", "hello")
    expect(confirm).toHaveBeenCalledWith("Delete? [y/N] ")
    expect(deleted).toMatchObject({ code: 0, stdout: "Deleted posts/hello from the draft. Publish to delete it from the site.\n" })
    expect(await posts.get("hello", { ref: "draft" })).toBeNull()
    expect(await posts.get("hello", { ref: "published" })).toMatchObject({ data: { title: "Hello" } })
    expect(await posts.status("hello")).toMatchObject({ state: "deleted" })
    expect((await cli(content).run("delete", "posts", "hello", "--yes")).stderr).toContain("exists on neither draft")
  })

  it("reverts, rebases, and hides a base document in the tenant of the request", async () => {
    const content = defineContent({
      workspace: await historyWorkspace(),
      tenants: { resolve: ({ request }) => request.headers.get("x-site") },
      collections: { pages: documents({ path: "pages/*.md", fields: { title: z.string(), summary: z.string().optional() }, tenants: "override" }) },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    const base = content.base.collection("pages")
    await base.save("about", { data: { title: "Base about" } })
    await base.save("contact", { data: { title: "Base contact" } })
    await content.base.publish()
    const fetch = devServer(content)
    const request = new Request("https://a.test/", { headers: { "x-site": "a" } })
    const { run } = cli(content, { fetch: (url, init) => content.tenants.run(request, () => fetch(url, init)) })
    const a = content.tenant("a").collection("pages")

    await a.save("about", { data: { title: "About a" } })
    await base.save("about", { data: { title: "Base about", summary: "New summary" } })
    await content.base.publish()
    expect((await run("status", "pages")).stdout).toBe("changed    pages/about  (override; base changed)\npublished  pages/contact  (base)\n")
    expect((await run("list", "pages")).stdout).toBe("changed    about    About a  (override; base changed)\npublished  contact  Base contact  (base)\n")

    expect(await run("rebase", "pages", "about")).toMatchObject({ code: 0, stdout: expect.stringMatching(/^Merged the base changes into pages\/about on the draft as [0-9a-f]{12}\. Publish to put it on the site\.\n$/) })
    expect(await a.get("about", { ref: "draft" })).toMatchObject({ data: { title: "About a", summary: "New summary" } })

    await a.save("about", { data: { title: "About a, again", summary: "New summary" } })
    await base.save("about", { data: { title: "Base about, new", summary: "New summary" } })
    await content.base.publish()
    expect(await run("rebase", "pages", "about")).toEqual({ code: 1, stderr: "The base and this tenant both changed pages/about in: title. Nothing was saved. Edit the draft, or revert it to the base document.\n", stdout: "" })
    const conflicts = await run("rebase", "pages", "about", "--json")
    expect(JSON.parse(conflicts.stdout)).toEqual({ collection: "pages", conflicts: [{ field: "title" }], id: "about" })

    expect(await run("revert", "pages", "about")).toMatchObject({ code: 0, stdout: expect.stringMatching(/^Reverted pages\/about to the base document on the draft as [0-9a-f]{12}\. Publish to put it on the site\.\n$/) })
    expect((await a.get("about", { ref: "draft" }))?.data.title).toBe("Base about, new")

    const hidden = await cli(content, { confirm: async () => true, fetch: (url, init) => content.tenants.run(request, () => fetch(url, init)) }).run("delete", "pages", "contact")
    expect(hidden).toEqual({ code: 0, stderr: "Hide pages/contact for this tenant on the draft. The next publish hides it from the site.\n", stdout: "Hid pages/contact for this tenant on the draft. Publish to hide it from the site.\n" })
    expect((await run("status", "pages", "contact")).stdout).toBe("deleted  pages/contact  (base; hidden)\n")
    expect(JSON.parse((await run("rebase", "pages", "contact", "--json")).stdout)).toMatchObject({ error: { code: "CONTENT_OVERRIDE_HIDDEN" } })
    expect(await run("revert", "pages", "contact")).toMatchObject({ code: 0, stdout: expect.stringContaining("Reverted pages/contact to the base document") })
    expect((await a.get("contact", { ref: "draft" }))?.data.title).toBe("Base contact")
  })

  it("renames a document on the draft, and status and publish --dry-run print one rename", async () => {
    const { content, posts } = await setup()
    const saved = await posts.save("old-id", hello)
    await content.publish({ expect: [{ collection: "posts", id: "old-id", digest: saved.digest }] })
    const { run } = cli(content)

    expect(await run("rename", "posts", "old-id", "new-id")).toEqual({ code: 0, stderr: "", stdout: "Renamed posts/old-id to posts/new-id on the draft. The site keeps the old URL until you publish.\n" })
    expect(await posts.get("new-id", { ref: "draft" })).toMatchObject({ data: { title: "Hello" } })
    expect(await posts.get("old-id", { ref: "published" })).toMatchObject({ data: { title: "Hello" } })
    expect((await run("status", "posts")).stdout).toBe("rename  posts/old-id to posts/new-id\n")
    expect((await run("publish", "--collection", "posts", "--dry-run")).stdout).toBe(`Would publish 2 documents:\n  rename  posts/old-id to posts/new-id  ${saved.digest.slice(0, 12)}\n`)
    expect((await run("publish", "--collection", "posts", "--id", "new-id", "--dry-run")).stdout).toBe(`Would publish 1 document:\n  add     posts/new-id  ${saved.digest.slice(0, 12)}\n`)
    const taken = await run("rename", "posts", "new-id", "new-id", "--json")
    expect(JSON.parse(taken.stdout)).toMatchObject({ error: { code: "CONTENT_RENAME_TARGET_EXISTS" } })
    expect((await run("revisions", "posts", "new-id")).stdout).toContain("rename  Rename posts/old-id to posts/new-id\n")
  })

  it("lists the trash, restores without a revision and purges", async () => {
    const { content, posts } = await setup()
    await posts.save("hello", hello)
    await posts.save("other", hello)
    await posts.remove("hello")
    await posts.remove("other")
    const { run } = cli(content)

    const listed = await run("trash")
    expect(listed.code).toBe(0)
    expect(listed.stdout).toMatch(/^posts\/hello  \S+  draft only\nposts\/other  \S+  draft only\n/)
    const restored = await run("restore", "posts", "hello")
    expect(restored.code).toBe(0)
    expect(restored.stdout).toMatch(/^Restored posts\/hello from the trash to the draft as [0-9a-f]{12}\. Publish to put it on the site\.\n$/)
    expect(await posts.get("hello", { ref: "draft" })).toMatchObject({ data: { title: "Hello" } })
    expect((await run("restore", "posts", "hello")).code).toBe(1)

    expect((await run("purge", "posts", "other")).stdout).toBe("Dropped 1 trash record. The revisions keep the text.\n")
    expect((await run("trash", "--json")).stdout).toContain('"entries": []')
    expect((await run("purge")).code).toBe(1)
    expect((await run("purge", "--older-than", "0s")).stdout).toBe("Dropped 0 trash records. The revisions keep the text.\n")
  })

  it("restores a document from an earlier revision as a draft", async () => {
    const { content, posts } = await setup()
    await posts.save("hello", hello)
    const [first] = (await content.revisions("posts", "hello")).revisions
    await posts.save("hello", { ...hello, data: { ...hello.data, title: "Second" } })
    const { run } = cli(content)

    const restored = await run("restore", "posts", "hello", "--revision", first!.id)
    expect(restored.code).toBe(0)
    expect(restored.stdout).toMatch(new RegExp(`^Restored posts/hello from revision ${first!.id} to the draft as [0-9a-f]{12}\\. Publish to put it on the site\\.\\n$`))
    expect(await posts.get("hello", { ref: "draft" })).toMatchObject({ data: { title: "Hello" } })
    expect(await posts.get("hello", { ref: "published" })).toBeNull()

    await posts.remove("hello", {})
    expect((await run("restore", "posts", "hello", "--revision", first!.id)).code).toBe(0)
    expect(await posts.get("hello", { ref: "draft" })).toMatchObject({ data: { title: "Hello" } })
  })

  it.each(["agent", "mcp"] as const)("never lets the %s surface take over a person's edit lease", async (surface) => {
    const { content, posts } = await setup(() => true)
    const saved = await posts.save("hello", hello)
    const [first] = (await content.revisions("posts", "hello")).revisions
    await content.sessions.acquire("posts", "hello", { session: "tab-ana-0001", user: { id: "ana", name: "Ana" } })
    devServer(content)
    const registry = createOperationRegistry([{ operations: contentOperations }])
    const context = { app: { access: { mode: "open" as const, sections: "all" as const }, user: null }, caller: surface }
    const text = "---\ntitle: From a model\ntags: []\n---\n"

    for (const [operation, input] of [
      ["content.save", { collection: "posts", id: "hello", text, ifDigest: saved.digest, lease: "override" }],
      ["content.remove", { collection: "posts", id: "hello", ifDigest: saved.digest, lease: "override" }],
      ["content.restore", { collection: "posts", id: "hello", revision: first!.id, lease: "override" }],
    ] as const) {
      expect(await registry.call(operation, input, context)).toMatchObject({ failure: { code: "CONTENT_FORBIDDEN", status: 403 }, ok: false })
    }
    for (const overrideLeases of [false, true]) {
      for (const [operation, input] of [
        ["content.save", { collection: "posts", id: "hello", text, ifDigest: saved.digest }],
        ["content.remove", { collection: "posts", id: "hello", ifDigest: saved.digest }],
        ["content.restore", { collection: "posts", id: "hello", revision: first!.id }],
      ] as const) {
        const held = await registry.call(operation, input, { ...context, app: { ...context.app, overrideLeases } })
        expect(held).toMatchObject({ failure: { code: "CONTENT_LEASE_HELD", status: 409, why: "Ana is editing Content document \"posts/hello\". Nothing was saved.", details: { holder: { user: { name: "Ana" } } } }, ok: false })
        expect(JSON.stringify(held)).not.toContain("override")
      }
    }
    expect(await posts.get("hello", { ref: "draft" })).toMatchObject({ data: { title: "Hello" } })

    expect(await registry.call("content.save", { collection: "posts", id: "hello", text, ifDigest: saved.digest, lease: "override" }, { ...context, app: { ...context.app, overrideLeases: true } })).toMatchObject({ ok: true })
  })

  it("deletes through the operation only with the draft digest that the caller read", async () => {
    const { content, posts } = await setup(() => true)
    const saved = await posts.save("hello", hello)
    devServer(content)
    const registry = createOperationRegistry([{ operations: contentOperations }])
    const context = { app: { access: { mode: "open" as const, sections: "all" as const }, user: null }, caller: "mcp" as const }
    expect(await registry.call("content.remove", { collection: "posts", id: "hello" }, context)).toMatchObject({ failure: { code: "WHOCALLS_INVALID_INPUT" }, ok: false })
    expect(await registry.call("content.remove", { collection: "posts", id: "hello", ifDigest: "stale" }, context)).toMatchObject({ failure: { code: "WORKSPACE_CONFLICT", status: 409 }, ok: false })
    expect(await registry.call("content.remove", { collection: "posts", id: "hello", ifDigest: saved.digest }, context)).toMatchObject({ ok: true, output: { collection: "posts", id: "hello" } })
    expect(await posts.get("hello", { ref: "draft" })).toBeNull()
  })

  it("works with singletons", async () => {
    const workspace = await historyWorkspace()
    const content = defineContent({
      workspace,
      collections: {
        posts: documents({ path: "posts/*.md", fields: { title: z.string() } }),
        settings: singleton({ path: "settings.json", label: "Site settings", fields: { title: z.string().min(1), social: z.array(z.string()).default([]) } }),
      },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    const settings = content.collection("settings")
    const root = await tempDir("vitehub-content-singleton-")
    const file = join(root, "settings.json")
    await writeFile(file, `${JSON.stringify({ title: "ViteHub" })}\n`)
    const { run } = cli(content)

    expect((await run("edit", "settings", "--file", file)).code).toBe(0)
    expect(await settings.get({ ref: "draft" })).toMatchObject({ data: { title: "ViteHub", social: [] } })
    expect((await run("collections")).stdout).toContain("settings  settings.json  singleton\n  Fields: title, social\n  Documents: 1 (1 draft)\n")
    expect(JSON.parse((await run("collections", "--json")).stdout).collections[1]).toMatchObject({ name: "settings", kind: "singleton", label: "Site settings", format: "json", id: "settings" })
    expect(await run("list", "settings")).toMatchObject({ code: 0, stdout: "draft  settings  Site settings\n" })
    expect((await run("get", "settings")).stdout).toBe("{\n  \"title\": \"ViteHub\"\n}\n")
    expect((await run("status", "settings")).stdout).toBe("draft  settings/settings\n")
    expect((await run("diff", "settings")).stdout).toContain("--- /dev/null\n+++ draft/settings.json\n")

    const published = await cli(content, { confirm: async () => true }).run("publish", "--collection", "settings")
    expect(published.code).toBe(0)
    expect(published.stdout).toContain("  add     settings/settings\n")
    expect(await settings.get()).toMatchObject({ data: { title: "ViteHub" } })
    expect(JSON.parse((await run("revisions", "settings", "--ref", "published", "--json")).stdout)).toMatchObject({ collection: "settings", id: "settings", revisions: [{ ref: "published" }] })
  })

  it("refuses to publish drafts with field issues and names each issue", async () => {
    const { content, posts } = await setup()
    await posts.save("hello", hello)
    await posts.save("broken", { data: { title: "", tags: [] } })
    const confirm = vi.fn(async () => true)

    expect((await cli(content).run("publish", "--dry-run")).stdout).toContain("  add     posts/broken  ")
    expect((await cli(content).run("publish", "--dry-run")).stdout).toContain("  (1 issue)\n")
    const refused = await cli(content, { confirm }).run("publish")
    expect(confirm).not.toHaveBeenCalled()
    expect(refused).toEqual({
      code: 1,
      stderr: [
        "Nothing was published. 1 draft has invalid fields:",
        "  posts/broken",
        "    title: Too small: expected string to have >=1 characters",
        "Fix them with `vitehub content edit <collection> <id>`, then run the command again.",
        "",
      ].join("\n"),
      stdout: "",
    })
    expect(await posts.status("hello")).toMatchObject({ state: "draft" })
    expect(JSON.parse((await cli(content).run("publish", "--json")).stdout)).toMatchObject({
      error: { code: "CONTENT_INVALID", details: { documents: [{ collection: "posts", id: "broken", issues: [{ field: "title" }] }] } },
    })
  })

  it("schedules reviewed drafts, lists schedules, and unschedules them", async () => {
    const { content, pages, posts } = await setup()
    const listed = await posts.save("hello", hello)
    await pages.save("about", { data: { title: "About" } })
    const at = new Date(Date.now() + 3_600_000).toISOString()
    const { run } = cli(content, { confirm: async () => true })

    expect((await run("schedule", "--collection", "posts")).stderr).toContain("Missing --at.")
    expect(await run("schedule", "--collection", "posts", "--dry-run", "--at", at)).toEqual({
      code: 0, stderr: "", stdout: `Would schedule 1 document at ${at}:\n  add     posts/hello  ${listed.digest.slice(0, 12)}\n`,
    })
    const scheduled = await run("schedule", "--collection", "posts", "--at", at, "--message", "Launch")
    expect(scheduled.code).toBe(0)
    const [schedule] = await content.schedules()
    expect(schedule).toMatchObject({ at, message: "Launch", metadata: { source: "cli" }, expect: [{ collection: "posts", id: "hello", digest: listed.digest }] })
    expect(scheduled.stdout).toBe(`Scheduled 1 document for ${at} as ${schedule!.id}.\nCancel it with \`vitehub content unschedule ${schedule!.id}\`.\n`)
    expect((await run("status", "posts")).stdout).toBe(`draft  posts/hello  (scheduled ${at})\n`)

    expect(await run("scheduled")).toEqual({ code: 0, stderr: "", stdout: `pending  ${at}  ${schedule!.id}  posts/hello\n` })
    expect(JSON.parse((await run("scheduled", "pages", "--json")).stdout)).toEqual({ schedules: [] })
    expect((await run("scheduled", "--status", "failed")).stderr).toBe("No schedules.\n")
    const past = await run("schedule", "--collection", "pages", "--at", "2020-01-01T00:00:00Z", "--json")
    expect(JSON.parse(past.stdout)).toMatchObject({ error: { code: "CONTENT_R0011" } })

    await posts.save("hello", { ...hello, body: "Changed after review.\n" })
    await content.publishDue({ now: new Date(Date.parse(at) + 1_000) })
    const failed = await run("scheduled", "--status", "failed")
    expect(failed.stdout).toBe(`failed  ${at}  ${schedule!.id}  posts/hello\n  WORKSPACE_CONFLICT: Content changed on the draft after it was reviewed, so publish() published nothing:\n`)

    expect(await run("unschedule", schedule!.id)).toEqual({ code: 0, stderr: "", stdout: `Removed schedule ${schedule!.id}. Nothing it named was published.\n` })
    expect(await content.schedules()).toEqual([])
    expect(JSON.parse((await run("unschedule", schedule!.id, "--json")).stdout)).toMatchObject({ error: { code: "CONTENT_NOT_FOUND" } })
  })

  it("prints the sitemap", async () => {
    const workspace = await historyWorkspace()
    const content = defineContent({
      workspace,
      collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() }, url: "/blog/:id" }) },
      seo: { site: "https://example.com" },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    const { run } = cli(content)
    expect(await run("sitemap")).toMatchObject({ code: 0, stdout: "" })
    await content.collection("posts").save("hello", { data: { title: "Hello" } })
    await content.publish()

    const urls = await run("sitemap")
    expect(urls.stdout).toMatch(/^https:\/\/example\.com\/blog\/hello  \S+\n$/)
    expect((await run("sitemap", "--site", "https://vitehub.dev")).stdout).toMatch(/^https:\/\/vitehub\.dev\/blog\/hello/)
    expect((await run("sitemap", "--xml")).stdout).toContain("<loc>https://example.com/blog/hello</loc>")
    expect(JSON.parse((await run("sitemap", "--json")).stdout)).toMatchObject({ entries: [{ collection: "posts", id: "hello", loc: "https://example.com/blog/hello" }] })
  })

  it("prints the share link of a draft, and explains when a document has none", async () => {
    const workspace = await historyWorkspace()
    const content = defineContent({
      workspace,
      collections: {
        posts: documents({ path: "posts/*.md", fields: { title: z.string() }, url: "/blog/:id" }),
        notes: documents({ path: "notes/*.md", fields: { title: z.string() } }),
      },
      seo: { site: "https://example.com/docs/" },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    const posts = content.collection("posts")
    await posts.save("hello", { data: { title: "Hello" } })
    await posts.save("old", { data: { title: "Old" } })
    await content.collection("notes").save("todo", { data: { title: "Todo" } })
    await content.publish()
    await posts.remove("old")
    const { run } = cli(content)

    expect(await run("share", "posts", "hello")).toEqual({ code: 0, stderr: "", stdout: "https://example.com/docs/_vitehub/site?kind=preview&section=content&collection=posts&id=hello\n" })
    expect(JSON.parse((await run("share", "posts", "hello", "--json")).stdout)).toEqual({ url: "https://example.com/docs/_vitehub/site?kind=preview&section=content&collection=posts&id=hello" })
    expect(JSON.parse((await run("share", "posts", "nope", "--json")).stdout)).toMatchObject({ error: { code: "CONTENT_NOT_FOUND" } })
    expect(JSON.parse((await run("share", "posts", "old", "--json")).stdout)).toMatchObject({ error: { code: "CONTENT_NOT_FOUND", message: expect.stringContaining("has no draft") } })
    const noPage = await run("share", "notes", "todo")
    expect(noPage.code).toBe(1)
    expect(noPage.stderr).toContain("has no page URL")
    expect(noPage.stderr).toContain("Fix: Give the collection a page `url`")
    expect((await run("share", "posts")).stderr).toContain("The share operation requires a document id.")
  })

  it("explains when the app is unreachable and when it has no Content", async () => {
    const stdout = stream()
    const stderr = stream()
    const offline = vi.fn(async () => { throw new TypeError("fetch failed") })
    const code = await runContentCli(["status"], { cwd: rootDir, env: { VITEHUB_DEV_SERVER_URL: "http://localhost:5173" }, rootDir, stderr, stdout }, { fetch: offline })
    expect(code).toBe(1)
    expect(stderr.output()).toContain("The request to http://localhost:5173 failed")
    expect(stderr.output()).toContain("Fix: Start the dev server")

    const unknown = stream()
    const unknownErr = stream()
    const none = vi.fn()
    expect(await runContentCli(["status", "--json"], { cwd: rootDir, env: {}, rootDir, stderr: unknownErr, stdout: unknown }, { fetch: none })).toBe(1)
    expect(JSON.parse(unknown.output()).error).toMatchObject({ code: "CONTENT_R0015", fix: expect.stringContaining("vite dev") })
    expect(none).not.toHaveBeenCalled()

    const undefinedContent = await cli(undefined).run("collections", "--json")
    expect(JSON.parse(undefinedContent.stdout)).toMatchObject({ error: { code: "CONTENT_UNDEFINED", fix: expect.stringContaining("server/content.ts") } })
  })

  it("prints help and contributes the content namespace", async () => {
    const { run } = cli(undefined)
    const help = await run("publish", "--help")
    expect(help.code).toBe(0)
    expect(help.stdout).toContain("Usage: vitehub content publish [--collection <name>] [--id <id>...] [--message <text>] [--dry-run] [--yes] [--tenant <id>] [--json] [--url <url>]")
    expect(help.stdout).toContain("With --url it calls a deployed app")
    expect((await run("nope")).stderr).toBe("Unknown content command: nope\nCommands: collections, schema, tenants, list, get, status, diff, share, revisions, edit, delete, rename, trash, purge, restore, revert, rebase, publish, schedule, scheduled, unschedule, sitemap, previews, head, advance, pin, unpin, check, infer, import, export, load\n")
    const [namespace] = createContentCliContributor().namespaces
    expect(namespace?.name).toBe("content")
    expect(namespace?.features.map(feature => feature.name)).toEqual(["collections", "schema", "tenants", "list", "get", "status", "diff", "share", "revisions", "edit", "delete", "rename", "trash", "purge", "restore", "revert", "rebase", "publish", "schedule", "scheduled", "unschedule", "sitemap", "previews", "head", "advance", "pin", "unpin", "check", "infer", "import", "export", "load"])
  })
})

describe("Content operations", () => {
  it("requires collection and document read access for every document in a schedule", async () => {
    let collectionReadable = false
    let documentReadable = true
    const content = defineContent({
      workspace: await historyWorkspace(),
      authorize: ({ id }) => id === undefined ? collectionReadable : documentReadable,
      collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    const saved = await content.collection("posts").save("hello", { data: { title: "Hello" } })
    const schedule = await content.schedule({ at: new Date(Date.now() + 3_600_000), expect: [{ collection: "posts", id: "hello", digest: saved.digest }] })
    Reflect.set(globalThis, Symbol.for("vitehub.content.module"), async () => ({ default: content }))
    cleanup.push(() => { Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module")) })
    const registry = createOperationRegistry([{ operations: contentOperations }])
    const context = { app: { access: { mode: "open", sections: "all" as const }, user: null }, caller: "http" as const }
    const list = (input: unknown) => registry.call("content.schedules", input, context)
    for (const input of [{}, { collection: "posts" }, { collection: "posts", id: "hello" }]) {
      expect(await list(input)).toMatchObject({ ok: true, output: { schedules: [] } })
    }
    collectionReadable = true
    expect(await list({})).toMatchObject({ ok: true, output: { schedules: [{ id: schedule.id }] } })
    documentReadable = false
    expect(await list({})).toMatchObject({ ok: true, output: { schedules: [] } })
  })

  it("filters document policy before pagination and sitemap output", async () => {
    const content = defineContent({
      workspace: await historyWorkspace(),
      authorize: ({ id }) => id === undefined || id.startsWith("visible"),
      collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() }, url: "/blog/:id" }) },
      sources: { guides: contentSource({ async items() { return [{ key: "start.md", path: "guides/start.md", content: "# Start" }] } }, { url: "/:id" }) },
      seo: { site: "https://example.com" },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    for (const id of ["hidden", "visible-a", "visible-b"]) await content.collection("posts").save(id, { data: { title: id } })
    await content.publish()
    Reflect.set(globalThis, Symbol.for("vitehub.content.module"), async () => ({ default: content }))
    cleanup.push(() => { Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module")) })
    const registry = createOperationRegistry([{ operations: contentOperations }])
    const context = { app: { access: { mode: "open", sections: "all" as const }, user: null }, caller: "http" as const }
    const first = await registry.call("content.list", { collection: "posts", limit: 1 }, context)
    expect(first).toMatchObject({ ok: true, output: { items: [{ id: "visible-a" }], total: 2, cursor: expect.any(String) } })
    if (!first.ok) throw new Error(first.failure.why)
    const page = v.parse(v.object({ cursor: v.string() }), first.output)
    expect(await registry.call("content.list", { collection: "posts", limit: 1, cursor: page.cursor }, context))
      .toMatchObject({ ok: true, output: { items: [{ id: "visible-b" }], total: 2 } })
    const sitemap = await registry.call("content.sitemap", {}, context)
    expect(sitemap).toMatchObject({ ok: true, output: { entries: [{ id: "visible-a" }, { id: "visible-b" }, { collection: "guides", id: "guides/start" }] } })
  })

  it("shares a draft with the same access as other draft reads and keeps the request mount", async () => {
    const content = defineContent({
      workspace: await historyWorkspace(),
      authorize: ({ id }) => id === undefined || id.startsWith("visible"),
      collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() }, url: "/blog/:id" }) },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    for (const id of ["hidden", "visible"]) await content.collection("posts").save(id, { data: { title: id } })
    await content.publish()
    Reflect.set(globalThis, Symbol.for("vitehub.content.module"), async () => ({ default: content }))
    cleanup.push(() => { Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module")) })
    const registry = createOperationRegistry([{ operations: contentOperations }])
    const share = (id: string, surface: "agent" | "cli" | "http" | "mcp", mount = "") => registry.call("content.share", { collection: "posts", id }, { app: { access: { mode: "open", sections: "all" }, user: { id: "editor" }, ...(surface === "agent" ? {} : { request: new Request(`https://app.example.com${mount}/_vitehub/rpc/content.share`, { method: "POST" }) }) }, caller: surface })
    expect(registry.get("content.share")).toMatchObject({ kind: "read" })
    expect(await share("visible", "mcp")).toEqual(expect.objectContaining({ ok: true, output: { url: "https://app.example.com/_vitehub/site?kind=preview&section=content&collection=posts&id=visible" } }))
    expect(await share("visible", "http")).toEqual(expect.objectContaining({ ok: true, output: { url: "https://app.example.com/_vitehub/site?kind=preview&section=content&collection=posts&id=visible" } }))
    expect(await share("visible", "cli", "/portal")).toEqual(expect.objectContaining({ ok: true, output: { url: "https://app.example.com/portal/_vitehub/site?kind=preview&section=content&collection=posts&id=visible" } }))
    expect(await share("visible", "mcp", "/blog")).toEqual(expect.objectContaining({ ok: true, output: { url: "https://app.example.com/blog/_vitehub/site?kind=preview&section=content&collection=posts&id=visible" } }))
    expect(await share("hidden", "mcp")).toMatchObject({ failure: { code: "CONTENT_FORBIDDEN", status: 403 }, ok: false })
    expect(await share("visible", "agent")).toMatchObject({ failure: { code: "CONTENT_PAGE_URL_MISSING", status: 409, why: expect.stringContaining("\"/blog/visible\"") }, ok: false })
  })

  it("links unpublished and moved drafts like any other draft", async () => {
    const content = defineContent({
      workspace: await historyWorkspace(),
      authorize: ({ user }) => user?.id === "editor",
      collections: { posts: documents({ path: "posts/*.md", fields: { slug: z.string() }, url: "/blog/:slug" }) },
      seo: { site: "https://www.example.com" },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    const posts = content.collection("posts")
    await posts.save("moved", { data: { slug: "old" } })
    await content.publish()
    await posts.save("moved", { data: { slug: "new" } })
    await posts.save("unpublished", { data: { slug: "unpublished" } })
    Reflect.set(globalThis, Symbol.for("vitehub.content.module"), async () => ({ default: content }))
    cleanup.push(() => { Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module")) })
    const registry = createOperationRegistry([{ operations: contentOperations }])
    for (const id of ["unpublished", "moved"]) {
      const result = await registry.call("content.share", { collection: "posts", id }, { app: { access: { mode: "open", sections: "all" }, user: { id: "editor" }, request: new Request("https://app.example.com/portal/_vitehub/rpc/content.share", { method: "POST" }) }, caller: "mcp" })
      if (!result.ok) throw new Error(result.failure.why)
      const { url } = v.parse(v.object({ url: v.string() }), result.output)
      expect(url).toBe(`https://app.example.com/portal/_vitehub/site?kind=preview&section=content&collection=posts&id=${id}`)
    }
  })

  it("does not trust runtime NODE_ENV as production Content authorization", async () => {
    const content = contentOn(await historyWorkspace())
    Reflect.set(globalThis, Symbol.for("vitehub.content.module"), async () => ({ default: content }))
    cleanup.push(() => { Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module")) })
    vi.stubEnv("NODE_ENV", "development")
    const registry = createOperationRegistry([{ operations: contentOperations }])
    expect(await registry.call("content.list", { collection: "posts" }, { app: { access: { mode: "open", sections: "all" }, user: null, surface: "cli" }, caller: "http" })).toMatchObject({ failure: { code: "CONTENT_FORBIDDEN" }, ok: false })
  })

  it("rejects a publish that does not pin the digests of a dry run", async () => {
    const { content } = await setup()
    const registry = createOperationRegistry([{ operations: contentOperations }])
    const run = (input: unknown) => registry.call("content.publish", input, { app: { access: { mode: "local", sections: "all" }, development: true, user: null, surface: "cli" }, caller: "http" })
    Reflect.set(globalThis, Symbol.for("vitehub.content.module"), async () => ({ default: content }))
    cleanup.push(() => { Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module")) })
    for (const input of [
      {},
      { collection: "posts" },
      { expect: [] },
      { expect: [{ collection: "posts", id: "hello" }] },
      { collection: "posts", expect: [{ collection: "posts", digest: null, id: "hello" }] },
      { dryRun: true, expect: [{ collection: "posts", digest: null, id: "hello" }] },
    ]) {
      const result = await run(input)
      expect(result, JSON.stringify(input)).toMatchObject({ ok: false })
      expect(operationRpcStatus(result), JSON.stringify(input)).toBe(400)
    }
  })

  it("finds the document at a public path for the comments overlay, and nothing else", async () => {
    const workspace = await historyWorkspace()
    const content = defineContent({
      authorize: ({ action, id, user }) => action === "read-draft" ? id !== "secret" : user?.id === "editor",
      collections: {
        pages: documents({ path: "pages/*.md", fields: { title: z.string() }, url: "/:id" }),
        posts: documents({ path: "posts/*.md", fields: { title: z.string() }, url: "/blog/:id" }),
      },
      logger: false,
      workspace,
    })
    cleanup.push(() => content.dispose())
    await content.collection("posts").save("hello world", { data: { title: "Hello" } })
    await content.collection("pages").save("about", { data: { title: "About" } })
    await content.collection("pages").save("secret", { data: { title: "Secret" } })
    await content.publish()
    Reflect.set(globalThis, Symbol.for("vitehub.content.module"), async () => ({ default: content }))
    cleanup.push(() => { Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module")) })
    const registry = createOperationRegistry([{ operations: contentOperations }])
    const resolve = (path: string) => registry.call("content.resolve", { path }, { app: { access: { mode: "open", sections: "all" }, user: null }, caller: "http" })
    expect(await resolve("/blog/hello%20world")).toEqual(expect.objectContaining({ ok: true, output: { collection: "posts", id: "hello world" } }))
    expect(await resolve("/blog/hello%20world/")).toMatchObject({ output: { id: "hello world" } })
    expect(await resolve("/about?ref=1")).toEqual(expect.objectContaining({ ok: true, output: { collection: "pages", id: "about" } }))
    expect(await resolve("/secret")).toEqual(expect.objectContaining({ ok: true, output: null }))
    expect(await resolve("/nowhere")).toEqual(expect.objectContaining({ ok: true, output: null }))
  })

  it("resolves published URLs while a draft changes or deletes the page", async () => {
    const content = defineContent({
      authorize: ({ id }) => id !== "secret",
      collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() }, url: "/blog/:title" }) },
      logger: false,
      workspace: await historyWorkspace(),
    })
    cleanup.push(() => content.dispose())
    const posts = content.collection("posts")
    await posts.save("hello", { data: { title: "published" } })
    await posts.save("secret", { data: { title: "secret" } })
    await content.publish()
    Reflect.set(globalThis, Symbol.for("vitehub.content.module"), async () => ({ default: content }))
    cleanup.push(() => { Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module")) })
    const registry = createOperationRegistry([{ operations: contentOperations }])
    const resolve = (path: string) => registry.call("content.resolve", { path }, { app: { access: { mode: "open", sections: "all" }, user: null }, caller: "http" })
    const found = expect.objectContaining({ ok: true, output: { collection: "posts", id: "hello" } })
    await posts.save("hello", { data: { title: "draft" } })
    expect(await resolve("/blog/draft")).toEqual(expect.objectContaining({ ok: true, output: null }))
    expect(await resolve("/blog/published")).toEqual(found)
    await posts.remove("hello")
    await posts.remove("secret")
    expect(await resolve("/blog/published")).toEqual(found)
    expect(await resolve("/blog/secret")).toEqual(expect.objectContaining({ ok: true, output: null }))
    await content.publish()
    expect(await resolve("/blog/published")).toEqual(expect.objectContaining({ ok: true, output: null }))
  })

  it("resolves the document served by the current published or preview ref when URLs collide", async () => {
    vi.stubEnv("VITEHUB_CONTENT_KEY", "42".repeat(32))
    const content = defineContent({
      authorize: () => true,
      collections: { pages: documents({ path: "pages/*.md", fields: { title: z.string() }, url: "/:title" }) },
      logger: false,
      workspace: await historyWorkspace(),
    })
    cleanup.push(() => content.dispose())
    const pages = content.collection("pages")
    await pages.save("live", { data: { title: "about" } })
    await content.publish()
    await pages.save("live", { data: { title: "moved" } })
    await pages.save("unpublished", { data: { title: "about" } })
    Reflect.set(globalThis, Symbol.for("vitehub.content.module"), async () => ({ default: content }))
    cleanup.push(() => { Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module")) })
    const registry = createOperationRegistry([{ operations: contentOperations }])
    const resolve = (path: string) => registry.call("content.resolve", { path }, { app: { access: { mode: "open", sections: "all" }, user: null }, caller: "http" })
    expect(await resolve("/about")).toEqual(expect.objectContaining({ ok: true, output: { collection: "pages", id: "live" } }))
    expect(await resolve("/moved")).toEqual(expect.objectContaining({ ok: true, output: null }))
    const { setCookie } = await content.preview.enable(new Request("https://site.test/_vitehub"))
    const request = new Request("https://site.test/about", { headers: { cookie: setCookie.split(";", 1)[0]! } })
    await content.preview.run(request, async () => {
      expect(await resolve("/about")).toEqual(expect.objectContaining({ ok: true, output: { collection: "pages", id: "unpublished" } }))
      expect(await resolve("/moved")).toEqual(expect.objectContaining({ ok: true, output: { collection: "pages", id: "live" } }))
      await pages.remove("unpublished")
      expect(await resolve("/about")).toEqual(expect.objectContaining({ ok: true, output: null }))
    })
    expect(await resolve("/about")).toEqual(expect.objectContaining({ ok: true, output: { collection: "pages", id: "live" } }))
  }, 15_000)

  it("resolves a readable document even when collection enumeration is denied", async () => {
    const content = defineContent({
      authorize: ({ action, id }) => action === "read-draft" && id === "hello",
      collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() }, url: "/blog/:id" }) },
      logger: false,
      workspace: await historyWorkspace(),
    })
    cleanup.push(() => content.dispose())
    await content.collection("posts").save("hello", { data: { title: "Hello" } })
    await content.collection("posts").save("secret", { data: { title: "Secret" } })
    await content.publish()
    Reflect.set(globalThis, Symbol.for("vitehub.content.module"), async () => ({ default: content }))
    cleanup.push(() => { Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module")) })
    const registry = createOperationRegistry([{ operations: contentOperations }])
    const resolve = (path: string) => registry.call("content.resolve", { path }, { app: { access: { mode: "open", sections: "all" }, user: null }, caller: "http" })
    expect(await resolve("/blog/hello")).toEqual(expect.objectContaining({ ok: true, output: { collection: "posts", id: "hello" } }))
    expect(await resolve("/blog/secret")).toEqual(expect.objectContaining({ ok: true, output: null }))
  })

  it.each([
    ["/blog/:id/", "Hello", "/blog/hello"],
    ["/blog/:id/?lang=en#top", "Hello", "/blog/hello"],
    ["/blog/:title/", "", "/blog"],
    ["/blog/?lang=en#top", "Hello", "/blog"],
  ])("resolves normalized paths for the URL pattern %s", async (url, title, target) => {
    const content = defineContent({
      authorize: () => true,
      collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() }, url }) },
      logger: false,
      workspace: await historyWorkspace(),
    })
    cleanup.push(() => content.dispose())
    await content.collection("posts").save("hello", { data: { title } })
    await content.publish()
    Reflect.set(globalThis, Symbol.for("vitehub.content.module"), async () => ({ default: content }))
    cleanup.push(() => { Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module")) })
    const registry = createOperationRegistry([{ operations: contentOperations }])
    for (const path of [target, `${target}/`, `${target}/?ref=1#top`]) {
      expect(await registry.call("content.resolve", { path }, { app: { access: { mode: "open", sections: "all" }, user: null }, caller: "http" })).toEqual(expect.objectContaining({ ok: true, output: { collection: "posts", id: "hello" } }))
    }
  })

  it("lists each collection once per head, and not at all when no route can produce the path", async () => {
    const workspace = await historyWorkspace()
    const content = defineContent({
      authorize: () => true,
      collections: {
        pages: documents({ path: "pages/*.md", fields: { title: z.string() }, url: "/:id" }),
        posts: documents({ path: "posts/*.md", fields: { title: z.string() }, url: "/blog/:id" }),
      },
      logger: false,
      workspace,
    })
    cleanup.push(() => content.dispose())
    const pages = content.collection("pages")
    const posts = content.collection("posts")
    await posts.save("hello", { data: { title: "Hello" } })
    await pages.save("about", { data: { title: "About" } })
    await content.publish()
    Reflect.set(globalThis, Symbol.for("vitehub.content.module"), async () => ({ default: content }))
    cleanup.push(() => { Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module")) })
    const postList = vi.spyOn(posts, "list")
    const pageList = vi.spyOn(pages, "list")
    const registry = createOperationRegistry([{ operations: contentOperations }])
    const resolve = (path: string) => registry.call("content.resolve", { path }, { app: { access: { mode: "open", sections: "all" }, user: null }, caller: "http" })

    expect(await resolve("/blog/hello")).toEqual(expect.objectContaining({ ok: true, output: { collection: "posts", id: "hello" } }))
    expect(await resolve("/blog/hello")).toEqual(expect.objectContaining({ ok: true, output: { collection: "posts", id: "hello" } }))
    expect(postList).toHaveBeenCalledTimes(1)
    expect(await resolve("/about")).toEqual(expect.objectContaining({ ok: true, output: { collection: "pages", id: "about" } }))
    expect(await resolve("/nowhere")).toEqual(expect.objectContaining({ ok: true, output: null }))
    expect([postList.mock.calls.length, pageList.mock.calls.length]).toEqual([1, 1])
    expect(await resolve("/blog")).toEqual(expect.objectContaining({ ok: true, output: null }))
    await posts.save("second", { data: { title: "Second" } })
    expect(await resolve("/blog/second")).toEqual(expect.objectContaining({ ok: true, output: null }))
    expect(postList).toHaveBeenCalledTimes(1)
    await content.publish()
    expect(await resolve("/blog/second")).toEqual(expect.objectContaining({ ok: true, output: { collection: "posts", id: "second" } }))
    expect(postList).toHaveBeenCalledTimes(2)
    expect(postList.mock.calls[0]![0]).toMatchObject({ limit: 1_000, ref: "published" })
  })

  it("reads every page of a large collection when it builds the index", async () => {
    const collection = {
      kind: "documents",
      list: vi.fn(async (options: { cursor?: string }) => {
        const page = Number(options.cursor ?? 0)
        return { items: Array.from({ length: 1_000 }, (_, index) => ({ id: `d${page * 1_000 + index}`, url: `/d/d${page * 1_000 + index}` })), nextCursor: page < 4 ? String(page + 1) : null, total: 5_000 }
      }),
      name: "docs",
      routable: true,
      urlPattern: "/d/:id",
    }
    const runtime = {
      can: async () => true,
      collection: () => collection,
      collections: () => [collection],
      head: async () => "head-1",
      hasPolicy: true,
      publish: async () => undefined,
      revisions: async () => undefined,
      schedule: async () => undefined,
      schedules: async () => undefined,
      sitemap: async () => undefined,
      unschedule: async () => undefined,
    }
    Reflect.set(globalThis, Symbol.for("vitehub.content.module"), async () => ({ default: runtime }))
    cleanup.push(() => { Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module")) })
    const registry = createOperationRegistry([{ operations: contentOperations }])
    const resolve = (path: string) => registry.call("content.resolve", { path }, { app: { access: { mode: "open", sections: "all" }, user: null }, caller: "http" })
    expect(await resolve("/d/d4999")).toEqual(expect.objectContaining({ ok: true, output: { collection: "docs", id: "d4999" } }))
    expect(collection.list).toHaveBeenCalledTimes(5)
    expect(await resolve("/d/d2500")).toMatchObject({ output: { id: "d2500" } })
    expect(collection.list).toHaveBeenCalledTimes(5)
  })

  it("applies content.can() for a signed-in user and for an Agent Actor", async () => {
    const workspace = await historyWorkspace()
    const content = defineContent({
      authorize: ({ action, user }) => action === "read-draft" || user?.id === "editor",
      collections: { posts: documents({ path: "posts/**/*.md", fields: { title: z.string() } }) },
      logger: false,
      workspace,
    })
    cleanup.push(() => content.dispose())
    Reflect.set(globalThis, Symbol.for("vitehub.content.module"), async () => ({ default: content }))
    cleanup.push(() => { Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module")) })
    const registry = createOperationRegistry([{ operations: contentOperations }])
    const text = "---\ntitle: Hello\n---\n\nHi\n"
    const as = (id: string | undefined) => ({ app: { access: { mode: "open", sections: "all" as const }, user: id ? { id } : null }, caller: "http" as const })
    expect(await registry.call("content.save", { collection: "posts", id: "hello", ifDigest: null, text }, as("reader"))).toMatchObject({ failure: { code: "CONTENT_FORBIDDEN", fix: expect.stringContaining("authorize"), status: 403 }, ok: false })
    expect(await registry.call("content.save", { collection: "posts", id: "hello", ifDigest: null, text }, as("editor"))).toMatchObject({ ok: true })
    expect(await registry.call("content.list", { collection: "posts" }, as(undefined))).toMatchObject({ ok: true, output: { items: [{ id: "hello" }] } })
    expect(await registry.call("content.publish", { dryRun: true }, as(undefined))).toMatchObject({ ok: true })
  })
})

describe("hubContent", () => {
  type ConfigHook = (config: Record<string, unknown>, env: { command: "build" | "serve", mode: string }) => Promise<void>

  function configHook(plugin: ReturnType<typeof hubContent>): ConfigHook {
    const hook = plugin.config
    const handler = hook && "handler" in hook ? hook.handler : hook
    return handler as unknown as ConfigHook
  }

  async function project(withContent: boolean): Promise<string> {
    const root = await tempDir("vitehub-content-vite-")
    await writeFile(join(root, "package.json"), "{}")
    await mkdir(join(root, "server"))
    if (withContent) await writeFile(join(root, "server", "content.ts"), "export default {}\n")
    return root
  }

  it("adds no dev endpoint and contributes the Content operations", async () => {
    const root = await project(true)
    const plugin = hubContent()
    const serve: Record<string, unknown> = { nitro: { handlers: [] }, root }
    await configHook(plugin)(serve, { command: "serve", mode: "development" })
    expect(serve.nitro).toEqual({ handlers: [] })
    const operations = plugin.vitehub.operations
    if (!(operations instanceof Function)) throw new Error("expected a function that reads the project first")
    const entries = await operations()
    expect(entries).toEqual([expect.objectContaining({ export: "contentOperations", module: join(root, ".vitehub/nitro/content/operations.mjs") })])
    expect(await readFile(entries[0]!.module, "utf8")).toContain(`from ${JSON.stringify(ownModule(import.meta.url, "operations"))}`)
    expect(await entries[0]!.load!()).toBe(contentOperations)
    const without = hubContent()
    await configHook(without)({ root: await project(false) }, { command: "serve", mode: "development" })
    const none = without.vitehub.operations
    expect(none instanceof Function ? await none() : none).toEqual([])
  })

  it("runs the Content operations of an app whose Content has only Sources", async () => {
    const root = await project(true)
    const index = pathToFileURL(fileURLToPath(new URL("../src/index.ts", import.meta.url))).href
    await writeFile(join(root, "server", "content.ts"), [
      `import { contentSource, defineContent } from ${JSON.stringify(index)}`,
      "export default defineContent({",
      "  sources: { guides: contentSource({ async items() { return [{ key: 'start.md', path: 'guides/start.md', content: '# Start' }] } }, { url: '/:id' }) },",
      "  access: 'public',",
      "  seo: { site: 'https://example.com' },",
      "  logger: false,",
      "})",
      "",
    ].join("\n"))
    const plugin = hubContent()
    await configHook(plugin)({ root }, { command: "serve", mode: "development" })
    const operations = plugin.vitehub.operations
    if (!(operations instanceof Function)) throw new Error("expected a function that reads the project first")
    const [entry] = await operations()
    const generated = await import(pathToFileURL(entry!.module).href) as { contentOperations: typeof contentOperations }
    const registry = createOperationRegistry([{ operations: generated.contentOperations }])
    cleanup.push(() => { Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module")) })
    const context = { app: { access: { mode: "local", sections: "all" }, development: true, user: null, surface: "cli" }, caller: "http" } as const
    expect(await registry.call("content.collections", {}, context)).toMatchObject({ ok: true, output: { collections: [] } })
    expect(await registry.call("content.sitemap", {}, context)).toMatchObject({ ok: true, output: { entries: [{ collection: "guides", id: "guides/start" }] } })
  })

  it.each([
    "export default defineContent({ route: false })",
    "const route = false; const options = { route }; export default defineContent({ ...options })",
  ])("reports a disabled public Content route: %s", async (definition) => {
    const root = await project(true)
    await writeFile(join(root, "server", "content.ts"), `import { defineContent } from "vite-hub/content"\n${definition}\n`)
    const plugin = hubContent()
    await configHook(plugin)({ root }, { command: "serve", mode: "development" })
    const inspection = await (plugin.vitehub.inspect as () => Promise<{ definitions: Array<{ list: () => unknown }> }>)()
    expect(inspection.definitions[0]!.list()).toEqual([{
      fields: [{ label: "Route", value: "Disabled" }, { label: "Collections", value: "vitehub content collections" }],
      file: "server/content.ts",
      name: "content",
      source: "server-content",
    }])
  })

  it("contributes the CLI namespace and the Content inspector only when the app defines Content", async () => {
    const withContent = hubContent()
    await configHook(withContent)({ root: await project(true) }, { command: "serve", mode: "development" })
    const contributor = await (withContent.vitehub.cli as () => Promise<{ namespaces: Array<{ name: string }> }>)()
    expect(contributor.namespaces.map(namespace => namespace.name)).toEqual(["content"])
    const inspection = await (withContent.vitehub.inspect as () => Promise<{ definitions: Array<{ kind: string, list: () => unknown }> }>)()
    expect(inspection.definitions.map(inspector => inspector.kind)).toEqual(["content"])
    expect(inspection.definitions[0]!.list()).toEqual([{
      fields: [{ label: "Route", value: "/api/content/**" }, { label: "Collections", value: "vitehub content collections" }],
      file: "server/content.ts",
      name: "content",
      source: "server-content",
    }])

    const without = hubContent()
    const root = await project(false)
    const serve: Record<string, unknown> = { nitro: { handlers: [] }, root }
    await configHook(without)(serve, { command: "serve", mode: "development" })
    expect(serve.nitro).toEqual({ handlers: [] })
    expect(await (without.vitehub.cli as () => Promise<unknown>)()).toBeUndefined()
    expect(await (without.vitehub.inspect as () => Promise<unknown>)()).toBeUndefined()
  })
})

describe("Content operations in a development server and for Agents", () => {
  async function operationsOn(content: ReturnType<typeof defineContent>) {
    Reflect.set(globalThis, Symbol.for("vitehub.content.module"), async () => ({ default: content }))
    cleanup.push(() => { Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module")) })
    const registry = createOperationRegistry([{ operations: contentOperations }])
    return (name: string, input: unknown, context: Parameters<typeof registry.call>[2]) => registry.call(name, input, context)
  }

  async function policed() {
    const workspace = await historyWorkspace()
    const content = defineContent({
      authorize: ({ user }) => user?.id === "editor",
      collections: { posts: documents({ path: "posts/**/*.md", fields: { title: z.string() } }) },
      logger: false,
      workspace,
    })
    cleanup.push(() => content.dispose())
    return content
  }

  const text = "---\ntitle: Hello\n---\n\nHi\n"
  const cli = (mode: string, development = false) => ({ app: { access: { mode, sections: "all" as const }, development, user: null, surface: "cli" as const }, caller: "http" as const })

  it("trusts the CLI without a user only in a development server, with local or open access", async () => {
    const run = await operationsOn(await policed())
    const list = { collection: "posts" }
    for (const mode of ["local", "open"]) {
      vi.stubEnv("NODE_ENV", "development")
      expect(await run("content.list", list, cli(mode, true)), mode).toMatchObject({ ok: true })
      vi.stubEnv("NODE_ENV", "production")
      expect(await run("content.list", list, cli(mode)), mode).toMatchObject({ failure: { code: "CONTENT_FORBIDDEN", status: 403 }, ok: false })
    }
    vi.stubEnv("NODE_ENV", "development")
    expect(await run("content.list", list, cli("auth", true))).toMatchObject({ failure: { code: "CONTENT_FORBIDDEN" } })
    expect(await run("content.list", list, { app: { access: { mode: "local", sections: "all" }, development: true, user: null }, caller: "http" })).toMatchObject({ failure: { code: "CONTENT_FORBIDDEN" } })
  })

  it("rejects lease override from an Agent unless the developer allowed it", async () => {
    const run = await operationsOn(await policed())
    const input = { collection: "posts", id: "hello", ifDigest: null, lease: "override", text }
    const agent = { app: { access: { mode: "agent", sections: "all" as const }, actor: { id: "agent_1" }, user: { id: "editor" } }, caller: "agent" as const }
    expect(await run("content.save", input, agent)).toMatchObject({ failure: { code: "CONTENT_FORBIDDEN", fix: expect.stringContaining("overrideLeases"), status: 403 }, ok: false })
    expect(await run("content.save", input, { ...agent, app: { ...agent.app, overrideLeases: true } })).toMatchObject({ ok: true })
    expect(await run("content.save", { ...input, ifDigest: undefined, lease: undefined }, agent)).toMatchObject({ ok: true })
    expect(await run("content.save", { ...input, ifDigest: undefined }, { app: { access: { mode: "open", sections: "all" }, user: { id: "editor" } }, caller: "http" })).toMatchObject({ ok: true })
  })

  it("marks a publish dry run as read only", () => {
    const publish = contentOperations.find(operation => operation.name === "content.publish")!
    expect(publish.readOnlyWhen?.({ dryRun: true } as never)).toBe(true)
    expect(publish.readOnlyWhen?.({ expect: [] } as never)).toBe(false)
    expect(publish.kind).toBe("destructive")
  })
})

describe("vitehub content infer", () => {
  it("prints the documents() call of existing files without a running app", async () => {
    const stdout = stream()
    const stderr = stream()
    const cwd = fileURLToPath(new URL("./fixtures/infer", import.meta.url))
    const code = await runContentCli(["infer", "posts/**/*.md"], { cwd, env: {}, rootDir, stderr, stdout })
    expect(code).toBe(0)
    expect(stdout.output()).toContain("title: z.string(),")
    expect(stderr.output()).toContain("Read 4 files of posts/**/*.md.")
    expect(stderr.output()).toContain("views is number in most files, but string in posts/nested.md.")
  })

  it("prints JSON with --json and fails for a pattern without files", async () => {
    const cwd = fileURLToPath(new URL("./fixtures/infer", import.meta.url))
    const json = stream()
    expect(await runContentCli(["infer", "posts/*.md", "--json"], { cwd, env: {}, rootDir, stderr: stream(), stdout: json })).toBe(0)
    expect(JSON.parse(json.output())).toMatchObject({ files: 4, titleField: "title" })
    const stderr = stream()
    expect(await runContentCli(["infer", "none/*.md"], { cwd, env: {}, rootDir, stderr, stdout: stream() })).toBe(1)
    expect(stderr.output()).toContain("found no file")
  })
})

describe("vitehub content import usage", () => {
  it("prints the usage of import and needs a collection and a folder", async () => {
    const stdout = stream()
    const stderr = stream()
    expect(await runContentCli(["import", "--help"], { cwd: rootDir, env: {}, rootDir, stderr, stdout })).toBe(0)
    expect(stdout.output()).toContain("Usage: vitehub content import <collection> <dir> [--dry-run] [--publish] [--message <text>] [--override-lease] [--tenant <id>] [--json] [--url <url>]")
    const missing = stream()
    expect(await runContentCli(["import", "posts"], { cwd: rootDir, env: {}, rootDir, stderr: missing, stdout: stream() })).toBe(1)
    expect(missing.output()).toContain("Missing dir.")
  })
})

describe("vitehub content tenants", { timeout: 30_000 }, () => {
  async function tenantCli() {
    const workspace = await historyWorkspace()
    const content = defineContent({
      workspace,
      tenants: { resolve: ({ request }) => request.headers.get("x-site") },
      collections: { posts: documents({ path: "posts/**/*.md", fields: { title: z.string() } }) },
      authorize: () => true,
      logger: false,
    })
    cleanup.push(() => content.dispose())
    return { content, ...cli(content) }
  }

  it("passes --tenant to the operation of every command", async () => {
    const { content, run } = await tenantCli()
    await content.tenant("a").collection("posts").save("hello", { data: { title: "In a" } })
    expect((await run("status", "--tenant", "a")).stdout).toBe("draft  posts/hello\n")
    expect((await run("status", "--tenant", "b")).stdout).toBe("")
    expect((await run("list", "posts", "--tenant=a", "--json")).stdout).toContain("\"hello\"")
    expect(JSON.parse((await run("collections", "--tenant", "a", "--json")).stdout)).toMatchObject({ collections: [{ name: "posts", documents: 1 }] })
    expect(JSON.parse((await run("collections", "--tenant", "b", "--json")).stdout)).toMatchObject({ collections: [{ name: "posts", documents: 0 }] })
  })

  it("fails without --tenant when the app resolves the tenant from the request", async () => {
    const { run } = await tenantCli()
    const result = await run("status")
    expect(result.code).toBe(1)
    expect(result.stderr).toContain("outside a request")
  })

  it("lists the tenants", async () => {
    const { content, run } = await tenantCli()
    for (const tenant of ["b", "a"]) await content.tenant(tenant).collection("posts").save("hello", { data: { title: tenant } })
    expect(await run("tenants")).toEqual({ code: 0, stderr: "", stdout: "a\nb\n" })
    expect(JSON.parse((await run("tenants", "--json")).stdout)).toEqual({ tenants: ["a", "b"] })
    expect((await run("tenants", "--tenant", "a")).code).toBe(1)
  })

  it("reverts and rebases a base document in the tenant of --tenant", async () => {
    const content = defineContent({
      workspace: await historyWorkspace(),
      tenants: { resolve: ({ request }) => request.headers.get("x-site") },
      collections: { pages: documents({ path: "pages/*.md", fields: { title: z.string(), summary: z.string().optional() }, tenants: "override" }) },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    const { run } = cli(content)
    const base = content.base.collection("pages")
    await base.save("about", { data: { title: "Base about" } })
    await content.base.publish()
    const a = content.tenant("a").collection("pages")
    const b = content.tenant("b").collection("pages")
    await a.save("about", { data: { title: "About a" } })
    await b.save("about", { data: { title: "About b" } })
    expect(await run("revert", "pages", "about", "--tenant", "a")).toMatchObject({ code: 0, stdout: expect.stringContaining("Reverted pages/about to the base document") })
    expect((await a.get("about", { ref: "draft" }))?.data.title).toBe("Base about")
    expect((await b.get("about", { ref: "draft" }))?.data.title).toBe("About b")
    await base.save("about", { data: { title: "Base about", summary: "New summary" } })
    await content.base.publish()
    expect(await run("rebase", "pages", "about", "--tenant", "b")).toMatchObject({ code: 0, stdout: expect.stringContaining("Merged the base changes into pages/about") })
    expect(await b.get("about", { ref: "draft" })).toMatchObject({ data: { title: "About b", summary: "New summary" } })
  })

  it("refuses --tenant for the commands that read no running app", async () => {
    const { run } = await tenantCli()
    expect((await run("infer", "posts/*.md", "--tenant", "a")).code).toBe(1)
    expect((await run("check", "--dir", "docs", "--tenant", "a")).code).toBe(1)
  })
})
