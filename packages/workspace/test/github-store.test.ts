import { createHash } from "node:crypto";
import { createTarGz } from "../../source/test/sources/fixtures/github.ts";
import { createFakeGitHub, fakeSha } from "./fake-github.ts";
import { checkGlobCwd, globCwdPaths } from "./glob-cwd-checks.ts";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearActiveCloudflareEnv, setActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env";
import { resolveGitHubWorkspaceRoot, splitGitHubRepository } from "../src/providers/github/shared.ts";

import type { WorkspaceDefinition } from "../src/core/types.ts";
import type { WorkspaceRevisionMaterializer } from "../src/storage/materialization.ts";

async function loadRevisionMaterializer(store: object): Promise<WorkspaceRevisionMaterializer> {
  const { resolveWorkspaceRevisionMaterializer } = await import("../src/storage/materialization.ts");
  const materializer = resolveWorkspaceRevisionMaterializer(store);
  if (!materializer) throw new Error("GitHub Store has no revision materializer.");
  return materializer;
}

const requests: Array<{ body?: Record<string, unknown>; headers: Headers; method: string; operation?: string; path: string; rawPath: string }> = []
let fake: ReturnType<typeof createFakeGitHub>
let refSha = fakeSha("base-sha")
let syncedRefSha = fakeSha("base-sha")
let remoteTree: Array<{ mode?: string; path: string; sha: string; size?: number; type: "blob" }> = []
let mirrorRefStatus = 404
let mirrorCreateStatus: number | undefined
let mainRefUpdateStatus: number | undefined
let mainRefUpdateMessage: string | undefined
let mainRefMoved = false
let malformedResponsePath: string | undefined
let malformedResponse: unknown
let archiveBytes = textBytes("archive")
const blobs = new Map<string, Uint8Array>()

function gitBlobSha(bytes: Uint8Array): string {
  return createHash("sha1").update(`blob ${bytes.byteLength}\0`).update(bytes).digest("hex")
}

function textBytes(content: string): Uint8Array {
  return new TextEncoder().encode(content)
}

function textSha(content: string): string {
  return gitBlobSha(textBytes(content))
}

function seedRemote(path: string, content: string, mode = "100644") {
  const bytes = textBytes(content)
  const sha = gitBlobSha(bytes)
  blobs.set(sha, bytes)
  remoteTree.push({ mode, path, sha, size: bytes.byteLength, type: "blob" })
}

function jsonResponse(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    headers: { "content-type": "application/json" },
    status,
  })
}

function syncFake() {
  const head = fake.head("main")
  if (head !== syncedRefSha) {
    refSha = head ?? refSha
    syncedRefSha = refSha
    remoteTree = fake.tree("main").map(entry => ({ ...entry, type: "blob" as const }))
  }
  const tree = remoteTree.map(entry => ({ mode: entry.mode ?? "100644", path: entry.path, sha: entry.sha, size: entry.size ?? blobs.get(entry.sha)?.byteLength ?? 0 }))
  for (const [sha, bytes] of blobs) fake.blobs.set(sha, bytes)
  fake.state.archive = archiveBytes
  if (refSha !== syncedRefSha || fake.head("main") === syncedRefSha && fake.tree("main").length !== tree.length) {
    fake.setBranch("main", refSha, tree)
    syncedRefSha = refSha
  }
}

beforeEach(() => {
  vi.resetModules()
  requests.length = 0
  fake = createFakeGitHub()
  fake.respond(request => request.path === malformedResponsePath ? jsonResponse(malformedResponse) : undefined)
  fake.respond(request => (request.path === "/repos/onmax/repo/git/ref/heads/mirror" || request.path === "/repos/onmax/repo/commits/heads/mirror") && mirrorRefStatus !== 404 && fake.head("mirror") === undefined
    ? new Response("missing mirror branch", { status: mirrorRefStatus, statusText: "Forbidden" })
    : undefined)
  refSha = fakeSha("base-sha")
  syncedRefSha = fakeSha("base-sha")
  remoteTree = []
  mirrorRefStatus = 404
  mirrorCreateStatus = undefined
  mainRefUpdateStatus = undefined
  mainRefUpdateMessage = undefined
  mainRefMoved = false
  malformedResponsePath = undefined
  malformedResponse = undefined
  archiveBytes = textBytes("archive")
  blobs.clear()
  vi.stubEnv("VITEHUB_GITHUB_TOKEN", "")
  vi.stubEnv("FORGES_GITHUB_TOKEN", "")

  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    syncFake()
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.pathname === "/repos/onmax/repo/git/refs" && (init.method || "GET").toUpperCase() === "POST" && mirrorCreateStatus) {
      return new Response("Reference already exists", { status: mirrorCreateStatus, statusText: "Conflict" })
    }
    if (url.pathname === "/graphql" && typeof init.body === "string" && init.body.includes("CreateCommitOnBranch")) {
      if (mainRefUpdateStatus === 409 && !mainRefMoved) {
        mainRefMoved = true
        fake.commit("main", {}, { sha: fakeSha("remote-move") })
      }
      if (mainRefUpdateStatus === 422) return new Response(JSON.stringify({ errors: [{ message: mainRefUpdateMessage || "Validation Failed" }] }), { headers: { "content-type": "application/json" }, status: 200 })
    }
    if (url.pathname === "/repos/onmax/repo/git/refs/heads/main" && (init.method || "GET").toUpperCase() === "PATCH" && mainRefUpdateStatus) {
      return new Response(mainRefUpdateMessage || "branch moved", { status: mainRefUpdateStatus, statusText: mainRefUpdateStatus === 422 ? "Unprocessable Entity" : "Conflict" })
    }
    const index = fake.requests.length
    const pending = fake.fetch(input, init)
    const request = fake.requests[index]
    if (request) requests.push(request)
    const response = await pending
    const head = fake.head("main")
    if (head && head !== syncedRefSha) {
      syncedRefSha = head
      refSha = head
      remoteTree = fake.tree("main").map(entry => ({ ...entry, type: "blob" as const }))
    }
    return response
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  clearActiveCloudflareEnv()
})

it("rejects GitHub Workspace roots that escape the repository", () => {
  expect(() => resolveGitHubWorkspaceRoot("../../outside", "docs")).toThrow("is not a relative path inside the Workspace root");
  expect(() => resolveGitHubWorkspaceRoot("workspaces/<workspace>/../outside", "docs")).toThrow("is not a relative path inside the Workspace root");
});

it.each([
  "owner", "owner/", "/repo", "owner/repo/extra", "owner//repo",
  "owner/repo\\..\\other", "owner/.", "owner/..", "../repo",
  "owner/%2e%2e", "owner/repo?ref=other", "owner/repo#other", "owner/repo\n", "owner/re po",
]) (
  "rejects malformed GitHub repository %j",
  repository => {
    expect(() => splitGitHubRepository(repository)).toThrow("requires a repository in owner/repo format");
  },
);

it.each(["owner/repo", "owner-name/.github", "Owner123/repo_name-1.2"]) (
  "accepts valid GitHub repository %j",
  repository => {
    const [owner, repo] = repository.split("/");
    expect(splitGitHubRepository(repository)).toEqual({ owner, repo });
  },
);

describe("GitHub workspace store", () => {
  it.each([
    {
      message: "commit",
      path: "/repos/onmax/repo/commits/heads/main",
      response: null,
    },
    ...[undefined, null, ""].map(sha => ({
      message: "tree",
      path: `/repos/onmax/repo/git/trees/${fakeSha("base-sha")}`,
      response: { tree: [{ path: ".vitehub/workspaces/docs/file.md", sha, type: "blob" }] },
    })),
  ])("rejects malformed successful GitHub $message responses", async ({ message, path, response }) => {
    malformedResponsePath = path;
    malformedResponse = response;
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore({
      driver: "github",
      repo: "onmax/repo",
      token: "token",
    }, "docs");

    await expect(store.list()).rejects.toMatchObject({
      code: "WORKSPACE_FAILED",
      message: expect.stringContaining(`GitHub workspace returned a malformed ${message} response`),
    });
  });

  it("rejects a truncated remote tree", async () => {
    fake.state.truncated = true
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts")
    const store = createGitHubWorkspaceStore({ driver: "github", repo: "onmax/repo", token: "token" }, "docs")
    await expect(store.list()).rejects.toThrow("could not compare the remote tree because GitHub returned a truncated tree")
  })

  it("matches glob patterns relative to cwd", async () => {
    for (const path of globCwdPaths) seedRemote(`.vitehub/workspaces/docs/${path}`, path);
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore({ driver: "github", repo: "onmax/repo", token: "token" }, "docs");
    await checkGlobCwd(store);
  });

  it("downloads symlink targets only for matching glob results", async () => {
    seedRemote(".vitehub/workspaces/docs/guides/link.md", "readme.txt", "120000");
    seedRemote(".vitehub/workspaces/docs/guides/link.txt", "other.txt", "120000");
    seedRemote(".vitehub/workspaces/docs/guides/nested/link.md", "../readme.txt", "120000");
    seedRemote(".vitehub/workspaces/docs/guides/readme.txt", "Docs");
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore({ driver: "github", repo: "onmax/repo", token: "token" }, "docs");

    await expect(store.glob("*.md", { cwd: "guides" })).resolves.toMatchObject([{
      path: "guides/link.md",
      type: "file",
      metadata: { gitMode: "120000", symlinkTarget: "readme.txt" },
    }]);
    expect(requests.filter(request => request.path.includes("/git/blobs/")).map(request => request.path))
      .toEqual([`/repos/onmax/repo/git/blobs/${textSha("readme.txt")}`]);
  });

  it("materializes a pinned full revision with one archive request and reuses it while unchanged", async () => {
    for (let index = 0; index < 856; index++) {
      seedRemote(`.vitehub/workspaces/docs/files/${index}.txt`, `${index}\n`);
    }
    seedRemote(".vitehub/workspaces/docs/CLAUDE.md", "files/0.txt", "120000");
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      { driver: "github", repo: "onmax/repo", token: "token" },
      "docs",
    );
    const materializer = await loadRevisionMaterializer(store);

    await expect(materializer.materializeRevision()).resolves.toMatchObject({
      archive: archiveBytes,
      files: 857,
      revision: fakeSha("base-sha"),
      root: ".vitehub/workspaces/docs",
    });
    await materializer.materializeRevision();
    await expect(materializer.materializeRevision({ paths: ["files/0.txt"] })).resolves.toMatchObject({
      files: 1,
      paths: ["files/0.txt"],
      revision: fakeSha("base-sha"),
    });
    await expect(materializer.materializeRevision({ paths: ["files/0.txt"] })).resolves.not.toHaveProperty("archive");
    await expect(store.diff()).resolves.toMatchObject({ entries: [] });

    expect(requests.filter(request => request.path === `/repos/onmax/repo/tarball/${fakeSha("base-sha")}`)).toHaveLength(1);
    expect(requests.filter(request => request.path.startsWith("/repos/onmax/repo/git/blobs/"))).toHaveLength(0);
  });

  it("coalesces concurrent first materializations of one revision archive", async () => {
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      { driver: "github", repo: "onmax/repo", token: "token" },
      "docs",
    );
    const materializer = await loadRevisionMaterializer(store);

    const results = await Promise.all([
      materializer.materializeRevision(),
      materializer.materializeRevision(),
      materializer.materializeRevision(),
    ]);

    expect(results).toHaveLength(3);
    expect(results).toEqual(expect.arrayContaining([
      expect.objectContaining({ archive: archiveBytes, revision: fakeSha("base-sha") }),
    ]));
    expect(requests.filter(request => request.path === `/repos/onmax/repo/tarball/${fakeSha("base-sha")}`)).toHaveLength(1);
  });

  it("keeps a pinned archive after a host transfers its buffer", async () => {
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore({ driver: "github", repo: "onmax/repo", token: "token" }, "docs");
    const materializer = await loadRevisionMaterializer(store);
    const first = await materializer.materializeRevision();
    const archive = first.archive!;
    if (!(archive.buffer instanceof ArrayBuffer)) throw new Error("Expected a transferable archive buffer.");
    structuredClone(archive, { transfer: [archive.buffer] });

    const second = await materializer.materializeRevision();
    expect(second.archive).toEqual(archiveBytes);
    expect(requests.filter(request => request.path === `/repos/onmax/repo/tarball/${fakeSha("base-sha")}`)).toHaveLength(1);
  });

  it("keeps the Session archive when history preloads an older revision", async () => {
    const root = ".vitehub/workspaces/docs";
    const paths = Array.from({ length: 9 }, (_, index) => `files/${index}.txt`);
    const files = Object.fromEntries(paths.map(path => [`${root}/${path}`, path]));
    const older = fake.commit("main", files);
    const head = fake.commit("main", { [`${root}/head.txt`]: "new" });
    const olderTarball = `/repos/onmax/repo/tarball/${older}`;
    const olderArchive = createTarGz(
      Object.fromEntries(Object.entries(files).map(([path, content]) => [path, textBytes(content)])),
      "onmax-repo/",
    );
    fake.respond(request => request.path === olderTarball ? new Response(olderArchive) : undefined);
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore({ driver: "github", repo: "onmax/repo", token: "token" }, "docs");
    const materializer = await loadRevisionMaterializer(store);

    await expect(materializer.materializeRevision()).resolves.toMatchObject({ archive: archiveBytes, revision: head });
    const history = await store.history!.open(older);
    await history.preload!(paths);
    await expect(materializer.materializeRevision()).resolves.toMatchObject({ archive: archiveBytes, revision: head });

    const headTarball = `/repos/onmax/repo/tarball/${head}`;
    expect(requests.map(request => request.path).filter(path => path.startsWith("/repos/onmax/repo/tarball/")))
      .toEqual([headTarball, olderTarball]);
  });

  it("lets callers cancel revision resolution while the GitHub request continues", async () => {
    const abort = new AbortController();
    vi.mocked(fetch).mockImplementationOnce(async () => await new Promise<Response>(() => {}));
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      { driver: "github", repo: "onmax/repo", token: "token" },
      "docs",
    );
    const materializer = await loadRevisionMaterializer(store);

    const resolution = materializer.materializeRevision({ abortSignal: abort.signal });
    abort.abort();

    await expect(resolution).rejects.toMatchObject({ name: "AbortError" });
  });

  it("retries transient pinned archive reads within a bounded attempt count", async () => {
    fake.state.archiveFailures = 2;
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      { driver: "github", repo: "onmax/repo", token: "token" },
      "docs",
    );

    await expect((await loadRevisionMaterializer(store)).materializeRevision()).resolves.toMatchObject({
      revision: fakeSha("base-sha"),
    });
    expect(requests.filter(request => request.path === `/repos/onmax/repo/tarball/${fakeSha("base-sha")}`)).toHaveLength(3);
  });

  it("falls back to the current Store state when it has staged writes", async () => {
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      { driver: "github", repo: "onmax/repo", token: "token" },
      "docs",
    );
    await store.writeFile("staged.txt", { content: "staged", path: "staged.txt" });

    await expect((await loadRevisionMaterializer(store)).materializeRevision())
      .resolves.toMatchObject({ files: 0, revision: fakeSha("base-sha") });
    await expect(store.readFile("staged.txt")).resolves.toMatchObject({ content: textBytes("staged") });
    expect(requests.filter(request => request.path.includes("/tarball/"))).toHaveLength(0);
  });

  it("does not retry GitHub writes", async () => {
    const fetchMock = vi.mocked(fetch);
    const calls = fetchMock.mock.calls.length;
    fetchMock.mockResolvedValueOnce(new Response("retry", { status: 503 }));
    const { requestGitHub } = await import("../src/providers/github/shared.ts");

    await expect(requestGitHub("https://api.github.com/write", { method: "POST" }))
      .resolves.toMatchObject({ status: 503 });
    expect(fetchMock.mock.calls).toHaveLength(calls + 1);
  });

  it("retains immutable blob bytes when a branch moves without changing the blob", async () => {
    seedRemote(".vitehub/workspaces/docs/README.md", "same\n");
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      { driver: "github", repo: "onmax/repo", token: "token" },
      "docs",
    );

    await store.readFile("README.md");
    refSha = fakeSha("next-sha");
    requests.length = 0;
    await store.list();
    requests.length = 0;
    await store.readFile("README.md");

    expect(requests).toEqual([]);
  });

  it.each([
    ["VITEHUB", {
      VITEHUB_WORKSPACE_GITHUB_BRANCH: "release",
      VITEHUB_WORKSPACE_GITHUB_REPOSITORY: "onmax/repo",
      VITEHUB_WORKSPACE_GITHUB_ROOT: "state/<workspace>",
      VITEHUB_GITHUB_TOKEN: "binding-token",
    }],
    ["FORGES", {
      VITEHUB_WORKSPACE_GITHUB_BRANCH: "release",
      VITEHUB_WORKSPACE_GITHUB_REPOSITORY: "onmax/repo",
      VITEHUB_WORKSPACE_GITHUB_ROOT: "state/<workspace>",
      FORGES_GITHUB_TOKEN: "binding-token",
    }],
  ] as const)("resolves %s active Cloudflare binding aliases", async (_label, bindings) => {
    setActiveCloudflareEnv(bindings);
    const {
      resolveGitHubBranchOption,
      resolveGitHubRepositoryOption,
      resolveGitHubRootOption,
      resolveGitHubTokenOption,
    } = await import("../src/providers/github/shared.ts");
    const options = {
      branch: () => undefined,
      repo: () => undefined,
      root: () => undefined,
      token: () => undefined,
    };

    expect(resolveGitHubRepositoryOption(options, {})).toBe("onmax/repo");
    expect(resolveGitHubBranchOption(options, {})).toBe("release");
    expect(resolveGitHubRootOption(options, "docs", {})).toBe("state/docs");
    expect(resolveGitHubTokenOption(options, {})).toBe("binding-token");
  });

  it("trims active Cloudflare bindings and falls through a blank token", async () => {
    setActiveCloudflareEnv({
      VITEHUB_WORKSPACE_GITHUB_BRANCH: " release ",
      VITEHUB_WORKSPACE_GITHUB_REPOSITORY: " onmax/repo ",
      VITEHUB_WORKSPACE_GITHUB_ROOT: " state/<workspace> ",
      VITEHUB_GITHUB_TOKEN: " ",
      FORGES_GITHUB_TOKEN: " binding-token ",
    });
    const {
      resolveGitHubBranchOption,
      resolveGitHubRepositoryOption,
      resolveGitHubRootOption,
      resolveGitHubTokenOption,
    } = await import("../src/providers/github/shared.ts");
    const options = {
      branch: () => undefined,
      repo: () => undefined,
      root: () => undefined,
      token: () => undefined,
    };

    expect(resolveGitHubRepositoryOption(options, {})).toBe("onmax/repo");
    expect(resolveGitHubBranchOption(options, {})).toBe("release");
    expect(resolveGitHubRootOption(options, "docs", {})).toBe("state/docs");
    expect(resolveGitHubTokenOption(options, {})).toBe("binding-token");
  });

  it.each(["********", "<redacted>", "[redacted]"])(
    "falls back to env credentials for masked token %s",
    async (maskedToken) => {
      process.env.FORGES_GITHUB_TOKEN = "env-token";
      const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
      const store = createGitHubWorkspaceStore(
        {
          driver: "github",
          repo: "onmax/repo",
          root: ".vitehub/workspaces/<workspace>",
          token: maskedToken,
        },
        "docs",
      );

      await expect(store.list("", { recursive: true })).resolves.toEqual([]);

      expect(requests[0]?.headers.get("authorization")).toBe("Bearer env-token");
    },
  );

  it.each(["********", "<redacted>", "[redacted]"])(
    "falls back to env credentials for masked active binding %s",
    async (maskedToken) => {
      process.env.FORGES_GITHUB_TOKEN = "env-token";
      setActiveCloudflareEnv({ VITEHUB_GITHUB_TOKEN: maskedToken });
      const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
      const store = createGitHubWorkspaceStore(
        {
          driver: "github",
          repo: "onmax/repo",
          root: ".vitehub/workspaces/<workspace>",
        },
        "docs",
      );

      await expect(store.list("", { recursive: true })).resolves.toEqual([]);

      expect(requests[0]?.headers.get("authorization")).toBe("Bearer env-token");
    },
  );

  it("falls through masked active binding aliases", async () => {
    process.env.FORGES_GITHUB_TOKEN = "env-token";
    setActiveCloudflareEnv({
      VITEHUB_GITHUB_TOKEN: "binding-token",
      FORGES_GITHUB_TOKEN: "********",
    });
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        driver: "github",
        repo: "onmax/repo",
        root: ".vitehub/workspaces/<workspace>",
      },
      "docs",
    );

    await expect(store.list("", { recursive: true })).resolves.toEqual([]);

    expect(requests[0]?.headers.get("authorization")).toBe("Bearer binding-token");
  });

  it("uses lazy options preserved by runtime GitHub store normalization", async () => {
    const { normalizeWorkspaceStoreOptions } = await import("../src/config.ts");
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const normalized = normalizeWorkspaceStoreOptions(
      {
        driver: "github",
        repo: () => "onmax/repo",
        root: () => ".vitehub/workspaces/<workspace>",
        token: () => "callback-token",
      },
      { env: {}, runtime: true },
    );
    if (!normalized || normalized.driver !== "github") throw new Error("Expected GitHub workspace store options.");
    const store = createGitHubWorkspaceStore(normalized, "docs");

    await expect(store.list("", { recursive: true })).resolves.toEqual([]);

    expect(requests[0]?.headers.get("authorization")).toBe("Bearer callback-token");
  });

  it("falls back from blank lazy options to active Cloudflare bindings", async () => {
    seedRemote("state/docs/data/existing.json", '{"ok":true}\n');
    setActiveCloudflareEnv({
      VITEHUB_WORKSPACE_GITHUB_BRANCH: "main",
      VITEHUB_WORKSPACE_GITHUB_REPOSITORY: "onmax/repo",
      VITEHUB_WORKSPACE_GITHUB_ROOT: "state/<workspace>",
      FORGES_GITHUB_TOKEN: "binding-token",
    });
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        branch: () => " ",
        driver: "github",
        repo: () => " ",
        root: () => " ",
        token: () => " ",
      },
      "docs",
    );

    await expect(store.readFile("data/existing.json")).resolves.toMatchObject({
      content: textBytes('{"ok":true}\n'),
    });
    expect(requests[0]?.headers.get("authorization")).toBe("Bearer binding-token");
  });

  it("hides reserved case variants from listings and snapshots", async () => {
    for (const path of [".vitehub/private.json", ".VITEHUB/private.json", ".ViteHub/private.json"]) {
      seedRemote(`.vitehub/workspaces/docs/${path}`, "{}");
    }
    seedRemote(".vitehub/workspaces/docs/visible.txt", "visible");
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore({
      driver: "github", repo: "onmax/repo", token: "token",
      root: ".vitehub/workspaces/<workspace>",
    }, "docs");

    for (const options of [{}, { recursive: true }]) {
      expect((await store.list("", options)).map(entry => entry.path)).toEqual(["visible.txt"]);
    }
    expect(Object.keys((await store.snapshot()).entries)).toEqual(["visible.txt"]);
  });

  it("reads, lists, stats, writes, snapshots, and persists metadata through GitHub", async () => {
    seedRemote(".vitehub/workspaces/docs/data/existing.json", '{"ok":true}\n');
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        driver: "github",
        repo: "onmax/repo",
        root: ".vitehub/workspaces/<workspace>",
        token: "token",
      },
      "docs",
    );

    await expect(store.readFile("data/existing.json")).resolves.toMatchObject({
      content: textBytes('{"ok":true}\n'),
      path: "data/existing.json",
    });
    expect(requests.find(request => request.path === `/repos/onmax/repo/git/blobs/${textSha('{"ok":true}\n')}`))
      .toMatchObject({ headers: expect.any(Headers), method: "GET" });
    await expect(store.list("", { recursive: true })).resolves.toEqual([
      expect.objectContaining({ path: "data", type: "directory" }),
      expect.objectContaining({
        digest: textSha('{"ok":true}\n'),
        path: "data/existing.json",
        type: "file",
      }),
    ]);
    await expect(store.stat("data/existing.json")).resolves.toMatchObject({
      digest: textSha('{"ok":true}\n'),
      path: "data/existing.json",
      type: "file",
    });

    await store.writeFile("tasks/todo.md", {
      path: "tasks/todo.md",
      content: "ship it\n",
      mediaType: "text/markdown",
      metadata: { source: "agent" },
    });
    await expect(store.glob("**/*.{md,json}")).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "data/existing.json", type: "file" }),
      expect.objectContaining({ path: "tasks/todo.md", type: "file" }),
    ]));
    await store.setMeta!("loader", { digest: "abc" });

    const snapshot = await store.snapshot({ name: "sync workspace" });
    expect(snapshot.id).toBe(fakeSha("commit-sha-1"));
    expect(await store.getMeta!("loader")).toEqual({ digest: "abc" });
    expect(fake.commitInputs()[0]).toMatchObject({
      expectedHeadOid: fakeSha("base-sha"),
      fileChanges: {
        additions: expect.arrayContaining([
          { path: ".vitehub/workspaces/docs/tasks/todo.md", contents: Buffer.from("ship it\n").toString("base64") },
          {
            path: ".vitehub/workspaces/docs/.vitehub/file-metadata/tasks%2Ftodo.md.json",
            contents: Buffer.from('{"mediaType":"text/markdown","metadata":{"source":"agent"}}').toString("base64"),
          },
          { path: ".vitehub/workspaces/docs/.vitehub/meta/loader.json", contents: Buffer.from('{"digest":"abc"}').toString("base64") },
        ]),
      },
      message: { headline: "sync workspace" },
    })

    const freshStore = createGitHubWorkspaceStore(
      {
        driver: "github",
        repo: "onmax/repo",
        root: ".vitehub/workspaces/<workspace>",
        token: "token",
      },
      "docs",
    );
    await expect(freshStore.getMeta!("loader")).resolves.toEqual({ digest: "abc" });
    await expect(freshStore.readFile("tasks/todo.md")).resolves.toMatchObject({
      mediaType: "text/markdown",
      metadata: { source: "agent" },
    });
    await expect(freshStore.list("tasks", { recursive: true })).resolves.toEqual([
      expect.objectContaining({ mediaType: "text/markdown", metadata: { source: "agent" }, path: "tasks/todo.md" }),
    ]);
    await expect(freshStore.stat("tasks/todo.md")).resolves.toMatchObject({
      mediaType: "text/markdown",
      metadata: { source: "agent" },
    });
  });

  it("removes metadata set to undefined and reads an empty metadata file as absent", async () => {
    seedRemote(".vitehub/workspaces/docs/.vitehub/meta/legacy.json", "");
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const options = { driver: "github" as const, repo: "onmax/repo", root: ".vitehub/workspaces/<workspace>", token: "token" };
    const store = createGitHubWorkspaceStore(options, "docs");
    await expect(store.getMeta!("legacy")).resolves.toBeUndefined();

    await store.setMeta!("recovery", { digest: "abc" });
    await store.snapshot({ name: "save recovery" });
    await store.setMeta!("recovery", undefined);
    await expect(store.getMeta!("recovery")).resolves.toBeUndefined();
    await store.snapshot({ name: "clear recovery" });
    expect(fake.tree("main").map(entry => entry.path)).not.toContain(".vitehub/workspaces/docs/.vitehub/meta/recovery.json");

    await expect(createGitHubWorkspaceStore(options, "docs").getMeta!("recovery")).resolves.toBeUndefined();
  });

  it("commits metadata-only updates and removes their sidecars", async () => {
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore({
      driver: "github",
      repo: "onmax/repo",
      root: ".vitehub/workspaces/<workspace>",
      token: "token",
    }, "docs");

    await store.writeFile("notes.md", {
      path: "notes.md",
      content: "notes\n",
      metadata: { source: "one" },
    });
    await store.snapshot({ name: "add notes metadata" });
    await store.writeFile("notes.md", {
      path: "notes.md",
      content: "notes\n",
      metadata: { source: "two" },
    });
    await store.snapshot({ name: "update notes metadata" });
    expect(fake.commitInputs().at(-1)?.fileChanges.additions).toContainEqual({
      path: ".vitehub/workspaces/docs/.vitehub/file-metadata/notes.md.json",
      contents: Buffer.from('{"metadata":{"source":"two"}}').toString("base64"),
    });

    await store.writeFile("notes.md", { path: "notes.md", content: "notes\n" });
    await store.snapshot({ name: "remove notes metadata" });
    expect(fake.commitInputs().at(-1)?.fileChanges.deletions).toContainEqual({
      path: ".vitehub/workspaces/docs/.vitehub/file-metadata/notes.md.json",
    });
  });

  it("persists sidecars for suffix-related and escaped paths without tree collisions", async () => {
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const options = { driver: "github" as const, repo: "onmax/repo", root: "/", token: "token" };
    const store = createGitHubWorkspaceStore(options, "docs");
    const paths = ["a", "a.json/b", "x%2Fy", "x/y", "café.txt"];
    for (const path of paths) {
      await store.writeFile(path, { path, content: path, metadata: { label: path } });
    }
    await store.snapshot();
    const sidecars = remoteTree.filter(entry => entry.path.includes("/file-metadata/"));
    expect(sidecars).toHaveLength(paths.length);
    for (const entry of sidecars) {
      expect(sidecars.some(other => other.path.startsWith(`${entry.path}/`))).toBe(false);
    }
    const reopened = createGitHubWorkspaceStore(options, "docs");
    for (const path of paths) {
      await expect(reopened.readFile(path)).resolves.toMatchObject({ metadata: { label: path } });
    }
  });

  it("keeps Git-owned attributes authoritative on load and rebase", async () => {
    seedRemote("target", "current target");
    seedRemote("link", "target", "120000");
    seedRemote(".vitehub/file-metadata/link.json", JSON.stringify({
      metadata: { gitMode: "100644", symlinkTarget: "stale", label: "portable" },
    }));
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const options = { driver: "github" as const, repo: "onmax/repo", root: "/", token: "token" };
    const store = createGitHubWorkspaceStore(options, "docs");
    await expect(store.readFile("link")).resolves.toMatchObject({
      content: textBytes("current target"),
      metadata: { gitMode: "120000", symlinkTarget: "target", label: "portable" },
    });
    refSha = fakeSha("retargeted");
    remoteTree = remoteTree.filter(entry => entry.path !== "link");
    seedRemote("next", "new target");
    seedRemote("link", "next", "120000");
    await store.rebase?.({ takeRemote: ["link"] });
    const file = await store.readFile("link");
    expect(file).toMatchObject({
      content: textBytes("new target"),
      metadata: { gitMode: "120000", symlinkTarget: "next", label: "portable" },
    });
    await store.writeFile("link", file!);
    await store.snapshot();
    const sidecar = remoteTree.find(entry => entry.path === ".vitehub/file-metadata/link.json")!;
    expect(JSON.parse(new TextDecoder().decode(fake.blobs.get(sidecar.sha)))).toEqual({
      metadata: { label: "portable" },
    });
  });

  it("creates a missing branch from the default branch before using non-forced updates", async () => {
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        branch: "mirror",
        driver: "github",
        repo: "onmax/repo",
        root: ".vitehub/workspaces/<workspace>",
        token: "token",
      },
      "docs",
    );

    await store.writeFile("tasks/first.md", { path: "tasks/first.md", content: "first\n" });
    await store.snapshot({ name: "first publish" });

    expect(requests.map(request => request.path)).toEqual(expect.arrayContaining([
      "/repos/onmax/repo/commits/heads/mirror",
      "/repos/onmax/repo",
      "/repos/onmax/repo/commits/heads/main",
      "/repos/onmax/repo/git/refs",
      "/graphql",
    ]));
    expect(fake.commitInputs()[0]).toMatchObject({ branch: { branchName: "mirror" }, expectedHeadOid: fakeSha("base-sha") });

    requests.length = 0;
    await store.writeFile("tasks/second.md", { path: "tasks/second.md", content: "second\n" });
    await store.snapshot({ name: "second publish" });

    expect(fake.commitInputs().at(-1)).toMatchObject({ branch: { branchName: "mirror" }, expectedHeadOid: fakeSha("commit-sha-1") });
    expect(requests.some(request => request.path === "/repos/onmax/repo/git/refs" && request.method === "POST")).toBe(false);
  });

  it("encodes branch ref segments before constructing GitHub API paths", async () => {
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        branch: "feature?audio#draft",
        driver: "github",
        repo: "onmax/repo",
        token: "token",
      },
      "docs",
    );

    await expect(store.list()).resolves.toEqual([]);
    expect(requests[0]?.path).toBe(
      "/repos/onmax/repo/commits/heads/feature?audio#draft",
    );
  });

  it("does not treat non-404 branch failures as missing", async () => {
    mirrorRefStatus = 403;
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        branch: "mirror",
        driver: "github",
        repo: "onmax/repo",
        token: "token",
      },
      "docs",
    );

    await expect(store.list()).rejects.toMatchObject({
      code: "WORKSPACE_FAILED",
      message: expect.stringContaining("[vitehub] GitHub workspace request failed for onmax/repo"),
    });
    expect(requests.map(request => request.path)).toEqual([
      "/repos/onmax/repo/commits/heads/mirror",
    ]);
  });

  it("loads the branch again on the next call after a failed load", async () => {
    seedRemote(".vitehub/workspaces/docs/README.md", "# Docs");
    malformedResponsePath = "/repos/onmax/repo/commits/heads/main";
    malformedResponse = null;
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore({
      driver: "github",
      repo: "onmax/repo",
      token: "token",
    }, "docs");

    await expect(store.list()).rejects.toMatchObject({ code: "WORKSPACE_FAILED" });
    malformedResponsePath = undefined;
    await expect(store.list()).resolves.toMatchObject([{ path: "README.md" }]);
  });

  it("loads many private files from one branch snapshot with one blob request per file", async () => {
    for (let index = 0; index < 756; index++) {
      seedRemote(`.vitehub/workspaces/docs/data/file-${index}.txt`, `file ${index}\n`);
    }
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        driver: "github",
        repo: "onmax/repo",
        root: ".vitehub/workspaces/<workspace>",
        token: "token",
      },
      "docs",
    );

    const entries = await store.list("", { recursive: true });
    await Promise.all(entries.filter(entry => entry.type === "file").map(entry => store.readFile(entry.path)));

    expect(requests.filter(request => request.path.startsWith("/repos/"))).toHaveLength(758);
    expect(requests.filter(request => request.path.includes("/git/blobs/"))).toHaveLength(756);
    expect(requests.filter(request => request.path.includes("/contents/"))).toEqual([]);
    expect(requests.find(request => request.path.endsWith(`/git/blobs/${textSha("file 0\n")}`))?.headers.get("authorization"))
      .toBe("Bearer token");
  });

  it("reads files by the blob sha of the loaded commit and shapes failures", async () => {
    seedRemote(".vitehub/workspaces/docs/data/a #%å.txt", "content\n");
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        driver: "github",
        repo: "onmax/repo",
        root: ".vitehub/workspaces/<workspace>",
        token: "token",
      },
      "docs",
    );

    await expect(store.readFile("data/a #%å.txt")).resolves.toMatchObject({ content: textBytes("content\n") });
    expect(requests.at(-1)?.rawPath).toBe(`/repos/onmax/repo/git/blobs/${textSha("content\n")}`);

    const missingStore = createGitHubWorkspaceStore(
      { driver: "github", repo: "onmax/repo", token: "token" },
      "docs",
    );
    seedRemote(".vitehub/workspaces/docs/missing.txt", "missing\n");
    await missingStore.list();
    blobs.delete(textSha("missing\n"));
    fake.blobs.delete(textSha("missing\n"));
    await expect(missingStore.readFile("missing.txt")).rejects.toMatchObject({
      code: "WORKSPACE_FAILED",
      message: expect.stringContaining("[vitehub] GitHub workspace request failed for onmax/repo"),
    });
  });

  it("refreshes the loaded snapshot through list before later file reads", async () => {
    seedRemote(".vitehub/workspaces/docs/README.md", "first\n");
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      { driver: "github", repo: "onmax/repo", token: "token" },
      "docs",
    );

    await store.list();

    refSha = fakeSha("next-sha");
    remoteTree = [];
    seedRemote(".vitehub/workspaces/docs/README.md", "second\n");

    await expect(store.readFile("README.md")).resolves.toMatchObject({ content: textBytes("first\n") });
    expect(requests.at(-1)?.path).toBe(`/repos/onmax/repo/git/blobs/${textSha("first\n")}`);
    await store.list();

    await expect(store.readFile("README.md")).resolves.toMatchObject({ content: textBytes("second\n") });
    expect(requests.at(-1)?.path).toBe(`/repos/onmax/repo/git/blobs/${textSha("second\n")}`);
  });

  it("deletes files and directories through snapshot commits", async () => {
    seedRemote(".vitehub/workspaces/docs/tasks/a.md", "a\n");
    seedRemote(".vitehub/workspaces/docs/tasks/b.md", "b\n");
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        driver: "github",
        repo: "onmax/repo",
        root: ".vitehub/workspaces/<workspace>",
        token: "token",
      },
      "docs",
    );

    await expect(store.rm("tasks")).rejects.toThrow("Workspace directory is not empty");
    await store.rm("tasks", { recursive: true });
    await store.snapshot({ name: "delete tasks" });

    expect(fake.commitInputs()[0]?.fileChanges.deletions).toEqual(expect.arrayContaining([
      { path: ".vitehub/workspaces/docs/tasks/a.md" },
      { path: ".vitehub/workspaces/docs/tasks/b.md" },
    ]));
  });

  it("removes a file and its descendants for recursive directory removal", async () => {
    seedRemote(".vitehub/workspaces/docs/tasks", "file\n");
    seedRemote(".vitehub/workspaces/docs/tasks/a.md", "a\n");
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore({
      driver: "github",
      repo: "onmax/repo",
      token: "token",
    }, "docs");

    await store.rm("tasks", { recursive: true });

    await expect(store.list("", { recursive: true })).resolves.toEqual([]);
  });

  it("skips no-op snapshots after comparing the remote tree", async () => {
    seedRemote(".vitehub/workspaces/docs/README.md", "# Docs\n");
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        branch: "mirror",
        driver: "github",
        repo: "onmax/repo",
        root: ".vitehub/workspaces/<workspace>",
        token: "token",
      },
      "docs",
    );

    await store.writeFile("README.md", { path: "README.md", content: "# Docs\n" });
    await store.snapshot({ name: "unchanged" });

    expect(requests.filter((request) => request.method !== "GET" && request.operation !== "RepositoryId")).toEqual([]);
  });

  it("preserves binary sizes for cross-realm writes", async () => {
    const content = runInNewContext("new Uint8Array([0, 1, 2, 255])") as Uint8Array;
    const bytes = new Uint8Array(content);
    const sha = gitBlobSha(bytes);
    blobs.set(sha, bytes);
    remoteTree.push({
      path: ".vitehub/workspaces/docs/data.bin",
      sha,
      size: bytes.byteLength,
      type: "blob",
    });
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      { driver: "github", repo: "onmax/repo", token: "token" },
      "docs",
    );

    await store.writeFile("data.bin", { content, path: "data.bin" });

    await expect(store.stat("data.bin")).resolves.toMatchObject({ size: bytes.byteLength });
    expect(requests.filter(request => request.method !== "GET" && request.operation !== "RepositoryId")).toEqual([]);
  });

  it("reads GitHub symlink blobs from their in-workspace target", async () => {
    seedRemote(".vitehub/workspaces/docs/AGENTS.md", "# Instructions\n");
    const target = textBytes("AGENTS.md");
    const sha = gitBlobSha(target);
    blobs.set(sha, target);
    remoteTree.push({
      mode: "120000",
      path: ".vitehub/workspaces/docs/CLAUDE.md",
      sha,
      size: target.byteLength,
      type: "blob",
    });
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        driver: "github",
        repo: "onmax/repo",
        root: ".vitehub/workspaces/<workspace>",
        token: "token",
      },
      "docs",
    );

    await expect(store.readFile("CLAUDE.md")).resolves.toMatchObject({
      content: textBytes("# Instructions\n"),
      path: "CLAUDE.md",
    });
  });

  it("diffs a fresh loaded store from the remote baseline", async () => {
    seedRemote(".vitehub/workspaces/docs/README.md", "# Docs\n");
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        driver: "github",
        repo: "onmax/repo",
        root: ".vitehub/workspaces/<workspace>",
        token: "token",
      },
      "docs",
    );

    await expect(store.diff()).resolves.toMatchObject({ entries: [] });
  });

  it("uploads changed blobs during writes and snapshots by sha", async () => {
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        driver: "github",
        repo: "onmax/repo",
        root: ".vitehub/workspaces/<workspace>",
        token: "token",
      },
      "docs",
    );

    await store.writeFile("tasks/todo.md", {
      path: "tasks/todo.md",
      content: "ship it\n",
      mediaType: "text/markdown",
    });

    expect(fake.commitInputs()).toEqual([]);
    requests.length = 0;

    await expect(store.readFile("tasks/todo.md")).resolves.toMatchObject({ content: textBytes("ship it\n") });
    expect(requests).toEqual([]);

    await store.snapshot({ name: "sync workspace" });

    expect(fake.commitInputs().at(-1)?.fileChanges.additions).toEqual(expect.arrayContaining([
      { path: ".vitehub/workspaces/docs/tasks/todo.md", contents: Buffer.from("ship it\n").toString("base64") },
    ]));
  });

  it("supports streaming writes in the GitHub workspace store", async () => {
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        driver: "github",
        repo: "onmax/repo",
        root: ".vitehub/workspaces/<workspace>",
        token: "token",
      },
      "docs",
    );

    await expect(store.writeFileStream!("assets/blob.txt", {
      path: "assets/blob.txt",
      content: new ReadableStream({
        start(controller) {
          controller.enqueue(textBytes("hello "));
          controller.enqueue(textBytes("stream\n"));
          controller.close();
        },
      }),
      mediaType: "text/plain",
    })).resolves.toMatchObject({
      digest: textSha("hello stream\n"),
      path: "assets/blob.txt",
      size: textBytes("hello stream\n").byteLength,
    });
    await store.snapshot({ name: "sync workspace" });

    expect(fake.commitInputs().at(-1)?.fileChanges.additions).toEqual(expect.arrayContaining([
      { path: ".vitehub/workspaces/docs/assets/blob.txt", contents: Buffer.from("hello stream\n").toString("base64") },
    ]));
  });

  it("reads unchanged remote file content after no-op writes", async () => {
    seedRemote(".vitehub/workspaces/docs/README.md", "# Docs\n");
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        driver: "github",
        repo: "onmax/repo",
        root: ".vitehub/workspaces/<workspace>",
        token: "token",
      },
      "docs",
    );

    await store.writeFile("README.md", { path: "README.md", content: "# Docs\n" });
    requests.length = 0;

    await expect(store.readFile("README.md")).resolves.toMatchObject({
      content: textBytes("# Docs\n"),
      metadata: undefined,
    });
  });

  it("marks GitHub symlink blobs from the remote tree", async () => {
    seedRemote(".vitehub/workspaces/docs/AGENTS.md", "# Agents\n");
    seedRemote(".vitehub/workspaces/docs/CLAUDE.md", "AGENTS.md", "120000");
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        driver: "github",
        repo: "onmax/repo",
        root: ".vitehub/workspaces/<workspace>",
        token: "token",
      },
      "docs",
    );

    await expect(store.stat("CLAUDE.md")).resolves.toMatchObject({
      metadata: { gitMode: "120000", symlinkTarget: "AGENTS.md" },
      path: "CLAUDE.md",
      type: "file",
    });
    await expect(store.readFile("CLAUDE.md")).resolves.toMatchObject({
      content: textBytes("# Agents\n"),
      metadata: { gitMode: "120000", symlinkTarget: "AGENTS.md" },
    });
  });

  it("round-trips GitHub symlink metadata without replacing the link target bytes", async () => {
    seedRemote(".vitehub/workspaces/docs/AGENTS.md", "# Agents\n");
    seedRemote(".vitehub/workspaces/docs/CLAUDE.md", "AGENTS.md", "120000");
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        driver: "github",
        repo: "onmax/repo",
        root: ".vitehub/workspaces/<workspace>",
        token: "token",
      },
      "docs",
    );

    const file = await store.readFile("CLAUDE.md");
    expect(file).toBeDefined();
    await store.writeFile("CLAUDE.md", file!);
    await store.snapshot({ name: "round-trip symlink" });

    expect(remoteTree).toContainEqual(
      expect.objectContaining({
        mode: "120000",
        path: ".vitehub/workspaces/docs/CLAUDE.md",
        sha: textSha("AGENTS.md"),
      }),
    );
  });

  it("preserves surrounding whitespace in GitHub symlink targets", async () => {
    const target = " AGENTS.md ";
    seedRemote(`.vitehub/workspaces/docs/${target}`, "# Agents\n");
    seedRemote(".vitehub/workspaces/docs/CLAUDE.md", target, "120000");
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        driver: "github",
        repo: "onmax/repo",
        root: ".vitehub/workspaces/<workspace>",
        token: "token",
      },
      "docs",
    );

    await expect(store.stat("CLAUDE.md")).resolves.toMatchObject({
      metadata: { gitMode: "120000", symlinkTarget: target },
      path: "CLAUDE.md",
      type: "file",
    });
    const file = await store.readFile("CLAUDE.md");
    expect(file).toMatchObject({
      content: textBytes("# Agents\n"),
      metadata: { gitMode: "120000", symlinkTarget: target },
      path: "CLAUDE.md",
    });
    await store.writeFile("CLAUDE.md", file!);
    await store.snapshot({ name: "round-trip whitespace symlink" });

    expect(remoteTree).toContainEqual(
      expect.objectContaining({
        mode: "120000",
        path: ".vitehub/workspaces/docs/CLAUDE.md",
        sha: textSha(target),
      }),
    );
  });

  it("commits GitHub symlink metadata as tree mode 120000", async () => {
    seedRemote(".vitehub/workspaces/docs/CLAUDE.md", "AGENTS.md", "120000");
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        driver: "github",
        repo: "onmax/repo",
        root: ".vitehub/workspaces/<workspace>",
        token: "token",
      },
      "docs",
    );

    await store.writeFile("CLAUDE.md", {
      path: "CLAUDE.md",
      content: "NEXT.md",
      metadata: { gitMode: "120000" },
    });
    await store.snapshot({ name: "retarget symlink" });

    expect(
      requests.find((request) => request.path.endsWith("/git/trees") && request.method === "POST")
        ?.body,
    ).toMatchObject({
      tree: expect.arrayContaining([
        {
          mode: "120000",
          path: ".vitehub/workspaces/docs/CLAUDE.md",
          sha: textSha("NEXT.md"),
          type: "blob",
        },
      ]),
    });
  });

  it("preserves remote executable file modes during unrelated snapshots", async () => {
    seedRemote(".vitehub/workspaces/docs/bin/tool.sh", "#!/bin/sh\n", "100755");
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        driver: "github",
        repo: "onmax/repo",
        root: ".vitehub/workspaces/<workspace>",
        token: "token",
      },
      "docs",
    );

    await expect(store.stat("bin/tool.sh")).resolves.toMatchObject({
      metadata: { gitMode: "100755" },
    });
    await store.writeFile("notes.md", { path: "notes.md", content: "ok\n" });
    await store.snapshot({ name: "write note" });

    expect(fake.commitInputs().at(-1)?.fileChanges.additions).toEqual([
      expect.objectContaining({ path: ".vitehub/workspaces/docs/notes.md" }),
    ]);
    expect(fake.tree("main")).toContainEqual(expect.objectContaining({ mode: "100755", path: ".vitehub/workspaces/docs/bin/tool.sh" }));
  });

  it("publishes a regular copy over an executable without inheriting its mode", async () => {
    seedRemote(".vitehub/workspaces/docs/tool.sh", "same bytes", "100755");
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const { createWorkspace } = await import("../src/core/workspace.ts");
    const { copyWorkspacePath } = await import("../src/fs-ops.ts");
    const store = createGitHubWorkspaceStore({ driver: "github", repo: "onmax/repo", root: ".vitehub/workspaces/<workspace>", token: "token" }, "docs");
    const workspace = createWorkspace({ name: "docs", store });
    await workspace.writeFile("draft.sh", "same bytes");

    await copyWorkspacePath(workspace, "draft.sh", "tool.sh", true);
    await workspace.snapshot({ name: "copy tool" });

    expect(fake.tree("main")).toContainEqual(expect.objectContaining({ mode: "100644", path: ".vitehub/workspaces/docs/tool.sh" }));
  });

  it("keeps writes that start during a snapshot for the next checkpoint", async () => {
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        driver: "github",
        repo: "onmax/repo",
        root: ".vitehub/workspaces/<workspace>",
        token: "token",
      },
      "docs",
    );

    await store.writeFile("first.md", { path: "first.md", content: "first\n" });
    await Promise.all([
      store.snapshot({ name: "first checkpoint" }),
      store.writeFile("second.md", { path: "second.md", content: "second\n" }),
    ]);
    await store.snapshot({ name: "second checkpoint" });

    expect(fake.commitInputs()).toHaveLength(2);
    expect(remoteTree).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: ".vitehub/workspaces/docs/first.md" }),
      expect.objectContaining({ path: ".vitehub/workspaces/docs/second.md" }),
    ]));
  });

  it("commits a second writer's snapshot after another writer moved the branch", async () => {
    seedRemote(".vitehub/workspaces/docs/index.md", "# Index\n");
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const options = {
      driver: "github" as const,
      repo: "onmax/repo",
      root: ".vitehub/workspaces/<workspace>",
      token: "token",
    };
    const first = createGitHubWorkspaceStore(options, "docs");
    const second = createGitHubWorkspaceStore(options, "docs");
    await first.list();
    await second.list();

    await first.writeFile("first.md", { path: "first.md", content: "first\n" });
    await first.snapshot({ name: "first" });
    await second.writeFile("second.md", { path: "second.md", content: "second\n" });
    const snapshot = await second.snapshot({ name: "second" });

    expect(snapshot.id).toBe(fake.head("main"));
    expect(fake.tree("main").map(entry => entry.path).sort()).toEqual([
      ".vitehub/workspaces/docs/first.md",
      ".vitehub/workspaces/docs/index.md",
      ".vitehub/workspaces/docs/second.md",
    ]);
    await expect(second.readFile("first.md")).resolves.toMatchObject({ content: textBytes("first\n") });
    await second.writeFile("second.md", { path: "second.md", content: "second edit\n" });
    expect((await second.snapshot({ name: "second edit" })).id).toBe(fake.head("main"));
  });

  it("drops the staged writes of a failed request from the cached Store", async () => {
    seedRemote(".vitehub/workspaces/docs/index.md", "# Index\n");
    const { createWorkspace } = await import("../src/core/workspace.ts");
    const { runWorkspaceRequest } = await import("../src/core/request-scope.ts");
    const definition: WorkspaceDefinition = {
      name: "docs",
      store: { driver: "github", repo: "onmax/repo", root: ".vitehub/workspaces/<workspace>", token: "token" },
    };

    await expect(runWorkspaceRequest(async () => {
      await createWorkspace(definition).writeFile("draft.md", "half done\n");
      throw new Error("The form is not valid.");
    })).rejects.toThrow("The form is not valid.");
    await runWorkspaceRequest(async () => {
      const workspace = createWorkspace(definition);
      await expect(workspace.exists("draft.md")).resolves.toBe(false);
      await workspace.writeFile("saved.md", "saved\n");
      await workspace.snapshot({ name: "save" });
    });

    expect(fake.tree("main").map(entry => entry.path).sort()).toEqual([
      ".vitehub/workspaces/docs/index.md",
      ".vitehub/workspaces/docs/saved.md",
    ]);
  });

  it("drops the staged writes of a failed Schedule or Queue run from the cached Store", async () => {
    seedRemote(".vitehub/workspaces/docs/index.md", "# Index\n");
    const { createWorkspace } = await import("../src/core/workspace.ts");
    const { runInRunScopes } = await import("@vite-hub/runtime/internal/run-scope");
    const definition: WorkspaceDefinition = {
      name: "docs",
      store: { driver: "github", repo: "onmax/repo", root: ".vitehub/workspaces/<workspace>", token: "token" },
    };

    await expect(runInRunScopes(async () => {
      await createWorkspace(definition).writeFile("mirror/record.md", "half synced\n");
      throw new Error("Airtable answered 429.");
    })).rejects.toThrow("Airtable answered 429.");
    await runInRunScopes(async () => {
      const workspace = createWorkspace(definition);
      await expect(workspace.exists("mirror/record.md")).resolves.toBe(false);
      await workspace.writeFile("saved.md", "saved\n");
      await workspace.snapshot({ name: "sync" });
    });

    expect(fake.tree("main").map(entry => entry.path).sort()).toEqual([
      ".vitehub/workspaces/docs/index.md",
      ".vitehub/workspaces/docs/saved.md",
    ]);
  });

  it.each(["static", "stored"] as const)("drops writes after %s Schedule deferred work fails or outlives a throwing handler", async (mode) => {
    seedRemote(".vitehub/workspaces/docs/index.md", "# Index\n");
    const { createWorkspace } = await import("../src/core/workspace.ts");
    const { executeStaticSchedule: executeStatic } = await import("../../schedule/src/runtime/static.ts");
    const { executeStaticSchedule: executeStored } = await import("../../schedule/src/runtime.ts");
    const definition: WorkspaceDefinition = {
      name: "docs",
      store: { driver: "github", repo: "onmax/repo", root: ".vitehub/workspaces/<workspace>", token: "token" },
    };
    for (const handlerThrows of [false, true]) {
      const options = {
        cron: "0 9 * * *",
        name: `mirror-${handlerThrows}`,
        scheduledAt: new Date("2026-05-23T09:00:00.000Z"),
        definition: {
          cron: "0 9 * * *",
          async run({ waitUntil }: { waitUntil: (promise: PromiseLike<unknown>) => void }) {
            await createWorkspace(definition).writeFile("mirror/record.md", "half synced\n");
            waitUntil(new Promise<void>(resolve => setTimeout(resolve, 10)).then(async () => {
              await createWorkspace(definition).writeFile("mirror/deferred.md", "deferred\n");
              throw new Error("Deferred sync failed.");
            }));
            if (handlerThrows) throw new Error("Handler failed.");
          },
        },
      };
      const execute = mode === "static" ? executeStatic : executeStored;
      await expect(execute(options)).rejects.toThrow(handlerThrows ? "Handler failed." : "Deferred sync failed.");
      const workspace = createWorkspace(definition);
      await expect(workspace.exists("mirror/record.md")).resolves.toBe(false);
      await expect(workspace.exists("mirror/deferred.md")).resolves.toBe(false);
      await workspace.snapshot({ name: "next sync" });
    }
    expect(fake.tree("main").map(entry => entry.path)).toEqual([".vitehub/workspaces/docs/index.md"]);
  });

  it.each(["HTTP failure", "timeout"])("drops a Queue job's staged writes after %s", async (failure) => {
    seedRemote(".vitehub/workspaces/docs/index.md", "# Index\n");
    const { mkdtemp, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { createWorkspace } = await import("../src/core/workspace.ts");
    const { createLocalQueueEngine } = await import("../../queue/src/drivers/local.ts");
    const definition: WorkspaceDefinition = {
      name: "docs",
      store: { driver: "github", repo: "onmax/repo", root: ".vitehub/workspaces/<workspace>", token: "token" },
    };
    const base = await mkdtemp(join(tmpdir(), "workspace-failed-queue-"));
    const staged = vi.fn();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const engine = createLocalQueueEngine({
      base,
      load: async () => ({
        timeout: failure === "timeout" ? "250ms" : undefined,
        run: async () => {
          await createWorkspace(definition).writeFile("mirror/record.md", "half synced\n");
          staged();
          if (failure === "timeout") await new Promise(() => {});
          return new Response(null, { status: 503 });
        },
      }),
      missing: () => new Error("Missing queue"),
      retryDelayMs: () => 60_000,
    });
    try {
      await engine.enqueue("mirror", [{ id: "failed-sync", payload: {} }]);
      await vi.waitFor(async () => {
        expect((await engine.jobs())[0]).toMatchObject({
          attempts: 1,
          state: "pending",
          error: failure === "timeout" ? { code: "QUEUE_JOB_TIMEOUT" } : expect.anything(),
        });
        expect((await engine.status()).queues.mirror?.running).toBe(0);
      });
      expect(staged).toHaveBeenCalledOnce();
      const workspace = createWorkspace(definition);
      await expect(workspace.exists("mirror/record.md")).resolves.toBe(false);
      await workspace.snapshot({ name: "next sync" });
      expect(fake.tree("main").map(entry => entry.path)).toEqual([".vitehub/workspaces/docs/index.md"]);
    }
    finally {
      engine.close();
      await rm(base, { force: true, recursive: true });
    }
  });

  it("drops a failed request's writes for a Workspace that outlives the request and for direct Store writes", async () => {
    seedRemote(".vitehub/workspaces/docs/index.md", "# Index\n");
    const { createWorkspace } = await import("../src/core/workspace.ts");
    const { runWorkspaceRequest } = await import("../src/core/request-scope.ts");
    const { getCachedWorkspaceStore } = await import("../src/core/workspace-cache.ts");
    const definition: WorkspaceDefinition = {
      name: "docs",
      store: { driver: "github", repo: "onmax/repo", root: ".vitehub/workspaces/<workspace>", token: "token" },
    };
    const workspace = createWorkspace(definition);
    const store = getCachedWorkspaceStore(definition, () => { throw new Error("The Workspace created the Store.") });

    await expect(runWorkspaceRequest(async () => {
      await workspace.writeFile("draft.md", "half done\n");
      await store.writeFile("source.md", { path: "source.md", content: "from a Source\n" });
      throw new Error("failed");
    })).rejects.toThrow("failed");
    await runWorkspaceRequest(async () => {
      await expect(workspace.exists("draft.md")).resolves.toBe(false);
      await workspace.writeFile("saved.md", "saved\n");
      await workspace.snapshot({ name: "save" });
    });

    expect(fake.tree("main").map(entry => entry.path).sort()).toEqual([
      ".vitehub/workspaces/docs/index.md",
      ".vitehub/workspaces/docs/saved.md",
    ]);
  });

  it("drops staged writes when the request handles a failed Workspace tuple", async () => {
    seedRemote(".vitehub/workspaces/docs/index.md", "# Index\n");
    const { useWorkspace } = await import("../src/core/use-tools.ts");
    const { runWorkspaceRequest } = await import("../src/core/request-scope.ts");
    const definition: WorkspaceDefinition = {
      name: "docs",
      store: { driver: "github", repo: "onmax/repo", root: ".vitehub/workspaces/<workspace>", token: "token" },
      hooks: { "write:after": ({ path }) => { if (path === "draft.md") throw new Error("failed write hook"); } },
    };
    const workspace = useWorkspace("docs", { definition, mode: "write" });

    await runWorkspaceRequest(async () => {
      const [error] = await workspace.fs.writeFile("draft.md", "half done\n");
      expect(error).toMatchObject({ code: "WORKSPACE_FAILED", why: "failed write hook" });
      return new Response("handled", { status: 422 });
    });
    await runWorkspaceRequest(async () => {
      expect(await workspace.fs.exists("draft.md")).toEqual([undefined, false]);
      expect((await workspace.fs.writeFile("saved.md", "saved\n"))[0]).toBeUndefined();
      expect((await workspace.snapshot({ name: "save" }))[0]).toBeUndefined();
    });
    expect(fake.tree("main").map(entry => entry.path).sort()).toEqual([
      ".vitehub/workspaces/docs/index.md",
      ".vitehub/workspaces/docs/saved.md",
    ]);
  });

  it("keeps staged writes that another request also made when a request fails", async () => {
    seedRemote(".vitehub/workspaces/docs/index.md", "# Index\n");
    const { createWorkspace } = await import("../src/core/workspace.ts");
    const { runWorkspaceRequest } = await import("../src/core/request-scope.ts");
    const definition: WorkspaceDefinition = {
      name: "docs",
      store: { driver: "github", repo: "onmax/repo", root: ".vitehub/workspaces/<workspace>", token: "token" },
    };
    let release!: () => void;
    const written = new Promise<void>(resolve => { release = resolve; });
    const other = runWorkspaceRequest(async () => {
      await createWorkspace(definition).writeFile("other.md", "other\n");
      release();
      await new Promise(resolve => setTimeout(resolve, 20));
      await createWorkspace(definition).snapshot({ name: "other" });
    });
    await expect(runWorkspaceRequest(async () => {
      await written;
      await createWorkspace(definition).writeFile("draft.md", "half done\n");
      throw new Error("failed");
    })).rejects.toThrow("failed");
    await other;

    expect(fake.tree("main").map(entry => entry.path)).toContain(".vitehub/workspaces/docs/other.md");
  });

  it("reads commits from other writers once the loaded head is older than the head cache time", async () => {
    seedRemote(".vitehub/workspaces/docs/page.md", "# Base\n");
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const { githubHeadCacheMs } = await import("../src/providers/github/history.ts");
    const store = createGitHubWorkspaceStore({
      driver: "github",
      repo: "onmax/repo",
      root: ".vitehub/workspaces/<workspace>",
      token: "token",
    }, "docs");
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    await expect(store.readFile("page.md")).resolves.toMatchObject({ content: textBytes("# Base\n") });

    fake.commit("main", { ".vitehub/workspaces/docs/page.md": "# Remote\n" });
    const before = requests.length;
    await expect(store.readFile("page.md")).resolves.toMatchObject({ content: textBytes("# Base\n") });
    expect(requests.length).toBe(before);

    now += githubHeadCacheMs + 1;
    await expect(store.readFile("page.md")).resolves.toMatchObject({ content: textBytes("# Remote\n") });
    await store.writeFile("other.md", { path: "other.md", content: "other\n" });
    expect((await store.snapshot({ name: "after refresh" })).id).toBe(fake.head("main"));
    vi.restoreAllMocks();
  });

  it("names the paths that changed on both sides and recovers after taking the remote version", async () => {
    seedRemote(".vitehub/workspaces/docs/page.md", "# Base\n");
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const options = {
      driver: "github" as const,
      repo: "onmax/repo",
      root: ".vitehub/workspaces/<workspace>",
      token: "token",
    };
    const first = createGitHubWorkspaceStore(options, "docs");
    const second = createGitHubWorkspaceStore(options, "docs");
    await first.list();
    await second.list();

    await first.writeFile("page.md", { path: "page.md", content: "# First\n" });
    await first.snapshot({ name: "first" });
    await second.writeFile("page.md", { path: "page.md", content: "# Second\n" });
    await second.writeFile("other.md", { path: "other.md", content: "other\n" });
    const error = await second.snapshot({ name: "second" }).catch((caught: unknown) => caught);

    expect(error).toMatchObject({ code: "WORKSPACE_CONFLICT", details: { paths: ["page.md"] } });
    await second.rebase?.({ takeRemote: (error as { details: { paths: string[] } }).details.paths });
    await second.snapshot({ name: "second" });
    await expect(second.readFile("page.md")).resolves.toMatchObject({ content: textBytes("# First\n") });
    expect(fake.tree("main")).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: ".vitehub/workspaces/docs/other.md", sha: textSha("other\n") }),
      expect.objectContaining({ path: ".vitehub/workspaces/docs/page.md", sha: textSha("# First\n") }),
    ]));
  });

  it("retries once when the branch moves while the commit is sent", async () => {
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        driver: "github",
        repo: "onmax/repo",
        root: ".vitehub/workspaces/<workspace>",
        token: "token",
      },
      "docs",
    );

    await store.writeFile("README.md", { path: "README.md", content: "# Docs\n" });
    mainRefUpdateStatus = 409;
    mainRefUpdateMessage = undefined;

    expect((await store.snapshot({ name: "raced conflict" })).id).toBe(fake.head("main"));
    expect(fake.commits.get(fake.head("main")!)?.parents).toEqual([fakeSha("remote-move")]);
    expect(fake.tree("main")).toEqual([
      expect.objectContaining({ path: ".vitehub/workspaces/docs/README.md", sha: textSha("# Docs\n") }),
    ]);
  });

  it("preserves a generic GitHub 422 ref-update failure", async () => {
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        driver: "github",
        repo: "onmax/repo",
        root: ".vitehub/workspaces/<workspace>",
        token: "token",
      },
      "docs",
    );

    await store.writeFile("README.md", { path: "README.md", content: "# Docs\n" });
    mainRefUpdateStatus = 422;
    mainRefUpdateMessage = "Validation Failed";

    await expect(store.snapshot({ name: "validation failure" })).rejects.toMatchObject({
      code: "WORKSPACE_FAILED",
    });
  });

  it("preserves a create-ref conflict when a branch appears after load", async () => {
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        branch: "mirror",
        driver: "github",
        repo: "onmax/repo",
        root: ".vitehub/workspaces/<workspace>",
        token: "token",
      },
      "docs",
    );

    await store.writeFile("README.md", { path: "README.md", content: "# Docs\n" });
    mirrorCreateStatus = 409;

    await expect(store.snapshot({ name: "create race" })).rejects.toMatchObject({
      code: "WORKSPACE_FAILED",
    });
  });

  it("rebases a conflicted snapshot without dropping unrelated staged writes", async () => {
    seedRemote(".vitehub/workspaces/docs/page.md", "# Base\n");
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        driver: "github",
        repo: "onmax/repo",
        root: ".vitehub/workspaces/<workspace>",
        token: "token",
      },
      "docs",
    );

    await store.writeFile("page.md", { path: "page.md", content: "# Realtime\n" });
    await store.writeFile("draft.md", { path: "draft.md", content: "unrelated draft\n" });
    refSha = fakeSha("remote-sha");
    remoteTree = remoteTree.filter((entry) => entry.path !== ".vitehub/workspaces/docs/page.md");
    seedRemote(".vitehub/workspaces/docs/page.md", "# Remote\n");
    seedRemote(".vitehub/workspaces/docs/draft.md", "remote draft\n");
    seedRemote(".vitehub/workspaces/docs/remote.md", "remote addition\n");

    await expect(store.snapshot({ name: "conflict" })).rejects.toMatchObject({
      code: "WORKSPACE_CONFLICT",
    });
    await expect(store.rebase?.({ takeRemote: ["page.md"] })).rejects.toMatchObject({
      code: "WORKSPACE_CONFLICT",
    });
    await expect(store.readFile("draft.md")).resolves.toMatchObject({
      content: textBytes("unrelated draft\n"),
    });
    refSha = fakeSha("remote-sha-2");
    remoteTree = remoteTree.filter(
      (entry) => entry.path !== ".vitehub/workspaces/docs/draft.md",
    );
    await store.rebase?.({ takeRemote: ["page.md"] });
    await expect(store.readFile("page.md")).resolves.toMatchObject({
      content: textBytes("# Remote\n"),
    });
    await expect(store.readFile("draft.md")).resolves.toMatchObject({
      content: textBytes("unrelated draft\n"),
    });
    await store.snapshot({ name: "retry" });

    expect(remoteTree).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: ".vitehub/workspaces/docs/page.md",
          sha: textSha("# Remote\n"),
        }),
        expect.objectContaining({
          path: ".vitehub/workspaces/docs/draft.md",
          sha: textSha("unrelated draft\n"),
        }),
        expect.objectContaining({
          path: ".vitehub/workspaces/docs/remote.md",
          sha: textSha("remote addition\n"),
        }),
      ]),
    );
  });

  it("discards selected staged writes when the provider revision is unchanged", async () => {
    seedRemote(".vitehub/workspaces/docs/page.md", "# Authoritative\n");
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        driver: "github",
        repo: "onmax/repo",
        root: ".vitehub/workspaces/<workspace>",
        token: "token",
      },
      "docs",
    );

    await store.writeFile("page.md", { path: "page.md", content: "# Failed invocation\n" });
    await store.writeFile("draft.md", { path: "draft.md", content: "unrelated draft\n" });
    await store.rebase?.({ takeRemote: ["page.md"] });

    await expect(store.readFile("page.md")).resolves.toMatchObject({
      content: textBytes("# Authoritative\n"),
    });
    await expect(store.readFile("draft.md")).resolves.toMatchObject({
      content: textBytes("unrelated draft\n"),
    });
    await store.snapshot({ name: "retry" });
    expect(remoteTree).toEqual(expect.arrayContaining([
      expect.objectContaining({
        path: ".vitehub/workspaces/docs/page.md",
        sha: textSha("# Authoritative\n"),
      }),
      expect.objectContaining({
        path: ".vitehub/workspaces/docs/draft.md",
        sha: textSha("unrelated draft\n"),
      }),
    ]));
  });

  it("discards selected staged writes after an unrelated remote change", async () => {
    seedRemote(".vitehub/workspaces/docs/page.md", "# Authoritative\n");
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");
    const store = createGitHubWorkspaceStore(
      {
        driver: "github",
        repo: "onmax/repo",
        root: ".vitehub/workspaces/<workspace>",
        token: "token",
      },
      "docs",
    );

    await store.writeFile("page.md", { path: "page.md", content: "# Failed invocation\n" });
    await store.writeFile("draft.md", { path: "draft.md", content: "unrelated draft\n" });
    refSha = fakeSha("remote-sha");
    seedRemote(".vitehub/workspaces/docs/remote.md", "remote addition\n");
    await store.rebase?.({ takeRemote: ["page.md"] });

    await expect(store.readFile("page.md")).resolves.toMatchObject({
      content: textBytes("# Authoritative\n"),
    });
    await expect(store.readFile("draft.md")).resolves.toMatchObject({
      content: textBytes("unrelated draft\n"),
    });
    await store.snapshot({ name: "retry" });
    expect(remoteTree).toEqual(expect.arrayContaining([
      expect.objectContaining({
        path: ".vitehub/workspaces/docs/page.md",
        sha: textSha("# Authoritative\n"),
      }),
      expect.objectContaining({
        path: ".vitehub/workspaces/docs/draft.md",
        sha: textSha("unrelated draft\n"),
      }),
      expect.objectContaining({
        path: ".vitehub/workspaces/docs/remote.md",
        sha: textSha("remote addition\n"),
      }),
    ]));
  });

  it("requires repository and token configuration", async () => {
    const { createGitHubWorkspaceStore } = await import("../src/providers/github/store.ts");

    const withoutToken = createGitHubWorkspaceStore({ driver: "github", repo: "onmax/repo", token: "" }, "docs");
    await expect(withoutToken.list()).rejects.toMatchObject({ code: "WORKSPACE_R0072", message: expect.stringContaining("requires a token") });
    const withoutRepository = createGitHubWorkspaceStore({ driver: "github", token: "token" }, "docs");
    await expect(withoutRepository.list()).rejects.toMatchObject({ code: "WORKSPACE_R0072", message: expect.stringContaining("requires a repository") });
    expect(() =>
      createGitHubWorkspaceStore(
        {
          driver: "github",
          repo: "malformed",
          token: "token",
        },
        "docs",
      ),
    ).not.toThrow();
    const store = createGitHubWorkspaceStore(
      {
        driver: "github",
        repo: "malformed",
        token: "token",
      },
      "docs",
    );
    await expect(store.list()).rejects.toThrow("requires a repository in owner/repo format");
  });
});
