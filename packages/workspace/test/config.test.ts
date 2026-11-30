import { describe, expect, it, vi } from "vitest"

import { normalizeWorkspaceOptions, normalizeWorkspaceStoreOptions, resolveRuntimeVercelBlobWorkspaceStore } from "../src/config.ts"
import { defineWorkspace } from "../src/core/define.ts"
import { createMemoryWorkspaceStore } from "../src/storage/memory.ts"
import { createWorkspaceStoreFromProvider, resolveWorkspaceDefinitionStore } from "../src/storage/provider.ts"

describe("workspace config", () => {
  it("rejects unknown workspace definition options", () => {
    expect(() => defineWorkspace({
      stroe: { driver: "memory" },
    } as never)).toThrow("[vitehub] defineWorkspace does not support option: stroe.")
  })

  it("rejects unknown workspace module config options", () => {
    expect(() => normalizeWorkspaceOptions({
      stores: { driver: "memory" },
    } as never, {
      env: {},
      rootDir: "/repo",
    })).toThrow("[vitehub] workspace config does not support option: stores.")
  })

  it("leaves build assets enabled by default", () => {
    const config = normalizeWorkspaceOptions({}, {
      env: {},
      rootDir: "/repo",
    })

    expect(config && config.assets).toBeUndefined()
  })

  it("preserves explicit build asset selection", () => {
    const config = normalizeWorkspaceOptions({
      assets: ["docs"],
    }, {
      env: {},
      rootDir: "/repo",
    })

    expect(config && config.assets).toEqual(["docs"])
  })

  it("preserves disabled build assets", () => {
    const config = normalizeWorkspaceOptions({
      assets: false,
    }, {
      env: {},
      rootDir: "/repo",
    })

    expect(config && config.assets).toBe(false)
  })

  it("preserves explicit all-workspace build assets", () => {
    const config = normalizeWorkspaceOptions({
      assets: true,
    }, {
      env: {},
      rootDir: "/repo",
    })

    expect(config && config.assets).toBe(true)
  })

  it("defaults to memory without workspace options on Cloudflare hosting", () => {
    const config = normalizeWorkspaceOptions(undefined, {
      env: {},
      hosting: "cloudflare_module",
      rootDir: "/repo",
    })

    expect(config && config.store).toEqual({
      driver: "memory",
    })
  })

  it("does not treat an inherited readFile as a complete workspace store", () => {
    const store = Object.create({ readFile: async () => undefined })

    expect(normalizeWorkspaceStoreOptions(store as never, {
      env: {},
      hosting: "cloudflare_module",
    })).toEqual({ driver: "memory" })
  })

  it("does not treat a non-callable own readFile as a complete workspace store", () => {
    const store = { readFile: "not-a-function" }

    expect(normalizeWorkspaceStoreOptions(store as never, {
      env: {},
      hosting: "cloudflare_module",
    })).toEqual({ driver: "memory" })
    expect(typeof createWorkspaceStoreFromProvider({ name: "malformed", store: store as never }).readFile).toBe("function")
  })

  it("preserves class-based workspace stores", () => {
    const store = createMemoryWorkspaceStore()

    expect(createWorkspaceStoreFromProvider({ name: "memory", store })).toBe(store)
  })

  it("uses the memory Store inside workerd without VITEHUB_HOST", async () => {
    vi.stubEnv("VITEHUB_HOST", "")
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" })
    try {
      const store = createWorkspaceStoreFromProvider({ name: "worker", rootDir: "/nonexistent" })
      await store.writeFile("notes.md", { path: "notes.md", content: "hello" })
      expect((await store.readFile("notes.md"))?.content).toBe("hello")
      expect(resolveWorkspaceDefinitionStore({ name: "worker" })).toEqual({ driver: "memory" })
    }
    finally {
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
    }
  })

  it("keeps the local Store on Node with emulated Cloudflare bindings", () => {
    const host = globalThis as { __env__?: Record<string, unknown> }
    vi.stubEnv("VITEHUB_HOST", "")
    host.__env__ = {}
    try {
      expect(resolveWorkspaceDefinitionStore({ name: "worker", rootDir: "/app" })).toMatchObject({ driver: "local" })
    }
    finally {
      delete host.__env__
      vi.unstubAllEnvs()
    }
  })

  it("defaults to memory on Cloudflare hosting", () => {
    const config = normalizeWorkspaceOptions({}, {
      env: {
        VITEHUB_WORKSPACE_ARTIFACTS_NAMESPACE: "e2e",
        VITEHUB_WORKSPACE_ARTIFACTS_REPO_PREFIX: "workspace-",
      },
      hosting: "cloudflare_module",
      rootDir: "/repo",
    })

    expect(config && config.store).toEqual({
      driver: "memory",
    })
  })

  it("preserves explicit Cloudflare Artifacts stores", () => {
    const config = normalizeWorkspaceOptions({
      store: {
        driver: "cloudflare",
      },
    }, {
      env: {
        VITEHUB_WORKSPACE_ARTIFACTS_NAMESPACE: "e2e",
        VITEHUB_WORKSPACE_ARTIFACTS_REPO_PREFIX: "workspace-",
      },
      hosting: "cloudflare_module",
      rootDir: "/repo",
    })

    expect(config && config.store).toEqual(expect.objectContaining({
      binding: "WORKSPACE_ARTIFACTS",
      namespace: "e2e",
      driver: "cloudflare",
      repoPrefix: "workspace-",
    }))
    expect(config && config.store).not.toHaveProperty("branch")
  })

  it("defaults to memory on Vercel hosting", () => {
    const config = normalizeWorkspaceOptions({}, {
      env: {
        VITEHUB_WORKSPACE_BLOB_PREFIX: "workspace/e2e",
      },
      hosting: "vercel",
      rootDir: "/repo",
    })

    expect(config && config.store).toEqual({
      driver: "memory",
    })
  })

  it("defaults to Vercel Blob when a Blob token is available", () => {
    const config = normalizeWorkspaceOptions({}, {
      env: {
        BLOB_READ_WRITE_TOKEN: "runtime-token",
        VITEHUB_WORKSPACE_BLOB_PREFIX: "workspace/e2e",
      },
      hosting: "vercel",
      rootDir: "/repo",
    })

    expect(config && config.store).toEqual({
      access: "private",
      prefix: "workspace/e2e",
      driver: "vercel",
      token: "********",
    })
  })

  it("defaults to Vercel Blob when the project has a Blob store for OIDC", () => {
    const config = normalizeWorkspaceOptions({}, {
      env: { BLOB_STORE_ID: "store_1" },
      hosting: "vercel",
      rootDir: "/repo",
    })

    expect(config && config.store).toStrictEqual({
      access: "private",
      driver: "vercel",
      token: "********",
    })
  })

  it("keeps the default Vercel Blob prefix unset", () => {
    const config = normalizeWorkspaceOptions({}, {
      env: { BLOB_READ_WRITE_TOKEN: "runtime-token" },
      hosting: "vercel",
      rootDir: "/repo",
    })

    expect(config && config.store).toStrictEqual({
      access: "private",
      driver: "vercel",
      token: "********",
    })
  })

  it.each([
    ["env", {}, { VITEHUB_WORKSPACE_BLOB_PREFIX: ".vitehub/workspaces" }],
    ["option", { store: { prefix: "../handbook", driver: "vercel" as const } }, {}],
    ["empty option", { store: { prefix: "", driver: "vercel" as const } }, {}],
  ])("rejects an invalid Vercel Blob prefix from the %s", (_source, options, env) => {
    expect(() => normalizeWorkspaceOptions(options, {
      env: { BLOB_READ_WRITE_TOKEN: "runtime-token", ...env },
      hosting: "vercel",
      rootDir: "/repo",
    })).toThrow("Workspace Blob prefix")
  })

  it("defaults to local storage without a hosting signal", () => {
    const config = normalizeWorkspaceOptions({}, {
      env: {},
      rootDir: "/repo",
    })

    expect(config && config.store).toEqual({
      driver: "local",
    })
  })

  it("preserves explicit memory stores", () => {
    const config = normalizeWorkspaceOptions({
      store: {
        driver: "memory",
      },
    }, {
      env: {
        BLOB_READ_WRITE_TOKEN: "runtime-token",
      },
      hosting: "cloudflare_module",
      rootDir: "/repo",
    })

    expect(config && config.store).toEqual({
      driver: "memory",
    })
  })

  it("masks explicit Vercel Blob tokens in resolved config", () => {
    const config = normalizeWorkspaceOptions({
      store: {
        driver: "vercel",
        token: "secret-token",
      },
    }, {
      rootDir: "/repo",
    })

    expect(JSON.stringify(config)).not.toContain("secret-token")
    expect(config && config.store).toMatchObject({
      driver: "vercel",
      token: "********",
    })
  })

  it("preserves explicit GitHub stores and masks tokens", () => {
    const config = normalizeWorkspaceOptions({
      store: {
        branch: "workspace-state",
        driver: "github",
        repo: "acme/app",
        root: ".vitehub/workspaces/<workspace>",
        token: "secret-token",
      },
    }, {
      rootDir: "/repo",
    })

    expect(JSON.stringify(config)).not.toContain("secret-token")
    expect(config && config.store).toEqual({
      branch: "workspace-state",
      driver: "github",
      repo: "acme/app",
      root: ".vitehub/workspaces/<workspace>",
      token: "********",
    })
  })

  it("preserves explicit GitHub tokens while resolving runtime definitions", () => {
    const store = normalizeWorkspaceStoreOptions({
      branch: "workspace-state",
      driver: "github",
      repo: "acme/app",
      root: ".vitehub/workspaces/<workspace>",
      token: "secret-token",
    }, {
      env: {},
      runtime: true,
    })

    expect(store).toEqual({
      branch: "workspace-state",
      driver: "github",
      repo: "acme/app",
      root: ".vitehub/workspaces/<workspace>",
      token: "secret-token",
    })
  })

  it("preserves lazy GitHub store options while resolving runtime definitions", () => {
    const branch = () => "workspace-state"
    const repo = () => "acme/app"
    const root = () => ".vitehub/workspaces/<workspace>"
    const token = () => "secret-token"
    const store = normalizeWorkspaceStoreOptions({
      branch,
      driver: "github",
      repo,
      root,
      token,
    }, {
      env: {},
      runtime: true,
    })

    expect(store).toEqual({
      branch,
      driver: "github",
      repo,
      root,
      token,
    })
  })

  it("defers absent GitHub runtime options until bindings are active", () => {
    const store = normalizeWorkspaceStoreOptions({
      driver: "github",
    }, {
      env: {},
      runtime: true,
    })

    expect(store).toEqual({
      branch: undefined,
      driver: "github",
      repo: undefined,
      root: undefined,
      token: "********",
    })
  })

  it("resolves GitHub store options from the environment", () => {
    const config = normalizeWorkspaceOptions({
      store: {
        driver: "github",
      },
    }, {
      env: {
        VITEHUB_WORKSPACE_GITHUB_BRANCH: "workspace-state",
        VITEHUB_WORKSPACE_GITHUB_REPOSITORY: "acme/app",
        VITEHUB_WORKSPACE_GITHUB_ROOT: "state/<workspace>",
      },
      rootDir: "/repo",
    })

    expect(config && config.store).toEqual({
      branch: "workspace-state",
      driver: "github",
      repo: "acme/app",
      root: "state/<workspace>",
      token: "********",
    })
  })

  it("leaves the token unset at runtime so the Vercel SDK uses OIDC with BLOB_STORE_ID", () => {
    const store = { driver: "vercel" as const, token: "********" }
    expect(resolveRuntimeVercelBlobWorkspaceStore(store, { BLOB_STORE_ID: "store_1" })).toStrictEqual({ driver: "vercel" })
    expect(resolveRuntimeVercelBlobWorkspaceStore(store, { BLOB_READ_WRITE_TOKEN: "runtime-token", BLOB_STORE_ID: "store_1" })).toStrictEqual({ driver: "vercel" })
  })

  it("reports missing Vercel Blob credentials at runtime", () => {
    expect(() => resolveRuntimeVercelBlobWorkspaceStore({ driver: "vercel", token: "********" }, {}))
      .toThrow("`BLOB_STORE_ID`")
  })

  it("rehydrates masked Vercel Blob tokens at runtime", () => {
    expect(resolveRuntimeVercelBlobWorkspaceStore({
      driver: "vercel",
      token: "********",
    }, {
      BLOB_READ_WRITE_TOKEN: "runtime-token",
    })).toMatchObject({
      token: "runtime-token",
    })
  })

})

describe("renamed Workspace Store drivers", () => {
  it.each([
    ["cloudflare-artifacts", "cloudflare"],
    ["vercel-blob", "vercel"],
  ])("names the new driver for the former %s", (driver, renamed) => {
    const expected = expect.objectContaining({
      code: "WORKSPACE_UNKNOWN_STORE_DRIVER",
      fix: expect.stringContaining(`store: { driver: "${renamed}" }`),
      why: expect.stringContaining(`renamed this driver to "${renamed}"`),
    })
    // SAFETY: An app config without types passes the former driver name.
    expect(() => normalizeWorkspaceOptions({ store: { driver } } as never, { env: {}, rootDir: "/repo" })).toThrow(expected)
    // A `root` once made any driver a local Store.
    // SAFETY: An app config without types passes the former driver name.
    expect(() => normalizeWorkspaceStoreOptions({ driver, root: "content" } as never)).toThrow(expected)
  })

  it.each([
    ["github", "github"],
    ["cloudflare-artifacts", "cloudflare"],
  ])("rejects the former provider key %s instead of making a local Store", (provider, driver) => {
    const expected = expect.objectContaining({
      code: "WORKSPACE_RENAMED_STORE_PROVIDER_KEY",
      fix: expect.stringContaining(`store: { driver: "${driver}" }`),
    })
    // SAFETY: An app config without types still passes the former key. quiver-wiki sets this shape.
    expect(() => normalizeWorkspaceStoreOptions({ provider, root: "/", repository: "acme/wiki" } as never)).toThrow(expected)
    // SAFETY: An app config without types still passes the former key.
    expect(() => normalizeWorkspaceOptions({ store: { provider } } as never, { env: {}, rootDir: "/repo" })).toThrow(expected)
  })

  it("keeps the driver list for a name that was never a driver", () => {
    // SAFETY: An app config without types passes an unknown driver name.
    expect(() => normalizeWorkspaceStoreOptions({ driver: "s3" } as never)).toThrow(expect.objectContaining({
      code: "WORKSPACE_UNKNOWN_STORE_DRIVER",
      fix: expect.stringContaining("\"vercel\""),
      why: "The Workspace `store.driver` \"s3\" is not a Workspace Store driver.",
    }))
  })
})
