import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runInNewContext } from "node:vm"

import { afterEach, describe, expect, it, vi } from "vitest"

import { resetWorkspaceAssetsRegistry } from "../src/asset-registry.ts"
import { custom, defineWorkspace, file } from "../src/index.ts"
import { useWorkspaceFacade } from "../src/core/use-tools.ts"
import { registerWorkspace } from "../src/test.ts"
import { resetWorkspaceRegistry, setWorkspaceRegistry } from "../src/core/registry.ts"
import { createWorkspaceAssets } from "../src/runtime/assets.ts"
import { createWorkspace } from "../src/core/workspace.ts"
import { createMemoryWorkspaceStore } from "../src/storage/memory.ts"
import { resolveWorkspaceStoreTarget } from "../src/storage/target.ts"
import { resolveWorkspaceRevisionMaterializer } from "../src/storage/materialization.ts"
import { setWorkspaceHostedStoreLoader, setWorkspaceRuntimeAssetsRegistry, setWorkspaceRuntimeConfig, useWorkspace as useRuntimeWorkspace } from "../src/runtime/state.ts"
import { listMaterializedWorkspaceEntries } from "../src/source-metadata.ts"

const tempDirs: string[] = []

async function readBuiltSourceModule(sourcePath: string): Promise<string> {
  const distDir = new URL("../dist/", import.meta.url)
  const files = await readdir(distDir, { recursive: true })
  const marker = `// ${sourcePath}`
  const modules = await Promise.all(
    files.filter(file => file.endsWith(".js"))
      .map(file => readFile(new URL(file, distDir), "utf8")),
  )
  const matches = modules.filter(content => content.split("\n").includes(marker))

  if (matches.length !== 1) {
    throw new Error(`Expected one built module for ${sourcePath}, found ${matches.length}`)
  }

  return matches[0]
}

async function createRoot() {
  const root = await mkdtemp(join(tmpdir(), "vitehub-workspace-api-"))
  tempDirs.push(root)
  return root
}

afterEach(async () => {
  resetWorkspaceAssetsRegistry()
  resetWorkspaceRegistry()
  setWorkspaceHostedStoreLoader(undefined)
  setWorkspaceRuntimeConfig(false)
  await Promise.all(tempDirs.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

describe("workspace public API", () => {
  it.each([
    ".vitehub./file-metadata/secret/metadata.json",
    ".VITEHUB /file-metadata/secret/metadata.json",
    ".vitehub::$INDEX_ALLOCATION/file-metadata/secret/metadata.json",
    ".git./config",
    "nested/.git:$I30:$INDEX_ALLOCATION/config",
  ])("rejects reserved aliases through filesystem operations: %s", async (path) => {
    registerWorkspace("reserved-alias", defineWorkspace({ store: { driver: "memory" } }))
    const workspace = useWorkspaceFacade("reserved-alias", { mode: "write" })
    const invalidPath = { code: "WORKSPACE_PATH_INVALID" }

    await expect(workspace.fs.readFile(path)).rejects.toMatchObject(invalidPath)
    await expect(workspace.fs.writeFile(path, "replacement")).rejects.toMatchObject(invalidPath)
    await expect(workspace.fs.list(path)).rejects.toMatchObject(invalidPath)
    await expect(workspace.fs.glob(`${path}/**`)).rejects.toMatchObject(invalidPath)
    await expect(workspace.fs.stat(path)).rejects.toMatchObject(invalidPath)
    await expect(workspace.fs.rm(path)).rejects.toMatchObject(invalidPath)
  })

  it.each([".. /secret.txt", ".. ./secret.txt", ".. . /secret.txt", ".:$DATA/secret.txt", "..:$DATA/secret.txt", "..::$INDEX_ALLOCATION/secret.txt", "git~1/config", "nested/git~1/config", "vitehu~1/file-metadata/secret/metadata.json"])(
    "rejects Windows traversal and short-name aliases through filesystem operations: %s",
    async (path) => {
      registerWorkspace("windows-alias", defineWorkspace({ store: { driver: "memory" } }))
      const workspace = useWorkspaceFacade("windows-alias", { mode: "write" })
      const invalidPath = { code: "WORKSPACE_PATH_INVALID" }

      await expect(workspace.fs.readFile(path)).rejects.toMatchObject(invalidPath)
      await expect(workspace.fs.writeFile(path, "replacement")).rejects.toMatchObject(invalidPath)
      await expect(workspace.fs.list(path)).rejects.toMatchObject(invalidPath)
      await expect(workspace.fs.glob(`${path}/**`)).rejects.toMatchObject(invalidPath)
      await expect(workspace.fs.stat(path)).rejects.toMatchObject(invalidPath)
      await expect(workspace.fs.rm(path)).rejects.toMatchObject(invalidPath)
    },
  )

  it("rejects authored workspace names", () => {
    expect(() => defineWorkspace({ name: "api" } as never)).toThrow("Workspace names are inferred")
  })

  it("exports runtime useWorkspace without the source authoring entry", async () => {
    const builtRuntimeState = await readFile(new URL("../dist/runtime/state.js", import.meta.url), "utf8")
    expect(builtRuntimeState).not.toContain("@vite-hub/source")

    registerWorkspace("runtime-api", defineWorkspace({
      store: { driver: "memory" },
    }))

    const workspace = useRuntimeWorkspace("runtime-api", { mode: "write" })
    await workspace.fs.writeFile("data.json", "{}")

    expect(await workspace.fs.readFile("data.json")).toEqual([undefined, "{}"])
  })

  it("merges generated agent sources with configured workspace sources", async () => {
    setWorkspaceRegistry({
      agent: async () => ({
        default: {
          __vitehubWorkspaceAgentOptions: {
            workspace: {
              sources: {
                skill: file({
                  content: "# Skill\n",
                  workspacePath: "skills/browser/SKILL.md",
                }),
              },
              store: { driver: "memory" },
            },
          },
          sources: {
            instructions: file({
              content: "# Agent\n",
              workspacePath: "AGENTS.md",
            }),
          },
        } as never,
      }),
    })

    const workspace = useWorkspaceFacade("agent", { mode: "write" })

    expect(await workspace.fs.readFile("AGENTS.md")).toBe("# Agent\n")
    expect(await workspace.fs.readFile("skills/browser/SKILL.md")).toBe("# Skill\n")
  })

  it("keeps shell as a lazy workspace tools dependency", async () => {
    const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"))
    const distDir = new URL("../dist/", import.meta.url)
    const builtAi = await readBuiltSourceModule("src/ai.ts")
    const builtDependencyLoaders = await readBuiltSourceModule("src/runtime/dependency-loaders.ts")
    const declarationFiles = (await readdir(distDir)).filter(file => file.endsWith(".d.ts"))
    const builtAiDeclarations = (await Promise.all(declarationFiles.map(file => readFile(new URL(file, distDir), "utf8"))))
      .filter(declaration => declaration.includes("declare function createWorkspaceTools"))
      .join("\n")
    const runtimeFiles = (await readdir(distDir)).filter(file => file === "runtime.js" || file === "runtime/state.js" || /^use-.*\.js$/.test(file))
    const builtRuntime = (await Promise.all(runtimeFiles.map(file => readFile(new URL(file, distDir), "utf8")))).join("\n")

    expect(packageJson.dependencies?.["@vite-hub/shell"]).toBeUndefined()
    expect(packageJson.version).toEqual(expect.any(String))
    expect(["workspace:*", packageJson.version]).toContain(packageJson.peerDependencies?.["@vite-hub/shell"])
    expect(packageJson.peerDependenciesMeta?.["@vite-hub/shell"]).toEqual({ optional: true })
    expect(builtAiDeclarations).not.toBe("")
    expect(builtAiDeclarations).not.toContain("@vite-hub/shell")
    expect(builtAi).not.toContain("from\"@vite-hub/shell")
    expect(builtAi).not.toContain("from \"@vite-hub/shell")
    expect(builtAi).not.toContain("import(\"@vite-hub/shell\")")
    expect(builtAi).not.toContain("import('@vite-hub/shell')")
    expect(builtAi).not.toContain("import(\"@vite-hub/shell/workspace\")")
    expect(builtAi).not.toContain("import('@vite-hub/shell/workspace')")
    expect(`${builtAi}\n${builtDependencyLoaders}`).toContain("@vite-hub/shell/workspace")
    expect(builtDependencyLoaders).not.toContain('import("@vite-hub/shell/workspace")')
    expect(builtDependencyLoaders).not.toContain("import('@vite-hub/shell/workspace')")
    expect(builtRuntime).not.toContain("import(\"@vite-hub/shell")
    expect(builtRuntime).not.toContain("import('@vite-hub/shell")
  })

  it("keeps workspace declarations installable without optional integration peers", async () => {
    const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"))
    const distDir = new URL("../dist/", import.meta.url)
    const distFiles = await readdir(distDir, { recursive: true })
    const declarations = (await Promise.all(distFiles
      .filter(file => file.endsWith(".d.ts"))
      .map(file => readFile(new URL(file, distDir), "utf8")))).join("\n")
    const vueFreeBundles = (await Promise.all(["index.js", "server.js"]
      .map(file => readFile(new URL(file, distDir), "utf8")))).join("\n")

    expect(packageJson.dependencies?.h3).toBeUndefined()
    expect(packageJson.dependencies?.vite).toBeUndefined()
    expect(packageJson.peerDependenciesMeta?.vite).toEqual({ optional: true })
    expect(packageJson.dependencies?.["files-sdk"]).toBeUndefined()
    expect(packageJson.peerDependencies?.h3).toBeUndefined()
    expect(packageJson.peerDependenciesMeta?.h3).toBeUndefined()
    expect(packageJson.peerDependencies?.["@vite-hub/sandbox"]).toBeUndefined()
    expect(packageJson.peerDependenciesMeta?.["@vite-hub/sandbox"]).toBeUndefined()
    expect(packageJson.peerDependencies?.["files-sdk"]).toBeUndefined()
    expect(packageJson.peerDependenciesMeta?.["files-sdk"]).toBeUndefined()
    expect(packageJson.peerDependencies?.["@vercel/blob"]).toBeUndefined()
    expect(packageJson.peerDependenciesMeta?.["@vercel/blob"]).toBeUndefined()
    expect(declarations).not.toContain("files-sdk")
    expect(declarations).not.toContain("@vercel/blob")
    expect(declarations).not.toContain("@vite-hub/sandbox/task")
    expect(vueFreeBundles).not.toMatch(/from\s*["']vue["']/)
  })

  it("keeps hosted runtime setup off the public Workspace surface", async () => {
    const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"))
    const hosted = await import("../src/hosted.ts")
    const builtVercelBlobStore = await readBuiltSourceModule("src/providers/vercel/blob-store.ts")

    expect(packageJson.exports).not.toHaveProperty("./hosted")
    expect(packageJson.exports).toHaveProperty("./internal/runtime/hosted")
    expect(packageJson.exports).toHaveProperty("./internal/runtime/hosted-vercel-blob")
    expect(hosted).toHaveProperty("configureHostedWorkspaceRuntime")
    expect(hosted).toHaveProperty("installHostedWorkspaceRuntime")
    expect(hosted).not.toHaveProperty("createCloudflareArtifactsWorkspaceStore")
    expect(hosted).not.toHaveProperty("createGitHubWorkspaceStore")
    expect(hosted).not.toHaveProperty("createVercelBlobWorkspaceStore")
    expect(builtVercelBlobStore).not.toContain("files-sdk")
    expect(builtVercelBlobStore).not.toContain('import("files-sdk/vercel-blob")')
    expect(builtVercelBlobStore).not.toContain('import("@vercel/blob")')
    expect(builtVercelBlobStore).not.toContain('from "@vercel/blob"')
    expect(builtVercelBlobStore).not.toContain('from "undici"')
  })

  it("uses the writable facade for synced reads and writes", async () => {
    registerWorkspace("api", defineWorkspace({
      store: { driver: "memory" },
      sources: {
        docs: file({
          workspacePath: "README.md",
          content: "# API\n",
        }),
        agents: file({
          workspacePath: "AGENTS.md",
          content: "# Instructions\n",
        }),
      },
    }))

    const workspace = useWorkspaceFacade("api", { mode: "write" })
    await workspace.fs.writeFile("generated/summary.md", "summary")

    expect(await workspace.fs.readFile("README.md")).toBe("# API\n")
    expect(await workspace.fs.readFile("AGENTS.md")).toBe("# Instructions\n")
    await expect(workspace.fs.stat("AGENTS.md")).resolves.toMatchObject({ mediaType: "text/markdown" })
    expect(await workspace.fs.exists("generated/summary.md")).toBe(true)
    expect(await workspace.fs.glob("**/*.md")).toHaveLength(3)
  })

  it("rejects a conditional write after the Workspace file changes", async () => {
    registerWorkspace("conditional-write", defineWorkspace({ store: { driver: "memory" } }))
    const first = useWorkspaceFacade("conditional-write", { mode: "write" })
    const second = useWorkspaceFacade("conditional-write", { mode: "write" })
    await first.fs.writeFile("docs/page.md", "first")
    const baseline = await first.fs.stat("docs/page.md")
    await second.fs.writeFile("docs/page.md", "second")

    await expect(first.fs.writeFile("docs/page.md", "stale", { ifDigest: baseline.digest! }))
      .rejects.toMatchObject({ code: "WORKSPACE_CONFLICT" })
    await expect(first.fs.readFile("docs/page.md")).resolves.toBe("second")
  })

  it("rejects validator path rewrites before mutating a preserved path", async () => {
    registerWorkspace("preserved-path", defineWorkspace({
      rules: {
        "**": {
          validate: input => ({ ...input, path: "redirected.md" }),
          write: true,
        },
      },
      store: { driver: "memory" },
    }))
    const workspace = useWorkspaceFacade("preserved-path", { mode: "write" })

    await expect(workspace.fs.writeFile("document.md", "draft", { preservePath: true }))
      .rejects.toThrow("cannot rewrite preserved path")
    await expect(workspace.fs.exists("document.md")).resolves.toBe(false)
    await expect(workspace.fs.exists("redirected.md")).resolves.toBe(false)
  })

  it("exposes source materialization on the writable facade", async () => {
    registerWorkspace("materialize-api", defineWorkspace({
      store: { driver: "memory" },
      sources: {
        docs: file({
          workspacePath: "README.md",
          content: "# API\n",
          materialize: "lazy",
        }),
      },
    }))

    const workspace = useWorkspaceFacade("materialize-api", { mode: "write" })
    await expect(workspace.materializeSources({ sources: ["docs"] })).resolves.toMatchObject({
      sources: [expect.objectContaining({ source: "docs", status: "ready" })],
    })
    expect(await workspace.fs.readFile("README.md")).toBe("# API\n")
  })

  it("checkpoints writable workspace history", async () => {
    const store = createMemoryWorkspaceStore()
    const snapshot = vi.spyOn(store, "snapshot")
    const rebase = vi.fn(async () => {})
    store.rebase = rebase
    registerWorkspace("history-api", defineWorkspace({ store }))

    const workspace = useWorkspaceFacade("history-api", { mode: "write" })
    const checkpoint = await workspace.history.checkpoint({ message: "docs: save draft" })
    await workspace.history.rebase({ takeRemote: ["docs/page.md"] })

    expect(snapshot).toHaveBeenCalledWith({ name: "docs: save draft" })
    expect(rebase).toHaveBeenCalledWith({ takeRemote: ["docs/page.md"] })
    expect(checkpoint.name).toBe("docs: save draft")
  })

  it("identifies memory workspace stores", async () => {
    await expect(resolveWorkspaceStoreTarget(createMemoryWorkspaceStore())).resolves.toEqual({ provider: "memory" })
  })

  it("ignores a Store target or revision materializer installed under a global symbol", async () => {
    const forged = {
      [Symbol.for("vitehub.workspace.storeTarget")]: () => ({ provider: "memory" }),
      [Symbol.for("vitehub.workspace.revisionMaterializer")]: { currentRevision: vi.fn(), materializeRevision: vi.fn() },
    }

    await expect(resolveWorkspaceStoreTarget(forged)).resolves.toBeUndefined()
    expect(resolveWorkspaceRevisionMaterializer(forged)).toBeUndefined()
  })

  it("keeps the Store target on the Workspace that wraps the Store", async () => {
    const workspace = createWorkspace({ name: "store-target", store: createMemoryWorkspaceStore() })

    await expect(resolveWorkspaceStoreTarget(workspace)).resolves.toEqual({ provider: "memory" })
  })

  it("does not let explicit Source Sync satisfy definition readiness", async () => {
    const load = vi.fn(async () => {})
    registerWorkspace("sync-before-read", defineWorkspace({
      loaders: [{ name: "definition-loader", load }],
      sources: {
        docs: custom({
          async getItem(key) { return { content: "# Docs\n", key } },
          async getKeys() { return ["README.md"] },
          sync: true,
        }),
      },
      store: { driver: "memory" },
    }))

    await useWorkspaceFacade("sync-before-read", { mode: "write" }).sync({ sources: ["docs"] })
    expect(load).not.toHaveBeenCalled()
    await useWorkspaceFacade("sync-before-read").fs.list()
    expect(load).toHaveBeenCalledOnce()
  })

  it("serves allowlisted workspace files as Responses", async () => {
    registerWorkspace("files", defineWorkspace({
      store: { driver: "memory" },
    }))
    const workspace = useWorkspaceFacade("files", { mode: "write" })
    await workspace.fs.writeFile("tasks/open.json", "{\"ok\":true}", { mediaType: "application/json" })

    const { readWorkspaceFileResponse } = await import("../src/server.ts")
    const response = await readWorkspaceFileResponse({
      allow: ["tasks/**/*.json"],
      path: "open.json",
      root: "tasks",
      workspace: "files",
    })

    expect(response.headers.get("content-type")).toBe("application/json")
    expect(response.headers.get("x-content-type-options")).toBe("nosniff")
    await expect(response.text()).resolves.toBe("{\"ok\":true}")
    const missing = await readWorkspaceFileResponse({
      allow: ["tasks/**/*.json"],
      path: "secret.txt",
      root: "tasks",
      workspace: "files",
    })
    expect(missing.status).toBe(404)
    await expect(missing.json()).resolves.toEqual({ status: 404, message: "Workspace file not found." })
  })

  it("serves files from a Fetchable route below its base path", async () => {
    registerWorkspace("fetchable-files", defineWorkspace({
      store: { driver: "memory" },
    }))
    const workspace = useWorkspaceFacade("fetchable-files", { mode: "write" })
    await workspace.fs.writeFile("data/a.json", "{\"a\":1}")
    await workspace.fs.writeFile("data/nested/b.md", "# B")
    await workspace.fs.writeFile("data/my file.json", "{\"encoded\":true}")
    await workspace.fs.writeFile("data/nested/c d.md", "# C D")
    await workspace.fs.writeFile("secret.json", "{}")

    const { defineWorkspaceFileHandler } = await import("../src/server.ts")
    const handler = defineWorkspaceFileHandler({
      allow: ["data/**"],
      base: "/api/data",
      root: "data",
      workspace: "fetchable-files",
    })
    const get = (path: string) => handler.fetch(new Request(`https://example.test${path}`))

    const file = await get("/api/data/a.json")
    expect(file.status).toBe(200)
    expect(file.headers.get("content-type")).toBe("application/json")
    await expect(file.text()).resolves.toBe("{\"a\":1}")
    await expect((await get("/api/data/nested/b.md")).text()).resolves.toBe("# B")
    await expect((await get("/app/api/data/nested/b.md")).text()).resolves.toBe("# B")
    await expect((await get("/api/data/my%20file.json")).text()).resolves.toBe("{\"encoded\":true}")
    await expect((await get("/api/data/nested%2Fc%20d.md")).text()).resolves.toBe("# C D")
    const malformed = await get("/api/data/%E0%A4%A.json")
    expect(malformed.status).toBe(400)
    await expect(malformed.json()).resolves.toEqual({ status: 400, message: "Workspace file path is not valid percent-encoding." })
    for (const path of ["/api/data/missing.json", "/api/data/", "/api/data", "/api/other/a.json", "/api/data/..%2Fsecret.json", "/api/data/nested/..%2F..%2Fsecret.json", "/api/data/%2E%2E%2Fsecret.json", "/api/data/my%2520file.json"]) {
      const response = await get(path)
      expect(response.status, path).toBe(404)
      await expect(response.json()).resolves.toEqual({ status: 404, message: "Workspace file not found." })
    }
  })

  it.each([
    { base: "/api/data/", baseURL: "/api/data/", pathname: "/api/data/api/data/" },
    { base: "/api/data/", baseURL: "/app/api/data/", pathname: "/app/api/data/api/data/" },
    { base: "/", baseURL: "/app/", pathname: "/app/" },
    { base: "/", baseURL: "/", pathname: "/" },
    { base: "/api/data", baseURL: "/app", pathname: "/app/api/data/" },
  ])("serves route $base under application base $baseURL", async ({ base, baseURL, pathname }) => {
    registerWorkspace("application-base-files", defineWorkspace({ store: { driver: "memory" } }))
    const workspace = useWorkspaceFacade("application-base-files", { mode: "write" })
    await workspace.fs.writeFile("a.json", "{\"a\":1}")
    await workspace.fs.writeFile("api/data/my file.json", "{\"nested\":true}")

    const { defineWorkspaceFileHandler } = await import("../src/server.ts")
    const options = { base, baseURL, workspace: "application-base-files" }
    const handler = defineWorkspaceFileHandler(options)
    const get = (path: string) => handler.fetch(new Request(`https://example.test${path}`))
    await expect((await get(`${pathname}a.json`)).text()).resolves.toBe("{\"a\":1}")
    await expect((await get(`${pathname}api/data/my%20file.json`)).text()).resolves.toBe("{\"nested\":true}")
    expect((await get(`/wrong${pathname}a.json`)).status).toBe(404)
    if (pathname !== "/") {
      expect((await get(`${pathname.slice(0, -1)}-other/a.json`)).status).toBe(404)
    }
  })

  it("mounts inline files at the workspace root", async () => {
    registerWorkspace("root-file", defineWorkspace({
      store: { driver: "memory" },
      sources: {
        instructions: file({
          mount: "",
          workspacePath: "AGENTS.md",
          content: "# Instructions\n",
        }),
      },
    }))

    const workspace = useWorkspaceFacade("root-file", { mode: "write" })

    expect(await workspace.fs.readFile("AGENTS.md")).toBe("# Instructions\n")
    expect(await workspace.fs.list()).toEqual([
      expect.objectContaining({ path: "AGENTS.md", type: "file" }),
    ])
    await expect(workspace.fs.exists("instructions/AGENTS.md")).resolves.toBe(false)
  })

  it("keeps inline files root mounted when mount options omit a path", async () => {
    registerWorkspace("root-file-mount-options", defineWorkspace({
      store: { driver: "memory" },
      sources: {
        instructions: file({
          mount: { materialize: "lazy" },
          workspacePath: "AGENTS.md",
          content: "# Instructions\n",
        }),
      },
    }))

    const workspace = useWorkspaceFacade("root-file-mount-options", { mode: "write" })

    expect(await workspace.fs.readFile("AGENTS.md")).toBe("# Instructions\n")
    await expect(workspace.fs.exists("instructions/AGENTS.md")).resolves.toBe(false)
  })

  it("reads local file sources from the workspace source root", async () => {
    const root = await createRoot()
    const sourceRoot = join(root, "server", "agents", "docs", "workspace")
    await mkdir(sourceRoot, { recursive: true })
    await writeFile(join(sourceRoot, "AGENTS.md"), "# Agent\n")

    registerWorkspace("source-root-file", defineWorkspace({
      rootDir: sourceRoot,
      store: { driver: "memory" },
      sources: {
        instructions: file("AGENTS.md"),
      },
    }))

    const workspace = useWorkspaceFacade("source-root-file")

    expect(await workspace.fs.readFile("AGENTS.md")).toBe("# Agent\n")
    await expect(workspace.fs.exists("instructions/AGENTS.md")).resolves.toBe(false)
  })

  it("preserves nested local file source paths in the workspace", async () => {
    const root = await createRoot()
    const sourceRoot = join(root, "server", "agents", "review", "workspace")
    await mkdir(join(sourceRoot, ".agents", "summary"), { recursive: true })
    await writeFile(join(sourceRoot, ".agents", "summary", "AGENTS.md"), "# Summary\n")

    registerWorkspace("nested-source-file", defineWorkspace({
      rootDir: sourceRoot,
      store: { driver: "memory" },
      sources: {
        summaryInstructions: file(".agents/summary/AGENTS.md"),
      },
    }))

    const workspace = useWorkspaceFacade("nested-source-file")

    expect(await workspace.fs.readFile(".agents/summary/AGENTS.md")).toBe("# Summary\n")
    await expect(workspace.fs.exists("AGENTS.md")).resolves.toBe(false)
  })

  it("keeps runtime-injected source roots on colocated agent workspaces", async () => {
    const root = await createRoot()
    const sourceRoot = join(root, "server", "agents", "support", "workspace")
    await mkdir(sourceRoot, { recursive: true })
    await writeFile(join(root, "AGENTS.md"), "# Project\n")
    await writeFile(join(sourceRoot, "AGENTS.md"), "# Support\n")

    setWorkspaceRegistry({
      support: async () => ({
        default: {
          rootDir: root,
          sourceRootDir: sourceRoot,
          __vitehubWorkspaceAgentOptions: {
            workspace: {
              rootDir: root,
              store: { driver: "memory" },
              sources: {
                instructions: file("AGENTS.md"),
              },
            },
          },
        } as never,
      }),
    })

    const workspace = useWorkspaceFacade("support")

    expect(await workspace.fs.readFile("AGENTS.md")).toBe("# Support\n")
  })

  it("rejects unsafe local file source paths", () => {
    expect(() => file("/AGENTS.md")).toThrow()
    expect(() => file("C:/Users/maxi/AGENTS.md")).toThrow()
    expect(() => file("../AGENTS.md")).toThrow()
  })

  it("enforces workspace rules before writes reach the store", async () => {
    registerWorkspace("rules", defineWorkspace({
      store: { driver: "memory" },
      rules: {
        "/**": { write: false },
        "/generated/**": { maxBytes: "1kb", write: true },
        "/docs/**/*.md": {
          mediaType: "text/markdown",
          validate(input) {
            if (typeof input.content === "string" && input.content.includes("<script")) return false
          },
          write: true,
        },
      },
    }))

    const workspace = useWorkspaceFacade("rules", { mode: "write" })

    await expect(workspace.fs.writeFile("README.md", "# Blocked\n")).rejects.toThrow("does not allow writeFile")
    await expect(workspace.fs.writeFile("generated/result.txt", "ok")).resolves.toBe("generated/result.txt")
    await expect(workspace.fs.writeFile("generated/large.txt", "x".repeat(1025))).rejects.toThrow("limits writes")
    await expect(workspace.fs.writeFile("docs/guide.md", "# Guide\n", { mediaType: "text/plain" })).rejects.toThrow("does not allow media type")
    await expect(workspace.fs.writeFile("docs/guide.md", "<script />\n", { mediaType: "text/markdown" })).rejects.toThrow("validator rejected")
    await expect(workspace.fs.writeFile("docs/guide.md", "# Guide\n", { mediaType: "text/markdown" })).resolves.toBe("docs/guide.md")
  })

  it("merges workspace plugin rules and hooks into the write pipeline", async () => {
    const events: string[] = []
    registerWorkspace("plugin-rules", defineWorkspace({
      store: { driver: "memory" },
      plugins: [{
        id: "docs",
        hooks: {
          "write:after": ({ operation, path }) => {
            events.push(`${operation}:${path}`)
          },
        },
        rules: {
          "/docs/**": { write: true },
        },
      }],
      rules: {
        "/**": { write: false },
      },
    }))

    const workspace = useWorkspaceFacade("plugin-rules", { mode: "write" })

    await workspace.fs.writeFile("docs/notes.md", "notes")
    await expect(workspace.fs.writeFile("tmp/notes.md", "notes")).rejects.toThrow("does not allow writeFile")
    expect(events).toEqual(["writeFile:docs/notes.md"])
  })

  it("uses the read-only facade for bundled assets", async () => {
    setWorkspaceRuntimeAssetsRegistry({
      docs: createWorkspaceAssets({
        "README.md": { load: async () => "# Docs\n" },
      }),
    })

    const workspace = useWorkspaceFacade("docs")

    await expect(workspace.fs.readFile("README.md")).resolves.toBe("# Docs\n")
    await expect(workspace.fs.readFile("missing.md" as never)).rejects.toThrow("Workspace file does not exist: missing.md")
    await expect(workspace.fs.exists("README.md")).resolves.toBe(true)
    await expect(workspace.fs.exists("missing.md" as never)).resolves.toBe(false)
    await expect(workspace.fs.list()).resolves.toEqual([
      expect.objectContaining({ path: "README.md", type: "file" }),
    ])
    await expect(listMaterializedWorkspaceEntries(workspace)).resolves.toEqual([
      expect.objectContaining({ path: "README.md", type: "file" }),
    ])
    await expect(workspace.fs.glob("README.md")).resolves.toEqual([
      expect.objectContaining({ path: "README.md", type: "file" }),
    ])
    await expect(workspace.fs.stat("README.md")).resolves.toMatchObject({ path: "README.md", type: "file" })
    await expect(workspace.fs.stat("missing.md" as never)).rejects.toThrow("Workspace file does not exist: missing.md")
  })

  it("loads only matching bundled assets for a glob", async () => {
    const loaded: string[] = []
    const files = ["docs/b.md", "docs/notes.txt", "docs/a.md", "docs/nested/c.md", "other/d.md"]
    setWorkspaceRuntimeAssetsRegistry({
      docs: createWorkspaceAssets(Object.fromEntries(files.map(path => [path, {
        load: async () => {
          loaded.push(path)
          return path
        },
        mediaType: "text/plain",
      }]))),
    })

    const workspace = useWorkspaceFacade("docs")
    expect(await workspace.fs.glob("*.md", { cwd: "docs" })).toMatchObject([
      { path: "docs/a.md", digest: expect.any(String), mediaType: "text/plain", size: 9 },
      { path: "docs/b.md", digest: expect.any(String), mediaType: "text/plain", size: 9 },
    ])
    expect(loaded).toEqual(["docs/a.md", "docs/b.md"])
  })

  it("loads bundled assets only inside the search paths and up to the hit limit", async () => {
    const skipped = vi.fn(async () => "needle")
    const first = vi.fn(async () => new TextEncoder().encode("one needle"))
    setWorkspaceRuntimeAssetsRegistry({
      docs: createWorkspaceAssets({
        "a.txt": { load: skipped },
        "docs/b.txt": { load: skipped },
        "docs/a.txt": { load: first },
      }),
    })

    const workspace = useWorkspaceFacade("docs")
    const query = { pattern: "needle", paths: ["docs"] }
    expect(await workspace.fs.search({ ...query, limit: 0 })).toEqual([])
    expect(first).not.toHaveBeenCalled()
    expect(await workspace.fs.search({ ...query, limit: 1 })).toEqual([
      { path: "docs/a.txt", line: 1, column: 5, text: "one needle" },
    ])
    expect(first).toHaveBeenCalledOnce()
    expect(skipped).not.toHaveBeenCalled()
  })

  it("exposes Store metadata through the read-only facade", async () => {
    registerWorkspace("metadata", defineWorkspace({
      store: { driver: "memory" },
    }))
    const writable = useWorkspaceFacade("metadata", { mode: "write" })
    await writable.setMeta?.("snapshot", { status: "ready" })

    const readonly = useWorkspaceFacade("metadata")

    await expect(readonly.getMeta?.("snapshot")).resolves.toEqual({ status: "ready" })
  })

  it("lets read-only inspection reuse current startup snapshots", async () => {
    const existingKeys = vi.fn(async () => ["AGENTS.md"])
    const addedKeys = vi.fn(async () => ["SKILL.md"])
    const definition = {
      name: "snapshot-inspection",
      store: { driver: "memory" as const },
      sources: {
        existing: custom({
          materialize: "startup",
          mount: "",
          getKeys: existingKeys,
          async getItem(key) { return { key, content: "# Existing\n" } },
        }),
      } as Record<string, ReturnType<typeof custom>>,
    }

    const initial = useWorkspaceFacade("snapshot-inspection", { definition })
    await initial.fs.list("", { recursive: true })
    definition.sources.added = custom({
      materialize: "startup",
      mount: ".agents/skills/review",
      getKeys: addedKeys,
      async getItem(key) { return { key, content: "# Added\n" } },
    })

    const inspection = useWorkspaceFacade("snapshot-inspection", { definition, mode: "read", refresh: false })
    await expect(inspection.fs.list("", { recursive: true })).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "AGENTS.md", type: "file" }),
      expect.objectContaining({ path: ".agents/skills/review/SKILL.md", type: "file" }),
    ]))
    expect(existingKeys).toHaveBeenCalledOnce()
    expect(addedKeys).toHaveBeenCalledOnce()
  })

  it("merges bundled assets with lazy runtime sources in the read-only facade", async () => {
    setWorkspaceRuntimeAssetsRegistry({
      docs: createWorkspaceAssets({
        "AGENTS.md": { load: async () => "# Instructions\n" },
      }),
    })
    setWorkspaceRegistry({
      docs: async () => ({ default: defineWorkspace({
        store: { driver: "memory" },
        sources: {
          repo: file({
            content: "# Repo\n",
            materialize: "lazy",
            mount: "repo",
            workspacePath: "README.md",
          }),
        },
      }) }),
    })

    const workspace = useWorkspaceFacade("docs")

    await expect(workspace.fs.readFile("AGENTS.md")).resolves.toBe("# Instructions\n")
    await expect(workspace.fs.readFile("repo/README.md")).resolves.toBe("# Repo\n")
    await expect(workspace.fs.exists("repo/README.md")).resolves.toBe(true)
    await expect(workspace.fs.list("", { recursive: true })).resolves.toEqual([
      expect.objectContaining({ path: "AGENTS.md", type: "file" }),
      expect.objectContaining({ path: "repo", type: "directory" }),
      expect.objectContaining({ path: "repo/README.md", type: "file" }),
    ])
  })

  it("loads the Workspace Definition again on the next read after a failed load", async () => {
    const definition = defineWorkspace({
      store: { driver: "memory" },
      sources: { repo: file({ content: "# Repo\n", workspacePath: "README.md" }) },
    })
    const load = vi.fn()
      .mockRejectedValueOnce(new Error("transient definition load failure"))
      .mockResolvedValue({ default: definition })
    setWorkspaceRegistry({ docs: load })
    const workspace = useWorkspaceFacade("docs")

    await expect(workspace.fs.readFile("README.md")).rejects.toThrow("transient definition load failure")
    await expect(workspace.fs.readFile("README.md")).resolves.toBe("# Repo\n")
  })

  it("caps merged read-only search results", async () => {
    setWorkspaceRuntimeAssetsRegistry({
      docs: createWorkspaceAssets({
        "AGENTS.md": { load: async () => "needle in assets\n" },
      }),
    })
    setWorkspaceRegistry({
      docs: async () => ({ default: defineWorkspace({
        store: { driver: "memory" },
        sources: {
          repo: file({
            content: "needle in runtime\n",
            materialize: "lazy",
            mount: "repo",
            workspacePath: "README.md",
          }),
        },
      }) }),
    })

    const workspace = useWorkspaceFacade("docs")

    await expect(workspace.fs.search({ limit: 1, pattern: "needle" })).resolves.toHaveLength(1)
  })

  it("shares runtime setup across duplicate package instances", async () => {
    const runtimeRoot = await createRoot()
    const configA = await import(`${new URL("../src/runtime/config.ts", import.meta.url).href}?copy=config-a`) as typeof import("../src/runtime/config.ts")
    const configB = await import(`${new URL("../src/runtime/config.ts", import.meta.url).href}?copy=config-b`) as typeof import("../src/runtime/config.ts")
    const registryA = await import(`${new URL("../src/core/registry.ts", import.meta.url).href}?copy=registry-a`) as typeof import("../src/core/registry.ts")
    const registryB = await import(`${new URL("../src/core/registry.ts", import.meta.url).href}?copy=registry-b`) as typeof import("../src/core/registry.ts")
    const assetsA = await import(`${new URL("../src/asset-registry.ts", import.meta.url).href}?copy=assets-a`) as typeof import("../src/asset-registry.ts")
    const assetsB = await import(`${new URL("../src/asset-registry.ts", import.meta.url).href}?copy=assets-b`) as typeof import("../src/asset-registry.ts")
    const hostedStoreA = await import(`${new URL("../src/runtime/hosted-store-loader.ts", import.meta.url).href}?copy=hosted-store-a`) as typeof import("../src/runtime/hosted-store-loader.ts")
    const hostedStoreB = await import(`${new URL("../src/runtime/hosted-store-loader.ts", import.meta.url).href}?copy=hosted-store-b`) as typeof import("../src/runtime/hosted-store-loader.ts")
    const serverA = await import(`${new URL("../src/server.ts", import.meta.url).href}?copy=server-a`) as typeof import("../src/server.ts")
    const serverB = await import(`${new URL("../src/server.ts", import.meta.url).href}?copy=server-b`) as typeof import("../src/server.ts")

    configA.setWorkspaceRuntimeConfig({ root: runtimeRoot, store: { driver: "local" } })
    expect(configB.getWorkspaceRuntimeConfig()).toEqual({ root: runtimeRoot, store: { driver: "local" } })

    registryA.setWorkspaceRegistry({
      shared: async () => ({ default: defineWorkspace({ store: { driver: "memory" } }) }),
    })
    await expect(registryB.useRegisteredWorkspace("shared")).resolves.toMatchObject({ name: "shared" })

    assetsA.setWorkspaceAssetsRegistry({
      shared: createWorkspaceAssets({
        "README.md": { load: async () => "# Shared\n" },
      }),
    })
    await expect(assetsB.useWorkspaceAssets("shared").readFile("README.md")).resolves.toBe("# Shared\n")

    const loader = (() => {
      throw new Error("unused")
    }) as never
    hostedStoreA.setWorkspaceHostedStoreLoader(loader)
    expect(hostedStoreB.getWorkspaceHostedStoreLoader()).toBe(loader)

    const tokenOptions = { serverId: "shared-dev-server" }
    const token = await serverA.refreshWorkspaceDevToken(runtimeRoot, tokenOptions)
    await expect(serverB.validateWorkspaceDevToken(runtimeRoot, new Headers({
      [serverB.workspaceDevTokenHeader]: token,
    }), tokenOptions)).resolves.toBe(true)
  })

  it("accepts workspace dev tokens from cross-realm Headers", async () => {
    const root = await createRoot()
    const { refreshWorkspaceDevToken, validateWorkspaceDevToken, workspaceDevTokenHeader } = await import("../src/server.ts")
    const token = await refreshWorkspaceDevToken(root)
    const headers = runInNewContext(`(() => {
      class Headers {
        #values = new Map()
        constructor(entries) {
          for (const [key, value] of entries) this.#values.set(key.toLowerCase(), value)
        }
        get(name) { return this.#values.get(name.toLowerCase()) ?? null }
      }
      return new Headers([[name, token]])
    })()`, { name: workspaceDevTokenHeader, token }) as Headers

    await expect(validateWorkspaceDevToken(root, headers)).resolves.toBe(true)
  })

  it("uses runtime workspace root for default local stores", async () => {
    const root = await createRoot()
    const configuredRoot = join(root, "runtime-workspaces")
    await mkdir(configuredRoot, { recursive: true })
    setWorkspaceRuntimeConfig({ root: configuredRoot, store: { driver: "local" } })

    registerWorkspace("runtime-root", defineWorkspace({
      rootDir: root,
    }))

    const workspace = useWorkspaceFacade("runtime-root", { mode: "write" })
    await workspace.fs.writeFile("notes.md", "runtime")

    await expect(readFile(join(configuredRoot, "runtime-root", "notes.md"), "utf8")).resolves.toBe("runtime")
  })

  it("injects inferred names when loading registry definitions", async () => {
    setWorkspaceRegistry({
      docs: async () => ({ default: defineWorkspace({ store: { driver: "memory" } }) }),
    })

    const workspace = useWorkspaceFacade("docs", { mode: "write" })
    await expect(workspace.fs.list()).resolves.toEqual([])
  })

  it("refreshes loader-backed workspace definitions when the registry changes", async () => {
    setWorkspaceRegistry({
      docs: async () => ({ default: defineWorkspace({
        store: { driver: "memory" },
        sources: {
          docs: file({
            workspacePath: "README.md",
            content: "v1\n",
          }),
        },
      }) }),
    })

    const first = useWorkspaceFacade("docs", { mode: "write" })
    expect(await first.fs.readFile("README.md")).toBe("v1\n")

    setWorkspaceRegistry({
      docs: async () => ({ default: defineWorkspace({
        store: { driver: "memory" },
        sources: {
          docs: file({
            workspacePath: "README.md",
            content: "v2\n",
          }),
        },
      }) }),
    })

    const second = useWorkspaceFacade("docs", { mode: "write" })
    expect(await second.fs.readFile("README.md")).toBe("v2\n")
  })
})
