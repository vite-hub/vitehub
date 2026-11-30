import { Buffer } from "node:buffer"
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { gzipSync } from "node:zlib"

import { createJiti } from "jiti"
import { afterEach, describe, expect, it, vi } from "vitest"

import { collectWorkspaceStoreAssetBundle, createWorkspaceDefinitionLoader, loadDiscoveredWorkspaceDefinition, syncDiscoveredWorkspaceAssetBundles, writeWorkspaceAssetsRegistry } from "../src/build/assets.ts"
import { initializeWorkspaceAssetRegistry, syncWorkspaceBuildAssets } from "../src/build/integration.ts"
import { resetWorkspaceAssetsRegistry } from "../src/asset-registry.ts"
import { custom, defineWorkspace, file, github, glob, markdown, useWorkspace } from "../src/index.ts"
import * as loader from "../src/loader.ts"
import { registerWorkspace } from "../src/test.ts"
import { syncWorkspaceDefinition } from "../src/lifecycle.ts"
import { materializeWorkspaceSources } from "../src/sources/materialization.ts"
import { setWorkspaceRuntimeAssetsRegistry } from "../src/runtime/state.ts"
import { createWorkspaceAssets } from "../src/runtime/assets.ts"
import { useRegisteredWorkspace } from "../src/core/registry.ts"
import { createLocalWorkspaceStore } from "../src/storage/local.ts"
import { createMemoryWorkspaceStore } from "../src/storage/memory.ts"
import type { RmOptions, WorkspaceAssets, WorkspaceDefinition, WorkspaceSource, WorkspaceStore } from "../src/core/types.ts"

const ghAuthToken = vi.hoisted(() => vi.fn<(...args: unknown[]) => string>(() => {
  throw new Error("missing gh")
}))

vi.mock("node:child_process", () => ({
  execFileSync: ghAuthToken,
}))

const tempDirs: string[] = []
const workspaceSourceImport = pathToFileURL(join(import.meta.dirname, "../src/index.ts")).href
const githubTokenEnvNames = ["VITEHUB_GITHUB_TOKEN", "FORGES_GITHUB_TOKEN"] as const

async function createRoot() {
  const root = await mkdtemp(join(tmpdir(), "vitehub-workspace-root-"))
  tempDirs.push(root)
  return root
}

afterEach(async () => {
  for (const name of githubTokenEnvNames) delete process.env[name]
  ghAuthToken.mockReset()
  ghAuthToken.mockImplementation(() => {
    throw new Error("missing gh")
  })
  delete (globalThis as { __env__?: Record<string, unknown> }).__env__
  resetWorkspaceAssetsRegistry()
  vi.unstubAllGlobals()
  await Promise.all(tempDirs.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

function jsonResponse(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    headers: { "content-type": "application/json" },
    status,
  })
}

interface StubGitHubSourceOptions {
  apiStatus?: number
  archiveStatus?: number
  defaultBranch?: string
}

function createTarGz(files: Record<string, string>) {
  const blocks: Buffer[] = []
  for (const [path, value] of Object.entries(files)) {
    const content = Buffer.from(value)
    const header = Buffer.alloc(512)
    header.write(`archive-main/${path}`, 0, 100)
    header.write("0000644\0", 100, 8)
    header.write("0000000\0", 108, 8)
    header.write("0000000\0", 116, 8)
    header.write(`${content.length.toString(8).padStart(11, "0")}\0`, 124, 12)
    header.write("00000000000\0", 136, 12)
    header.fill(" ", 148, 156)
    header.write("0", 156, 1)
    header.write("ustar\0", 257, 6)
    header.write("00", 263, 2)
    const checksum = [...header].reduce((sum, byte) => sum + byte, 0)
    header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8)
    blocks.push(header, content)
    const padding = (512 - (content.length % 512)) % 512
    if (padding) blocks.push(Buffer.alloc(padding))
  }
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks))
}

function subsetOf(source: WorkspaceSource, include: string[]) {
  if (!source.subset) throw new Error("Expected the Source to support subset().")
  return source.subset(include)
}

function stubGitHubSource(files: Record<string, string>, options: StubGitHubSourceOptions | number = 200) {
  const apiStatus = typeof options === "number" ? options : options.apiStatus ?? 200
  const archiveStatus = typeof options === "number" ? options : options.archiveStatus ?? 200
  const defaultBranch = typeof options === "number" ? "main" : options.defaultBranch ?? "main"

  vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request) => {
    const requestUrl = String(url)

    if (requestUrl.startsWith("https://codeload.github.com/")) {
      if (archiveStatus !== 200) return new Response("not found", { status: archiveStatus })
      return new Response(createTarGz(files))
    }

    // The API tarball redirects to a signed codeload URL. Its rate limit is the API limit.
    const tarball = requestUrl.match(/^https:\/\/api\.github\.com\/repos\/(?<repo>[^/]+\/[^/]+)\/tarball\/(?<ref>.+)$/)?.groups
    if (tarball && apiStatus === 200) {
      return new Response(null, { headers: { location: `https://codeload.github.com/${tarball.repo}/legacy.tar.gz/${tarball.ref}?token=signed` }, status: 302 })
    }

    if (apiStatus !== 200) {
      return jsonResponse({ message: "not found" }, apiStatus)
    }

    if (/^https:\/\/api\.github\.com\/repos\/acme\/[^/]+$/.test(requestUrl)) {
      return jsonResponse({ default_branch: defaultBranch, full_name: requestUrl.replace("https://api.github.com/repos/", "") })
    }

    if (requestUrl.includes("/commits/")) {
      return jsonResponse({ sha: "latest-commit-sha" })
    }

    if (requestUrl.includes("/git/trees/")) {
      return jsonResponse({
        sha: "tree-sha",
        tree: [
          ...Object.keys(files).map(path => ({ path, type: "blob" })),
          { path: "dbt/models", type: "tree" },
        ],
      })
    }

    if (requestUrl.startsWith("https://raw.githubusercontent.com/")) {
      const url = new URL(requestUrl)
      const path = decodeURIComponent(url.pathname.split("/").slice(4).join("/"))
      const content = files[path]
      if (content === undefined) return new Response("not found", { status: 404 })
      return new Response(content)
    }

    const path = decodeURIComponent(requestUrl.match(/contents\/(?<path>.+)\?ref/)?.groups?.path ?? "")
    return jsonResponse({
      content: Buffer.from(files[path] || "").toString("base64"),
      encoding: "base64",
      path,
      sha: `sha-${path}`,
    })
  }))
}

function requestAuthorization(init: RequestInit | undefined) {
  return new Headers(init?.headers).get("authorization") ?? undefined
}

/** The first archive request: the authenticated API tarball or the anonymous codeload download. Not the signed redirect. */
function isArchiveRequest(url: unknown) {
  return /\/tarball\/|^https:\/\/codeload\.github\.com\/[^/]+\/[^/]+\/tar\.gz\//.test(String(url))
}

function archiveRequestAuthorizations() {
  return vi.mocked(fetch).mock.calls
    .filter(([url]) => isArchiveRequest(url))
    .map(([, init]) => requestAuthorization(init))
}

function archiveRequestAuthorization() {
  const [authorization] = archiveRequestAuthorizations()
  return authorization
}

describe("sources and loaders", () => {
  it("pins one revision while syncing a mounted build source", async () => {
    const root = await createRoot()
    let resolution = 0
    const seenRevisions: string[] = []

    await syncWorkspaceDefinition({
      name: "revision-pinning",
      rootDir: root,
      sources: {
        docs: custom({
          mount: "docs",
          async resolveRevision() {
            return { id: `revision-${++resolution}`, immutable: true }
          },
          async prepare(ctx) {
            seenRevisions.push(ctx.revision?.id ?? "missing")
          },
          async getKeys(ctx) {
            seenRevisions.push(ctx.revision?.id ?? "missing")
            return ["README.md"]
          },
          async getItem(key, ctx) {
            seenRevisions.push(ctx.revision?.id ?? "missing")
            return { content: ctx.revision?.id ?? "missing", key }
          },
        }),
      },
    }, createMemoryWorkspaceStore())

    expect(resolution).toBe(1)
    expect(seenRevisions).toEqual(["revision-1", "revision-1", "revision-1"])
  })

  it("keeps Vite out of statically bundled workspace runtime output", async () => {
    const output = await readFile(join(import.meta.dirname, "../dist/index.js"), "utf8")
    const githubRuntimeChunks = (await readdir(join(import.meta.dirname, "../dist")))
      .filter(file => /^github-.*\.js$/.test(file))
    const githubRuntimeOutput = (await Promise.all(githubRuntimeChunks.map(async file => await readFile(join(import.meta.dirname, "../dist", file), "utf8")))).join("\n")

    expect(output).not.toContain('import("vite")')
    expect(githubRuntimeOutput).not.toMatch(/\bimport\s*\(\s*(?:\/\*[\s\S]*?\*\/\s*)?["']vite["']/)
    expect(output).not.toContain("createRequire(import.meta.url)")
    expect(output).not.toContain("node-fetch-native")
    expect(output).not.toContain("node:http")
  })

  it("lists GitHub files under the configured root with relative keys", async () => {
    stubGitHubSource({
      "dbt/dbt_project.yml": "name: app\n",
      "dbt/models/marts/orders.sql": "select 1\n",
      "docs/README.md": "# Docs\n",
    })

    const githubSource = github({
      repo: "acme/app",
      root: "dbt",
    })

    await expect(githubSource.getKeys({ rootDir: "", workspace: "github" })).resolves.toEqual([
      "dbt_project.yml",
      "models/marts/orders.sql",
    ])
  })

  it("resolves default GitHub refs to a commit snapshot", async () => {
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
    }, { defaultBranch: "trunk" })

    const githubSource = github({ repo: "acme/app" })

    await expect(githubSource.getKeys({ rootDir: "", workspace: "github-default-ref" })).resolves.toEqual(["docs/README.md"])
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith("/commits/trunk"))).toBe(true)
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("/tar.gz/latest-commit-sha"))).toBe(true)
  })

  it("applies GitHub include and ignore filters to root-relative keys", async () => {
    stubGitHubSource({
      "dbt/models/marts/orders.sql": "select 1\n",
      "dbt/models/private/secret.sql": "select secret\n",
      "dbt/models/marts/orders.yml": "version: 2\n",
      "dbt/macros/date_spine.sql": "{% macro date_spine() %}{% endmacro %}\n",
    })

    const githubSource = github({
      repo: "acme/app",
      root: "dbt",
      include: ["models/**/*.sql", "macros/**/*.sql"],
      ignore: "models/private/**",
    })

    await expect(githubSource.getKeys({ rootDir: "", workspace: "github-filters" })).resolves.toEqual([
      "models/marts/orders.sql",
      "macros/date_spine.sql",
    ])
  })

  it("narrows a GitHub Source to a subset of the items it holds", async () => {
    stubGitHubSource({
      ".agents/skills/deploy/SKILL.md": "# Deploy\n",
      ".agents/skills/deploy/references/steps.md": "Steps\n",
      "README.md": "# App\n",
      "services/api.ts": "export {}\n",
    })

    const skills = subsetOf(github({ repo: "acme/app" }), [".agents/skills/**"])
    expect(skills.fingerprint).toMatchObject({ include: [".agents/skills/**"], repo: "acme/app" })
    await expect(skills.getKeys({ rootDir: "", workspace: "github-subset" })).resolves.toEqual([
      ".agents/skills/deploy/SKILL.md",
      ".agents/skills/deploy/references/steps.md",
    ])

    const services = subsetOf(github({ include: "services/**", repo: "acme/app" }), [".agents/skills/**"])
    await expect(services.getKeys({ rootDir: "", workspace: "github-subset-include" })).resolves.toEqual([])
  })

  it("applies safe GitHub ignores by default and supports opting out", async () => {
    stubGitHubSource({
      ".env": "SECRET=value\n",
      "README.md": "# Docs\n",
      "coverage/report.json": "{}\n",
      "node_modules/example/index.js": "export default true\n",
      "public/logo.png": "image\n",
    })

    const filtered = github({ repo: "acme/app" })
    await expect(filtered.getKeys({ rootDir: "", workspace: "github-default-ignores" })).resolves.toEqual(["README.md"])

    const unfiltered = github({ ignore: false, repo: "acme/app" })
    await expect(unfiltered.getKeys({ rootDir: "", workspace: "github-ignore-opt-out" })).resolves.toEqual([
      ".env",
      "README.md",
      "coverage/report.json",
      "node_modules/example/index.js",
      "public/logo.png",
    ])
  })

  it("invalidates cached inferred GitHub snapshots when the effective ignore policy changes", async () => {
    const store = createMemoryWorkspaceStore()
    const options = {
      cache: { maxAge: 3600 },
      repo: "acme/app",
    } as const

    await materializeWorkspaceSources({
      name: "github-ignore-policy-cache",
      sources: {
        docs: {
          cache: options.cache,
          materialize: "lazy",
          fingerprint: {
            inferredSource: "github",
            options,
          },
          async getKeys() {
            return [".env", "README.md"]
          },
          async getItem(key: string) {
            return { key, content: key === ".env" ? "SECRET=value\n" : "# Docs\n" }
          },
        },
      },
    }, store)
    await expect(store.readFile("docs/.env")).resolves.toMatchObject({ content: "SECRET=value\n" })

    stubGitHubSource({
      ".env": "SECRET=updated\n",
      "README.md": "# Updated docs\n",
    })
    await materializeWorkspaceSources({
      name: "github-ignore-policy-cache",
      sources: { docs: options },
    }, store)

    await expect(store.readFile("docs/.env")).resolves.toBeUndefined()
    const updatedReadme = await store.readFile("docs/README.md")
    expect(Buffer.from(updatedReadme?.content || "").toString("utf8")).toBe("# Updated docs\n")
  })

  it("preserves unowned files during a complete mounted Source refresh", async () => {
    const store = createMemoryWorkspaceStore()
    await store.writeFile("docs/stale.md", { content: "# Stale\n", path: "docs/stale.md" })

    await materializeWorkspaceSources({
      name: "unowned-stale-source-files",
      sources: {
        docs: custom({
          async getItem(key) { return { content: "# Current\n", key } },
          async getKeys() { return ["current.md"] },
          materialize: "startup",
        }),
      },
    }, store)

    await expect(store.readFile("docs/stale.md")).resolves.toMatchObject({ content: "# Stale\n" })
    await expect(store.readFile("docs/current.md")).resolves.toMatchObject({ content: "# Current\n" })
  })

  it("resolves GitHub auth lazily from runtime env", async () => {
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
    })
    process.env.VITEHUB_GITHUB_TOKEN = "first-token"

    const githubSource = github({ repo: "acme/private" })

    await expect(githubSource.getKeys({ rootDir: "", workspace: "github-auth" })).resolves.toEqual(["docs/README.md"])
    process.env.VITEHUB_GITHUB_TOKEN = "second-token"
    await expect(githubSource.getKeys({ rootDir: "", workspace: "github-auth" })).resolves.toEqual(["docs/README.md"])

    expect(archiveRequestAuthorizations()).toEqual([
      "Bearer first-token",
      "Bearer second-token",
    ])
  })

  it("resolves GitHub auth from local env files without mutating process env", async () => {
    const root = await createRoot()
    await writeFile(join(root, ".env"), "VITEHUB_GITHUB_TOKEN=env-file-token\n")
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
    })

    const githubSource = github({ repo: "acme/private" })

    await expect(githubSource.getKeys({ rootDir: root, workspace: "github-env-file-auth" })).resolves.toEqual(["docs/README.md"])

    expect(archiveRequestAuthorization()).toBe("Bearer env-file-token")
    expect(process.env.VITEHUB_GITHUB_TOKEN).toBeUndefined()
  })

  it.each(["VITEHUB_GITHUB_TOKEN", "FORGES_GITHUB_TOKEN"] as const)("resolves GitHub auth from %s before the GitHub CLI", async (name) => {
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
    })
    process.env[name] = "runtime-token"
    ghAuthToken.mockReturnValue("cli-token\n")

    const githubSource = github({ repo: "acme/private" })

    await githubSource.getKeys({ rootDir: "", workspace: "github-runtime-auth" })

    expect(archiveRequestAuthorization()).toBe("Bearer runtime-token")
  })

  it("re-reads GitHub auth from local env files", async () => {
    const root = await createRoot()
    await writeFile(join(root, ".env"), "VITEHUB_GITHUB_TOKEN=first-env-file-token\n")
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
    })

    const githubSource = github({ repo: "acme/private" })

    await expect(githubSource.getKeys({ rootDir: root, workspace: "github-env-file-auth" })).resolves.toEqual(["docs/README.md"])
    await writeFile(join(root, ".env"), "VITEHUB_GITHUB_TOKEN=second-env-file-token\n")
    await expect(githubSource.getKeys({ rootDir: root, workspace: "github-env-file-auth" })).resolves.toEqual(["docs/README.md"])

    expect(archiveRequestAuthorizations()).toEqual([
      "Bearer first-env-file-token",
      "Bearer second-env-file-token",
    ])
  })

  it("prefers runtime GitHub auth over local env files", async () => {
    const root = await createRoot()
    await writeFile(join(root, ".env"), "VITEHUB_GITHUB_TOKEN=env-file-token\n")
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
    })
    process.env.VITEHUB_GITHUB_TOKEN = "runtime-token"

    const githubSource = github({ repo: "acme/private" })

    await githubSource.getKeys({ rootDir: root, workspace: "github-runtime-auth" })

    expect(archiveRequestAuthorization()).toBe("Bearer runtime-token")
  })

  it("prefers Cloudflare GitHub auth over local env files", async () => {
    const root = await createRoot()
    await writeFile(join(root, ".env"), "VITEHUB_GITHUB_TOKEN=env-file-token\n")
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
    })
    ;(globalThis as { __env__?: Record<string, unknown> }).__env__ = { VITEHUB_GITHUB_TOKEN: "cloudflare-token" }

    const githubSource = github({ repo: "acme/private" })

    await githubSource.getKeys({ rootDir: root, workspace: "github-cloudflare-auth" })

    expect(archiveRequestAuthorization()).toBe("Bearer cloudflare-token")
  })

  it("prefers explicit GitHub auth over Cloudflare runtime env", async () => {
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
    })
    ;(globalThis as { __env__?: Record<string, unknown> }).__env__ = { VITEHUB_GITHUB_TOKEN: "cloudflare-token" }

    const githubSource = github({ auth: "explicit-token", repo: "acme/private" })

    await githubSource.getKeys({ rootDir: "", workspace: "github-auth" })

    expect(archiveRequestAuthorization()).toBe("Bearer explicit-token")
  })

  it("prefers explicit GitHub auth over local env files", async () => {
    const root = await createRoot()
    await writeFile(join(root, ".env"), "VITEHUB_GITHUB_TOKEN=env-file-token\n")
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
    })

    const githubSource = github({ auth: "explicit-token", repo: "acme/private" })

    await githubSource.getKeys({ rootDir: root, workspace: "github-explicit-auth" })

    expect(archiveRequestAuthorization()).toBe("Bearer explicit-token")
  })

  it("skips all GitHub auth fallbacks when auth is false", async () => {
    const root = await createRoot()
    await writeFile(join(root, ".env"), "VITEHUB_GITHUB_TOKEN=env-file-token\n")
    process.env.VITEHUB_GITHUB_TOKEN = "runtime-token"
    ;(globalThis as { __env__?: Record<string, unknown> }).__env__ = { VITEHUB_GITHUB_TOKEN: "cloudflare-token" }
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
    })

    const githubSource = github({ auth: false, repo: "acme/public" })

    await githubSource.getKeys({ rootDir: root, workspace: "github-public-auth-false" })

    expect(archiveRequestAuthorization()).toBeUndefined()
  })

  it("keeps public GitHub source requests unauthenticated when no token exists", async () => {
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
    })

    const githubSource = github({ repo: "acme/public" })

    await githubSource.getKeys({ rootDir: "", workspace: "github-public" })

    expect(archiveRequestAuthorization()).toBeUndefined()
    expect(ghAuthToken).toHaveBeenCalledWith("gh", ["auth", "token", "--hostname", "github.com"], expect.objectContaining({
      stdio: ["ignore", "pipe", "ignore"],
    }))
  })

  it("falls back to GitHub CLI auth when no configured token exists", async () => {
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
    })
    ghAuthToken.mockReturnValue("cli-token\n")

    const githubSource = github({ repo: "acme/private" })

    await githubSource.getKeys({ rootDir: "", workspace: "github-cli-auth" })

    expect(archiveRequestAuthorization()).toBe("Bearer cli-token")
  })

  it("falls back to GitHub archives when the public tree API is rate limited", async () => {
    stubGitHubSource({
      "dbt/models/marts/orders.sql": "select 1\n",
      "docs/README.md": "# Docs\n",
    }, { apiStatus: 403 })

    const githubSource = github({
      repo: "acme/app",
      root: "dbt",
    })

    await expect(githubSource.getKeys({ rootDir: "", workspace: "github-archive" })).resolves.toEqual([
      "models/marts/orders.sql",
    ])
    const item = await githubSource.getItem("models/marts/orders.sql", { rootDir: "", workspace: "github-archive" })
    expect(item.key).toBe("models/marts/orders.sql")
    expect(Buffer.from(item.content as Uint8Array).toString("utf8")).toBe("select 1\n")
  })

  it("falls back to GitHub archives when an env token is rate limited", async () => {
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
    }, { apiStatus: 403 })
    process.env.VITEHUB_GITHUB_TOKEN = "stale-token"

    const githubSource = github({
      repo: "acme/app",
    })

    await expect(githubSource.getKeys({ rootDir: "", workspace: "github-archive" })).resolves.toEqual([
      "docs/README.md",
    ])
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).startsWith("https://codeload.github.com/"))).toBe(true)
  })

  it("loads GitHub bytes from archive snapshots", async () => {
    vi.stubGlobal("fetch", vi.fn())
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request, init?: RequestInit) => {
      const requestUrl = String(url)
      if (requestUrl === "https://api.github.com/repos/acme/app") {
        return jsonResponse({ default_branch: "main", full_name: "acme/app" })
      }
      if (requestUrl.endsWith("/commits/main")) {
        return jsonResponse({ sha: "latest-commit-sha" })
      }
      if (isArchiveRequest(requestUrl)) {
        expect(requestAuthorization(init)).toBe("Bearer token")
        return new Response(createTarGz({ "metadata.xml": "<metadata />\n" }))
      }
      throw new Error(`Unexpected GitHub request: ${requestUrl}`)
    })

    const githubSource = github({
      auth: "token",
      repo: "acme/app",
    })

    const item = await githubSource.getItem("metadata.xml", { rootDir: "", workspace: "github-raw-fallback" })

    expect(Buffer.from(item.content as Uint8Array).toString("utf8")).toBe("<metadata />\n")
  })

  it("reuses cached GitHub archives across lazy source navigation", async () => {
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
      "docs/guide/setup.md": "# Setup\n",
    })

    registerWorkspace("github-lazy-tree-cache", defineWorkspace({
      store: { driver: "memory" },
      sources: {
        docs: github({
          cache: { maxAge: 3600 },
          materialize: "lazy",
          mount: "docs",
          repo: "acme/tree-cache",
          root: "docs",
        }),
      },
    }))

    const workspace = await useRegisteredWorkspace("github-lazy-tree-cache")

    await expect(workspace.list("docs")).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "docs/README.md", type: "file" }),
      expect.objectContaining({ path: "docs/guide", type: "directory" }),
    ]))
    await expect(workspace.stat("docs/README.md")).resolves.toMatchObject({ path: "docs/README.md", type: "file" })
    await expect(workspace.exists("docs/guide/setup.md")).resolves.toBe(true)

    const archiveCalls = vi.mocked(fetch).mock.calls.filter(([url]) => isArchiveRequest(url))
    expect(archiveCalls).toHaveLength(1)
    await expect(workspace.diff()).resolves.toMatchObject({
      entries: expect.arrayContaining([
        expect.objectContaining({ path: "docs/README.md", type: "added" }),
        expect.objectContaining({ path: "docs/guide/setup.md", type: "added" }),
      ]),
    })
  })

  it("dedupes concurrent cached GitHub archive reads while materializing once", async () => {
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
    })

    registerWorkspace("github-lazy-content-cache", defineWorkspace({
      store: { driver: "memory" },
      sources: {
        docs: github({
          cache: { maxAge: 3600 },
          materialize: "lazy",
          mount: "docs",
          repo: "acme/content-cache",
          root: "docs",
        }),
      },
    }))

    const workspace = await useRegisteredWorkspace("github-lazy-content-cache")

    await expect(Promise.all([
      workspace.readFile("docs/README.md"),
      workspace.readFile("docs/README.md"),
    ])).resolves.toEqual(["# Docs\n", "# Docs\n"])

    const archiveCalls = vi.mocked(fetch).mock.calls.filter(([url]) => isArchiveRequest(url))
    expect(archiveCalls).toHaveLength(1)
    await expect(workspace.diff()).resolves.toMatchObject({
      entries: expect.arrayContaining([expect.objectContaining({ path: "docs/README.md", type: "added" })]),
    })
  })

  it("loads GitHub file bytes and writes them through the files loader", async () => {
    const root = await createRoot()
    stubGitHubSource({
      "dbt/models/marts/orders.sql": "select 1\n",
    })

    registerWorkspace("github-loader", defineWorkspace({
      rootDir: root,
      store: { driver: "memory" },
      sources: {
        docs: github({
          mount: "docs",
          repo: "acme/app",
          root: "dbt",
        }),
      },
      loaders: [loader.files()],
    }))

    const workspace = useWorkspace("github-loader", { mode: "write" })

    await expect(workspace.fs.readFile("docs/models/marts/orders.sql")).resolves.toBe("select 1\n")
  })

  it("initializes empty workspace assets before explicit source sync", async () => {
    const root = await createRoot()
    const directory = join(root, "server", "workspaces", "docs")
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, "config.ts"), "export default {}\n")
    await writeFile(join(directory, "AGENTS.md"), "# Instructions\n")
    await writeFile(join(directory, "README.md"), "# Docs\n")
    const registryFile = join(root, ".vitehub", "workspace", "assets", "registry.mjs")

    await initializeWorkspaceAssetRegistry(registryFile)

    const registry = (await import(`${pathToFileURL(registryFile).href}?t=${Date.now()}`)).default
    expect(registry.docs).toBeUndefined()
  })

  it("syncs explicit directory workspace sources on build", async () => {
    const root = await createRoot()
    const directory = join(root, "server", "workspaces", "docs")
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, "config.mjs"), [
      "export default {",
      "  sources: {",
      "    instructions: {",
      "      async getKeys() { return ['AGENTS.md'] },",
      "      async getItem(key) { return { key, path: key, content: '# Instructions\\n' } },",
      "    },",
      "  },",
      "}",
      "",
    ].join("\n"))
    await writeFile(join(directory, "AGENTS.md"), "# Instructions\n")
    const registryFile = join(root, ".vitehub", "workspace", "assets", "registry.mjs")

    await syncWorkspaceBuildAssets([{
      handler: join(directory, "config.mjs"),
      name: "docs",
      path: join(directory, "config.mjs"),
      source: "test",
    }], root, {
      root: join(root, ".vitehub", "workspaces"),
      store: { driver: "memory" },
      assets: true,
    }, registryFile)

    const registry = (await import(`${pathToFileURL(registryFile).href}?t=${Date.now()}`)).default
    await expect(registry.docs.readFile("instructions/AGENTS.md")).resolves.toBe("# Instructions\n")
  })

  it("loads raw text imports while syncing discovered Workspace Definitions", async () => {
    const root = await createRoot()
    const directory = join(root, "server", "agents", "review")
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, "repository-host-context.md"), "# Repository host context\n")
    await writeFile(join(directory, "config.ts"), [
      `import repositoryHostContext from "./repository-host-context.md?raw"`,
      `export default {`,
      `  sources: {`,
      `    context: {`,
      `      async getKeys() { return ["repository-host-context.md"] },`,
      `      async getItem(key) { return { key, path: key, content: repositoryHostContext } },`,
      `    },`,
      `  },`,
      `}`,
      ``,
    ].join("\n"))

    const bundles = await syncDiscoveredWorkspaceAssetBundles([{
      handler: join(directory, "config.ts"),
      name: "review",
      path: join(directory, "config.ts"),
      source: "test",
      sourceRootDir: directory,
    }], root, {
      root: join(root, ".vitehub", "workspaces"),
      store: { driver: "memory" },
      assets: true,
    })

    expect(bundles).toMatchObject([{
      files: [{
        content: "# Repository host context\n",
        path: "context/repository-host-context.md",
      }],
      name: "review",
    }])
  })

  it("renders Markdown templates with literal references in Workspace Definitions", async () => {
    const root = await createRoot()
    const directory = join(root, "server", "agents", "review")
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, "prompt.template.md"), "Workspace {{ data.context.name }}\n@./missing.md\n@workspace.policy\n")
    await writeFile(join(directory, "config.ts"), [
      `import prompt from "./prompt.template.md"`,
      `export default { rootDir: await prompt({ context: { name: "review" } }) }`,
      ``,
    ].join("\n"))

    const definition = {
      handler: join(directory, "config.ts"),
      name: "review",
      path: join(directory, "config.ts"),
      source: "test",
      sourceRootDir: directory,
    }
    const loader = createWorkspaceDefinitionLoader(root)

    await expect(loadDiscoveredWorkspaceDefinition(loader, definition)).resolves.toMatchObject({
      rootDir: "Workspace review\n@./missing.md\n@workspace.policy",
    })
  })

  it("loads raw text re-exports from nested Workspace Definition modules", async () => {
    const root = await createRoot()
    const directory = join(root, "server", "agents", "review")
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, "repository-host-context.md"), "# Re-exported context\n")
    await writeFile(join(directory, "context.ts"),
      `export { default as repositoryHostContext } from "./repository-host-context.md?raw"\n`)
    await writeFile(join(directory, "config.ts"), [
      `import { repositoryHostContext } from "./context.ts"`,
      `export default { rootDir: repositoryHostContext.trim() }`,
      ``,
    ].join("\n"))

    const definition = {
      handler: join(directory, "config.ts"),
      name: "review",
      path: join(directory, "config.ts"),
      source: "test",
      sourceRootDir: directory,
    }
    const loader = createWorkspaceDefinitionLoader(root)

    await expect(loadDiscoveredWorkspaceDefinition(loader, definition)).resolves.toMatchObject({
      rootDir: "# Re-exported context",
    })
  })

  it("loads public and /@fs/ raw paths with Vite semantics", async () => {
    const root = await createRoot()
    const outsideRoot = await createRoot()
    const directory = join(root, "server", "agents", "review")
    const outsidePath = join(outsideRoot, "outside.md")
    await mkdir(join(root, "public"), { recursive: true })
    await mkdir(directory, { recursive: true })
    await writeFile(join(root, "robots.txt"), "root robots\n")
    await writeFile(join(root, "public", "robots.txt"), "public robots\n")
    await writeFile(outsidePath, "outside context\n")
    await writeFile(join(directory, "config.ts"), [
      `import robots from "/robots.txt?raw"`,
      `import outside from ${JSON.stringify(`/@fs/${outsidePath}?raw`)}`,
      `export default { rootDir: [robots.trim(), outside.trim()].join("|") }`,
      ``,
    ].join("\n"))

    const definition = {
      handler: join(directory, "config.ts"),
      name: "review",
      path: join(directory, "config.ts"),
      source: "test",
      sourceRootDir: directory,
    }
    const loader = createWorkspaceDefinitionLoader(root)

    await expect(loadDiscoveredWorkspaceDefinition(loader, definition)).resolves.toMatchObject({
      rootDir: "public robots|outside context",
    })
  })

  it("runs a shared helper once per loader and again for the next loader", async () => {
    const root = await createRoot()
    const definitions = await Promise.all(["docs", "review"].map(async (name) => {
      const directory = join(root, "server", "workspaces", name)
      await mkdir(directory, { recursive: true })
      await writeFile(join(directory, "config.ts"), `import { label } from "../../shared"\nexport default { rootDir: label }\n`)
      return { handler: join(directory, "config.ts"), name, path: join(directory, "config.ts"), source: "test" }
    }))
    const shared = join(root, "server", "shared.ts")
    const writeShared = (label: string) => writeFile(shared, `globalThis.__sharedRuns = (globalThis.__sharedRuns ?? 0) + 1\nexport const label: string = ${JSON.stringify(label)}\n`)
    const runs = () => (globalThis as { __sharedRuns?: number }).__sharedRuns
    await writeShared("first")

    try {
      const firstPass = createWorkspaceDefinitionLoader(root)
      for (const definition of definitions) {
        await expect(loadDiscoveredWorkspaceDefinition(firstPass, definition)).resolves.toMatchObject({ rootDir: "first" })
      }
      expect(runs()).toBe(1)

      await writeShared("second")
      const secondPass = createWorkspaceDefinitionLoader(root)
      for (const definition of definitions) {
        await expect(loadDiscoveredWorkspaceDefinition(secondPass, definition)).resolves.toMatchObject({ rootDir: "second" })
      }
      expect(runs()).toBe(2)
    }
    finally {
      delete (globalThis as { __sharedRuns?: number }).__sharedRuns
    }
  })

  it("runs a shared helper again after it failed in the same loader", async () => {
    const root = await createRoot()
    const definitions = await Promise.all(["docs", "review"].map(async (name) => {
      const directory = join(root, "server", "workspaces", name)
      await mkdir(directory, { recursive: true })
      await writeFile(join(directory, "config.ts"), `import { label } from "../../shared"\nexport default { rootDir: label }\n`)
      return { handler: join(directory, "config.ts"), name, path: join(directory, "config.ts"), source: "test" }
    }))
    await writeFile(join(root, "server", "shared.ts"), `if (!globalThis.__sharedFailed) { globalThis.__sharedFailed = true; throw new Error("first run fails") }\nexport const label: string = "shared"\n`)

    try {
      const pass = createWorkspaceDefinitionLoader(root)
      await expect(loadDiscoveredWorkspaceDefinition(pass, definitions[0]!)).rejects.toThrow("first run fails")
      await expect(loadDiscoveredWorkspaceDefinition(pass, definitions[1]!)).resolves.toMatchObject({ rootDir: "shared" })
    }
    finally {
      delete (globalThis as { __sharedFailed?: boolean }).__sharedFailed
    }
  })

  it("does not share partial exports after a Definition catches an import failure", async () => {
    const root = await createRoot()
    const optional = join(root, "optional.workspace.ts")
    const required = join(root, "required.workspace.ts")
    await writeFile(join(root, "helper.ts"), 'export const rootDir = "partial"\nthrow new Error("helper failed")\n')
    await writeFile(optional, 'export default await import("./helper").catch(() => ({ rootDir: "fallback" }))\n')
    await writeFile(required, 'import { rootDir } from "./helper"\nexport default { rootDir }\n')

    const pass = createWorkspaceDefinitionLoader(root)
    await expect(loadDiscoveredWorkspaceDefinition(pass, { handler: optional, name: "optional", path: optional, source: "test" })).resolves.toMatchObject({ rootDir: "fallback" })
    await expect(loadDiscoveredWorkspaceDefinition(pass, { handler: required, name: "required", path: required, source: "test" })).rejects.toThrow("helper failed")
  })

  it("ignores stale default Jiti transforms when loading raw imports", async () => {
    const root = await createRoot()
    const directory = join(root, "server", "agents", "review")
    const definitionPath = join(directory, "config.ts")
    const definitionSource = [
      `import repositoryHostContext from "./repository-host-context.md?raw"`,
      `export default { rootDir: repositoryHostContext.trim() }`,
      ``,
    ].join("\n")
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, "repository-host-context.md"), "# Repository host context\n")
    await writeFile(definitionPath, definitionSource)

    const defaultLoader = createJiti(new URL("../src/build/assets.ts", import.meta.url).href, { moduleCache: false })
    defaultLoader.transform({
      async: true,
      filename: definitionPath,
      interopDefault: true,
      source: definitionSource,
      ts: true,
    })
    await expect(defaultLoader.import(definitionPath)).rejects.toMatchObject({ code: "ERR_UNKNOWN_FILE_EXTENSION" })

    const definition = {
      handler: definitionPath,
      name: "review",
      path: definitionPath,
      source: "test",
      sourceRootDir: directory,
    }
    const loader = createWorkspaceDefinitionLoader(root)
    await expect(loadDiscoveredWorkspaceDefinition(loader, definition)).resolves.toMatchObject({
      rootDir: "# Repository host context",
    })
  })

  it("preserves empty source root overrides while syncing build assets", async () => {
    const root = await createRoot()
    const directory = join(root, "server", "workspaces", "docs")
    await mkdir(directory, { recursive: true })
    await writeFile(join(root, "README.md"), "# Root\n")
    await writeFile(join(directory, "README.md"), "# Directory\n")
    await writeFile(join(directory, "config.mjs"), [
      `import { glob } from '${workspaceSourceImport}'`,
      "export default {",
      "  sourceRootDir: '',",
      "  sources: { docs: glob({ include: ['README.md'] }) },",
      "}",
      "",
    ].join("\n"))

    const bundles = await syncDiscoveredWorkspaceAssetBundles([{
      handler: join(directory, "config.mjs"),
      name: "docs",
      path: join(directory, "config.mjs"),
      source: "test",
      sourceRootDir: directory,
    }], root, {
      root: join(root, ".vitehub", "workspaces"),
      store: { driver: "memory" },
      assets: true,
    })

    expect(bundles).toHaveLength(1)
    expect(bundles[0]).toMatchObject({
      files: [expect.objectContaining({ path: "docs/README.md" })],
      name: "docs",
    })
    expect(Buffer.from(bundles[0]!.files[0]!.content)).toEqual(Buffer.from("# Root\n"))
  })

  it("uses discovered source roots while syncing file-backed build assets", async () => {
    const root = await createRoot()
    const directory = join(root, "server", "agents", "support")
    const sourceRoot = join(directory, "workspace")
    await mkdir(sourceRoot, { recursive: true })
    await writeFile(join(root, "AGENTS.md"), "# Root\n")
    await writeFile(join(sourceRoot, "AGENTS.md"), "# Support\n")
    await writeFile(join(directory, "config.mjs"), [
      `import { file } from '${workspaceSourceImport}'`,
      "export default {",
      "  sources: { instructions: file('AGENTS.md') },",
      "}",
      "",
    ].join("\n"))

    const bundles = await syncDiscoveredWorkspaceAssetBundles([{
      handler: join(directory, "config.mjs"),
      name: "support",
      path: join(directory, "config.mjs"),
      source: "test",
      sourceRootDir: sourceRoot,
    }], root, {
      root: join(root, ".vitehub", "workspaces"),
      store: { driver: "memory" },
      assets: true,
    })

    expect(bundles).toHaveLength(1)
    expect(bundles[0]).toMatchObject({
      files: [expect.objectContaining({ path: "AGENTS.md" })],
      name: "support",
    })
    expect(Buffer.from(bundles[0]!.files[0]!.content)).toEqual(Buffer.from("# Support\n"))
  })

  it("syncs explicit file sources from bundled assets when the original source root is absent", async () => {
    const root = await createRoot()
    const directory = join(root, "server", "agents", "support")
    const sourceRoot = join(directory, "workspace")
    await mkdir(sourceRoot, { recursive: true })
    await writeFile(join(sourceRoot, "AGENTS.md"), "# Bundled Support\n")
    await writeFile(join(directory, "config.mjs"), [
      `import { file } from '${workspaceSourceImport}'`,
      "export default {",
      "  sources: { instructions: file('AGENTS.md') },",
      "}",
      "",
    ].join("\n"))

    const [bundle] = await syncDiscoveredWorkspaceAssetBundles([{
      handler: join(directory, "config.mjs"),
      name: "support",
      path: join(directory, "config.mjs"),
      source: "test",
      sourceRootDir: sourceRoot,
    }], root, {
      root: join(root, ".vitehub", "workspaces"),
      store: { driver: "memory" },
      assets: true,
    })
    await rm(sourceRoot, { recursive: true, force: true })
    setWorkspaceRuntimeAssetsRegistry({
      support: createWorkspaceAssets(Object.fromEntries(bundle!.files.map(file => [
        file.path,
        {
          load: async () => file.content,
          mediaType: file.mediaType,
        },
      ]))),
    })

    const store = createMemoryWorkspaceStore()
    await syncWorkspaceDefinition({
      name: "support",
      rootDir: root,
      sourceRootDir: sourceRoot,
      sources: { instructions: file("AGENTS.md") },
    }, store)

    await expect(store.readFile("AGENTS.md")).resolves.toMatchObject({
      content: new TextEncoder().encode("# Bundled Support\n"),
    })
  })

  it("syncs bundled markdown sources without probe keys when the original source root is absent", async () => {
    const root = await createRoot()
    const directory = join(root, "server", "agents", "support")
    const sourceRoot = join(directory, "workspace")
    await mkdir(sourceRoot, { recursive: true })
    await writeFile(join(sourceRoot, "README.md"), "# Bundled Markdown\n")
    await writeFile(join(directory, "config.mjs"), [
      `import { markdown } from '${workspaceSourceImport}'`,
      "export default {",
      "  sources: { readme: markdown({ mount: '', path: 'README.md', workspacePath: 'README.md' }) },",
      "}",
      "",
    ].join("\n"))

    const [bundle] = await syncDiscoveredWorkspaceAssetBundles([{
      handler: join(directory, "config.mjs"),
      name: "support",
      path: join(directory, "config.mjs"),
      source: "test",
      sourceRootDir: sourceRoot,
    }], root, {
      root: join(root, ".vitehub", "workspaces"),
      store: { driver: "memory" },
      assets: true,
    })
    await rm(sourceRoot, { recursive: true, force: true })
    setWorkspaceRuntimeAssetsRegistry({
      support: createWorkspaceAssets(Object.fromEntries(bundle!.files.map(file => [
        file.path,
        {
          load: async () => file.content,
          mediaType: file.mediaType,
          metadata: file.metadata,
        },
      ]))),
    })

    const store = createMemoryWorkspaceStore()
    await syncWorkspaceDefinition({
      name: "support",
      rootDir: root,
      sourceRootDir: sourceRoot,
      sources: { readme: markdown({ mount: "", path: "README.md", workspacePath: "README.md" }) },
    }, store)

    await expect(store.readFile("README.md")).resolves.toMatchObject({
      content: new TextEncoder().encode("# Bundled Markdown\n"),
      mediaType: "text/markdown",
      metadata: { source: "readme" },
    })
  })

  it("trusts complete bundled build source assets without probe keys when the original source root is absent", async () => {
    const root = await createRoot()
    setWorkspaceRuntimeAssetsRegistry({
      support: createWorkspaceAssets({
        "docs/README.md": {
          load: async () => "# Bundled Docs\n",
          mediaType: "text/markdown",
          metadata: { source: "docs" },
        },
      }),
    })

    const store = createMemoryWorkspaceStore()
    await syncWorkspaceDefinition({
      name: "support",
      rootDir: root,
      sourceRootDir: join(root, "missing"),
      sources: {
        docs: custom({
          mount: "docs",
          async getKeys() {
            throw new Error("source root is unavailable")
          },
          async getItem() {
            throw new Error("source root is unavailable")
          },
        }),
      },
    }, store)

    await expect(store.readFile("docs/README.md")).resolves.toMatchObject({
      content: new TextEncoder().encode("# Bundled Docs\n"),
      mediaType: "text/markdown",
      metadata: { source: "docs" },
    })
  })

  it("cancels bundled build source probes", async () => {
    let probing!: () => void
    const probeStarted = new Promise<void>((resolve) => { probing = resolve })
    setWorkspaceRuntimeAssetsRegistry({
      support: createWorkspaceAssets({
        "docs/README.md": {
          load: async () => "# Bundled Docs\n",
          metadata: { source: "docs" },
        },
      }),
    })
    const controller = new AbortController()
    const syncing = syncWorkspaceDefinition({
      name: "support",
      sources: {
        docs: custom({
          mount: "docs",
          async getKeys(ctx) {
            probing()
            await new Promise<void>((_resolve, reject) => {
              const abort = () => reject(ctx.abortSignal?.reason)
              if (ctx.abortSignal?.aborted) abort()
              else ctx.abortSignal?.addEventListener("abort", abort, { once: true })
            })
            return []
          },
          async getItem() { throw new Error("unexpected item read") },
        }),
      },
    }, createMemoryWorkspaceStore(), controller.signal)

    await probeStarted
    controller.abort(new Error("preparation stopped"))
    await expect(syncing).rejects.toThrow("preparation stopped")
  })

  it("forwards cancellation through the default files loader", async () => {
    let loading!: () => void
    const loadingStarted = new Promise<void>((resolve) => { loading = resolve })
    const controller = new AbortController()
    const syncing = syncWorkspaceDefinition({
      name: "support",
      sources: {
        docs: custom({
          async getKeys(ctx) {
            loading()
            await new Promise<void>((_resolve, reject) => {
              const abort = () => reject(ctx.abortSignal?.reason)
              if (ctx.abortSignal?.aborted) abort()
              else ctx.abortSignal?.addEventListener("abort", abort, { once: true })
            })
            return []
          },
          async getItem() { throw new Error("unexpected item read") },
        }),
      },
    }, createMemoryWorkspaceStore(), controller.signal)

    await loadingStarted
    controller.abort(new Error("preparation stopped"))
    await expect(syncing).rejects.toThrow("preparation stopped")
  })

  it("waits for an accepted Store removal before cancellation settles", async () => {
    const base = createMemoryWorkspaceStore()
    await base.setMeta?.("workspace:support:build-sources", [{ key: "docs", mountPath: "docs" }])
    await base.writeFile("docs/stale.md", { path: "docs/stale.md", content: "stale", metadata: { source: "docs", workspaceSourceOwner: "support" } })
    let releaseRemoval!: () => void
    const removalBlocked = new Promise<void>((resolve) => { releaseRemoval = resolve })
    let removalStarted!: () => void
    const removing = new Promise<void>((resolve) => { removalStarted = resolve })
    const store: WorkspaceStore = new Proxy(base, {
      get(target, property, receiver) {
        if (property !== "rm") {
          const value = Reflect.get(target, property, receiver)
          return typeof value === "function" ? value.bind(target) : value
        }
        return async (path: string, options?: RmOptions) => {
          removalStarted()
          await removalBlocked
          await base.rm(path, options)
        }
      },
    })
    const controller = new AbortController()
    const syncing = syncWorkspaceDefinition({ name: "support" }, store, controller.signal)

    await removing
    controller.abort(new Error("preparation stopped"))
    let settled = false
    void syncing.then(() => { settled = true }, () => { settled = true })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(settled).toBe(false)
    releaseRemoval()
    await expect(syncing).rejects.toThrow("preparation stopped")
  })

  it("hydrates bundled runtime assets and loads unbundled build sources", async () => {
    const root = await createRoot()
    setWorkspaceRuntimeAssetsRegistry({
      support: createWorkspaceAssets({
        "skills/agent-browser/SKILL.md": {
          load: async () => "# Browser\n",
          mediaType: "text/markdown",
        },
      }),
    })

    const store = createMemoryWorkspaceStore()
    await syncWorkspaceDefinition({
      name: "support",
      rootDir: root,
      sourceRootDir: join(root, "missing"),
      sources: {
        agentBrowserSkill: file({
          content: "# Browser\n",
          mediaType: "text/markdown",
          workspacePath: "skills/agent-browser/SKILL.md",
        }),
        instructions: file({
          content: "# Instructions\n",
          mediaType: "text/markdown",
          workspacePath: "AGENTS.md",
        }),
      },
    }, store)

    await expect(store.readFile("skills/agent-browser/SKILL.md")).resolves.toMatchObject({
      content: new TextEncoder().encode("# Browser\n"),
    })
    await expect(store.readFile("AGENTS.md")).resolves.toMatchObject({
      content: "# Instructions\n",
    })
  })

  it("preserves source identity for bundled root-mounted build source assets", async () => {
    const root = await createRoot()
    setWorkspaceRuntimeAssetsRegistry({
      support: createWorkspaceAssets({
        "AGENTS.md": {
          load: async () => "# Agents\n",
          mediaType: "text/markdown",
        },
        "README.md": {
          load: async () => "# Readme\n",
          mediaType: "text/markdown",
        },
      }),
    })

    const store = createMemoryWorkspaceStore()
    await syncWorkspaceDefinition({
      name: "support",
      rootDir: root,
      sourceRootDir: join(root, "missing"),
      sources: {
        agents: file({
          content: "# Agents\n",
          mediaType: "text/markdown",
          workspacePath: "AGENTS.md",
        }),
        readme: file({
          content: "# Readme\n",
          mediaType: "text/markdown",
          workspacePath: "README.md",
        }),
      },
    }, store)

    await expect(store.readFile("AGENTS.md")).resolves.toMatchObject({
      metadata: { source: "agents" },
    })
    await expect(store.readFile("README.md")).resolves.toMatchObject({
      metadata: { source: "readme" },
    })
  })

  it("loads omitted files from partially bundled multi-file build sources", async () => {
    const root = await createRoot()
    setWorkspaceRuntimeAssetsRegistry({
      support: createWorkspaceAssets({
        "docs/README.md": {
          load: async () => "# Bundled Docs\n",
          mediaType: "text/markdown",
        },
      }),
    })

    const store = createMemoryWorkspaceStore()
    await syncWorkspaceDefinition({
      name: "support",
      rootDir: root,
      sourceRootDir: join(root, "missing"),
      sources: {
        docs: custom({
          mount: "docs",
          async getKeys() {
            return ["README.md", "TODO.md"]
          },
          async getItem(key) {
            return {
              key,
              content: key === "README.md" ? "# Source Docs\n" : "# Todo\n",
              mediaType: "text/markdown",
            }
          },
        }),
        instructions: file({
          content: "# Instructions\n",
          mediaType: "text/markdown",
          workspacePath: "AGENTS.md",
        }),
      },
    }, store)

    await expect(store.readFile("docs/README.md")).resolves.toMatchObject({
      content: "# Source Docs\n",
    })
    await expect(store.readFile("docs/TODO.md")).resolves.toMatchObject({
      content: "# Todo\n",
    })
    await expect(store.readFile("AGENTS.md")).resolves.toMatchObject({
      content: "# Instructions\n",
    })
  })

  it("loads omitted files from partially bundled multi-file build sources with preserved metadata", async () => {
    const root = await createRoot()
    setWorkspaceRuntimeAssetsRegistry({
      support: createWorkspaceAssets({
        "docs/README.md": {
          load: async () => "# Bundled Docs\n",
          mediaType: "text/markdown",
          metadata: { source: "docs" },
        },
      }),
    })

    const store = createMemoryWorkspaceStore()
    await syncWorkspaceDefinition({
      name: "support",
      rootDir: root,
      sourceRootDir: join(root, "missing"),
      sources: {
        docs: custom({
          mount: "docs",
          async getKeys() {
            return ["README.md", "TODO.md"]
          },
          async getItem(key) {
            return {
              key,
              content: key === "README.md" ? "# Source Docs\n" : "# Todo\n",
              mediaType: "text/markdown",
            }
          },
        }),
        instructions: file({
          content: "# Instructions\n",
          mediaType: "text/markdown",
          workspacePath: "AGENTS.md",
        }),
      },
    }, store)

    await expect(store.readFile("docs/README.md")).resolves.toMatchObject({
      content: "# Source Docs\n",
      metadata: { source: "docs" },
    })
    await expect(store.readFile("docs/TODO.md")).resolves.toMatchObject({
      content: "# Todo\n",
      metadata: { source: "docs" },
    })
    await expect(store.readFile("AGENTS.md")).resolves.toMatchObject({
      content: "# Instructions\n",
    })
  })

  it("purges stale build source files when source maps change", async () => {
    const store = createMemoryWorkspaceStore()
    let keys = ["README.md", "stale.md"]
    const docsSource = custom({
      async getKeys() {
        return keys
      },
      async getItem(key) {
        return { key, path: key, content: `# ${key}\n` }
      },
      mount: "docs",
    })
    const definition: WorkspaceDefinition = {
      name: "stale-build-sources",
      sources: { docs: docsSource },
    }

    await syncWorkspaceDefinition(definition, store)
    await expect(store.readFile("docs/stale.md")).resolves.toMatchObject({ content: "# stale.md\n" })

    keys = ["README.md"]
    await syncWorkspaceDefinition(definition, store)
    await expect(store.readFile("docs/README.md")).resolves.toMatchObject({ content: "# README.md\n" })
    await expect(store.readFile("docs/stale.md")).resolves.toBeUndefined()

    await syncWorkspaceDefinition({
      name: "stale-build-sources",
      sources: {},
    }, store)
    expect((await store.list("", { recursive: true })).filter(entry => entry.type === "file")).toEqual([])
  })

  it.each(["", "docs"])("cleans explicit loader outputs at '%s' while preserving unowned files", async (mount) => {
    const store = createMemoryWorkspaceStore()
    const path = (name: string) => mount ? `${mount}/${name}` : name
    let emit = true
    const definition: WorkspaceDefinition = {
      name: "derived-build-output",
      sources: { docs: custom({ mount, files: [{ path: "input.md", content: "input" }] }) },
      loaders: [{
        name: "derived",
        async load(ctx) {
          if (!emit) return
          await ctx.store.writeFile(path("derived.md"), { path: path("derived.md"), content: "derived" })
          await ctx.store.writeFile(path("edited.md"), { path: path("edited.md"), content: "generated" })
        },
      }],
    }
    await store.writeFile(path("user.md"), { path: path("user.md"), content: "user" })
    await syncWorkspaceDefinition(definition, store)
    await expect(store.readFile(path("derived.md"))).resolves.toMatchObject({ content: "derived" })
    await store.writeFile(path("edited.md"), { path: path("edited.md"), content: "user edit" })
    emit = false
    await syncWorkspaceDefinition(definition, store)
    await expect(store.readFile(path("derived.md"))).resolves.toBeUndefined()
    await expect(store.readFile(path("user.md"))).resolves.toMatchObject({ content: "user" })
    await expect(store.readFile(path("edited.md"))).resolves.toMatchObject({ content: "user edit" })
  })

  it.each([false, true])("tracks explicit loader ownership across root Sources with reversed order %s", async (reverse) => {
    const store = createMemoryWorkspaceStore()
    const entries = ["first", "second"].map(key => [key, custom({ mount: "", files: [] })] as const)
    const definition: WorkspaceDefinition = {
      name: "multi-root-loader-output",
      sources: Object.fromEntries(reverse ? entries.toReversed() : entries),
      loaders: [{
        name: "derived",
        async load(ctx) {
          for (const source of ctx.sources) {
            const path = `${source.key}.md`
            await ctx.store.writeFile(path, { path, content: source.key, metadata: { source: source.key } })
          }
        },
      }],
    }
    await syncWorkspaceDefinition(definition, store)
    for (const key of ["first", "second"]) {
      await expect(store.readFile(`${key}.md`)).resolves.toMatchObject({ metadata: { workspaceBuildSource: key } })
    }
    await syncWorkspaceDefinition({ ...definition, sources: { second: entries[1]![1] } }, store)
    await expect(store.readFile("first.md")).resolves.toBeUndefined()
    await expect(store.readFile("second.md")).resolves.toMatchObject({ content: "second", metadata: { workspaceBuildSource: "second" } })
  })

  it("rejects explicit loader writes with ambiguous root ownership", async () => {
    const store = createMemoryWorkspaceStore()
    const definition: WorkspaceDefinition = {
      name: "ambiguous-root-loader-output",
      sources: {
        first: custom({ mount: "", files: [] }),
        second: custom({ mount: "", files: [] }),
      },
      loaders: [{
        name: "derived",
        async load(ctx) { await ctx.store.writeFile("derived.md", { path: "derived.md", content: "derived" }) },
      }],
    }
    await expect(syncWorkspaceDefinition(definition, store)).rejects.toThrow("Set metadata.source to the Source key")
    await expect(store.readFile("derived.md")).resolves.toBeUndefined()
  })

  it("lets build sources read existing workspace files while syncing", async () => {
    const store = createMemoryWorkspaceStore()
    await store.writeFile("data/sync-report.json", {
      path: "data/sync-report.json",
      content: "{\"tasks\":1}",
    })
    let previousReport = ""

    await syncWorkspaceDefinition({
      name: "source-context-build-files",
      sources: {
        mirror: custom({
          mount: "generated",
          async getKeys(ctx) {
            previousReport = await ctx.workspaceFiles!.readFile("data/sync-report.json")
            return ["sync-report-copy.json"]
          },
          async getItem(key, ctx) {
            return {
              key,
              content: await ctx.workspaceFiles!.readFile("data/sync-report.json"),
            }
          },
        }),
      },
    }, store)

    expect(previousReport).toBe("{\"tasks\":1}")
    await expect(store.readFile("generated/sync-report-copy.json")).resolves.toMatchObject({ content: "{\"tasks\":1}" })
  })

  it("skips initial sync snapshots when a workspace has no build sources", async () => {
    const snapshot = vi.fn(async () => {
      throw new Error("empty snapshots should not be published")
    })
    const store = {
      async readFile() { return undefined },
      async writeFile() {},
      async list() { return [] },
      async glob() { return [] },
      async stat() { return undefined },
      async mkdir() {},
      async rm() {},
      snapshot,
      async diff() { return { entries: [], to: "test" } },
    } satisfies WorkspaceStore

    await syncWorkspaceDefinition({ name: "runtime-writes-only" }, store)

    expect(snapshot).not.toHaveBeenCalled()
  })

  it("purges stale root-mounted build source files when source maps change", async () => {
    const store = createMemoryWorkspaceStore()
    let keys = ["AGENTS.md", "stale.md"]
    const rootSource = custom({
      async getKeys() {
        return keys
      },
      async getItem(key) {
        return { key, path: key, content: `# ${key}\n` }
      },
      mount: "",
    })
    const definition: WorkspaceDefinition = {
      name: "stale-root-build-sources",
      sources: { rootFiles: rootSource },
    }

    await syncWorkspaceDefinition(definition, store)
    await expect(store.readFile("stale.md")).resolves.toMatchObject({ content: "# stale.md\n" })

    keys = ["AGENTS.md"]
    await syncWorkspaceDefinition(definition, store)

    await expect(store.readFile("AGENTS.md")).resolves.toMatchObject({ content: "# AGENTS.md\n" })
    await expect(store.readFile("stale.md")).resolves.toBeUndefined()
  })

  it("purges root-mounted build sources from list metadata without reading every file", async () => {
    const store = createMemoryWorkspaceStore()
    const rootSource = file({ content: "# Instructions\n", workspacePath: "AGENTS.md", mount: "" })
    const definition: WorkspaceDefinition = {
      name: "root-build-source-metadata",
      sources: { instructions: rootSource },
    }

    await syncWorkspaceDefinition(definition, store)
    const readFile = vi.spyOn(store, "readFile")

    await syncWorkspaceDefinition({
      ...definition,
      sources: {},
    }, store)

    expect(readFile).not.toHaveBeenCalled()
    await expect(store.readFile("AGENTS.md")).resolves.toBeUndefined()
  })

  it.each([
    { name: "unchanged", previousMount: "", currentMount: "" },
    { name: "removed", previousMount: "", currentMount: undefined },
    { name: "moved from root to nested", previousMount: "", currentMount: "nested" },
    { name: "moved from nested to root", previousMount: "nested", currentMount: "" },
  ])("reconciles each root-mounted build source once when sources are $name", async ({ previousMount, currentMount }) => {
    const store = createMemoryWorkspaceStore()
    const sourceKeys = ["docs", "instructions", "notes"]
    const createSources = (mount: string) => Object.fromEntries(sourceKeys.map(key => [key, custom({
      mount: mount ? `${mount}/${key}` : "",
      files: [
        { path: `${key}.md`, content: `# ${key}\n`, metadata: { label: key } },
        { path: `${key}-extra.md`, content: `# Extra ${key}\n`, metadata: { label: key } },
      ],
    })]))
    const definition = { name: "root-build-source-reconciliation", sources: createSources(previousMount) }
    const unrelated = { path: "unrelated.md", content: "Keep me\n", metadata: { label: "unrelated" } }
    await store.writeFile(unrelated.path, unrelated)
    await syncWorkspaceDefinition(definition, store)
    const list = vi.spyOn(store, "list")
    const readFile = vi.spyOn(store, "readFile")
    const currentSources = currentMount === undefined ? {} : createSources(currentMount)

    await syncWorkspaceDefinition({ ...definition, sources: currentSources }, store)

    expect(list.mock.calls.filter(([prefix]) => prefix === "")).toEqual(sourceKeys.map(() => ["", { recursive: true }]))
    expect(readFile).not.toHaveBeenCalled()
    await expect(store.getMeta?.(`workspace:${definition.name}:build-sources`)).resolves.toHaveLength(Object.keys(currentSources).length)
    await expect(store.getMeta?.(`workspace:${definition.name}:build-sources`)).resolves.toEqual(expect.arrayContaining(
      Object.entries(currentSources).map(([key, source]) => ({ key, mountPath: source.mount })),
    ))
    const expectedFiles = [unrelated, ...currentMount === undefined ? [] : sourceKeys.flatMap(key => {
      const prefix = currentMount ? `${currentMount}/${key}/` : ""
      return [
        { path: `${prefix}${key}.md`, content: `# ${key}\n`, metadata: { label: key, source: key } },
        { path: `${prefix}${key}-extra.md`, content: `# Extra ${key}\n`, metadata: { label: key, source: key } },
      ]
    })]
    const entries = await store.list("", { recursive: true })
    expect(entries.filter(entry => entry.type === "file").map(entry => entry.path)).toEqual(expectedFiles.map(file => file.path).sort())
    for (const file of expectedFiles) await expect(store.readFile(file.path)).resolves.toMatchObject(file)
  })

  it("purges stale local build source files after store restarts", async () => {
    const root = await createRoot()
    const storeRoot = join(root, ".vitehub", "workspaces", "docs")
    const docsSource = file({ content: "# Docs\n", workspacePath: "README.md", mount: "docs" })
    const definition: WorkspaceDefinition = {
      name: "stale-local-build-sources",
      sources: { docs: docsSource },
    }

    await syncWorkspaceDefinition(definition, createLocalWorkspaceStore(storeRoot))
    await expect(createLocalWorkspaceStore(storeRoot).readFile("docs/README.md")).resolves.toMatchObject({ path: "docs/README.md" })

    await syncWorkspaceDefinition({
      name: "stale-local-build-sources",
      sources: {},
    }, createLocalWorkspaceStore(storeRoot))

    await expect(createLocalWorkspaceStore(storeRoot).readFile("docs/README.md")).resolves.toBeUndefined()
  })

  it("filters synced explicit workspace assets by configured assets", async () => {
    const root = await createRoot()
    const selectedDirectory = join(root, "server", "workspaces", "selected")
    const skippedDirectory = join(root, "server", "workspaces", "skipped")
    await mkdir(selectedDirectory, { recursive: true })
    await mkdir(skippedDirectory, { recursive: true })
    await writeFile(join(selectedDirectory, "config.mjs"), [
      "export default {",
      "  sources: {",
      "    instructions: {",
      "      async getKeys() { return ['AGENTS.md'] },",
      "      async getItem(key) { return { key, path: key, content: '# Selected\\n' } },",
      "    },",
      "  },",
      "}",
      "",
    ].join("\n"))
    await writeFile(join(skippedDirectory, "config.mjs"), [
      "export default {",
      "  sources: {",
      "    instructions: {",
      "      async getKeys() { return ['AGENTS.md'] },",
      "      async getItem(key) { return { key, path: key, content: '# Skipped\\n' } },",
      "    },",
      "  },",
      "}",
      "",
    ].join("\n"))
    const registryFile = join(root, ".vitehub", "workspace", "assets", "registry.mjs")

    await syncWorkspaceBuildAssets([{
      handler: join(selectedDirectory, "config.mjs"),
      name: "selected",
      path: join(selectedDirectory, "config.mjs"),
      source: "test",
    }, {
      handler: join(skippedDirectory, "config.mjs"),
      name: "skipped",
      path: join(skippedDirectory, "config.mjs"),
      source: "test",
    }], root, {
      root: join(root, ".vitehub", "workspaces"),
      store: { driver: "memory" },
      assets: ["selected"],
    }, registryFile)

    const registry = (await import(`${pathToFileURL(registryFile).href}?t=${Date.now()}`)).default
    await expect(registry.selected.readFile("instructions/AGENTS.md")).resolves.toBe("# Selected\n")
    expect(registry.skipped).toBeUndefined()
  })

  it("does not fetch lazy sources while syncing build assets", async () => {
    const root = await createRoot()
    const directory = join(root, "server", "workspaces", "docs")
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, "config.mjs"), [
      "export default {",
      "  sources: {",
      "    docs: {",
      "      materialize: 'lazy',",
      "      async getKeys() { throw new Error('lazy source should not be fetched') },",
      "      async getItem() { throw new Error('lazy source should not be fetched') },",
      "    },",
      "  },",
      "}",
      "",
    ].join("\n"))
    await writeFile(join(directory, "AGENTS.md"), "# Instructions\n")
    const registryFile = join(root, ".vitehub", "workspace", "assets", "registry.mjs")
    vi.stubGlobal("fetch", vi.fn(() => {
      throw new Error("lazy source should not be fetched")
    }))

    await syncWorkspaceBuildAssets([{
      handler: join(directory, "config.mjs"),
      name: "docs",
      path: join(directory, "config.mjs"),
      source: "test",
    }], root, {
      root: join(root, ".vitehub", "workspaces"),
      store: { driver: "memory" },
      assets: true,
    }, registryFile)

    expect(fetch).not.toHaveBeenCalled()
    const registry = (await import(`${pathToFileURL(registryFile).href}?t=${Date.now()}`)).default
    await expect(registry.docs.readFile("AGENTS.md")).rejects.toThrow("Workspace file does not exist")
  })

  async function syncCachedGitHubWorkspace(source: string) {
    const root = await createRoot()
    const directory = join(root, "server", "workspaces", "forecasting")
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, "config.mjs"), [
      `import { github } from '${workspaceSourceImport}'`,
      `export default { sources: { engine: ${source} } }`,
      "",
    ].join("\n"))
    return await syncWorkspaceBuildAssets([{
      handler: join(directory, "config.mjs"),
      name: "forecasting",
      path: join(directory, "config.mjs"),
      source: "test",
    }], root, {
      root: join(root, ".vitehub", "workspaces"),
      store: { driver: "memory" },
      assets: true,
    }, join(root, ".vitehub", "workspace", "assets", "registry.mjs"))
  }

  it.each([
    [401, "github({ auth: 'revoked-token', cache: { maxAge: 3600 }, repo: 'acme/forecasting-engine' })"],
    [404, "github({ auth: 'revoked-token', cache: { maxAge: 3600 }, repo: 'acme/forecasting-engine' })"],
    [404, "{ auth: 'revoked-token', cache: { maxAge: 3600 }, repo: 'acme/forecasting-engine' }"],
  ])("fails the build when a cached GitHub Source cannot read its private repository (%i, %s)", async (status, source) => {
    stubGitHubSource({}, status)

    const error = await syncCachedGitHubWorkspace(source).then(() => undefined, (error: unknown) => error)

    expect(error).toMatchObject({ code: "WORKSPACE_SOURCE_ACCESS_FAILED" })
    expect(String((error as Error).message)).toContain("Source \"engine\" of Workspace \"forecasting\"")
    expect(String(((error as Error).cause as Error).message)).toContain("acme/forecasting-engine")
  })

  it("leaves a cached GitHub Source to the deployed app when the build has no token", async () => {
    stubGitHubSource({}, 404)
    // The config module loads outside the `node:child_process` mock, so hide the real `gh` from it.
    vi.stubEnv("PATH", "")
    try {
      await syncCachedGitHubWorkspace("github({ cache: { maxAge: 3600 }, repo: 'acme/forecasting-engine' })")
    }
    finally {
      vi.unstubAllEnvs()
    }

    expect(fetch).not.toHaveBeenCalled()
  })

  it("reports inaccessible GitHub repositories with a source-specific error", async () => {
    stubGitHubSource({}, 404)

    const githubSource = github({
      repo: "acme/private",
      ref: "main",
      auth: "github-token",
    })

    await expect(githubSource.getKeys({ rootDir: "", workspace: "github-error" }))
      .rejects.toThrow("could not access the repository or ref \"main\"")
  })

  it("loads glob/file/custom sources", async () => {
    const root = await createRoot()
    await writeFile(join(root, "one.md"), "# One\n")
    await writeFile(join(root, "skip.txt"), "skip\n")

    let customWrites = 0
    registerWorkspace("sources", defineWorkspace({
      rootDir: root,
      store: { driver: "memory" },
      sources: {
        docs: glob({ cwd: ".", include: ["**/*.md"] }),
        files: file({ workspacePath: "two.md", content: "# Two\n" }),
        custom: custom({
          async getKeys() {
            return ["custom.json"]
          },
          async getItem(key) {
            return { key, path: key, data: { ok: true }, mediaType: "application/json" }
          },
        }),
      },
      loaders: [
        loader.files({
          exclude: ["skip.*"],
          transform(item) {
            customWrites++
            return item
          },
        }),
      ],
    }))

    const workspace = useWorkspace("sources", { mode: "write" })
    await workspace.fs.list()
    await workspace.fs.list()

    expect(customWrites).toBe(3)
    expect(await workspace.fs.glob("**/*")).toHaveLength(3)
  })

  it("ignores hidden files, .git, and node_modules when discovering glob sources by default", async () => {
    const root = await createRoot()
    await mkdir(join(root, "node_modules/pkg"), { recursive: true })
    await mkdir(join(root, ".git/hooks"), { recursive: true })
    await writeFile(join(root, "visible.md"), "# Visible\n")
    await writeFile(join(root, ".hidden.md"), "# Hidden\n")
    await writeFile(join(root, "node_modules/pkg/hidden.md"), "# Hidden\n")
    await writeFile(join(root, ".git/hooks/pre-commit"), "hook\n")

    const keys = await glob({ cwd: ".", include: "**/*" }).getKeys({ rootDir: root, workspace: "glob-source" })

    expect(keys).toEqual(["visible.md"])
  })

  it("can include hidden glob source files explicitly", async () => {
    const root = await createRoot()
    await writeFile(join(root, "visible.md"), "# Visible\n")
    await writeFile(join(root, ".hidden.md"), "# Hidden\n")

    const keys = await glob({ cwd: ".", dot: true, include: "**/*" }).getKeys({ rootDir: root, workspace: "glob-source" })

    expect(keys).toEqual([".hidden.md", "visible.md"])
  })

  it("writes lazy workspace asset modules for text and binary files", async () => {
    const root = await createRoot()
    const registryFile = join(root, ".vitehub/assets/registry.mjs")
    const definition = defineWorkspace({
      rootDir: root,
      store: { driver: "memory" },
      sources: {
        docs: file({ content: "hello\n", workspacePath: "README.md" }),
        data: file({ content: new Uint8Array([1, 2, 3]), workspacePath: "data.bin" }),
      },
    })
    registerWorkspace("asset-bundle", definition)

    const store = createMemoryWorkspaceStore()
    await syncWorkspaceDefinition({ ...definition, name: "asset-bundle", store }, store)
    await writeWorkspaceAssetsRegistry(registryFile, [await collectWorkspaceStoreAssetBundle("asset-bundle", store)])

    const registry = (await import(`${pathToFileURL(registryFile).href}?t=${Date.now()}`)).default

    await expect(registry["asset-bundle"].list("", { recursive: true })).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "README.md", type: "file" }),
      expect.objectContaining({ path: "data.bin", type: "file" }),
    ]))
    await expect(registry["asset-bundle"].readFile("README.md")).resolves.toBe("hello\n")
    await expect(registry["asset-bundle"].readFile("data.bin", { encoding: "binary" })).resolves.toEqual(new Uint8Array([1, 2, 3]))
    await expect(registry["asset-bundle"].exists("../escape.txt")).resolves.toBe(false)
  })

  it("rewrites only the asset modules that changed", async () => {
    const root = await createRoot()
    const registryFile = join(root, ".vitehub/assets/registry.mjs")
    const modulesDir = join(root, ".vitehub/assets/modules/docs")
    const store = createMemoryWorkspaceStore()
    await store.writeFile("kept.md", { content: "kept\n", path: "kept.md" })
    await store.writeFile("removed.md", { content: "removed\n", path: "removed.md" })
    await writeWorkspaceAssetsRegistry(registryFile, [await collectWorkspaceStoreAssetBundle("docs", store)])
    const modified = async () => Object.fromEntries(await Promise.all(
      [registryFile, ...(await readdir(modulesDir)).map(file => join(modulesDir, file))].map(async file => [file, (await stat(file)).mtimeMs]),
    ))
    const first = await modified()

    // A running dev server rebuilds when one of these files is written, even with the same bytes.
    await new Promise(resolve => setTimeout(resolve, 20))
    await writeWorkspaceAssetsRegistry(registryFile, [await collectWorkspaceStoreAssetBundle("docs", store)])
    expect(await modified()).toEqual(first)

    await store.rm("removed.md")
    await writeWorkspaceAssetsRegistry(registryFile, [await collectWorkspaceStoreAssetBundle("docs", store)])
    expect(await readdir(modulesDir)).toHaveLength(1)
    const { default: registry }: { default: Record<string, WorkspaceAssets> } = await import(`${pathToFileURL(registryFile).href}?t=${Date.now()}`)
    await expect(registry.docs!.readFile("kept.md")).resolves.toBe("kept\n")
    await expect(registry.docs!.exists("removed.md")).resolves.toBe(false)
  })

  it.each(["docs", "__proto__"])("preserves the __proto__ asset path and metadata in the %s bundle", async (name) => {
    const root = await createRoot()
    const registryFile = join(root, ".vitehub/assets/registry.mjs")
    const store = createMemoryWorkspaceStore()
    const metadata = {
      ["__proto__"]: { label: "prototype metadata" },
      nested: [{ ["__proto__"]: "nested metadata", constructor: "literal constructor", toString: "literal toString" }],
    }
    await store.writeFile("__proto__", { content: "prototype asset", metadata, path: "__proto__" })
    await writeWorkspaceAssetsRegistry(registryFile, [await collectWorkspaceStoreAssetBundle(name, store)])

    const { default: registry }: { default: Record<string, WorkspaceAssets> } = await import(pathToFileURL(registryFile).href)

    expect(Object.keys(registry)).toEqual([name])
    expect(Object.getPrototypeOf(registry)).toBe(Object.prototype)
    await expect(registry[name]!.readFile("__proto__")).resolves.toBe("prototype asset")
    const stat = await registry[name]!.stat("__proto__")
    expect(stat.metadata).toStrictEqual(metadata)
    expect(Object.hasOwn(stat.metadata!, "__proto__")).toBe(true)
    expect(Object.getPrototypeOf(stat.metadata)).toBe(Object.prototype)
  })

  it("rejects unsafe workspace asset paths", async () => {
    const workspace = createMemoryWorkspaceStore()
    workspace.glob = async () => [{ path: "../escape.txt", type: "file" }]

    await expect(collectWorkspaceStoreAssetBundle("unsafe", workspace)).rejects.toThrow("is not a relative path inside the Workspace root")
  })
})
