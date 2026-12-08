import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"

import { createOperationRegistry, runOperation } from "@vite-hub/internal/operations"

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
    collections: { posts: documents({ path: "posts/**/*.md", fields: { title: z.string().min(1), tags: z.array(z.string()).default([]) } }) },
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
    return operationRpcResponse(init?.body, await runOperation(registry, operation, input, { access: { mode: "local", sections: "all" }, development: true, surface: "cli", user: null }))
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
  return { content, posts: content.collection("posts"), run }
}

const files = {
  "import/hello.md": "---\ntitle: Hello\ntags:\n  - vue\n---\n# Hello\n",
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
    const { posts, run } = await setup(files)
    const first = await run("import", "posts", "import")
    expect(first.code).toBe(0)
    expect(first.stdout).toMatch(/new\s+bad {2}1 field issue\n\s+title: /)
    expect(first.stderr).toBe("Saved 3 drafts of posts, 0 unchanged, 0 failed.\n")
    expect(await posts.get("guide/setup", { ref: "draft" })).toMatchObject({ data: { title: "Setup" } })
    expect(await posts.raw("bad", { ref: "draft" })).not.toBeNull()
    expect((await run("status", "posts")).stdout).toContain("posts/hello")

    const second = await run("import", "posts", "import")
    expect(second.code).toBe(0)
    expect(second.stdout.match(/unchanged/g)).toHaveLength(3)
    expect(second.stderr).toBe("Saved 0 drafts of posts, 3 unchanged, 0 failed.\n")
    const digest = (await posts.raw("hello", { ref: "draft" }))?.digest
    await run("import", "posts", "import")
    expect((await posts.raw("hello", { ref: "draft" }))?.digest).toBe(digest)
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
})
