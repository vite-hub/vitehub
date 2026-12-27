import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { github, useSource } from "../../src/index.ts"
import { clearSources, registerSources } from "../../src/internal/registry.ts"
import { createGitHubCacheKey, githubAuthenticationScope } from "../../src/sources/github/cache.ts"
import { createTarGz, isArchiveRequest, jsonResponse, repositoryResponse, requestAuthorization, stubGitHubSource } from "./fixtures/github.ts"

const loadGitArchiveFiles = vi.hoisted(() => vi.fn())

vi.mock("../../src/sources/github/git.ts", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/sources/github/git.ts")>(),
  loadGitArchiveFiles,
}))

beforeEach(() => {
  vi.stubEnv("VITEHUB_GITHUB_TOKEN", undefined)
  vi.stubEnv("FORGES_GITHUB_TOKEN", undefined)
  loadGitArchiveFiles.mockReset()
  loadGitArchiveFiles.mockRejectedValue(new Error("git unavailable"))
})

afterEach(() => {
  clearSources()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe("@vite-hub/source GitHub source", () => {
  it("propagates invalid ignore patterns for metadata and item reads", async () => {
    const docs = github({ repo: "acme/app", ignore: [""] })
    const ctx = { rootDir: process.cwd(), signal: new AbortController().signal }
    await expect(docs.getMeta?.("README.md", ctx)).rejects.toThrow("Expected pattern to be a non-empty string")
    await expect(docs.getItem("README.md", ctx)).rejects.toThrow("Expected pattern to be a non-empty string")
  })

  it.each([
    {
      action: async (source: ReturnType<typeof github>) => await source.getKeys({ rootDir: process.cwd() }),
      description: "repository",
      response: repositoryResponse("https://api.github.com/repos/acme/app", null),
      ref: undefined,
      url: "https://api.github.com/repos/acme/app",
    },
    {
      action: async (source: ReturnType<typeof github>) => await source.getKeys({ rootDir: process.cwd() }),
      description: "commit",
      response: { sha: null },
      ref: undefined,
      url: "https://api.github.com/repos/acme/app/commits/main",
    },
    {
      action: async (source: ReturnType<typeof github>) => await source.getMeta?.("README.md", { rootDir: process.cwd() }),
      description: "content",
      response: { type: "file" },
      ref: "main",
      url: "https://api.github.com/repos/acme/app/contents/README.md?ref=main",
    },
  ])("rejects malformed successful GitHub $description responses", async ({ action, description, ref, response, url }) => {
    vi.stubGlobal("fetch", vi.fn(async (request: string | URL | Request) => {
      const requestUrl = String(request)
      if (requestUrl === url) return jsonResponse(response)
      if (requestUrl === "https://api.github.com/repos/acme/app") return jsonResponse(repositoryResponse(requestUrl))
      if (requestUrl.endsWith("/commits/main")) return jsonResponse({ sha: "latest-commit-sha" })
      throw new Error(`Unexpected GitHub request: ${requestUrl}`)
    }))

    const source = github({ ...(ref ? { ref } : {}), repo: "acme/app" })

    await expect(action(source)).rejects.toThrow(`[vitehub] github(\"acme/app\") returned a malformed ${description} response.`)
  })

  it.each(["docs/..", "../docs", "/docs", "C:/docs", "docs\0secret"])("rejects unsafe configured root %s before any request", (root) => {
    const fetch = vi.fn()
    vi.stubGlobal("fetch", fetch)

    expect(() => github({ ref: "main", repo: "acme/app", root })).toThrow()
    expect(fetch).not.toHaveBeenCalled()
  })

  it("rejects parent traversal before requesting a GitHub file", async () => {
    const fetch = vi.fn(async () => jsonResponse({
      content: Buffer.from("secret").toString("base64"),
      encoding: "base64",
      path: "secret.md",
      sha: "secret-sha",
      type: "file",
    }))
    vi.stubGlobal("fetch", fetch)
    const docs = github({ ref: "main", repo: "acme/app", root: "docs" })

    await expect(docs.getItem("../secret.md", {
      signal: new AbortController().signal,
      rootDir: process.cwd(),
    })).rejects.toThrow("could not find")
    expect(fetch).not.toHaveBeenCalled()
  })

  it("keeps credentials out of GitHub cache keys", () => {
    const key = createGitHubCacheKey({
      authScope: githubAuthenticationScope("github-secret"),
      kind: "archive",
      ref: "main",
      repo: "acme/private",
      root: "",
    })
    expect(key).not.toContain("github-secret")
    expect(key).not.toBe(createGitHubCacheKey({
      authScope: githubAuthenticationScope("another-secret"),
      kind: "archive",
      ref: "main",
      repo: "acme/private",
      root: "",
    }))
  })

  it("keeps distinct pattern arrays in GitHub cache keys", () => {
    const base = {
      authScope: "anonymous",
      kind: "archive",
      ref: "main",
      repo: "acme/private",
      root: "",
    } as const

    expect(createGitHubCacheKey({ ...base, include: ["a,b", "c"] }))
      .not.toBe(createGitHubCacheKey({ ...base, include: ["a", "b,c"] }))
  })

  it("pins a configured branch to one inspected revision", async () => {
    stubGitHubSource({ "README.md": "# Readme\n" })
    registerSources({ docs: github({ ref: "main", repo: "acme/app" }) })

    const docs = useSource("docs")
    await expect(docs.revision()).resolves.toEqual([undefined, {
      id: "latest-commit-sha",
      immutable: true,
      ref: "main",
    }])
    await expect(docs.read("README.md")).resolves.toEqual([undefined, "# Readme\n"])
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith("/tar.gz/latest-commit-sha"))).toBe(true)
  })

  it("materializes simple GitHub source paths with git", async () => {
    vi.stubGlobal("fetch", vi.fn())
    loadGitArchiveFiles.mockResolvedValueOnce([
      {
        content: new TextEncoder().encode("# Docs\n"),
        key: "docs/README.md",
        path: "docs/README.md",
        ref: "main",
        sha: "checkout-sha",
      },
    ])

    const docs = github({
      auth: () => "github-token",
      include: ["docs/**"],
      ref: "main",
      repo: "acme/app",
    })

    await expect(docs.getItems?.({ rootDir: process.cwd() })).resolves.toEqual([
      {
        content: new TextEncoder().encode("# Docs\n"),
        key: "docs/README.md",
        metadata: { ref: "main", sha: "checkout-sha" },
        path: "docs/README.md",
      },
    ])
    expect(loadGitArchiveFiles).toHaveBeenCalledWith(expect.objectContaining({
      credentials: { password: "github-token", url: "https://github.com/acme/app.git", username: "x-access-token" },
      ref: "main",
      sparsePatterns: ["docs/**"],
    }))
    expect(fetch).not.toHaveBeenCalled()
  })

  it("preserves materialized item order and byte references, including empty content", async () => {
    vi.stubGlobal("fetch", vi.fn())
    const bytes = new Uint8Array([0, 255, 128])
    const empty = new Uint8Array()
    loadGitArchiveFiles.mockResolvedValue([
      { content: bytes, key: "docs/z.bin", path: "docs/z.bin", ref: "main", sha: "checkout-sha" },
      { content: empty, key: "docs/a.bin", path: "docs/a.bin", ref: "main", sha: "checkout-sha" },
    ])
    const docs = github({ include: ["docs/**"], ref: "main", repo: "acme/app" })
    const ctx = { rootDir: process.cwd() }

    const items = await docs.getItems?.(ctx)
    expect(items?.map(item => item.key)).toEqual(["docs/z.bin", "docs/a.bin"])
    expect(items?.[0]?.content).toBe(bytes)
    expect(items?.[1]?.content).toBe(empty)
    expect((await docs.getItem("docs/z.bin", ctx)).content).toBe(bytes)
    expect((await docs.getItem("docs/a.bin", ctx)).content).toBe(empty)
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each(["getItem", "getItems"] as const)("rejects %s when materialized content is missing", async (method) => {
    vi.stubGlobal("fetch", vi.fn())
    loadGitArchiveFiles.mockResolvedValue([
      { key: "docs/missing.md", path: "docs/missing.md", ref: "main", sha: "checkout-sha" },
    ])
    const docs = github({ include: ["docs/**"], ref: "main", repo: "acme/app" })
    const ctx = { rootDir: process.cwd() }

    const result = method === "getItem" ? docs.getItem("docs/missing.md", ctx) : docs.getItems?.(ctx)
    expect(result).toBeInstanceOf(Promise)
    await expect(result).rejects.toThrow('[vitehub] github("acme/app") did not include archive content for "docs/missing.md".')
    expect(fetch).not.toHaveBeenCalled()
  })

  it("shares git materialization while callers cancel independently", async () => {
    vi.stubGlobal("fetch", vi.fn())
    let finishMaterialization!: () => void
    loadGitArchiveFiles.mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        finishMaterialization = resolve
      })
      return [{
        content: new TextEncoder().encode("# Docs\n"),
        key: "docs/README.md",
        path: "docs/README.md",
        ref: "main",
        sha: "checkout-sha",
      }]
    })
    const docs = github({ include: ["docs/**"], ref: "main", repo: "acme/app" })
    const alreadyCanceled = new AbortController()
    const canceled = new AbortController()
    const active = new AbortController()

    alreadyCanceled.abort()
    await expect(docs.getKeys({ signal: alreadyCanceled.signal, rootDir: process.cwd() })).rejects.toMatchObject({ name: "AbortError" })
    expect(loadGitArchiveFiles).not.toHaveBeenCalled()

    const canceledKeys = docs.getKeys({ signal: canceled.signal, rootDir: process.cwd() })
    const activeKeys = docs.getKeys({ signal: active.signal, rootDir: process.cwd() })
    await vi.waitFor(() => expect(finishMaterialization).toBeTypeOf("function"))
    canceled.abort()

    await expect(canceledKeys).rejects.toMatchObject({ name: "AbortError" })
    finishMaterialization()
    await expect(activeKeys).resolves.toEqual(["docs/README.md"])

    expect(loadGitArchiveFiles).toHaveBeenCalledOnce()
    expect(loadGitArchiveFiles).toHaveBeenCalledWith(expect.objectContaining({ signal: undefined }))
  })

  it("pins cached default-ref git materialization to the resolved commit", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request) => {
      const requestUrl = String(url)
      if (requestUrl === "https://api.github.com/repos/acme/app") {
        return jsonResponse(repositoryResponse(requestUrl))
      }
      if (requestUrl.endsWith("/commits/main")) {
        return jsonResponse({ sha: "first-commit" })
      }
      throw new Error(`Unexpected GitHub request: ${requestUrl}`)
    }))
    loadGitArchiveFiles.mockImplementationOnce(async input => [{
      content: new TextEncoder().encode("first\n"),
      key: "README.md",
      path: "README.md",
      ref: input.ref,
      sha: "first-commit",
    }])

    const source = github({
      cache: { maxAge: 3600 },
      include: "README.md",
      repo: "acme/app",
    })

    await expect(source.getKeys({ signal: new AbortController().signal, rootDir: process.cwd() })).resolves.toEqual(["README.md"])
    await expect(source.getItems?.({ signal: new AbortController().signal, rootDir: process.cwd() })).resolves.toEqual([{
      content: new TextEncoder().encode("first\n"),
      key: "README.md",
      metadata: { ref: "first-commit", sha: "first-commit" },
      path: "README.md",
    }])
    expect(loadGitArchiveFiles).toHaveBeenCalledOnce()
    expect(loadGitArchiveFiles).toHaveBeenCalledWith(expect.objectContaining({ ref: "first-commit" }))
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith("/commits/main"))).toHaveLength(1)
  })

  it("falls back to the GitHub archive when git materialization fails", async () => {
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
    })

    const docs = github({ ref: "main", repo: "acme/app", root: "docs" })

    await expect(docs.getKeys({ rootDir: process.cwd() })).resolves.toEqual(["README.md"])
    expect(loadGitArchiveFiles).toHaveBeenCalledOnce()
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).startsWith("https://codeload.github.com/"))).toHaveLength(1)
  })

  it("does not expose repeated-separator archive entries outside the configured root", async () => {
    stubGitHubSource({
      "docs//secret.md": "secret\n",
      "docs/guide.md": "safe\n",
    })

    const docs = github({ ref: "main", repo: "acme/app", root: "docs" })

    await expect(docs.getKeys({ rootDir: process.cwd() })).resolves.toEqual(["guide.md"])
  })

  it("uses the GitHub archive directly for unsupported sparse patterns", async () => {
    stubGitHubSource({
      "docs/guides/setup.md": "# Setup\n",
    })

    const docs = github({ include: "docs/**/*.md", ref: "main", repo: "acme/app" })

    await expect(docs.getKeys({ rootDir: process.cwd() })).resolves.toEqual(["docs/guides/setup.md"])
    expect(loadGitArchiveFiles).not.toHaveBeenCalled()
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).startsWith("https://codeload.github.com/"))).toHaveLength(1)
  })

  it("lists GitHub files under the configured root with relative keys", async () => {
    stubGitHubSource({
      "dbt/dbt_project.yml": "name: app\n",
      "dbt/models/marts/orders.sql": "select 1\n",
      "docs/README.md": "# Docs\n",
    })

    registerSources({ dbt: github({ repo: "acme/app", root: "dbt" }) })

    await expect(useSource("dbt").keys()).resolves.toEqual([undefined, [
      "dbt_project.yml",
      "models/marts/orders.sql",
    ]])
  })

  it("normalizes relative GitHub root paths before filtering tree entries", async () => {
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
      "docs/guide.md": "# Guide\n",
    })

    registerSources({ docs: github({ repo: "acme/app", root: "./docs" }) })

    await expect(useSource("docs").keys()).resolves.toEqual([undefined, [
      "README.md",
      "guide.md",
    ]])
  })

  it("applies GitHub include and ignore filters to root-relative keys", async () => {
    stubGitHubSource({
      "dbt/models/marts/orders.sql": "select 1\n",
      "dbt/models/private/secret.sql": "select secret\n",
      "dbt/models/marts/orders.yml": "version: 2\n",
      "dbt/macros/date_spine.sql": "{% macro date_spine() %}{% endmacro %}\n",
    })

    registerSources({
      dbt: github({
        ignore: "models/private/**",
        include: ["models/**/*.sql", "macros/**/*.sql"],
        repo: "acme/app",
        root: "dbt",
      }),
    })

    await expect(useSource("dbt").keys()).resolves.toEqual([undefined, [
      "models/marts/orders.sql",
      "macros/date_spine.sql",
    ]])
  })

  it("uses GitHub archives when the API is rate limited", async () => {
    stubGitHubSource({
      "dbt/models/marts/orders.sql": "select 1\n",
      "docs/README.md": "# Docs\n",
    }, { apiStatus: 403 })

    registerSources({ dbt: github({ repo: "acme/app", root: "dbt" }) })

    const dbt = useSource("dbt")

    await expect(dbt.keys()).resolves.toEqual([undefined, ["models/marts/orders.sql"]])
    await expect(dbt.read("models/marts/orders.sql")).resolves.toEqual([undefined, "select 1\n"])
  })

  it("downloads the public archive without the token when the token is rate limited", async () => {
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
    }, { apiStatus: 403 })

    const docs = github({ auth: "limited-token", repo: "acme/app", root: "docs" })

    await expect(docs.getKeys({ rootDir: process.cwd() })).resolves.toEqual(["README.md"])
    const archiveCalls = vi.mocked(fetch).mock.calls.filter(([url]) => isArchiveRequest(url))
    expect(archiveCalls.map(([url, init]) => [String(url), requestAuthorization(init)])).toEqual([
      ["https://api.github.com/repos/acme/app/tarball/main", "Bearer limited-token"],
      ["https://codeload.github.com/acme/app/tar.gz/main", undefined],
    ])
  })

  it("reads a single GitHub file through the contents API without downloading the archive", async () => {
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
      "docs/guide.md": "# Guide\n",
    })

    const docs = github({ repo: "acme/app", root: "docs" })

    await expect(docs.getItem("README.md", {
      signal: new AbortController().signal,
      rootDir: process.cwd(),
    })).resolves.toMatchObject({
      content: new TextEncoder().encode("# Docs\n"),
      key: "README.md",
    })

    const archiveCalls = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).startsWith("https://codeload.github.com/"))
    const contentsCalls = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes("/contents/docs/README.md"))
    expect(archiveCalls).toHaveLength(0)
    expect(contentsCalls).toHaveLength(1)
  })

  it("reads GitHub file metadata through the contents API without downloading the archive", async () => {
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
      "docs/guide.md": "# Guide\n",
    })

    const docs = github({ repo: "acme/app", root: "docs" })

    await expect(docs.getMeta?.("README.md", { signal: new AbortController().signal, rootDir: process.cwd() })).resolves.toEqual({
      ref: "latest-commit-sha",
      sha: "sha-docs/README.md",
    })

    const archiveCalls = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).startsWith("https://codeload.github.com/"))
    const contentsCalls = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes("/contents/docs/README.md"))
    expect(archiveCalls).toHaveLength(0)
    expect(contentsCalls).toHaveLength(1)
  })

  it("treats a GitHub directory as missing metadata and rejects it as an item", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request) => {
      const requestUrl = String(url)
      if (requestUrl.includes("/contents/docs/guide?ref=main")) return jsonResponse([{ path: "docs/guide/setup.md", sha: "sha-setup", type: "file" }])
      if (requestUrl.endsWith("/git/blobs/undefined")) return jsonResponse({ message: "Invalid sha" }, 422)
      throw new Error(`Unexpected GitHub request: ${requestUrl}`)
    }))

    const docs = github({ ref: "main", repo: "acme/app", root: "docs" })
    const ctx = { signal: new AbortController().signal, rootDir: process.cwd() }

    await expect(docs.getMeta?.("guide", ctx)).resolves.toBeUndefined()
    await expect(docs.getItem("guide", ctx)).rejects.toThrow("expected \"docs/guide\" to be a file")
  })

  it("caches GitHub metadata reads when provider cache is configured", async () => {
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
      "docs/guide.md": "# Guide\n",
    })

    const docs = github({ cache: { maxAge: 3600 }, repo: "acme/app", root: "docs" })

    await expect(docs.getMeta?.("README.md", { signal: new AbortController().signal, rootDir: process.cwd() })).resolves.toEqual({
      ref: "latest-commit-sha",
      sha: "sha-docs/README.md",
    })
    await expect(docs.getMeta?.("README.md", { signal: new AbortController().signal, rootDir: process.cwd() })).resolves.toEqual({
      ref: "latest-commit-sha",
      sha: "sha-docs/README.md",
    })

    const contentsCalls = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes("/contents/docs/README.md"))
    expect(contentsCalls).toHaveLength(1)
  })

  it("falls back to GitHub archive metadata when the contents API is rate limited", async () => {
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
    }, { apiStatus: 403 })

    const docs = github({ repo: "acme/app", root: "docs" })

    await expect(docs.getMeta?.("README.md", { rootDir: process.cwd() })).resolves.toEqual({
      ref: "main",
      sha: "main",
    })

    const archiveCalls = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).startsWith("https://codeload.github.com/"))
    expect(archiveCalls).toHaveLength(1)
  })

  describe.each([false, true])("metadata fallback cancellation with cache=%s", (cached) => {
    it.each(["metadata", "archive"])("keeps shared I/O running when one waiter cancels during %s", async (phase) => {
      let finishMetadata!: (response: Response) => void
      const metadataResponse = new Promise<Response>((resolve) => {
        finishMetadata = resolve
      })
      let finishArchive!: (response: Response) => void
      const archiveResponse = new Promise<Response>((resolve) => {
        finishArchive = resolve
      })
      let startMetadata!: () => void
      const metadataStarted = new Promise<void>((resolve) => {
        startMetadata = resolve
      })
      let startArchive!: () => void
      const archiveStarted = new Promise<void>((resolve) => {
        startArchive = resolve
      })
      const repo = `acme/metadata-cancellation-${cached}-${phase}`
      const requestSignals: (AbortSignal | null | undefined)[] = []
      const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        requestSignals.push(init?.signal)
        if (String(url).includes("/contents/")) {
          startMetadata()
          return await metadataResponse
        }
        if (isArchiveRequest(url)) {
          startArchive()
          return await archiveResponse
        }
        throw new Error(`Unexpected GitHub request: ${url}`)
      })
      vi.stubGlobal("fetch", fetch)
      const docs = github({ auth: false, cache: cached ? { maxAge: 3600 } : false, ref: "main", repo, root: "docs" })
      const canceled = new AbortController()
      const active = new AbortController()
      const canceledMetadata = docs.getMeta?.("README.md", { signal: canceled.signal, rootDir: process.cwd() })
      const activeMetadata = docs.getMeta?.("README.md", { signal: active.signal, rootDir: process.cwd() })
      await metadataStarted
      if (phase === "archive") {
        finishMetadata(jsonResponse({ message: "rate limited" }, 429))
        await archiveStarted
      }

      canceled.abort()
      await expect(canceledMetadata).rejects.toBe(canceled.signal.reason)
      if (phase === "metadata") finishMetadata(jsonResponse({ message: "rate limited" }, 429))
      await archiveStarted
      expect(requestSignals.every(signal => !signal?.aborted)).toBe(true)
      finishArchive(new Response(createTarGz({ "docs/README.md": "# Docs\n" })))

      await expect(activeMetadata).resolves.toEqual({ ref: "main", sha: "main" })
      expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
        `https://api.github.com/repos/${repo}/contents/docs/README.md?ref=main`,
        `https://codeload.github.com/${repo}/tar.gz/main`,
      ])
      expect(loadGitArchiveFiles).toHaveBeenCalledOnce()
      expect(loadGitArchiveFiles).toHaveBeenCalledWith(expect.objectContaining({ signal: undefined }))
    })
  })

  it.each(["file", "revision"])("cancels an in-flight nonshared %s request", async (operation) => {
    let startRequest!: () => void
    const started = new Promise<void>((resolve) => {
      startRequest = resolve
    })
    const aborted = vi.fn()
    const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const signal = init?.signal
      if (!signal) throw new Error("Missing caller signal")
      return await new Promise<Response>((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          aborted()
          reject(signal.reason)
        }, { once: true })
        startRequest()
      })
    })
    vi.stubGlobal("fetch", fetch)
    const docs = github({ auth: false, ref: "main", repo: "acme/app" })
    const controller = new AbortController()
    const ctx = { signal: controller.signal, rootDir: process.cwd() }
    const result = operation === "file" ? docs.getItem("README.md", ctx) : docs.resolveRevision?.(ctx)
    await started

    controller.abort()

    await expect(result).rejects.toBe(controller.signal.reason)
    expect(aborted).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledOnce()
  })

  it("does not hide invalid GitHub refs as missing metadata", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request) => {
      const requestUrl = String(url)
      if (requestUrl.includes("/contents/") || requestUrl.endsWith("/commits/missing-ref")) {
        return jsonResponse({ message: "not found" }, 404)
      }
      throw new Error(`Unexpected GitHub request: ${requestUrl}`)
    }))

    const docs = github({ ref: "missing-ref", repo: "acme/app", root: "docs" })

    await expect(docs.getMeta?.("README.md", { rootDir: process.cwd() }))
      .rejects.toThrow("could not access the repository or ref")
  })

  it("returns missing GitHub metadata from the abort-signal contents path after validating the ref", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request) => {
      const requestUrl = String(url)
      if (requestUrl.endsWith("/commits/main")) return jsonResponse({ sha: "latest-commit-sha" })
      if (requestUrl.includes("/contents/docs/missing.md")) return new Response("not found", { status: 404 })
      throw new Error(`Unexpected GitHub request: ${requestUrl}`)
    }))

    const docs = github({ ref: "main", repo: "acme/app", root: "docs" })

    await expect(docs.getMeta?.("missing.md", {
      signal: new AbortController().signal,
      rootDir: process.cwd(),
    })).resolves.toBeUndefined()

    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url))).toEqual([
      "https://api.github.com/repos/acme/app/contents/docs/missing.md?ref=main",
      "https://api.github.com/repos/acme/app/commits/main",
    ])
  })

  it("rejects invalid GitHub refs from the abort-signal metadata path", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request) => {
      const requestUrl = String(url)
      if (requestUrl.includes("/contents/docs/README.md")) return new Response("not found", { status: 404 })
      if (requestUrl.endsWith("/commits/missing-ref")) return new Response("not found", { status: 404 })
      throw new Error(`Unexpected GitHub request: ${requestUrl}`)
    }))

    const docs = github({ ref: "missing-ref", repo: "acme/app", root: "docs" })

    await expect(docs.getMeta?.("README.md", {
      signal: new AbortController().signal,
      rootDir: process.cwd(),
    })).rejects.toThrow("could not access the repository or ref")
  })

  it("reads non-ASCII paths from GitHub archive PAX headers", async () => {
    stubGitHubSource({
      "docs/café.md": "# Café\n",
    }, { apiStatus: 403 })

    registerSources({ docs: github({ repo: "acme/app", root: "docs" }) })

    await expect(useSource("docs").keys()).resolves.toEqual([undefined, ["café.md"]])
    await expect(useSource("docs").read("café.md" as any)).resolves.toEqual([undefined, "# Café\n"])
  })

  it("sends GitHub auth to the API tarball but not to the codeload redirect", async () => {
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
    })

    registerSources({ docs: github({ auth: () => "github-token", repo: "acme/app", root: "docs" }) })

    await expect(useSource("docs").keys()).resolves.toEqual([undefined, ["README.md"]])

    const archiveCalls = vi.mocked(fetch).mock.calls.filter(([url]) => isArchiveRequest(url))
    expect(archiveCalls.map(([url, init]) => [String(url), requestAuthorization(init)])).toEqual([
      ["https://api.github.com/repos/acme/app/tarball/latest-commit-sha", "Bearer github-token"],
      ["https://codeload.github.com/acme/app/legacy.tar.gz/latest-commit-sha?token=signed", undefined],
    ])
  })

  it("awaits async GitHub auth before requests", async () => {
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
    })

    registerSources({ docs: github({ auth: async () => "github-token", repo: "acme/app", root: "docs" }) })

    await expect(useSource("docs").keys()).resolves.toEqual([undefined, ["README.md"]])

    expect(vi.mocked(fetch).mock.calls.every(([url, init]) => String(url).startsWith("https://codeload.github.com/") || requestAuthorization(init) === "Bearer github-token")).toBe(true)
  })

  it.each([
    ["VITEHUB_GITHUB_TOKEN", "vitehub-token"],
    ["FORGES_GITHUB_TOKEN", "forges-token"],
  ])("reads Server Env %s when auth is omitted", async (name, token) => {
    vi.stubEnv(name, token)
    vi.stubEnv("GITHUB_TOKEN", "ignored-token")
    stubGitHubSource({ "README.md": "# Readme\n" })

    await expect(github({ ref: "main", repo: "acme/app" }).getKeys({ rootDir: process.cwd() })).resolves.toEqual(["README.md"])

    const tarballCall = vi.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith("/tarball/main"))
    expect(requestAuthorization(tarballCall?.[1])).toBe(`Bearer ${token}`)
  })

  it("prefers VITEHUB_GITHUB_TOKEN and ignores GITHUB_TOKEN", async () => {
    vi.stubEnv("VITEHUB_GITHUB_TOKEN", "vitehub-token")
    vi.stubEnv("FORGES_GITHUB_TOKEN", "forges-token")
    stubGitHubSource({ "README.md": "# Readme\n" })

    await github({ ref: "main", repo: "acme/app" }).getKeys({ rootDir: process.cwd() })
    vi.stubEnv("VITEHUB_GITHUB_TOKEN", undefined)
    vi.stubEnv("FORGES_GITHUB_TOKEN", undefined)
    vi.stubEnv("GITHUB_TOKEN", "ignored-token")
    await github({ ref: "main", repo: "acme/app" }).getKeys({ rootDir: process.cwd() })

    const archiveCalls = vi.mocked(fetch).mock.calls.filter(([url]) => isArchiveRequest(url))
    expect(archiveCalls.map(([url, init]) => [String(url), requestAuthorization(init)])).toEqual([
      ["https://api.github.com/repos/acme/app/tarball/main", "Bearer vitehub-token"],
      ["https://codeload.github.com/acme/app/legacy.tar.gz/main?token=signed", undefined],
      ["https://codeload.github.com/acme/app/tar.gz/main", undefined],
    ])
  })

  it("omits GitHub auth and Server Env when auth is explicitly false", async () => {
    vi.stubEnv("VITEHUB_GITHUB_TOKEN", "vitehub-token")
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
    }, { apiStatus: 403 })

    registerSources({ docs: github({ auth: false, repo: "acme/app", root: "docs" }) })

    await expect(useSource("docs").keys()).resolves.toEqual([undefined, ["README.md"]])

    expect(vi.mocked(fetch).mock.calls.every(([, init]) => requestAuthorization(init) === undefined)).toBe(true)
  })

  it("keys GitHub archive cache by the resolved auth token", async () => {
    let token = "first-token"
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const requestUrl = String(url)
      const authorization = requestAuthorization(init)

      if (requestUrl === "https://api.github.com/repos/acme/private") {
        return jsonResponse(repositoryResponse(requestUrl))
      }

      if (requestUrl.endsWith("/commits/main")) {
        return jsonResponse({ sha: authorization === "Bearer first-token" ? "first-commit" : "second-commit" })
      }

      if (isArchiveRequest(requestUrl)) {
        const file = authorization === "Bearer first-token" ? "first.md" : "second.md"
        return new Response(createTarGz({ [file]: `${file}\n` }))
      }

      throw new Error(`Unexpected GitHub request: ${requestUrl}`)
    }))

    registerSources({ docs: github({ auth: () => token, repo: "acme/private" }) })

    await expect(useSource("docs").keys()).resolves.toEqual([undefined, ["first.md"]])

    token = "second-token"

    await expect(useSource("docs").keys()).resolves.toEqual([undefined, ["second.md"]])

    const archiveCalls = vi.mocked(fetch).mock.calls.filter(([url]) => isArchiveRequest(url))
    expect(archiveCalls.map(([, init]) => requestAuthorization(init))).toEqual([
      "Bearer first-token",
      "Bearer second-token",
    ])
  })

  it("reuses the loaded GitHub archive entry for item content", async () => {
    const tokens = ["first-token", "second-token"]
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const requestUrl = String(url)
      const authorization = requestAuthorization(init)

      if (requestUrl === "https://api.github.com/repos/acme/private") {
        return jsonResponse(repositoryResponse(requestUrl))
      }

      if (requestUrl.endsWith("/commits/main")) {
        return jsonResponse({ sha: "first-commit" })
      }

      if (isArchiveRequest(requestUrl)) {
        expect(authorization).toBe("Bearer first-token")
        return new Response(createTarGz({ "first.md": "first\n" }))
      }

      throw new Error(`Unexpected GitHub request: ${requestUrl}`)
    }))

    registerSources({ github: github({ auth: () => tokens.shift(), repo: "acme/private" }) })

    await expect(useSource("github").read("first.md")).resolves.toEqual([undefined, "first\n"])

    const archiveCalls = vi.mocked(fetch).mock.calls.filter(([url]) => isArchiveRequest(url))
    expect(archiveCalls.map(([, init]) => requestAuthorization(init))).toEqual([
      "Bearer first-token",
    ])
    expect(tokens).toEqual(["second-token"])
  })

  it("reports gitMode only for executable GitHub archive entries", async () => {
    stubGitHubSource({ "metadata.xml": "<metadata />\n", "bin/server": "#!/bin/sh\n" }, { executable: ["bin/server"] })
    const source = github({ repo: "acme/app" })
    const items = await source.getItems?.({ rootDir: process.cwd() })
    expect(items?.find(item => item.key === "bin/server")?.metadata?.gitMode).toBe("100755")
    expect(items?.find(item => item.key === "metadata.xml")?.metadata?.gitMode).toBeUndefined()
  })

  it("dedupes cached GitHub archive reads", async () => {
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
    })

    registerSources({
      docs: github({
        cache: { maxAge: 3600 },
        repo: "acme/app",
        root: "docs",
      }),
    })

    const docs = useSource("docs")

    await expect(Promise.all([
      docs.read("README.md"),
      docs.read("README.md"),
    ])).resolves.toEqual([[undefined, "# Docs\n"], [undefined, "# Docs\n"]])

    const archiveCalls = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).startsWith("https://codeload.github.com/"))
    expect(archiveCalls).toHaveLength(1)
  })

  it("dedupes concurrent GitHub archive reads without provider cache", async () => {
    stubGitHubSource({
      "docs/README.md": "# Docs\n",
    })

    registerSources({
      docs: github({
        repo: "acme/app",
        root: "docs",
      }),
    })

    const docs = useSource("docs")

    await expect(Promise.all([
      docs.read("README.md"),
      docs.read("README.md"),
    ])).resolves.toEqual([[undefined, "# Docs\n"], [undefined, "# Docs\n"]])

    const archiveCalls = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).startsWith("https://codeload.github.com/"))
    expect(archiveCalls).toHaveLength(1)
  })

  it("does not cache completed GitHub archive reads without provider cache", async () => {
    const archives = [
      createTarGz({ "docs/README.md": "first\n" }),
      createTarGz({ "docs/README.md": "second\n" }),
    ]

    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request) => {
      const requestUrl = String(url)
      if (requestUrl.startsWith("https://codeload.github.com/")) {
        const archive = archives.shift()
        if (!archive) throw new Error("Unexpected extra GitHub archive request")
        return new Response(archive)
      }
      if (requestUrl.endsWith("/commits/main")) return jsonResponse({ sha: "revision-1" })
      throw new Error(`Unexpected GitHub request: ${requestUrl}`)
    }))

    registerSources({
      docs: github({
        ref: "main",
        repo: "acme/app",
        root: "docs",
      }),
    })

    const docs = useSource("docs")

    await expect(docs.read("README.md")).resolves.toEqual([undefined, "first\n"])
    await expect(docs.read("README.md")).resolves.toEqual([undefined, "second\n"])

    const archiveCalls = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).startsWith("https://codeload.github.com/"))
    expect(archiveCalls).toHaveLength(2)
  })

  it("lists only the keys of the Source among the paths that a compare changed", async () => {
    const modified = (filename: string, previous?: string) => ({ filename, status: previous ? "renamed" : "modified", ...previous ? { previous_filename: previous } : {} })
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request) => {
      const requestUrl = String(url)
      if (requestUrl.includes("/compare/a...b")) {
        return jsonResponse({
          status: "ahead",
          total_commits: 2,
          commits: [{ sha: "c1" }, { sha: "c2" }],
          files: [modified("docs/hello.md"), modified("docs/drafts/ignore.md"), modified("docs/image.png"), modified("docs/.vitehub/config.json"), modified("other/outside.md")],
        })
      }
      if (requestUrl.includes("/commits/c1?")) return jsonResponse({ files: [modified("docs/hello.md"), modified("docs/drafts/moved.md", "docs/kept.md")] })
      if (requestUrl.includes("/commits/c2?")) return jsonResponse({ files: [modified("docs/published.md", "docs/drafts/draft.md"), modified("docs/logo.svg")] })
      throw new Error(`Unexpected GitHub request: ${requestUrl}`)
    }))

    const docs = github({ ref: "main", repo: "acme/app", root: "docs", include: "**/*.md", ignore: "drafts/**" })

    expect((await docs.changes("a", "b"))?.toSorted()).toEqual(["hello.md", "kept.md", "published.md"])
  })

  it("lists only the keys of the Source among the files of a pull request on every page", async () => {
    const page = (filenames: string[]) => filenames.map(filename => ({ filename, status: "modified" }))
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request) => {
      const requestUrl = new URL(String(url))
      if (!requestUrl.pathname.endsWith("/pulls/7/files")) throw new Error(`Unexpected GitHub request: ${requestUrl}`)
      if (requestUrl.searchParams.get("page") === "1") return jsonResponse(page([...Array.from({ length: 98 }, (_, index) => `docs/drafts/${index}.md`), "docs/a.md", "docs/a.png"]))
      return jsonResponse([
        { filename: "docs/b.md", previous_filename: "docs/drafts/b.md", status: "renamed" },
        { filename: "docs/drafts/c.md", previous_filename: "docs/c.md", status: "renamed" },
        { filename: "docs/gone.md", status: "removed" },
        { filename: "docs/.vitehub/config.json", status: "modified" },
        { filename: "other/d.md", status: "added" },
      ])
    }))

    const docs = github({ ref: "main", repo: "acme/app", root: "docs", include: "**/*.md", ignore: "drafts/**" })

    expect(await docs.pullChanges(7)).toEqual(["a.md", "b.md"])
  })

  it("treats an empty configured ref like an omitted ref when resolving revisions and rate-limit fallbacks", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request) => {
      const requestUrl = String(url)
      if (requestUrl === "https://api.github.com/repos/acme/app") return jsonResponse(repositoryResponse(requestUrl, "trunk"))
      if (requestUrl === "https://api.github.com/repos/acme/app/commits/trunk") return jsonResponse({ sha: "trunk-sha" })
      throw new Error(`Unexpected GitHub request: ${requestUrl}`)
    }))

    const docs = github({ ref: "", repo: "acme/app" })
    await expect(docs.resolveRevision?.({ rootDir: process.cwd() })).resolves.toEqual({ id: "trunk-sha", immutable: true, ref: "trunk" })

    for (const status of [403, 429]) {
      vi.stubGlobal("fetch", vi.fn(async () => new Response("rate limited", { status })))
      await expect(docs.resolveRevision?.({ rootDir: process.cwd() })).resolves.toEqual({ id: "main", immutable: false, ref: "main" })
    }
  })

  it("indexes cached archive files by key with first-match parity for getItem and rate-limited getMeta", async () => {
    const first = new TextEncoder().encode("first")
    const second = new TextEncoder().encode("second")
    const other = new TextEncoder().encode("other")
    loadGitArchiveFiles.mockResolvedValue([
      { content: first, key: "docs/dup.md", path: "docs/dup.md", ref: "main", sha: "sha-1" },
      { content: second, key: "docs/dup.md", path: "docs/dup.md", ref: "main", sha: "sha-2" },
      { content: other, key: "docs/other.md", path: "docs/other.md", ref: "main", sha: "sha-3" },
    ])
    vi.stubGlobal("fetch", vi.fn(async () => new Response("rate limited", { status: 403 })))

    const docs = github({ cache: { maxAge: 3600 }, include: ["docs/**"], ref: "main", repo: "acme/app" })
    const ctx = { rootDir: process.cwd() }

    await expect(docs.getItem("docs/dup.md", ctx)).resolves.toMatchObject({ content: first, metadata: { sha: "sha-1" } })
    await expect(docs.getItem("docs/other.md", ctx)).resolves.toMatchObject({ content: other, metadata: { sha: "sha-3" } })
    await expect(docs.getItem("docs/missing.md", ctx)).rejects.toThrow("could not find")
    await expect(docs.getMeta?.("docs/dup.md", ctx)).resolves.toEqual({ ref: "main", sha: "sha-1" })
    await expect(docs.getMeta?.("docs/other.md", ctx)).resolves.toEqual({ ref: "main", sha: "sha-3" })
    expect(loadGitArchiveFiles).toHaveBeenCalledTimes(1)
  })
})
