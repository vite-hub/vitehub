import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"

import { createOperationRegistry, operationResultOf } from "@vite-hub/internal/operations"

import { runContentCli } from "../src/cli.ts"
import { documents } from "../src/collections.ts"
import { defineContent } from "../src/index.ts"
import { contentOperations } from "../src/operations.ts"
import { operationRpcRequest, operationRpcResponse } from "../../internal/test-utils/operation-rpc.ts"
import { historyWorkspace } from "./history-workspace.ts"

const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

async function setup(files: Record<string, string>) {
  const workspace = await historyWorkspace(cleanup)
  const content = defineContent({
    workspace,
    collections: {
      posts: documents({ path: "posts/**/*.md", fields: { title: z.string().min(1), tags: z.array(z.string()).default([]) } }),
      data: documents({ path: "data/**/*.json", fields: { title: z.string() } }),
    },
    logger: false,
  })
  cleanup.push(() => content.dispose())
  const root = await mkdtemp(join(tmpdir(), "vitehub-content-import-"))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
  vi.stubEnv("NODE_ENV", "development")
  const registry = createOperationRegistry([{ operations: contentOperations }])
  Reflect.set(globalThis, Symbol.for("vitehub.content.module"), async () => ({ default: content }))
  cleanup.push(() => { Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module")) })
  const fetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    const { input, operation } = operationRpcRequest(init?.body)
    return operationRpcResponse(init?.body, await registry.call(operation, input, { app: { access: { mode: "local", sections: "all" }, development: true, user: null }, caller: "cli" }).then(operationResultOf))
  })
  const run = async (...args: string[]) => {
    let stdout = ""
    let stderr = ""
    const code = await runContentCli(args, {
      cwd: root,
      env: { VITEHUB_DEV_SERVER_URL: "http://localhost:5173" },
      rootDir: "/app",
      stderr: { write: (chunk: string | Uint8Array) => !!(stderr += String(chunk)) },
      stdout: { write: (chunk: string | Uint8Array) => !!(stdout += String(chunk)) },
    }, { fetch })
    return { code, stderr, stdout }
  }
  return { content, fetch, posts: content.collection("posts"), run }
}

const files = {
  "import/hello.md": "---\ntags:\n  - vue\ntitle: Hello\n---\n# Hello\n",
  "import/guide/setup.md": "---\ntitle: Setup\n---\nSteps\n",
  "import/bad.md": "---\ntitle: \"\"\n---\nNo title\n",
  "import/notes.txt": "not a document\n",
}

describe("vitehub content import", { timeout: 30_000 }, () => {
  it("writes nothing on a dry run", async () => {
    const { posts, run } = await setup(files)
    const result = await run("import", "posts", "import", "--dry-run")
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("would add")
    expect(result.stdout).toContain("guide/setup")
    expect(result.stderr).toBe("Would save 3 drafts of posts, 0 unchanged, 0 failed.\n")
    expect(await posts.raw("hello", { ref: "draft" })).toBeNull()
  })

  it("saves every file as a draft, keeps files with issues, and skips all on a second run", async () => {
    const { fetch, posts, run } = await setup(files)
    const first = await run("import", "posts", "import")
    expect(first.code).toBe(0)
    expect(first.stdout).toMatch(/new\s+bad {2}1 field issue\n\s+title: /)
    expect(first.stderr).toBe("Saved 3 drafts of posts, 0 unchanged, 0 failed.\n")
    expect(await posts.get("guide/setup", { ref: "draft" })).toMatchObject({ data: { title: "Setup" } })
    expect(await posts.raw("bad", { ref: "draft" })).not.toBeNull()
    expect((await run("status", "posts")).stdout).toContain("posts/hello")

    const digest = (await posts.raw("hello", { ref: "draft" }))?.digest
    fetch.mockClear()
    const second = await run("import", "posts", "import")
    expect(second.code).toBe(0)
    expect(second.stdout.match(/unchanged/g)).toHaveLength(3)
    expect(second.stdout).toMatch(/unchanged\s+bad {2}1 field issue\n\s+title: /)
    expect(second.stderr).toBe("Saved 0 drafts of posts, 3 unchanged, 0 failed.\n")
    const report = await run("import", "posts", "import", "--json")
    expect(report.code).toBe(0)
    expect(JSON.parse(report.stdout).entries).toContainEqual(expect.objectContaining({
      id: "bad",
      issues: [expect.objectContaining({ field: "title" })],
      outcome: "unchanged",
    }))
    expect(fetch.mock.calls.map(([, init]) => operationRpcRequest(init?.body).operation)).not.toContain("content.save")
    expect((await posts.raw("hello", { ref: "draft" }))?.digest).toBe(digest)
  })

  it("reports malformed JSON as a failure even on a dry run", async () => {
    const { content, run } = await setup({ "import/bad.json": "{ broken json", "import/good.json": '{"title":"Good"}' })
    const preview = await run("import", "data", "import", "--dry-run")
    expect(preview.code).toBe(1)
    expect(preview.stdout).toMatch(/failed\s+bad/)
    expect(preview.stdout).toContain("The file is not valid JSON")
    expect(preview.stderr).toBe("Would save 1 draft of data, 0 unchanged, 1 failed.\n")
    const result = await run("import", "data", "import", "--publish", "--json")
    expect(result.code).toBe(1)
    expect(JSON.parse(result.stdout)).toMatchObject({ entries: [{ id: "bad", outcome: "failed" }, { id: "good", outcome: "new" }] })
    expect(await content.collection("data").raw("good", { ref: "published" })).toBeNull()
  })

  it("imports files inside folders whose names end in a document extension", async () => {
    const { run } = await setup({ "import/archive.md/hello.md": files["import/hello.md"] })
    const result = await run("import", "posts", "import", "--json")
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({ entries: [{ id: "archive.md/hello", outcome: "new" }] })
  })

  it("fails for a missing folder or collection, and publishes the drafts with --publish", async () => {
    const { posts, run } = await setup({ "import/hello.md": files["import/hello.md"], "import/guide/setup.md": files["import/guide/setup.md"] })
    expect((await run("import", "posts", "missing")).code).toBe(1)
    expect((await run("import", "nope", "import")).code).toBe(1)
    const result = await run("import", "posts", "import", "--publish", "--json")
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({ collection: "posts", entries: [{ id: "guide/setup", outcome: "new" }, { id: "hello", outcome: "new" }], revision: expect.any(String) })
    expect(await posts.get("hello", { ref: "published" })).toMatchObject({ data: { title: "Hello" } })
  })

  it("does not publish an empty plan when the import restores the published content", async () => {
    const { posts, run } = await setup({ "import/hello.md": files["import/hello.md"] })
    expect((await run("import", "posts", "import", "--publish")).code).toBe(0)
    await posts.save("hello", { data: { title: "Changed" } })
    const result = await run("import", "posts", "import", "--publish", "--json")
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({ entries: [{ id: "hello", outcome: "changed" }] })
    expect(await posts.status("hello")).toMatchObject({ state: "published" })
  })

  it.each([false, true])("reports saved drafts and their field issues when publishing fails (JSON: %s)", async (json) => {
    const { posts, run } = await setup({ "import/bad.md": files["import/bad.md"] })
    const result = await run("import", "posts", "import", "--publish", ...(json ? ["--json"] : []))
    expect(result.code).toBe(1)
    if (json) {
      expect(JSON.parse(result.stdout)).toMatchObject({
        entries: [{ id: "bad", outcome: "new", issues: [expect.objectContaining({ field: "title" })] }],
        error: { message: expect.stringContaining("publishing failed") },
      })
    }
    else {
      expect(result.stdout).toMatch(/new\s+bad {2}1 field issue\n\s+title: /)
      expect(result.stderr).toContain("Saved 1 draft of posts, 0 unchanged, 0 failed.")
      expect(result.stderr).toContain("publishing failed")
    }
    expect(await posts.raw("bad", { ref: "draft" })).not.toBeNull()
    expect(await posts.raw("bad", { ref: "published" })).toBeNull()
  })

  it.each([false, true])("reports a pending publish pull request (JSON: %s)", async (json) => {
    const { content, posts, run } = await setup({ "import/hello.md": files["import/hello.md"] })
    const pullRequest = { number: 42, url: "https://github.com/example/site/pull/42" }
    vi.spyOn(content, "publish").mockResolvedValueOnce({
      documents: [{ change: "add", collection: "posts", id: "hello" }],
      pending: true,
      pullRequest,
      revision: { createdAt: new Date(), id: "branch-revision", parentId: null, ref: "vitehub/publish/test" },
    })
    const result = await run("import", "posts", "import", "--publish", ...(json ? ["--json"] : []))
    expect(result.code).toBe(0)
    if (json) {
      expect(JSON.parse(result.stdout)).toMatchObject({ pullRequest, revision: "branch-revision" })
    }
    else {
      expect(result.stderr).toContain(`Opened pull request #42 (${pullRequest.url}). The drafts are published when it merges.`)
      expect(result.stderr).not.toContain("Published in revision")
    }
    expect(await posts.raw("hello", { ref: "published" })).toBeNull()
  })
})
