import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"

import { glob } from "@vite-hub/source"
import { readSourceOrigin } from "@vite-hub/internal/object"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  custom,
  url as urlSource,
  file,
  github,
  mcpResources,
  type WorkspaceShellResult,
  type ReadonlyWorkspaceFacade,
  type WritableWorkspaceFacade,
  type WorkspaceDefinition,
  type WorkspaceSource,
  type WorkspaceSourceResolutionContext,
} from "../src/index.ts"
import {
  createWorkspaceSourceResolutionFacade,
  forwardWorkspaceFacade,
  getWorkspaceSourceRequestExecution,
  resolveWorkspaceSources,
  workspaceSourceRequestDescriptorPath,
  type WorkspaceSourceResolutionOptions,
} from "../src/runtime.ts"
import { useWorkspaceFacade } from "../src/core/use-tools.ts"
import { createWorkspace } from "../src/core/workspace.ts"
import { getWorkspaceSourceRequestDescriptor, isWorkspaceSourceRequestOnly, normalizeWorkspaceSources } from "../src/sources/config.ts"
import { provideWorkspaceStoreTarget } from "../src/storage/target.ts"
import { forwardWorkspaceMetadataTarget, resolveWorkspaceMetadataTarget } from "../src/storage/metadata-target.ts"
import { docsDefinition, keyedSource, keysOf, resolverSource } from "./support/sources.ts"

const invocation = {
  context: {
    entries: () => new Map<string, unknown>().entries(),
    get: () => undefined,
    has: () => false,
    toJSON: () => ({}),
  },
}

function scope(scope: string, paths: string[]): WorkspaceSourceResolutionOptions {
  return {
    invocation,
    selectedWorkspaceScope: {
      all: false,
      name: scope,
      paths,
      role: "viewer",
    },
  }
}

function customerSource() {
  return resolverSource({
    async resolve({ selectedWorkspaceScope }) {
      const customer = selectedWorkspaceScope?.name
      if (!customer) return false
      return custom({
        fingerprint: { customer },
        materialize: "lazy",
        mount: `ingestion/${customer}`,
        getKeys: keysOf("models/orders.sql"),
        async getItem(key) {
          return {
            key,
            path: key,
            content: `select * from ${customer}_orders\n`,
          }
        },
      })
    },
  }, unresolvedItem)
}

function facade(workspace: ReturnType<typeof createWorkspace>): ReadonlyWorkspaceFacade {
  const tools = {
    inspect: () => ({}),
    none: () => ({}),
  } as never
  return {
    history: workspace.history!,
    fs: {
      readFile: async (path, options) => await workspace.readFile(path, options as never),
      stat: async path => await workspace.stat(path),
      exists: async path => await workspace.exists(path),
      list: async (path, options) => await workspace.list(path, options),
      glob: async (pattern, options) => await workspace.glob(pattern as never, options),
      search: async query => await workspace.search(query),
      materializeSources: async options => await workspace.materializeSources?.(options) ?? {
        bytes: 0,
        directories: 0,
        durationMs: 0,
        files: 0,
        path: options?.path || "",
        sources: [],
      },
    },
    getMeta: async key => await workspace.getMeta?.(key),
    tools,
  }
}

function writableFacade(workspace: ReturnType<typeof createWorkspace>): WritableWorkspaceFacade {
  const tools = {
    inspect: () => ({}),
    none: () => ({}),
    write: () => ({}),
  } as never
  const facade: WritableWorkspaceFacade = {
    capabilities: async () => await workspace.capabilities?.() ?? { conditionalWrites: false },
    deletePartition: async partition => await workspace.deletePartition(partition),
    diff: async options => await workspace.diff(options),
    listPartitions: async options => await workspace.listPartitions(options),
    fs: {
      appendFile: async (path, content) => {
        const current = await workspace.readFile(path).catch(() => "")
        await workspace.writeFile(path, `${current}${content}`)
      },
      copyFile: async (from, to) => {
        await workspace.writeFile(to, await workspace.readFile(from, { encoding: "binary" }))
      },
      exists: async path => await workspace.exists(path),
      glob: async (pattern, options) => await workspace.glob(pattern as never, options),
      list: async (path, options) => await workspace.list(path || "", options),
      mkdir: async (path, options) => await workspace.mkdir(path, options),
      rename: async (from, to) => {
        await workspace.writeFile(to, await workspace.readFile(from, { encoding: "binary" }))
        await workspace.rm(from, { force: true, recursive: true })
      },
      readFile: async (path, options) => await workspace.readFile(path, options as never),
      rm: async (path, options) => await workspace.rm(path, options),
      search: async query => await workspace.search(query),
      stat: async path => await workspace.stat(path),
      writeFile: async (path, content, options) => await workspace.writeFile(path, content, options),
    },
    getMeta: async key => await workspace.getMeta?.(key),
    history: {
      ...workspace.history!,
      deleteRef: async options => await workspace.history!.deleteRef!(options),
      checkpoint: async options => await workspace.snapshot({ name: options?.message }),
      rebase: async options => await workspace.rebase(options),
    },
    materializeSources: async options => await workspace.materializeSources?.(options) ?? {
      bytes: 0,
      directories: 0,
      durationMs: 0,
      files: 0,
      path: options?.path || "",
      sources: [],
    },
    setMeta: async (key, value) => await workspace.setMeta?.(key, value),
    snapshot: async options => await workspace.snapshot(options),
    startSession: async options => await workspace.startSession(options),
    sync: async options => await workspace.sync(options),
    tools,
  }
  forwardWorkspaceMetadataTarget(workspace, facade)
  return facade
}

async function unresolvedItem(key: string): Promise<never> {
  throw new Error(`unresolved source read: ${key}`)
}

function resolveOverlay(
  base: ReadonlyWorkspaceFacade,
  definition: WorkspaceDefinition,
  options: Partial<WorkspaceSourceResolutionOptions> = {},
) {
  return createWorkspaceSourceResolutionFacade(base, definition, { invocation, overlay: true, ...options })
}

async function runShell(workspace: ReadonlyWorkspaceFacade, command: string, sourceRequests = false): Promise<WorkspaceShellResult> {
  return await (sourceRequests ? workspace.tools.inspect({ sourceRequests: true }) : workspace.tools).shell.execute!(
    { command },
    { toolCallId: "test", messages: [] } as never,
  ) as WorkspaceShellResult
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("Workspace Source Resolution", () => {
  it("filters each listing and search against the current selected paths", async () => {
    const definition: WorkspaceDefinition = { name: "docs", store: { driver: "memory" } }
    const base = createWorkspace(definition)
    await base.writeFile("docs/team/a.md", "needle")
    await base.writeFile("docs/team-two/b.md", "needle")
    const paths = ["/docs/team/"]
    const { workspace } = await resolveOverlay(facade(base), definition, scope("team", paths))

    const list = async () => (await workspace.fs.list("", { recursive: true })).map(entry => entry.path)
    const search = async () => (await workspace.fs.search({ pattern: "needle" })).map(hit => hit.path)
    expect(await list()).toEqual(["docs", "docs/team", "docs/team/a.md"])
    expect(await search()).toEqual(["docs/team/a.md"])

    paths.pop()
    expect(await list()).toEqual([])
    expect(await search()).toEqual([])

    paths.push("")
    expect(await search()).toEqual(["docs/team-two/b.md", "docs/team/a.md"])
  })

  it("keeps renamed write tools disabled in a Source overlay", async () => {
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    const resolved = await resolveOverlay(writableFacade(base), { name: "support" })
    const workspace = resolved.workspace as WritableWorkspaceFacade

    const tools = workspace.tools.write({ writeFile: true, copyFile: true, rename: true, copyPath: false, movePath: false })
    expect(tools).toHaveProperty("writeFile")
    expect(tools).not.toHaveProperty("copyFile")
    expect(tools).not.toHaveProperty("rename")
  })

  it("does not treat inherited files as a custom source definition", async () => {
    const source = Object.create({ files: [{ path: "inherited.md", content: "unexpected" }] }) as {
      getKeys: () => Promise<string[]>
      getItem: (key: string) => Promise<unknown>
    }
    source.getKeys = async () => ["declared.md"]
    source.getItem = async key => ({ key, path: key, content: "declared" })

    const resolved = custom(source as never)
    await expect(resolved.getKeys({} as never)).resolves.toEqual(["declared.md"])
  })

  it("exposes invocation context values directly to source resolvers", async () => {
    const values = new Map<string, unknown>([
      ["channel", { meta: { customer: "acme" } }],
    ])
    let resolvedContext: WorkspaceSourceResolutionContext | undefined
    const resolve = vi.fn((context: WorkspaceSourceResolutionContext) => {
      resolvedContext = context
      return false as const
    })

    await resolveWorkspaceSources({
      name: "support",
      sources: {
        ingestion: custom({
          resolve,
          getKeys: keysOf(),
          getItem: unresolvedItem,
        }),
      },
    }, {
      invocation: {
        context: {
          entries: () => values.entries(),
          get: (id: string) => values.get(id) as never,
          has: id => values.has(id),
          toJSON: () => Object.fromEntries(values),
        },
      },
    })

    expect(resolve).toHaveBeenCalledWith(expect.objectContaining({
      channel: { meta: { customer: "acme" } },
      invocation: expect.objectContaining({ context: expect.any(Object) }),
      source: expect.objectContaining({ key: "ingestion" }),
      workspace: expect.objectContaining({ name: "support" }),
    }))
    expect(resolvedContext?.invocation.context.get("channel")).toEqual({ meta: { customer: "acme" } })
  })

  it("resolves source origin, mount, and scope-aware fingerprint", async () => {
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        ingestion: customerSource(),
      },
    }

    const resolved = await resolveWorkspaceSources(definition, scope("acme", ["ingestion/acme"]))
    const [ingestion] = normalizeWorkspaceSources(resolved.sources)

    expect(ingestion).toMatchObject({
      key: "ingestion",
      mountPath: "ingestion/acme",
    })
    expect(ingestion.source.fingerprint).toMatchObject({
      source: { customer: "acme" },
      sourceResolution: {
        selectedWorkspaceScope: {
          name: "acme",
          paths: ["ingestion/acme"],
          role: "viewer",
        },
      },
    })
  })

  it("defaults resolved GitHub sources to lazy materialization", async () => {
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        ingestion: github(() => ({
          repo: "acme/ingestion",
          root: "dbt/acme",
          mount: "ingestion/acme",
        })),
      },
    }

    const resolved = await resolveWorkspaceSources(definition, scope("acme", ["ingestion/acme"]))
    const [ingestion] = normalizeWorkspaceSources(resolved.sources)

    expect(ingestion).toMatchObject({
      materialize: "lazy",
      mountPath: "ingestion/acme",
    })
  })

  const pullRequestPortal = {
    key: "portal",
    materialize: "lazy",
    mountPath: "portal",
    source: {
      fingerprint: {
        source: {
          ref: "refs/pull/42/head",
          repo: "quiver/portal",
          root: "portal",
        },
      },
    },
  }

  it.each(Object.entries({
    "defaults resolved GitHub sources from pull request context": {
      pullRequest: { pullRequest: { source: { ref: "refs/pull/42/head", repo: "quiver/portal" } } },
      expected: pullRequestPortal,
    },
    "defaults resolved GitHub sources from flat pull request context": {
      pullRequest: { headRef: "refs/pull/42/head", repository: "quiver/portal" },
      expected: pullRequestPortal,
    },
    "prefers explicit source metadata from flat pull request context": {
      pullRequest: { headRef: "feature", repository: "quiver/portal", source: { repo: "contributor/portal" } },
      expected: { source: { fingerprint: { source: { ref: "feature", repo: "contributor/portal" } } } },
    },
  }))("%s", async (_title, { pullRequest, expected }) => {
    const definition: WorkspaceDefinition = {
      name: "review",
      sources: {
        portal: github(() => ({
          root: "portal",
        })),
      },
    }
    const resolved = await resolveWorkspaceSources(definition, {
      invocation: {
        context: {
          entries: () => new Map<string, unknown>().entries(),
          get: (id: string) => id === "pullRequest" ? pullRequest : undefined,
          has: (id: string) => id === "pullRequest",
          toJSON: () => ({}),
        },
      },
    })
    const [portal] = normalizeWorkspaceSources(resolved.sources)

    expect(portal).toMatchObject(expected)
  })

  it("resolves fetch sources from fetch resolvers", async () => {
    const resolveFetch = vi.fn(({ selectedWorkspaceScope }) => ({
      body: { customer: selectedWorkspaceScope?.name },
      method: "POST" as const,
      request: {
        headers: { "x-customer": selectedWorkspaceScope?.name ?? "unknown" },
      },
      url: "https://portal.example.com/runtime/inventory-health",
    }))
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        inventoryHealthSummary: urlSource(resolveFetch),
      },
    }

    const descriptorPath = workspaceSourceRequestDescriptorPath("inventoryHealthSummary")
    const resolved = await resolveWorkspaceSources(definition, scope("acme", [descriptorPath]))
    const resolvedSource = normalizeWorkspaceSources(resolved.sources).find(source => source.key === "inventoryHealthSummary")?.source

    expect(resolveFetch).toHaveBeenCalledWith(expect.objectContaining({
      selectedWorkspaceScope: expect.objectContaining({ name: "acme" }),
      source: {
        key: "inventoryHealthSummary",
        mountPath: "inventoryHealthSummary",
      },
      workspace: expect.objectContaining({ name: "support" }),
    }))
    expect(resolvedSource).toBeDefined()
    expect(isWorkspaceSourceRequestOnly(resolvedSource!)).toBe(true)
    expect(getWorkspaceSourceRequestDescriptor(resolvedSource!)).toMatchObject({
      credentials: { headers: ["x-customer"] },
      method: "POST",
      request: { body: { customer: "acme" } },
      url: "https://portal.example.com/runtime/inventory-health",
    })
  })

  it("hides fetch sources when fetch resolvers return false", async () => {
    const resolveFetch = vi.fn((): false => false)
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        inventoryHealthSummary: urlSource(resolveFetch),
      },
    }

    const resolved = await resolveWorkspaceSources(
      definition,
      scope("support", [workspaceSourceRequestDescriptorPath("inventoryHealthSummary")]),
    )

    expect(resolveFetch).toHaveBeenCalledTimes(1)
    expect(resolved.sources).toEqual({})
  })

  it("preserves explicit source binding options after source resolution", async () => {
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        ingestion: {
          source: resolverSource({
            async resolve() {
              return keyedSource(["models/orders.sql"], "select 1\n")
            },
          }),
          mount: "ingestion/acme",
          sync: { stale: "remove" },
        },
      },
    }

    const resolved = await resolveWorkspaceSources(definition, scope("acme", ["ingestion/acme"]))
    const [ingestion] = normalizeWorkspaceSources(resolved.sources)

    expect(ingestion).toMatchObject({
      materialize: "none",
      mountPath: "ingestion/acme",
      sync: { stale: "remove" },
    })
  })

  it("preserves request descriptors on resolved fetch sources", async () => {
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        hiddenInventory: urlSource({
          url: "https://portal.example.com/runtime/hidden-inventory",
        }),
        inventoryHealthSummary: resolverSource({
          async resolve() {
            return urlSource({
              query: { region: "eu" },
              url: "https://portal.example.com/runtime/inventory-health",
            })
          },
        }, unresolvedItem),
      },
    }

    const descriptorPath = workspaceSourceRequestDescriptorPath("inventoryHealthSummary")
    const resolved = await resolveWorkspaceSources(definition, scope("support", [descriptorPath]))
    const resolvedSource = normalizeWorkspaceSources(resolved.sources).find(source => source.key === "inventoryHealthSummary")?.source

    expect(resolvedSource).toBeDefined()
    expect(isWorkspaceSourceRequestOnly(resolvedSource!)).toBe(true)
    expect(getWorkspaceSourceRequestDescriptor(resolvedSource!)).toMatchObject({
      method: "GET",
      request: { query: { region: "eu" } },
      url: "https://portal.example.com/runtime/inventory-health",
    })
  })

  it("preserves controlled curl execution on resolved fetch source facades", async () => {
    const request = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ status: "ok" }), {
      headers: { "content-type": "application/json" },
      status: 200,
    }))
    const requestFactory = vi.fn(({ selectedWorkspaceScope }) => ({
      headers: { "x-scope": selectedWorkspaceScope?.name },
    }))
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    const querySchema = {
      "~standard": {
        jsonSchema: { input: () => ({ properties: { region: { type: "string" } }, type: "object" }) },
        validate(input: unknown) {
          return { value: input as Record<string, unknown> }
        },
      },
    } as const
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        inventoryHealthSummary: resolverSource({
          async resolve() {
            return urlSource({
              cookies: { auth_token: "secret" },
              querySchema,
              request: requestFactory,
              url: "https://portal.example.com/runtime/inventory-health",
            })
          },
        }, unresolvedItem),
      },
    }

    const { workspace } = await createWorkspaceSourceResolutionFacade(
      facade(base),
      definition,
      scope("support", [workspaceSourceRequestDescriptorPath("inventoryHealthSummary")]),
    )
    const result = await workspace.tools.inspect({ sourceRequests: true }).shell.execute!(
      { command: "curl 'https://portal.example.com/runtime/inventory-health?region=eu'" },
      { toolCallId: "test", messages: [] } as never,
    ) as WorkspaceShellResult

    expect(result).toMatchObject({ exitCode: 0, stdout: JSON.stringify({ status: "ok" }, null, 2) })
    const hiddenResult = await workspace.tools.inspect({ sourceRequests: true }).shell.execute!(
      { command: "curl 'https://portal.example.com/runtime/hidden-inventory'" },
      { toolCallId: "test", messages: [] } as never,
    ) as WorkspaceShellResult

    expect(hiddenResult).toMatchObject({
      exitCode: 126,
      stderr: expect.stringContaining("not visible in the selected workspace scope"),
    })
    const init = request.mock.calls[0]?.[1] as RequestInit
    expect((init.headers as Headers).get("cookie")).toBe("auth_token=secret")
    expect((init.headers as Headers).get("x-scope")).toBe("support")
    expect(request).toHaveBeenCalledOnce()
    expect(requestFactory).toHaveBeenCalledWith(expect.objectContaining({
      selectedWorkspaceScope: expect.objectContaining({ name: "support" }),
    }))
  })

  it("replays agent shell command transcripts against source-backed workspace sessions", async () => {
    const request = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ status: "ok" }), {
      headers: { "content-type": "application/json" },
      status: 200,
    }))
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        inventoryHealthSummary: urlSource({
          url: "https://portal.example.com/runtime/inventory-health",
        }),
        portal: custom({
          materialize: "lazy",
          mount: "portal",
          getKeys: keysOf(
            "app/pages/ordersuggestions.vue",
            "app/components/ordersuggestions/MonthsOfStockCell.vue",
            "other/unrelated.txt",
          ),
          async getItem(key) {
            if (key === "other/unrelated.txt") throw new Error("unscoped source materialization")
            return {
              key,
              path: key,
              content: key.endsWith(".vue")
                ? "label: Months of Stock (Incl. Order Suggestion)\nvalue: months_of_stock_incl_order_suggestion\n"
                : "",
            }
          },
        }),
        forecastingEngine: keyedSource(
          ["services/purchase_orders/dtos.py"],
          "months_of_stock_incl_order_suggestion = stock_after_order / monthly_forecast\n",
          { materialize: "lazy", mount: "forecasting-engine" },
        ),
      },
    }

    const { workspace } = await resolveOverlay(facade(base), definition, {
      selectedWorkspaceScope: {
        all: false,
        name: "support",
        paths: [
          "portal",
          "forecasting-engine",
          workspaceSourceRequestDescriptorPath("inventoryHealthSummary"),
        ],
        role: "viewer",
      },
    })

    await expect(runShell(workspace, "grep -ri \"Months of Stock\" portal/app")).resolves.toMatchObject({
      event: "command_finished",
      exitCode: 0,
      stderr: "",
      stdout: expect.stringContaining("portal/app/pages/ordersuggestions.vue"),
    })
    await expect(runShell(workspace, "find portal/app -name 'MonthsOfStockCell.vue'")).resolves.toMatchObject({
      event: "command_finished",
      exitCode: 0,
      stderr: "",
      stdout: "portal/app/components/ordersuggestions/MonthsOfStockCell.vue\n",
    })
    await expect(runShell(workspace, "cat forecasting-engine/services/purchase_orders/dtos.py | grep -i \"months\"")).resolves.toMatchObject({
      event: "command_finished",
      exitCode: 0,
      stderr: "",
      stdout: "months_of_stock_incl_order_suggestion = stock_after_order / monthly_forecast\n",
    })
    await expect(runShell(workspace, "curl 'https://portal.example.com/runtime/inventory-health'", true)).resolves.toMatchObject({
      event: "command_finished",
      exitCode: 0,
      stdout: JSON.stringify({ status: "ok" }, null, 2),
    })
    expect(request).toHaveBeenCalledOnce()
  })

  it("requires descriptor visibility for request-only sources", async () => {
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        inventory: urlSource({
          url: "https://portal.example.com/runtime/inventory-health",
        }),
      },
    }

    const { definition: resolvedDefinition, workspace } = await createWorkspaceSourceResolutionFacade(
      facade(createWorkspace({ name: "support", store: { driver: "memory" } })),
      definition,
      scope("status", ["status/summary.json"]),
    )

    expect(resolvedDefinition.sources).not.toHaveProperty("inventory")
    expect(getWorkspaceSourceRequestExecution(workspace.fs)).toBeUndefined()
    await expect(workspace.fs.list(".vitehub/sources")).resolves.toEqual([])
  })

  it("keeps finite request sources while hiding unselected request descriptors", async () => {
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        inventory: urlSource({
          url: "https://portal.example.com/runtime/inventory-health",
          workspacePath: "status/summary.json",
        }),
      },
    }

    const { definition: resolvedDefinition, workspace } = await createWorkspaceSourceResolutionFacade(
      facade(createWorkspace({ name: "support", store: { driver: "memory" } })),
      definition,
      scope("status", ["status/summary.json"]),
    )

    expect(resolvedDefinition.sources).toHaveProperty("inventory")
    await expect(workspace.fs.exists("status/summary.json")).resolves.toBe(true)
    expect(getWorkspaceSourceRequestExecution(workspace.fs)).toBeUndefined()
    await expect(workspace.fs.list(".vitehub/sources")).resolves.toEqual([])
  })

  it("omits resolved sources outside the selected Access paths", async () => {
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        ingestion: resolverSource({
          async resolve() {
            return keyedSource(["models/orders.sql"], "select 1\n", { mount: "ingestion/globex" })
          },
        }),
      },
    }

    const resolved = await resolveWorkspaceSources(definition, scope("acme", ["ingestion/acme"]))

    expect(resolved.sources).not.toHaveProperty("ingestion")
  })

  it("keeps sources whose concrete paths intersect the selected Access paths", async () => {
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        privateDocs: keyedSource(["secret.md"], "secret\n", { materialize: "lazy", mount: "private" }),
        publicDocs: keyedSource(["README.md"], "public\n", { materialize: "lazy", mount: "public" }),
        restrictedDocs: keyedSource(
          ["secret.md"],
          "restricted\n",
          { materialize: "lazy", mount: "public/restricted" },
        ),
      },
    }

    const { definition: resolvedDefinition, workspace } = await resolveOverlay(
      facade(base),
      definition, scope("public", ["public"]))

    expect(resolvedDefinition.sources).toHaveProperty("publicDocs")
    expect(resolvedDefinition.sources).not.toHaveProperty("privateDocs")
    expect(resolvedDefinition.sources).toHaveProperty("restrictedDocs")
    await expect(workspace.fs.readFile("public/README.md")).resolves.toBe("public\n")
    await expect(workspace.fs.exists("private/secret.md")).resolves.toBe(false)
    await expect(workspace.fs.readFile("public/restricted/secret.md")).resolves.toBe("restricted\n")
  })

  it("filters root-mounted finite sources by probe paths", async () => {
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        privateReadme: file("private.md"),
        publicReadme: file("public.md"),
      },
    }

    const resolved = await resolveWorkspaceSources(definition, scope("public", ["public.md"]))

    expect(resolved.sources).toHaveProperty("publicReadme")
    expect(resolved.sources).not.toHaveProperty("privateReadme")
  })

  it("keeps scoped-out source subpaths hidden in overlays", async () => {
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    await base.writeFile("docs/private.md", "stale secret\n")
    const getItem = vi.fn(async (key: string) => ({
      content: key === "public.md" ? "public\n" : "secret\n",
      key,
      path: key,
    }))
    const definition: WorkspaceDefinition = docsDefinition("support", custom({
      materialize: "lazy",
      mount: "docs",
      getKeys: keysOf("public.md", "private.md"),
      getItem,
    }))

    const { definition: resolvedDefinition, workspace } = await resolveOverlay(
      facade(base),
      definition, scope("public", ["docs/public.md"]))

    expect(resolvedDefinition.sources).toHaveProperty("docs")
    await expect(workspace.fs.readFile("docs/public.md")).resolves.toBe("public\n")
    await expect(workspace.fs.readFile("docs/private.md")).rejects.toThrow("does not exist")
    await expect(workspace.fs.exists("docs/private.md")).resolves.toBe(false)
    await expect(workspace.fs.list("docs")).resolves.toEqual([
      expect.objectContaining({ path: "docs/public.md", type: "file" }),
    ])
    await expect(workspace.fs.search({ pattern: "secret", paths: ["docs"] })).resolves.toEqual([])
    expect(getItem).not.toHaveBeenCalledWith("private.md", expect.anything())
  })

  it("preserves scoped live source paths populated during prepare", async () => {
    const content = JSON.stringify([{ path: "/docs/getting-started/introduction" }], null, 2)
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        nuxt: mcpResources({
          mount: "resources",
          server: {
            async listResources() {
              return {
                resources: [{
                  name: "documentation-pages",
                  uri: "resource://nuxt-com/documentation-pages",
                }],
              }
            },
            async readResource({ uri }) {
              return {
                contents: [{
                  mimeType: "application/json",
                  text: content,
                  uri,
                }],
              }
            },
          },
        }),
      },
    }

    const { workspace } = await resolveOverlay(
      facade(createWorkspace({ name: "support", store: { driver: "memory" } })),
      definition, scope("docs", ["resources/nuxt-com/documentation-pages.json"]))

    await expect(workspace.fs.exists("resources/nuxt-com/documentation-pages.json")).resolves.toBe(true)
    await expect(workspace.fs.list("resources/nuxt-com")).resolves.toEqual([
      { path: "resources/nuxt-com/documentation-pages.json", type: "file" },
    ])
    await expect(workspace.fs.readFile("resources/nuxt-com/documentation-pages.json")).resolves.toBe(content)
  })

  it("layers resolved source-backed paths over the base Workspace without persistent cross-scope materialization", async () => {
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    await base.writeFile("notes.md", "base workspace\n")
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        ingestion: customerSource(),
      },
    }

    const { workspace } = await createWorkspaceSourceResolutionFacade(
      facade(base),
      definition,
      scope("acme", ["ingestion/acme"]),
    )

    await expect(workspace.fs.readFile("notes.md")).resolves.toBe("base workspace\n")
    await expect(workspace.fs.readFile("ingestion/acme/models/orders.sql")).resolves.toBe("select * from acme_orders\n")
    await expect(workspace.fs.exists("ingestion/globex/models/orders.sql")).resolves.toBe(false)
    await expect(base.exists("ingestion/acme/models/orders.sql")).resolves.toBe(false)
  })

  it("preserves base Workspace files for non-lazy sources in overlays", async () => {
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    await base.writeFile("docs/README.md", "# Docs\n")
    const definition: WorkspaceDefinition = docsDefinition(
      "support",
      keyedSource(["README.md"], "# Source docs\n", { mount: "docs" }),
    )

    const { workspace } = await resolveOverlay(facade(base), definition)

    await expect(workspace.fs.readFile("docs/README.md")).resolves.toBe("# Docs\n")
  })

  it("does not serve stale base files as lazy source output in overlays", async () => {
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    await base.writeFile("ingestion/acme/old.sql", "stale\n")
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        ingestion: keyedSource(
          ["models/orders.sql"],
          "select 1\n",
          { materialize: "lazy", mount: "ingestion/acme" },
        ),
      },
    }

    const { workspace } = await resolveOverlay(facade(base), definition)

    await expect(workspace.fs.readFile("ingestion/acme/models/orders.sql")).resolves.toBe("select 1\n")
    await expect(workspace.fs.readFile("ingestion/acme/old.sql")).rejects.toThrow("does not exist")
  })

  it.each(["memory", "local"])("serves unchanged legacy %s startup Source snapshots through overlays", async (provider) => {
    const getItem = vi.fn(async (key: string) => ({ key, content: "prepared\n" }))
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        docs: custom({
          materialize: "startup",
          async getKeys() { return ["ready.md"] },
          getItem,
        }),
      },
      store: { driver: "memory" },
    }
    const base = createWorkspace(definition)
    await base.materializeSources?.({ sources: ["docs"] })
    getItem.mockRejectedValue(new Error("provider unavailable"))

    const baseFacade = facade(base)
    provideWorkspaceStoreTarget(baseFacade, () => ({ provider }))
    const { workspace } = await resolveOverlay(baseFacade, definition)

    await expect(workspace.fs.readFile("docs/ready.md")).resolves.toBe("prepared\n")
    expect(getItem).toHaveBeenCalledTimes(provider === "local" ? 2 : 1)
  })

  describe("expired startup Source snapshots", () => {
    const snapshotKey = "workspace:support:source:docs:snapshot"

    function expiringDocs() {
      const getKeys = vi.fn(async () => ["guide.md"])
      const definition: WorkspaceDefinition = {
        name: "support",
        sources: {
          docs: custom({
            cache: { maxAge: 3600 },
            materialize: "startup",
            getKeys,
            async getItem(key) { return { key, content: "guide\n" } },
          }),
          invocationDocs: resolverSource({
            materialize: "startup",
            mount: "invocation",
            async resolve() {
              return keyedSource(["notes.md"], "invocation only\n", {
                cache: { maxAge: 3600 },
                materialize: "startup",
                mount: "invocation",
              })
            },
          }, unresolvedItem),
        },
        store: { driver: "memory" },
      }
      return { definition, getKeys }
    }

    async function materializedAt(base: ReturnType<typeof createWorkspace>) {
      const snapshot = await base.getMeta?.(snapshotKey) as { materializedAt?: string } | undefined
      return snapshot?.materializedAt
    }

    async function overlay(base: ReturnType<typeof createWorkspace>, definition: WorkspaceDefinition) {
      const { workspace } = await resolveOverlay(facade(base), definition)
      return workspace
    }

    afterEach(() => {
      vi.useRealTimers()
    })

    it("persists an overlay refresh to the base Workspace", async () => {
      vi.useFakeTimers({ toFake: ["Date"] })
      vi.setSystemTime(new Date("2026-12-08T12:00:00Z"))
      const { definition, getKeys } = expiringDocs()
      const base = createWorkspace(definition)
      await base.materializeSources?.({ sources: ["docs"] })
      vi.setSystemTime(new Date("2026-12-08T14:00:00Z"))

      const first = await (await overlay(base, definition)).fs.materializeSources?.({ path: "" })
      const second = await (await overlay(base, definition)).fs.materializeSources?.({ path: "" })

      expect(first?.sources.find(source => source.source === "docs")?.cacheStatus).toBe("miss")
      expect(second?.sources.find(source => source.source === "docs")?.cacheStatus).toBe("hit")
      expect(getKeys).toHaveBeenCalledTimes(2)
      await expect(materializedAt(base)).resolves.toBe("2026-12-08T14:00:00.000Z")
      await expect(base.exists("invocation/notes.md")).resolves.toBe(false)
    })

    it("persists a writable overlay refresh to the local Store", async () => {
      const root = await mkdtemp(join(tmpdir(), "vitehub-startup-overlay-"))
      try {
        vi.useFakeTimers({ toFake: ["Date"] })
        vi.setSystemTime(new Date("2026-12-08T12:00:00Z"))
        const { definition, getKeys } = expiringDocs()
        definition.store = { driver: "local", root, locks: "process" }
        const base = useWorkspaceFacade("support", { definition, mode: "write" })
        await base.materializeSources({ sources: ["docs"] })
        vi.setSystemTime(new Date("2026-12-08T14:00:00Z"))

        for (const cacheStatus of ["miss", "hit"]) {
          const { workspace } = await resolveOverlay(base, definition)
          expect(workspace).toHaveProperty("materializeSources", expect.any(Function))
          const result = await (workspace as WritableWorkspaceFacade).materializeSources()
          expect(result.sources).toContainEqual(expect.objectContaining({ source: "docs", cacheStatus }))
        }

        expect(getKeys).toHaveBeenCalledTimes(2)
        await expect(base.getMeta?.(snapshotKey)).resolves.toMatchObject({ materializedAt: "2026-12-08T14:00:00.000Z" })
      }
      finally {
        await rm(root, { force: true, recursive: true })
      }
    })

    it("refreshes only granted files in a scoped overlay", async () => {
      vi.useFakeTimers({ toFake: ["Date"] })
      vi.setSystemTime(new Date("2026-12-08T12:00:00Z"))
      const getItem = vi.fn(async (key: string) => ({ key, content: `${key}\n` }))
      const definition: WorkspaceDefinition = {
        name: "support",
        sources: {
          docs: custom({
            cache: { maxAge: 3600 },
            materialize: "startup",
            async getKeys() { return ["a.md", "b.md"] },
            getItem,
          }),
        },
        store: { driver: "memory" },
      }
      const base = createWorkspace(definition)
      await base.materializeSources?.()
      getItem.mockClear()
      vi.setSystemTime(new Date("2026-12-08T14:00:00Z"))

      const { workspace } = await resolveOverlay(facade(base), definition, scope("docs-a", ["docs/a.md"]))
      const result = await workspace.fs.materializeSources?.({ details: "paths" })

      expect(getItem.mock.calls.map(([key]) => key)).toEqual(["a.md"])
      expect(result?.sources).toEqual([expect.objectContaining({ source: "docs", paths: [expect.objectContaining({ path: "docs/a.md" })] })])
      await expect(materializedAt(base)).resolves.toBe("2026-12-08T12:00:00.000Z")
    })

    it("counts a partial overlay refresh once when the base snapshot is incomplete", async () => {
      const { definition } = expiringDocs()
      const base = createWorkspace(definition)
      const path = "docs/guide.md"
      await base.materializeSources?.({ path })
      await expect(base.getMeta?.(snapshotKey)).resolves.toMatchObject({ status: "updating" })
      const readBase = facade(base)
      const materializeBase = vi.spyOn(readBase.fs, "materializeSources")
      const { workspace } = await resolveOverlay(readBase, definition)
      const completed: string[] = []

      const result = await workspace.fs.materializeSources?.({
        path,
        onProgress(event) {
          if (event.status === "completed") completed.push(event.source)
        },
      })

      expect(completed).toEqual(["docs"])
      expect(result?.files).toBe(1)
      expect(materializeBase).not.toHaveBeenCalled()
    })

    it("shares one refresh across concurrent overlays", async () => {
      vi.useFakeTimers({ toFake: ["Date"] })
      vi.setSystemTime(new Date("2026-12-08T12:00:00Z"))
      const { definition, getKeys } = expiringDocs()
      const base = createWorkspace(definition)
      await base.materializeSources?.({ sources: ["docs"] })
      vi.setSystemTime(new Date("2026-12-08T14:00:00Z"))
      getKeys.mockClear()

      const overlays = await Promise.all([1, 2, 3, 4].map(async () => await overlay(base, definition)))
      await Promise.all(overlays.map(async workspace => await workspace.fs.materializeSources?.({ path: "" })))

      expect(getKeys).toHaveBeenCalledOnce()
      await expect(materializedAt(base)).resolves.toBe("2026-12-08T14:00:00.000Z")
      for (const workspace of overlays) {
        await expect(workspace.fs.readFile("docs/guide.md")).resolves.toBe("guide\n")
        await expect(workspace.fs.readFile("invocation/notes.md")).resolves.toBe("invocation only\n")
      }
      expect(getKeys).toHaveBeenCalledOnce()
    })

    it("materializes a resolved Source once when the caller passes the resolved definition", async () => {
      const { definition, getKeys } = expiringDocs()
      const declaredKeys = vi.fn(async () => ["declared.md"])
      definition.sources!.invocationDocs = custom({
        ...definition.sources!.invocationDocs as WorkspaceSource,
        getKeys: declaredKeys,
        async getItem(key) { return { key, content: "declared\n" } },
      })
      const base = createWorkspace(definition)
      await base.materializeSources?.({ path: "" })
      getKeys.mockClear()
      declaredKeys.mockClear()

      const resolved = await resolveWorkspaceSources(definition, { invocation })
      const { workspace } = await resolveOverlay(facade(base), resolved)
      const started: string[] = []
      const result = await workspace.fs.materializeSources?.({
        path: "",
        onProgress(event) { if (event.status === "started") started.push(event.source) },
      })

      expect(declaredKeys).not.toHaveBeenCalled()
      expect(getKeys).not.toHaveBeenCalled()
      expect(started.sort()).toEqual(["docs", "invocationDocs"])
      expect(result?.files).toBe(2)
      await expect(workspace.fs.readFile("invocation/notes.md")).resolves.toBe("invocation only\n")
    })

    it("finishes a shared refresh when the invocation that started it aborts", async () => {
      vi.useFakeTimers({ toFake: ["Date"] })
      vi.setSystemTime(new Date("2026-12-08T12:00:00Z"))
      let release!: () => void
      const gate = new Promise<void>((resolve) => { release = resolve })
      let blocking = false
      const getKeys = vi.fn(async () => ["guide.md"])
      const definition: WorkspaceDefinition = {
        name: "support",
        sources: {
          docs: custom({
            cache: { maxAge: 3600 },
            materialize: "startup",
            getKeys,
            async getItem(key) {
              if (blocking) await gate
              return { key, content: "guide\n" }
            },
          }),
        },
        store: { driver: "memory" },
      }
      const base = createWorkspace(definition)
      await base.materializeSources?.({ sources: ["docs"] })
      vi.setSystemTime(new Date("2026-12-08T14:00:00Z"))
      getKeys.mockClear()
      blocking = true

      const controller = new AbortController()
      const first = (await overlay(base, definition)).fs.materializeSources?.({ path: "", signal: controller.signal })
      await vi.waitFor(() => expect(getKeys).toHaveBeenCalledOnce())
      controller.abort(new Error("invocation stopped"))
      release()
      await expect(first).rejects.toThrow("invocation stopped")
      const second = await (await overlay(base, definition)).fs.materializeSources?.({ path: "" })

      expect(getKeys).toHaveBeenCalledOnce()
      expect(second?.sources.find(source => source.source === "docs")?.cacheStatus).toBe("hit")
      await expect(materializedAt(base)).resolves.toMatch(/^2026-12-08T14:00/)
    })
  })

  it("hides a startup Source that resolves to nothing after a shared refresh", async () => {
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        docs: keyedSource(["guide.md"], "guide\n", { materialize: "startup" }),
        tenant: custom({
          materialize: "startup",
          async resolve(): Promise<false> { return false },
          async getKeys() { return ["default.md"] },
          async getItem(key) { return { key, content: "default tenant\n" } },
        }),
      },
      store: { driver: "memory" },
    }
    const base = createWorkspace(definition)
    await base.materializeSources?.({ path: "" })
    await expect(base.exists("tenant/default.md")).resolves.toBe(true)

    const { workspace } = await resolveOverlay(facade(base), definition)
    await workspace.fs.materializeSources?.({ path: "" })

    await expect(workspace.fs.exists("tenant/default.md")).resolves.toBe(false)
    await expect(workspace.fs.readFile("docs/guide.md")).resolves.toBe("guide\n")
  })

  it("masks removed startup snapshot files after an overlay refresh", async () => {
    let keys = ["kept.md", "removed.md"]
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        docs: custom({
          materialize: "startup",
          async getKeys() { return keys },
          async getItem(key) { return { key, content: `${key}\n` } },
        }),
      },
      store: { driver: "memory" },
    }
    const base = createWorkspace(definition)
    await base.materializeSources?.({ sources: ["docs"] })
    keys = ["kept.md"]

    const { workspace } = await resolveOverlay(facade(base), definition)
    await workspace.fs.materializeSources?.({ sources: ["docs"] })

    await expect(workspace.fs.readFile("docs/kept.md")).resolves.toBe("kept.md\n")
    await expect(workspace.fs.readFile("docs/removed.md")).rejects.toThrow("does not exist")
    await expect(workspace.fs.exists("docs/removed.md")).resolves.toBe(false)
    await expect(workspace.fs.list("docs")).resolves.toEqual([
      expect.objectContaining({ path: "docs/kept.md", type: "file" }),
    ])
  })

  it("masks removed root-mounted startup files after an overlay refresh", async () => {
    let keys = ["kept.md", "removed.md"]
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        root: custom({
          materialize: "startup",
          mount: "",
          async getKeys() { return keys },
          async getItem(key) { return { key, content: `${key}\n` } },
        }),
      },
      store: { driver: "memory" },
    }
    const base = createWorkspace(definition)
    await base.materializeSources?.({ sources: ["root"] })
    keys = ["kept.md"]

    const { workspace } = await resolveOverlay(facade(base), definition)
    await workspace.fs.materializeSources?.({ sources: ["root"] })

    await expect(workspace.fs.readFile("kept.md")).resolves.toBe("kept.md\n")
    await expect(workspace.fs.exists("removed.md")).resolves.toBe(false)
  })

  it("does not serve startup snapshots outside the selected scope", async () => {
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        docs: custom({
          materialize: "startup",
          async getKeys() { return ["public.md", "private.md"] },
          async getItem(key) { return { key, content: `${key}\n` } },
        }),
      },
      store: { driver: "memory" },
    }
    const base = createWorkspace(definition)
    await base.materializeSources?.({ sources: ["docs"] })

    const { workspace } = await resolveOverlay(facade(base), definition, {
      selectedWorkspaceScope: {
        all: false,
        name: "public",
        paths: ["docs/public.md"],
        role: "reader",
        sources: ["docs"],
      },
    })

    await expect(workspace.fs.readFile("docs/public.md")).resolves.toBe("public.md\n")
    await expect(workspace.fs.readFile("docs/private.md")).rejects.toThrow("Workspace file does not exist")
  })

  it("reads only selected glob keys when materializing a scoped overlay", async () => {
    const getItem = vi.fn(async (key: string) => ({ key, content: key, metadata: { digest: key } }))
    const definition: WorkspaceDefinition = {
      name: "scoped-glob",
      sources: { docs: {
        ...glob("*.md"),
        materialize: "startup",
        async prepare() {},
        async getKeys() { return ["public.md", "private.md"] },
        async getMeta(key: string) { return { digest: key } },
        getItem,
      } },
      store: { driver: "memory" },
    }
    const { workspace } = await resolveOverlay(facade(createWorkspace({ ...definition, sources: {} })), definition, scope("public", ["docs/public.md"]))
    await workspace.fs.materializeSources?.({ path: "" })
    expect(getItem.mock.calls.map(([key]) => key)).toEqual(["public.md"])
  })

  it("does not serve root startup snapshots outside the selected scope", async () => {
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        docs: custom({
          materialize: "startup",
          mount: "",
          async getKeys() { return ["public.md", "private.md"] },
          async getItem(key) { return { key, content: `${key}\n` } },
        }),
      },
      store: { driver: "memory" },
    }
    const base = createWorkspace(definition)
    await base.materializeSources?.({ sources: ["docs"] })

    const { workspace } = await resolveOverlay(facade(base), definition, {
      selectedWorkspaceScope: {
        all: false,
        name: "public",
        paths: ["public.md"],
        role: "reader",
        sources: ["docs"],
      },
    })

    await expect(workspace.fs.readFile("public.md")).resolves.toBe("public.md\n")
    await expect(workspace.fs.readFile("private.md")).rejects.toThrow("Workspace file does not exist")
    await expect(workspace.fs.exists("private.md")).resolves.toBe(false)
    await expect(workspace.fs.list("", { recursive: true })).resolves.not.toEqual(
      expect.arrayContaining([expect.objectContaining({ path: "private.md" })]),
    )
    await expect(workspace.fs.glob("**/*.md")).resolves.toEqual([
      expect.objectContaining({ path: "public.md" }),
    ])
    await expect(workspace.fs.search({ pattern: "private", paths: [""] })).resolves.toEqual([])
  })

  it("does not serve parent startup snapshots through resolved child Sources", async () => {
    const childGetItem = vi.fn(async (key: string) => ({ key, content: "resolved\n" }))
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        docs: keyedSource(
          ["private/secret.md"],
          "prepared parent\n",
          { materialize: "startup", mount: "docs" },
        ),
        privateDocs: resolverSource({
          materialize: "lazy",
          mount: "docs/private",
          async resolve() {
            return custom({
              mount: "docs/private",
              async getKeys() { return ["secret.md"] },
              getItem: childGetItem,
            })
          },
        }, unresolvedItem),
      },
      store: { driver: "memory" },
    }
    const base = createWorkspace(definition)
    await base.materializeSources?.({ sources: ["docs"] })

    const { workspace } = await resolveOverlay(facade(base), definition)

    await expect(workspace.fs.readFile("docs/private/secret.md")).resolves.toBe("resolved\n")
    expect(childGetItem).toHaveBeenCalledOnce()
  })

  it("keeps source-backed paths read-only in writable overlays", async () => {
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    const definition: WorkspaceDefinition = {
      name: "support",
      rules: {
        "artifacts/**": { write: true },
        "artifacts/review.md": { write: true, maxBytes: 2 },
      },
      sources: {
        pullRequest: keyedSource(
          ["body.md"],
          "# Pull request\n",
          { materialize: "lazy", mount: "pull-request" },
        ),
      },
    }

    const { workspace } = await resolveOverlay(writableFacade(base), definition)
    const writable = workspace as WritableWorkspaceFacade

    await expect(writable.fs.readFile("pull-request/body.md")).resolves.toBe("# Pull request\n")
    await expect(writable.fs.writeFile("pull-request/body.md", "nope")).rejects.toThrow("read-only")
    await expect(writable.fs.mkdir("pull-request/new")).rejects.toThrow("read-only")
    await expect(writable.fs.rm("pull-request/body.md")).rejects.toThrow("read-only")
    await expect(writable.fs.copyFile("pull-request/body.md", "pull-request/copy.md")).rejects.toThrow("read-only")

    await expect(writable.fs.writeFile("artifacts/review.md", "nope")).rejects.toThrow("limits writes")
    await writable.fs.writeFile("artifacts/review.md", "ok")
    await writable.fs.copyFile("pull-request/body.md", "artifacts/body.md")
    await expect(writable.fs.rename("pull-request/body.md", "artifacts/moved.md")).rejects.toThrow("read-only")
    await expect(base.readFile("artifacts/review.md")).resolves.toBe("ok")
    await expect(base.readFile("artifacts/body.md")).resolves.toBe("# Pull request\n")
    await expect(base.exists("artifacts/moved.md")).resolves.toBe(false)
  })

  it("requires a Source write grant for every writable overlay mutation", async () => {
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    await base.writeFile("artifacts/draft.md", "draft")
    const definition: WorkspaceDefinition = {
      name: "support",
      rules: {
        "redirect/**": { validate: input => ({ ...input, path: input.path.replace(/^redirect\//, "pull-request/") }) },
      },
      sources: {
        pullRequest: keyedSource(
          ["body.md"],
          "# Pull request\n",
          { materialize: "lazy", mount: "pull-request" },
        ),
      },
    }

    const { workspace } = await resolveOverlay(writableFacade(base), definition)
    const writable = workspace as WritableWorkspaceFacade

    await expect(writable.fs.appendFile("pull-request/body.md", "nope")).rejects.toThrow("read-only")
    await expect(writable.fs.rename("artifacts/draft.md", "pull-request/draft.md")).rejects.toThrow("read-only")
    await expect(writable.fs.writeFile("redirect/body.md", "nope")).rejects.toThrow("read-only")
    await expect(writable.fs.mkdir("redirect/new")).rejects.toThrow("read-only")
    await expect(writable.fs.rm("redirect/body.md", { force: true })).rejects.toThrow("read-only")

    const session = await writable.startSession()
    try {
      await expect(session.writeFile("pull-request/body.md", "nope")).rejects.toThrow("read-only")
      await expect(session.mkdir("pull-request/new")).rejects.toThrow("read-only")
      await expect(session.rm("pull-request/body.md")).rejects.toThrow("read-only")
    }
    finally {
      await session.close()
    }

    await expect(writable.fs.readFile("pull-request/body.md")).resolves.toBe("# Pull request\n")
    await expect(base.readFile("artifacts/draft.md")).resolves.toBe("draft")
    await expect(base.exists("pull-request")).resolves.toBe(false)
  })

  it("accepts unregistered custom writable facades while guarding Source paths", async () => {
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    const registered = writableFacade(base)
    const facade: WritableWorkspaceFacade = { ...registered, fs: { ...registered.fs } }
    expect(await resolveWorkspaceMetadataTarget(facade)).toBeUndefined()
    const write = vi.spyOn(facade.fs, "writeFile")
    const { workspace } = await resolveOverlay(
      facade,
      docsDefinition("support", keyedSource(["guide.md"], "guide", { mount: "docs", materialize: "lazy" })),
    )
    const writable = workspace as WritableWorkspaceFacade
    await writable.fs.writeFile("notes/draft.md", "draft")
    expect(write.mock.calls[0]?.slice(0, 2)).toEqual(["notes/draft.md", "draft"])
    await expect(base.readFile("notes/draft.md")).resolves.toBe("draft")
    await expect(writable.fs.writeFile("docs/guide.md", "forged")).rejects.toThrow("read-only")
    await expect(writable.fs.mkdir("docs/new")).rejects.toThrow("read-only")
    await expect(writable.fs.rm("docs/guide.md")).rejects.toThrow("read-only")
    expect(write).toHaveBeenCalledTimes(1)
  })

  it("preserves a custom history checkpoint receiver", async () => {
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    class History {
      #base = base
      #history = writableFacade(base).history
      async head() { return await this.#history.head() }
      async list(options: Parameters<WritableWorkspaceFacade["history"]["list"]>[0]) { return await this.#history.list(options) }
      async refs() { return await this.#history.refs() }
      async open(id: string) { return await this.#history.open(id) }
      async usage() { return await this.#history.usage() }
      async diff(options: Parameters<WritableWorkspaceFacade["history"]["diff"]>[0]) { return await this.#history.diff(options) }
      async commit(options: Parameters<WritableWorkspaceFacade["history"]["commit"]>[0]) { return await this.#history.commit(options) }
      async deleteRef(options: Parameters<WritableWorkspaceFacade["history"]["deleteRef"]>[0]) { return await this.#history.deleteRef(options) }
      async checkpoint() { return await this.#base.snapshot() }
      async rebase() {}
    }
    const facade = writableFacade(base)
    facade.history = new History()
    const resolved = await resolveOverlay(facade, { name: "support" })
    const history = (resolved.workspace as WritableWorkspaceFacade).history
    await expect(history.checkpoint()).resolves.toMatchObject({})
    await expect(history.head()).rejects.toMatchObject({ code: "WORKSPACE_OPERATION_UNSUPPORTED" })
    await expect(history.diff({ to: "revision" })).rejects.toMatchObject({ code: "WORKSPACE_OPERATION_UNSUPPORTED" })
    await expect(history.commit({ ifHead: null, files: {} })).rejects.toMatchObject({ code: "WORKSPACE_OPERATION_UNSUPPORTED" })
  })

  it("reports no ref deletion or revision stats on a partial scope", async () => {
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    const facade = writableFacade(base)
    facade.capabilities = async () => ({ ...(await base.capabilities()), retainedHistory: true, deleteRef: true, revisionStats: true })
    const partial = await resolveOverlay(facade, { name: "support" }, scope("support", ["notes"]))
    const history = (partial.workspace as WritableWorkspaceFacade).history
    await expect((partial.workspace as WritableWorkspaceFacade).capabilities()).resolves.toMatchObject({ retainedHistory: false, deleteRef: false, revisionStats: false })
    await expect(history.deleteRef({ ref: "main" })).rejects.toMatchObject({ code: "WORKSPACE_OPERATION_UNSUPPORTED", data: { operation: "deleteRef" } })
    await expect(history.usage()).rejects.toMatchObject({ code: "WORKSPACE_OPERATION_UNSUPPORTED", data: { operation: "revisionStats" } })
    const complete = await resolveOverlay(facade, { name: "support" })
    await expect((complete.workspace as WritableWorkspaceFacade).capabilities()).resolves.toMatchObject({ deleteRef: true, revisionStats: true })
  })

  it.each([false, true])("keeps parent Source guards during nested sync and ordinary writes (wrapped: %s)", async (wrapped) => {
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    const parent = await resolveOverlay(writableFacade(base), {
      name: "support",
      sources: { protected: keyedSource(["guide.md"], "parent", { mount: "docs", materialize: "lazy" }) },
    })
    const enclosing = parent.workspace as WritableWorkspaceFacade
    const wrapper = Object.fromEntries(Object.entries(enclosing)) as unknown as WritableWorkspaceFacade
    wrapper.fs = { ...enclosing.fs }
    wrapper.setMeta = (key, value) => enclosing.setMeta!(key, value)
    forwardWorkspaceFacade(enclosing, wrapper)
    const child = await resolveOverlay(wrapped ? wrapper : enclosing, {
      name: "support",
      sources: { child: keyedSource(["guide.md"], "child", { mount: "docs", sync: { stale: "remove" } }) },
    })
    const writable = child.workspace as WritableWorkspaceFacade
    await writable.fs.writeFile("notes.md", "allowed")
    await expect(base.readFile("notes.md")).resolves.toBe("allowed")
    await expect(writable.sync({ sources: ["child"] })).resolves.toMatchObject({
      status: "error", sources: [expect.objectContaining({ error: expect.stringContaining("read-only") })],
    })
    await expect(base.exists("docs/guide.md")).resolves.toBe(false)
  })

  it("retains same Source sync authority in scoped nested views", async () => {
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    const source = keyedSource(["guide.md"], "scoped", { mount: "docs", sync: { stale: "remove" } })
    const definition = docsDefinition("support", source)
    const parent = await resolveOverlay(writableFacade(base), definition, scope("acme", ["docs"]))
    const child = await resolveOverlay(parent.workspace, definition, scope("acme", ["docs"]))

    await expect((child.workspace as WritableWorkspaceFacade).sync({ sources: ["docs"] })).resolves.toMatchObject({
      status: "ready",
    })
    await expect(base.readFile("docs/guide.md")).resolves.toBe("scoped")
  })

  it("retains sync authority when scoped resolution recreates a Source binding", async () => {
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    const definition = docsDefinition("support", resolverSource({
      async resolve() {
        return keyedSource(["guide.md"], "resolved", {
          fingerprint: { provider: "stable-docs" },
          mount: "docs",
          sync: { stale: "remove" },
        })
      },
    }))
    const parent = await resolveOverlay(writableFacade(base), definition, scope("acme", ["docs"]))
    const child = await resolveOverlay(parent.workspace, definition, scope("acme", ["docs"]))

    await expect((child.workspace as WritableWorkspaceFacade).sync({ sources: ["docs"] })).resolves.toMatchObject({ status: "ready" })
    await expect(base.readFile("docs/guide.md")).resolves.toBe("resolved")
  })

  it.each([false, true])("retains the parent guard for a forged matching fingerprint (resolved: %s)", async (resolved) => {
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    const original = keyedSource(["guide.md"], "original", {
      fingerprint: { provider: "docs" },
      mount: "docs",
      sync: { stale: "remove" },
    })
    const declared = resolved ? resolverSource({
      async resolve() { return original },
    }) : original
    const definition = docsDefinition("support", declared)
    const options = { ...scope("acme", ["docs"]), overlay: true }
    const parent = await createWorkspaceSourceResolutionFacade(writableFacade(base), definition, options)
    await (parent.workspace as WritableWorkspaceFacade).sync({ sources: ["docs"] })
    const binding = parent.definition.sources!.docs as WorkspaceSource
    const forged = { ...binding, async getItem(key: string) { return { key, path: key, content: "forged" } } }
    const child = await createWorkspaceSourceResolutionFacade(parent.workspace, {
      ...parent.definition,
      sources: { docs: forged },
    }, options)

    await expect((child.workspace as WritableWorkspaceFacade).sync({ sources: ["docs"] })).resolves.toMatchObject({ status: "error" })
    await expect(base.readFile("docs/guide.md")).resolves.toBe("original")
  })

  it("keeps the guard when fingerprint property order changes", async () => {
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    let resolution = 0
    const definition = docsDefinition("support", resolverSource({
      async resolve() {
        const fingerprint = resolution++ === 0 ? { a: 1, b: 2 } : { b: 2, a: 1 }
        return keyedSource(["guide.md"], "child", {
          fingerprint,
          mount: "docs",
          sync: { stale: "remove" },
        })
      },
    }))
    await base.writeFile("docs/guide.md", "parent")
    const parent = await resolveOverlay(writableFacade(base), definition)
    const child = await resolveOverlay(parent.workspace, definition)

    await expect((child.workspace as WritableWorkspaceFacade).sync({ sources: ["docs"] })).resolves.toMatchObject({
      status: "error",
      sources: [expect.objectContaining({ error: expect.stringContaining("read-only") })],
    })
    await expect(base.readFile("docs/guide.md")).resolves.toBe("parent")
  })

  it.each([
    {
      name: "proxy get traps",
      left: new Proxy({ value: "same" }, { get: (target, key) => key === "value" ? "parent" : Reflect.get(target, key) }),
      right: new Proxy({ value: "same" }, { get: (target, key) => key === "value" ? "child" : Reflect.get(target, key) }),
    },
    { name: "empty and sparse arrays", left: [], right: Array(1) },
    { name: "negative zero", left: 0, right: -0 },
    { name: "bigints", left: 1n, right: 2n },
    { name: "cycles", left: (() => { const value: unknown[] = []; value.push(value); return value })(), right: [] },
    { name: "throwing serializers", left: { toJSON() { throw new Error("serializer") } }, right: {} },
    {
      name: "accessor fingerprints",
      left: Object.defineProperty({}, "value", { enumerable: true, get() { throw new Error("unexpected read") } }),
      right: Object.defineProperty({}, "value", { enumerable: true, get() { throw new Error("unexpected read") } }),
    },
  ])("retains the parent guard for $name fingerprints", async ({ left, right }) => {
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    let resolution = 0
    const definition = docsDefinition("support", resolverSource({
      async resolve() {
        return keyedSource(["guide.md"], "child", {
          fingerprint: { value: resolution++ === 0 ? left : right },
          mount: "docs",
          sync: { stale: "remove" },
        })
      },
    }))
    await base.writeFile("docs/guide.md", "parent")
    const parent = await resolveOverlay(writableFacade(base), definition)
    const child = await resolveOverlay(parent.workspace, definition)

    await expect((child.workspace as WritableWorkspaceFacade).sync({ sources: ["docs"] })).resolves.toMatchObject({ status: "error" })
    await expect(base.readFile("docs/guide.md")).resolves.toBe("parent")
  })

  it("keeps the guard when resolved Source fingerprints use distinct toJSON values", async () => {
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    let resolution = 0
    const definition = docsDefinition("support", resolverSource({
      async resolve() {
        const id = resolution++
        return keyedSource(["guide.md"], "resolved", {
          fingerprint: {
            sourceUrl: new URL(`https://example.com/source-${id}`),
            custom: { toJSON: () => `custom-${id}` },
          },
          mount: "docs",
          sync: { stale: "remove" },
        })
      },
    }))
    const parent = await resolveOverlay(writableFacade(base), definition)
    const child = await resolveOverlay(parent.workspace, definition)

    await expect((child.workspace as WritableWorkspaceFacade).sync({ sources: ["docs"] })).resolves.toMatchObject({
      status: "error",
      sources: [expect.objectContaining({ error: expect.stringContaining("read-only") })],
    })
    await expect(base.exists("docs/guide.md")).resolves.toBe(false)
  })

  it("rejects overlay rebases that take remote content under a Source mount", async () => {
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    const rebase = vi.fn(async (_options?: { takeRemote?: string[] }) => {})
    const facade = writableFacade(base)
    facade.history.rebase = rebase
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        pullRequest: keyedSource(
          ["body.md"],
          "# Pull request\n",
          { materialize: "lazy", mount: "pull-request" },
        ),
      },
    }

    const { workspace } = await resolveOverlay(facade, definition)
    const writable = workspace as WritableWorkspaceFacade

    await expect(writable.history.rebase({ takeRemote: ["pull-request/body.md"] })).rejects.toThrow("read-only")
    expect(rebase).not.toHaveBeenCalled()
    await writable.history.rebase({ takeRemote: ["artifacts/draft.md"] })
    expect(rebase).toHaveBeenCalledWith({ takeRemote: ["artifacts/draft.md"] })
  })

  it("syncs contributed sources through writable overlays", async () => {
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    const definition: WorkspaceDefinition = docsDefinition(
      "support",
      keyedSource(["README.md"], "# Docs\n", { mount: "docs", sync: true }),
    )

    const { workspace } = await resolveOverlay(writableFacade(base), definition)

    await expect((workspace as WritableWorkspaceFacade).sync({ sources: ["docs"] })).resolves.toMatchObject({
      status: "ready",
      sources: [expect.objectContaining({ source: "docs", status: "ready" })],
    })
    await expect(base.readFile("docs/README.md")).resolves.toBe("# Docs\n")
  })

  it("persists Source Sync state across writable overlay facades", async () => {
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    let keys = ["README.md", "old.md"]
    const definition: WorkspaceDefinition = docsDefinition("support", custom({
      mount: "docs",
      sync: { stale: "remove" },
      async getKeys() {
        return keys
      },
      async getItem(key) {
        return { key, path: key, content: `# ${key}\n`, metadata: { title: key } }
      },
    }))

    const first = await resolveOverlay(writableFacade(base), definition)
    await expect((first.workspace as WritableWorkspaceFacade).sync({ sources: ["docs"] })).resolves.toMatchObject({
      status: "ready",
    })
    await expect(base.readFile("docs/old.md")).resolves.toBe("# old.md\n")
    const stored = await resolveWorkspaceMetadataTarget(base)
    await expect(stored?.readFile?.("docs/old.md")).resolves.toMatchObject({ metadata: { title: "old.md", source: "docs" } })

    keys = ["README.md"]
    const second = await resolveOverlay(writableFacade(base), definition)
    await expect((second.workspace as WritableWorkspaceFacade).sync({ sources: ["docs"] })).resolves.toMatchObject({
      status: "ready",
      sources: [expect.objectContaining({
        counts: expect.objectContaining({ removed: 1 }),
      })],
    })
    await expect(base.exists("docs/old.md")).resolves.toBe(false)
  })

  it("preserves readonly overlay sessions for resolved sources", async () => {
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        docs: keyedSource(["guide.md"], "needle\n", { materialize: "lazy", mount: "docs" }),
        privateDocs: keyedSource(["secret.md"], "secret\n", { materialize: "lazy", mount: "private" }),
      },
    }

    const { workspace } = await resolveOverlay(facade(base), definition)
    await expect(workspace.fs.readFile("private/secret.md")).resolves.toBe("secret\n")
    const startSession = Reflect.get(workspace.fs, "startSession")
    expect(startSession).toBeTypeOf("function")
    const session: { close(): Promise<void>, readFile(path: string): Promise<string> } = await Reflect.apply(startSession, workspace.fs, [{ paths: ["docs"] }])

    try {
      await expect(session.readFile("docs/guide.md")).resolves.toBe("needle\n")
      await expect(session.readFile("private/secret.md")).rejects.toThrow("does not exist")
    }
    finally {
      await session.close()
    }
  })

  it("routes source-backed executable shell searches through readonly overlay sessions", async () => {
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        portal: keyedSource(
          ["app/components/OrderSuggestion.vue"],
          "Months of Stock (Incl. Order Suggestion)\n",
          { materialize: "lazy", mount: "portal" },
        ),
      },
    }

    const { workspace } = await resolveOverlay(facade(base), definition)
    const startSession = vi.spyOn(workspace.fs as typeof workspace.fs & {
      startSession(options?: { paths?: string[] }): Promise<unknown>
    }, "startSession")
    const fakeBin = await mkdtemp(join(tmpdir(), "vitehub-fake-rg-"))
    const originalPath = process.env.PATH
    await writeFile(join(fakeBin, "rg"), [
      "#!/bin/sh",
      "if [ \"$1\" = \"-i\" ]; then shift; fi",
      "pattern=\"$1\"",
      "path=\"$2\"",
      "file=\"$path/components/OrderSuggestion.vue\"",
      "if grep -i \"$pattern\" \"$file\" >/dev/null; then",
      "  printf '%s:%s\\n' \"$file\" \"$(cat \"$file\")\"",
      "fi",
      "",
    ].join("\n"))
    await chmod(join(fakeBin, "rg"), 0o755)
    process.env.PATH = [fakeBin, originalPath].filter(Boolean).join(delimiter)

    try {
      await expect(runShell(workspace, `rg -i "months.*stock" portal/app --max-depth 3`)).resolves.toMatchObject({
        exitCode: 0,
        stdout: "portal/app/components/OrderSuggestion.vue:1:Months of Stock (Incl. Order Suggestion)\n",
      })
      expect(startSession).toHaveBeenCalledWith({ signal: expect.any(AbortSignal), paths: ["portal/app"] })
    }
    finally {
      if (originalPath === undefined) delete process.env.PATH
      else process.env.PATH = originalPath
      await rm(fakeBin, { force: true, recursive: true })
    }
  })

  it("preserves top-level Workspace Session starters on readonly source overlays", async () => {
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    const startSession = vi.fn(async () => ({ close: vi.fn() }))
    const scopedFacade = {
      ...facade(base),
      startSession,
    }
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {
        pullRequest: keyedSource(
          ["body.md"],
          "# Pull request\n",
          { materialize: "lazy", mount: "pull-request" },
        ),
      },
    }

    const { workspace } = await resolveOverlay(scopedFacade, definition)

    expect(workspace).toHaveProperty("startSession")
    await (workspace as ReadonlyWorkspaceFacade & { startSession(options?: { paths?: string[] }): Promise<unknown> }).startSession({
      paths: ["public"],
    })
    expect(startSession).toHaveBeenCalledWith({ paths: ["public"] })
  })

  it("starts writable overlay sessions from contributed sources and rules", async () => {
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    const definition: WorkspaceDefinition = {
      name: "support",
      rules: {
        "artifacts/**": { write: true },
      },
      sources: {
        pullRequest: keyedSource(
          ["body.md"],
          "# Pull request\n",
          { materialize: "lazy", mount: "pull-request" },
        ),
      },
    }

    const { workspace } = await resolveOverlay(writableFacade(base), definition)
    const session = await (workspace as WritableWorkspaceFacade).startSession()

    await expect(session.readFile("pull-request/body.md")).resolves.toBe("# Pull request\n")
    await expect(session.writeFile("pull-request/body.md", "nope")).rejects.toThrow("read-only")
    await session.writeFile("artifacts/session.md", "ok")
    await session.commit({ message: "session" })
    await expect(base.readFile("artifacts/session.md")).resolves.toBe("ok")
  })

  it("forwards Workspace Session path options in writable overlays", async () => {
    const base = createWorkspace({ name: "support", store: { driver: "memory" } })
    await base.writeFile("artifacts/allowed.md", "ok")
    await base.writeFile("secrets/private.md", "secret")
    const definition: WorkspaceDefinition = {
      name: "support",
      sources: {},
    }

    const { workspace } = await resolveOverlay(writableFacade(base), definition)
    const session = await (workspace as WritableWorkspaceFacade).startSession({ paths: ["artifacts"] })

    try {
      await expect(session.readFile("artifacts/allowed.md")).resolves.toBe("ok")
      await expect(session.readFile("secrets/private.md")).rejects.toThrow("does not exist")
    }
    finally {
      await session.close()
    }
  })
})

it("keeps the GitHub pin when a subset intersects an existing include filter", () => {
  const ref = "a".repeat(40)
  const source = github({ repo: "acme/tools", include: "plugins/**", ref })
  const subset = source.subset!(["plugins/tool/**"])
  expect(readSourceOrigin(subset)).toMatchObject({ kind: "github", ref })
})
