import { Buffer } from "node:buffer"

import { fixtureFetch } from "forges/testing"
import { describe, expect, it } from "vitest"


import { BranchMovedError, forgeArchive, forgeBlob, readForgeArchive, forgeCommitFiles, forgeGitAuthHeader, forgeGitCredentials, forgeProvider } from "../src/index.ts"

function repo(provider: Awaited<ReturnType<typeof forgeProvider>>, owner: string, name: string) {
  return { forge: provider.forge, instance: provider.instance, owner, name }
}

const sha = "0123456789abcdef0123456789abcdef01234567"

describe("readForgeArchive", () => {
  it.each([NaN, Infinity, -1, 0.5])("rejects an invalid byte limit (%s) before making a request", async (maxBytes) => {
    const fixture = fixtureFetch([])
    const provider = await forgeProvider({ forge: "github", fetch: fixture.fetch as typeof fetch })

    await expect(readForgeArchive(provider, repo(provider, "acme", "app"), { ref: "main", maxBytes })).rejects.toMatchObject({
      code: "FORGE_ARCHIVE_LIMIT_INVALID",
      fix: expect.stringContaining("non-negative safe integer"),
    })
    expect(fixture.calls).toHaveLength(0)
  })

  it("rejects an unsupported forge before resolving the ref", async () => {
    const fixture = fixtureFetch([])
    const provider = await forgeProvider({ forge: "gitlab", fetch: fixture.fetch as typeof fetch })

    await expect(readForgeArchive(provider, repo(provider, "acme", "app"), { ref: "main" })).rejects.toMatchObject({ code: "FORGE_R0002" })
    expect(fixture.calls).toHaveLength(0)
  })

  it("resolves a branch to its commit and reads the archive of that commit", async () => {
    const fixture = fixtureFetch([
      {
        request: { method: "GET", url: "https://api.github.com/repos/acme/app/commits/feature%2Fdocs" },
        response: { status: 200, body: { sha } },
      },
      {
        request: { method: "GET", url: `https://api.github.com/repos/acme/app/tarball/${sha}` },
        response: { status: 200, headers: { "content-type": "application/x-gzip" }, body: Buffer.from("tarball-bytes").toString("base64"), encoding: "base64" },
      },
    ])
    const provider = await forgeProvider({ forge: "github", token: "secret", fetch: fixture.fetch as typeof fetch })

    const archive = await readForgeArchive(provider, repo(provider, "acme", "app"), { ref: "feature/docs" })

    expect(archive.commit).toBe(sha)
    expect(Buffer.from(archive.bytes).toString()).toBe("tarball-bytes")
    expect(fixture.calls.map(call => call.url)).toEqual([
      "https://api.github.com/repos/acme/app/commits/feature%2Fdocs",
      `https://api.github.com/repos/acme/app/tarball/${sha}`,
    ])
  })

  it("reads a full commit sha without resolving it", async () => {
    const fixture = fixtureFetch([
      {
        request: { method: "GET", url: `https://api.github.com/repos/acme/app/tarball/${sha}` },
        response: { status: 200, body: Buffer.from("pinned").toString("base64"), encoding: "base64" },
      },
    ])
    const provider = await forgeProvider({ forge: "github", token: "secret", fetch: fixture.fetch as typeof fetch })

    const archive = await readForgeArchive(provider, repo(provider, "acme", "app"), { ref: sha })

    expect(archive.commit).toBe(sha)
    expect(Buffer.from(archive.bytes).toString()).toBe("pinned")
    expect(fixture.calls).toHaveLength(1)
  })

  it("rejects with FORGE_ARCHIVE_TOO_LARGE when the archive is larger than maxBytes", async () => {
    const fixture = fixtureFetch([
      {
        request: { method: "GET", url: `https://api.github.com/repos/acme/app/tarball/${sha}` },
        response: { status: 200, body: Buffer.alloc(11).toString("base64"), encoding: "base64" },
      },
    ])
    const provider = await forgeProvider({ forge: "github", token: "secret", fetch: fixture.fetch as typeof fetch })

    await expect(readForgeArchive(provider, repo(provider, "acme", "app"), { ref: sha, maxBytes: 10 })).rejects.toMatchObject({
      code: "FORGE_ARCHIVE_TOO_LARGE",
      message: expect.stringContaining("acme/app"),
      fix: expect.stringContaining("maxBytes"),
    })
  })

  it("caps the archive at 64 MiB by default and stops the download", async () => {
    const chunk = new Uint8Array(1024 * 1024)
    let sent = 0
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent++
        controller.enqueue(chunk)
      },
      cancel() {
        cancelled = true
      },
    })
    const stream = (async () => new Response(body, { status: 200 })) as typeof fetch
    const provider = await forgeProvider({ forge: "github", token: "secret", fetch: stream })

    await expect(readForgeArchive(provider, repo(provider, "acme", "app"), { ref: sha })).rejects.toMatchObject({
      code: "FORGE_ARCHIVE_TOO_LARGE",
      message: expect.stringContaining("larger than 64 MiB"),
    })
    expect(sent).toBeLessThanOrEqual(66)
    expect(cancelled).toBe(true)
  })
})

describe("forgeArchive", () => {
  it("follows the GitHub tarball redirect without sending the token to codeload", async () => {
    const archive = Buffer.from("tarball-bytes")
    const fixture = fixtureFetch([
      {
        request: { method: "GET", url: "https://api.github.com/repos/acme/app/tarball/feature/docs" },
        response: { status: 302, headers: { location: "https://codeload.github.com/acme/app/legacy.tar.gz/refs/heads/feature/docs?token=signed" } },
      },
      {
        request: { method: "GET", url: "https://codeload.github.com/acme/app/legacy.tar.gz/refs/heads/feature/docs?token=signed" },
        response: { status: 200, headers: { "content-type": "application/x-gzip" }, body: archive.toString("base64"), encoding: "base64" },
      },
    ])
    const provider = await forgeProvider({ forge: "github", token: "secret", fetch: fixture.fetch as typeof fetch })

    const stream = await forgeArchive(provider, repo(provider, "acme", "app"), { ref: "feature/docs" })

    expect(Buffer.from(await new Response(stream).arrayBuffer())).toEqual(archive)
    expect(fixture.calls.map(call => [call.url, call.authorization])).toEqual([
      ["https://api.github.com/repos/acme/app/tarball/feature/docs", "Bearer secret"],
      ["https://codeload.github.com/acme/app/legacy.tar.gz/refs/heads/feature/docs?token=signed", undefined],
    ])
  })

  it("reads anonymous github.com archives from codeload so they do not use the API limit", async () => {
    const fixture = fixtureFetch([
      {
        request: { method: "GET", url: "https://codeload.github.com/acme/app/tar.gz/main" },
        response: { status: 200, body: Buffer.from("public").toString("base64"), encoding: "base64" },
      },
    ])
    const provider = await forgeProvider({ forge: "github", fetch: fixture.fetch as typeof fetch })

    const stream = await forgeArchive(provider, repo(provider, "acme", "app"), { ref: "main" })

    expect(Buffer.from(await new Response(stream).arrayBuffer()).toString()).toBe("public")
    expect(fixture.calls.map(call => [call.url, call.authorization])).toEqual([["https://codeload.github.com/acme/app/tar.gz/main", undefined]])
  })

  it("rejects with the Forge error status when the repository is missing", async () => {
    const fixture = fixtureFetch([
      {
        request: { method: "GET", url: "https://api.github.com/repos/acme/missing/tarball/main" },
        response: { status: 404, body: { message: "Not Found" } },
      },
    ])
    const provider = await forgeProvider({ forge: "github", token: "secret", fetch: fixture.fetch as typeof fetch })

    await expect(forgeArchive(provider, repo(provider, "acme", "missing"), { ref: "main" })).rejects.toMatchObject({ status: 404 })
  })

  it("rejects other Forges with FORGE_R0002", async () => {
    const fixture = fixtureFetch([])
    const provider = await forgeProvider({ forge: "gitlab", fetch: fixture.fetch as typeof fetch })

    await expect(forgeArchive(provider, repo(provider, "group", "app"), { ref: "main" })).rejects.toThrow("not supported for gitlab")
    expect(fixture.calls).toHaveLength(0)
  })
})

describe("forgeGitCredentials", () => {
  it.each([
    [{ forge: "github", repository: "acme/app", token: "t" }, { url: "https://github.com/acme/app.git", username: "x-access-token", password: "t" }],
    [{ forge: "github", baseUrl: "https://api.github.com", repository: "acme/app" }, { url: "https://github.com/acme/app.git" }],
    [{ forge: "github", baseUrl: "https://ghe.example.com/api/v3/", repository: "acme/app", token: "t" }, { url: "https://ghe.example.com/acme/app.git", username: "x-access-token", password: "t" }],
    [{ forge: "gitlab", repository: "group/sub/app", token: "t" }, { url: "https://gitlab.com/group/sub/app.git", username: "oauth2", password: "t" }],
    [{ forge: "gitlab", baseUrl: "https://git.example.com/gitlab/", repository: "group/app.git", token: "t" }, { url: "https://git.example.com/gitlab/group/app.git", username: "oauth2", password: "t" }],
    [{ forge: "forgejo", baseUrl: "https://forgejo.example.com", repository: "acme/app", token: "t" }, { url: "https://forgejo.example.com/acme/app.git", username: "oauth2", password: "t" }],
    [{ forge: "gitea", repository: "acme/app", token: "t" }, { url: "https://gitea.com/acme/app.git", username: "oauth2", password: "t" }],
  ] as const)("builds the remote for %o", (input, expected) => {
    expect(forgeGitCredentials(input)).toEqual(expected)
  })

  it.each(["app", "acme/", "../app", "acme/a pp", "acme/app?x"])("rejects repository %s with FORGE_R0003", (repository) => {
    expect(() => forgeGitCredentials({ forge: "github", repository })).toThrow("must be owner/name")
  })

  it("scopes the basic auth header to the remote", () => {
    const credentials = forgeGitCredentials({ forge: "github", repository: "acme/app", token: "secret" })

    expect(forgeGitAuthHeader(credentials)).toEqual({
      key: "http.https://github.com/acme/app.git.extraheader",
      value: `AUTHORIZATION: basic ${Buffer.from("x-access-token:secret").toString("base64")}`,
    })
    expect(forgeGitAuthHeader(forgeGitCredentials({ forge: "github", repository: "acme/app" }))).toBeUndefined()
  })
})


interface RecordedCall {
  body?: unknown
  method: string
  path: string
}

function githubRoutes(routes: Record<string, (call: RecordedCall) => Response>) {
  const calls: RecordedCall[] = []
  const fetch = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : undefined
    const call = { body, method: (init.method ?? "GET").toUpperCase(), path: url.pathname }
    calls.push(call)
    const route = routes[`${call.method} ${call.path}`]
    return route ? route(call) : Response.json({ message: "Not Found" }, { status: 404 })
  }
  return { calls, fetch: fetch as typeof globalThis.fetch }
}

const parentSha = "a".repeat(40)
const movedSha = "b".repeat(40)

describe("forgeBlob", () => {
  it("reads the bytes of a blob by its sha", async () => {
    const fake = githubRoutes({
      "GET /repos/acme/app/git/blobs/abc": () => Response.json({ content: Buffer.from("target.md").toString("base64"), encoding: "base64", sha: "abc" }),
    })
    const provider = await forgeProvider({ forge: "github", token: "secret", fetch: fake.fetch })

    const bytes = await forgeBlob(provider, repo(provider, "acme", "app"), "abc")

    expect(Buffer.from(bytes).toString()).toBe("target.md")
  })

  it("returns every byte value in an exact-sized Uint8Array", async () => {
    const expected = Uint8Array.from({ length: 256 }, (_, index) => index)
    const fake = githubRoutes({
      "GET /repos/acme/app/git/blobs/abc": () => Response.json({ content: Buffer.from(expected).toString("base64"), encoding: "base64", sha: "abc" }),
    })
    const provider = await forgeProvider({ forge: "github", fetch: fake.fetch })

    const bytes = await forgeBlob(provider, repo(provider, "acme", "app"), "abc")

    expect(bytes).toEqual(expected)
    expect(Buffer.isBuffer(bytes)).toBe(false)
    expect(bytes.byteOffset).toBe(0)
    expect(bytes.buffer.byteLength).toBe(expected.byteLength)
  })

  it("rejects a malformed blob response", async () => {
    const fake = githubRoutes({ "GET /repos/acme/app/git/blobs/abc": () => Response.json({ sha: "abc" }) })
    const provider = await forgeProvider({ forge: "github", token: "secret", fetch: fake.fetch })

    await expect(forgeBlob(provider, repo(provider, "acme", "app"), "abc")).rejects.toThrow("malformed blob abc")
  })

  it("accepts empty blobs and base64 response whitespace", async () => {
    const encoded = Buffer.from("target.md").toString("base64")
    const fake = githubRoutes({
      "GET /repos/acme/app/git/blobs/abc": () => Response.json({ content: ` ${encoded.slice(0, 4)}\n${encoded.slice(4)}\n`, encoding: "base64", sha: "abc" }),
    })
    const provider = await forgeProvider({ forge: "github", token: "secret", fetch: fake.fetch })
    await expect(forgeBlob(provider, repo(provider, "acme", "app"), "abc")).resolves.toEqual(Uint8Array.from(Buffer.from("target.md")))

    const empty = githubRoutes({ "GET /repos/acme/app/git/blobs/abc": () => Response.json({ content: "", encoding: "base64", sha: "abc" }) })
    const emptyProvider = await forgeProvider({ forge: "github", token: "secret", fetch: empty.fetch })
    await expect(forgeBlob(emptyProvider, repo(emptyProvider, "acme", "app"), "abc")).resolves.toEqual(new Uint8Array())
  })

  it.each([
    { content: "not-base64", encoding: "base64", sha: "abc" },
    { content: "AB==", encoding: "base64", sha: "abc" },
    { content: "TQ=", encoding: "base64", sha: "abc" },
    { content: "TQ===", encoding: "base64", sha: "abc" },
    { content: "T=Q=", encoding: "base64", sha: "abc" },
    { content: Buffer.from("target.md").toString("base64"), encoding: "base64", sha: "" },
  ])("rejects an invalid blob payload: %j", async (payload) => {
    const fake = githubRoutes({ "GET /repos/acme/app/git/blobs/abc": () => Response.json(payload) })
    const provider = await forgeProvider({ forge: "github", token: "secret", fetch: fake.fetch })

    await expect(forgeBlob(provider, repo(provider, "acme", "app"), "abc")).rejects.toThrow("malformed blob abc")
  })

  it("rejects other Forges with FORGE_R0004", async () => {
    const fake = githubRoutes({})
    const provider = await forgeProvider({ forge: "gitlab", fetch: fake.fetch })

    await expect(forgeBlob(provider, repo(provider, "group", "app"), "abc")).rejects.toThrow("not supported for gitlab")
    expect(fake.calls).toHaveLength(0)
  })
})

describe("forgeCommitFiles", () => {
  function commitRoutes(update: () => Response) {
    let blobs = 0
    return githubRoutes({
      [`GET /repos/acme/app/git/commits/${parentSha}`]: () => Response.json({ sha: parentSha, tree: { sha: "base-tree" } }),
      "POST /repos/acme/app/git/blobs": () => Response.json({ sha: `blob-${++blobs}` }, { status: 201 }),
      "POST /repos/acme/app/git/trees": () => Response.json({ sha: "new-tree" }, { status: 201 }),
      "POST /repos/acme/app/git/commits": () => Response.json({ sha: "new-commit" }, { status: 201 }),
      "PATCH /repos/acme/app/git/refs/heads/main": update,
      "GET /repos/acme/app/git/ref/heads/main": () => Response.json({ object: { sha: movedSha } }),
    })
  }

  it.each(["regular", "executable", "empty"])("preserves the token committer with an author (%s)", async (kind) => {
    const bot = { name: "App Bot", email: "bot@example.com" }
    const author = { name: "Ada", email: "ada@example.com" }
    const fake = githubRoutes({
      [`GET /repos/acme/app/git/commits/${parentSha}`]: () => Response.json({ tree: { sha: "base-tree" } }),
      "POST /repos/acme/app/git/blobs": () => Response.json({ sha: "blob" }),
      "POST /repos/acme/app/git/trees": () => Response.json({ sha: "tree" }),
      "POST /repos/acme/app/git/commits": (call) => {
        const body = call.body as { author?: typeof author, committer?: typeof bot }
        return Response.json({
          sha: body.author ? "authored-commit" : "default-commit",
          author: body.author ?? bot,
          committer: body.committer ?? body.author ?? bot,
        })
      },
      "PATCH /repos/acme/app/git/refs/heads/main": () => Response.json({}),
    })
    const provider = await forgeProvider({ forge: "github", token: "installation-token", fetch: fake.fetch })
    await forgeCommitFiles(provider, repo(provider, "acme", "app"), {
      branch: "main", expectedHead: parentSha, message: "edit", author,
      changes: kind === "empty" ? [] : [{ path: "a", content: "a", ...(kind === "executable" ? { mode: "100755" as const } : {}) }],
    })
    const writes = fake.calls.filter(call => call.method === "POST" && call.path.endsWith("/git/commits"))
    expect(writes.at(-1)?.body).toMatchObject({ author, committer: bot, parents: [parentSha], tree: "tree" })
    expect(fake.calls.find(call => call.method === "PATCH")?.body).toEqual({ force: false, sha: "authored-commit" })
  })

  it("uploads identical bytes once and preserves each path and mode in the tree", async () => {
    const fake = commitRoutes(() => Response.json({ object: { sha: "new-commit" } }))
    const provider = await forgeProvider({ forge: "github", token: "secret", fetch: fake.fetch })

    const sha = await forgeCommitFiles(provider, repo(provider, "acme", "app"), {
      branch: "main",
      changes: [
        { content: "target.md", mode: "120000", path: "link.md" },
        { content: Uint8Array.of(0, 255), path: "data.bin" },
        { content: null, path: "old.md" },
        { content: Buffer.from("target.md"), mode: "100755", path: "run" },
        { content: Uint8Array.of(0, 254), path: "other.bin" },
        { content: Uint8Array.of(0, 255), path: "copy.bin" },
      ],
      expectedHead: parentSha,
      message: "write files",
    })

    expect(sha).toBe("new-commit")
    expect(fake.calls.filter(call => call.path.endsWith("/git/blobs")).map(call => call.body)).toEqual([
      { content: Buffer.from("target.md").toString("base64"), encoding: "base64" },
      { content: "AP8=", encoding: "base64" },
      { content: "AP4=", encoding: "base64" },
    ])
    expect(fake.calls.find(call => call.method === "POST" && call.path.endsWith("/git/trees"))?.body).toEqual({
      base_tree: "base-tree",
      tree: [
        { mode: "120000", path: "link.md", sha: "blob-1", type: "blob" },
        { mode: "100644", path: "data.bin", sha: "blob-2", type: "blob" },
        { mode: "100644", path: "old.md", sha: null, type: "blob" },
        { mode: "100755", path: "run", sha: "blob-1", type: "blob" },
        { mode: "100644", path: "other.bin", sha: "blob-3", type: "blob" },
        { mode: "100644", path: "copy.bin", sha: "blob-2", type: "blob" },
      ],
    })
    expect(fake.calls.find(call => call.method === "PATCH")?.body).toEqual({ force: false, sha: "new-commit" })
  })

  it("creates an empty GitHub commit through the Git database", async () => {
    const fake = commitRoutes(() => Response.json({ object: { sha: "new-commit" } }))
    const provider = await forgeProvider({ forge: "github", token: "secret", fetch: fake.fetch })

    await expect(forgeCommitFiles(provider, repo(provider, "acme", "app"), {
      branch: "main",
      changes: [],
      expectedHead: parentSha,
      message: "empty revision",
    })).resolves.toBe("new-commit")
    expect(fake.calls.find(call => call.method === "POST" && call.path.endsWith("/git/trees"))?.body).toEqual({
      base_tree: "base-tree",
      tree: [],
    })
  })

  it("rejects with BranchMovedError when the branch moved", async () => {
    const fake = commitRoutes(() => Response.json({ message: "Update is not a fast forward" }, { status: 422 }))
    const provider = await forgeProvider({ forge: "github", token: "secret", fetch: fake.fetch })

    await expect(forgeCommitFiles(provider, repo(provider, "acme", "app"), {
      branch: "main",
      changes: [{ content: "#!/bin/sh\n", mode: "100755", path: "tool.sh" }],
      expectedHead: parentSha,
      message: "write tool",
    })).rejects.toBeInstanceOf(BranchMovedError)
  })

  it("inlines unique UTF-8 files under 1 MB and uploads binary, large, NUL, and shared blobs with bounded concurrency", async () => {
    let activeBlobs = 0
    let maxActiveBlobs = 0
    let blobCount = 0
    const fake = githubRoutes({
      [`GET /repos/acme/app/git/commits/${parentSha}`]: () => Response.json({ sha: parentSha, tree: { sha: "base-tree" } }),
      "POST /repos/acme/app/git/blobs": () => Response.json({ sha: `blob-${++blobCount}` }, { status: 201 }),
      "POST /repos/acme/app/git/trees": () => Response.json({ sha: "new-tree" }, { status: 201 }),
      "POST /repos/acme/app/git/commits": () => Response.json({ sha: "new-commit" }, { status: 201 }),
      "PATCH /repos/acme/app/git/refs/heads/main": () => Response.json({ object: { sha: "new-commit" } }),
    })
    const delayedFetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith("/git/blobs")) {
        activeBlobs++
        maxActiveBlobs = Math.max(maxActiveBlobs, activeBlobs)
        await new Promise(resolve => setTimeout(resolve, 10))
        activeBlobs--
      }
      return fake.fetch(input, init)
    }
    const provider = await forgeProvider({ forge: "github", token: "secret", fetch: delayedFetch })
    const largeText = "a".repeat(1024 * 1024)
    const binaries = Array.from({ length: 12 }, (_, index) => ({
      content: Uint8Array.of(index + 1, 255 - index),
      path: `bin/file-${index}.bin`,
    }))

    const sha = await forgeCommitFiles(provider, repo(provider, "acme", "app"), {
      branch: "main",
      changes: [
        { content: "export const ok = true\n", path: "src/ok.ts" },
        { content: "#!/bin/sh\necho hi\n", mode: "100755", path: "bin/run.sh" },
        { content: "../target.md", mode: "120000", path: "docs/link.md" },
        { content: "", path: "empty.txt" },
        { content: null, path: "removed.txt" },
        { content: "shared text", path: "shared-a.txt" },
        { content: "shared text", path: "shared-b.txt" },
        { content: "has\0nul", path: "nul.txt" },
        { content: largeText, path: "large.txt" },
        ...binaries,
      ],
      expectedHead: parentSha,
      message: "mixed commit",
    })

    expect(sha).toBe("new-commit")
    expect(maxActiveBlobs).toBeGreaterThan(1)
    expect(maxActiveBlobs).toBeLessThanOrEqual(8)
    expect(fake.calls.filter(call => call.path.endsWith("/git/blobs"))).toHaveLength(15)
    const treeBody = fake.calls.find(call => call.method === "POST" && call.path.endsWith("/git/trees"))?.body as { tree: Array<Record<string, unknown>> }
    expect(treeBody.tree.slice(0, 9)).toEqual([
      { content: "export const ok = true\n", mode: "100644", path: "src/ok.ts", type: "blob" },
      { content: "#!/bin/sh\necho hi\n", mode: "100755", path: "bin/run.sh", type: "blob" },
      { content: "../target.md", mode: "120000", path: "docs/link.md", type: "blob" },
      { content: "", mode: "100644", path: "empty.txt", type: "blob" },
      { mode: "100644", path: "removed.txt", sha: null, type: "blob" },
      { mode: "100644", path: "shared-a.txt", sha: "blob-1", type: "blob" },
      { mode: "100644", path: "shared-b.txt", sha: "blob-1", type: "blob" },
      { mode: "100644", path: "nul.txt", sha: "blob-2", type: "blob" },
      { mode: "100644", path: "large.txt", sha: "blob-3", type: "blob" },
    ])
  })

  it("rejects file modes on other Forges with FORGE_R0005", async () => {
    const fake = githubRoutes({})
    const provider = await forgeProvider({ forge: "gitlab", token: "secret", fetch: fake.fetch })

    await expect(forgeCommitFiles(provider, repo(provider, "group", "app"), {
      branch: "main",
      changes: [{ content: "target", mode: "120000", path: "link" }],
      message: "write link",
    })).rejects.toThrow("Git file modes are not supported for gitlab")
    expect(fake.calls).toHaveLength(0)
  })
})
