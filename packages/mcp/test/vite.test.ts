import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { VITEHUB_APP_BASE_URL, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { mcpInspector } from "is-mcp-ok/vite"
import { nitro } from "nitro/vite"
import ts from "typescript"
import { resolveConfig } from "vite"
import { afterEach, describe, expect, it, vi } from "vitest"

import { createMcpHandler } from "../src/runtime.ts"
import { discoverMcpTools, hubMcp } from "../src/vite.ts"

import type { ViteHubInspectionContributor } from "@vite-hub/internal/inspect"
import type { H3Event } from "nitro/h3"

const roots: string[] = []

function app(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "vitehub-mcp-"))
  roots.push(root)
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "fixture-app" }))
  for (const [file, contents] of Object.entries(files)) {
    mkdirSync(join(root, file, ".."), { recursive: true })
    writeFileSync(join(root, file), contents)
  }
  return root
}

afterEach(() => {
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true })
})

const tool = "export default { description: 'x', handler: () => 'x' }\n"

describe("MCP tool discovery", () => {
  it("names each tool after its file in server/mcp/tools", () => {
    const root = app({ "server/mcp/tools/list_drops.ts": tool, "server/mcp/tools/read_drop.ts": tool, "server/mcp/format.ts": tool })
    expect(discoverMcpTools({ rootDir: root }).map(entry => entry.name)).toEqual(["list_drops", "read_drop"])
  })

  it("preserves an explicit empty directory selection", () => {
    const root = app({ "server/mcp/tools/excluded.ts": tool })
    expect(discoverMcpTools({ rootDir: root, serverDirs: [] })).toEqual([])
  })

  it("fails the build for a file name that MCP does not allow", () => {
    const root = app({ "server/mcp/tools/admin/stats.ts": tool })
    expect(() => discoverMcpTools({ rootDir: root })).toThrow(expect.objectContaining({ name: "MCP_B0002" }))
  })
})

describe("hubMcp", () => {
  function configure(root: string, options: Parameters<typeof hubMcp>[0] = {}, host: object = {}, command: "build" | "serve" = "serve") {
    const plugin = hubMcp(options)
    const config: { root: string, nitro?: { alias?: Record<string, string>, handlers?: unknown[] } } = { root, ...host }
    ;(plugin.config as (config: object, env: { command: string, mode: string }) => void)(config, { command, mode: command === "build" ? "production" : "development" })
    return { config, plugin }
  }

  async function devTools(plugin: ReturnType<typeof hubMcp>, plugins: { name: string }[] = []) {
    const panels: string[] = []
    const configs: unknown[] = []
    await plugin.devtools.setup({
      mode: "dev",
      viteConfig: { base: "/", plugins: [plugin, ...plugins] },
      docks: { views: new Set(), register: entry => panels.push(entry.title) },
      views: { hostStatic() {} },
      viteServer: {
        middlewares: {
          use(_, handler) {
            handler({}, { setHeader() {}, end: body => configs.push(JSON.parse(body)) })
          },
        },
      },
    })
    return { panels, configs }
  }

  it("opens the app MCP client in Vite DevTools only during development", async () => {
    const { plugin } = configure(app({}), { auth: false })
    expect(plugin.devtools.capabilities.build).toBe(false)
    expect(await devTools(plugin)).toEqual({ panels: ["MCP client"], configs: [{ base: "/", endpoint: "/mcp" }] })
  })

  it("inspects the protected route under Nitro's resolved base when a public route also exists", async () => {
    const root = app({ "nitro.config.ts": 'export default { baseURL: "/portal/" }\n' })
    const plugin = hubMcp({ route: "/api/mcp/", publicRoute: "/mcp" })
    await resolveConfig({ configFile: false, root, plugins: [plugin, nitro()] }, "serve")
    expect((await devTools(plugin)).configs).toEqual([{ base: "/", endpoint: "/portal/api/mcp" }])
    const entry = readFileSync(join(root, ".vitehub/nitro/mcp/handler.ts"), "utf8")
    expect(entry).toContain('route: "/portal/api/mcp"')
    expect(entry).toContain("verify: request => verifyMcpRequest(request)")
  })

  it("leaves the panel to an explicit inspector even when it runs after ViteHub", async () => {
    const { plugin } = configure(app({}))
    const inspector = mcpInspector({ endpoint: "/other" })
    expect(await devTools(plugin, [inspector])).toEqual({ panels: [], configs: [] })
  })

  it.each([
    { command: "build", fromFile: true, preset: "node-cluster", supported: false },
    { command: "build", fromFile: false, preset: "node-cluster", supported: false },
    { command: "build", fromFile: true, preset: "node-server", supported: true },
    { command: "serve", fromFile: true, preset: "node-cluster", supported: true },
  ] as const)("uses Nitro's resolved $preset preset for $command (from config file: $fromFile)", async ({ command, fromFile, preset, supported }) => {
    const root = app({
      "server/mcp/tools/add.ts": tool,
      ...(fromFile ? { "nitro.config.ts": `export default { preset: ${JSON.stringify(preset)} }\n` } : {}),
    })
    await resolveConfig({ configFile: false, root, plugins: [hubMcp({ auth: false }), nitro(fromFile ? {} : { preset })] }, command)
    const entry = readFileSync(join(root, ".vitehub/nitro/mcp/handler.ts"), "utf8")
    if (supported) expect(entry).not.toContain("elicitationUnsupportedHost")
    else expect(entry).toContain(`elicitationUnsupportedHost: ${JSON.stringify(preset)}`)
  })

  it("checks the access token by default", () => {
    const root = app({ "server/mcp/tools/add.ts": tool })
    const { config } = configure(root)
    expect(config.nitro?.handlers).toEqual([
      { handler: join(root, ".vitehub/nitro/mcp/discovery.ts"), middleware: true, route: "/**" },
      { handler: join(root, ".vitehub/nitro/mcp/handler.ts"), meta: { vitehubOwnAccess: true }, route: "/mcp" },
    ])
    expect(readFileSync(join(root, ".vitehub/nitro/mcp/handler.ts"), "utf8")).toContain("verify: request => verifyMcpRequest(request)")
  })

  it("links #vitehub/mcp/handler to the generated handler and bundles @vite-hub/mcp in server environments", () => {
    const root = app({ "server/mcp/tools/add.ts": tool })
    const { config, plugin } = configure(root, { auth: false })
    expect(config.nitro?.alias?.["#vitehub/mcp/handler"]).toBe(join(root, ".vitehub/nitro/mcp/handler.ts"))
    const resolveId = (plugin.resolveId as { handler: (id: string) => string | undefined }).handler
    expect(resolveId("#vitehub/mcp/handler")).toBe(join(root, ".vitehub/nitro/mcp/handler.ts"))
    expect(resolveId("#vitehub/mcp/other")).toBeUndefined()
    const configEnvironment = plugin.configEnvironment as (name: string, config: { consumer?: string, resolve?: { noExternal?: unknown } }) => { resolve: { noExternal: unknown } } | undefined
    expect(configEnvironment("ssr", { consumer: "server" })?.resolve.noExternal).toEqual(expect.arrayContaining(["@vite-hub/mcp"]))
    expect(configEnvironment("client", { consumer: "client" })).toBeUndefined()
  })

  it("serves the tools at /mcp to anyone with auth: false and lists them for `vitehub inspect`", async () => {
    const root = app({ "server/mcp/tools/add.ts": tool })
    const { config, plugin } = configure(root, { auth: false })
    const handler = join(root, ".vitehub/nitro/mcp/handler.ts")
    expect(config.nitro?.handlers).toEqual([{ handler, route: "/mcp" }])
    const entry = readFileSync(handler, "utf8")
    expect(entry).toContain(`import tool0 from ${JSON.stringify(join(root, "server/mcp/tools/add.ts"))}`)
    expect(entry).toContain("name: \"fixture-app\"")
    expect(entry).not.toContain("verifyMcpRequest")

    const inspect = plugin.vitehub.inspect as () => ViteHubInspectionContributor
    const [inspector] = inspect().definitions ?? []
    expect(inspector?.kind).toBe("mcp-tool")
    expect(await inspector?.list()).toEqual([{
      fields: [{ label: "Route", value: "/mcp" }, { label: "Auth", value: "public" }],
      file: "server/mcp/tools/add.ts",
      name: "add",
      source: "server/mcp/tools",
    }])
  })

  it("checks the access token and answers OAuth discovery with auth", () => {
    const root = app({ "server/mcp/tools/add.ts": tool })
    const { config } = configure(root, { auth: true, route: "/api/mcp/" })
    expect(config.nitro?.handlers).toEqual([
      { handler: join(root, ".vitehub/nitro/mcp/discovery.ts"), middleware: true, route: "/**" },
      { handler: join(root, ".vitehub/nitro/mcp/handler.ts"), meta: { vitehubOwnAccess: true }, route: "/api/mcp" },
    ])
    expect(readFileSync(join(root, ".vitehub/nitro/mcp/handler.ts"), "utf8")).toContain("verify: request => verifyMcpRequest(request)")
    expect(readFileSync(join(root, ".vitehub/nitro/mcp/discovery.ts"), "utf8")).toContain("serveMcpOAuthDiscovery")
  })

  it("checks a token when there is one and answers OAuth discovery with auth: \"optional\"", () => {
    const root = app({ "server/mcp/tools/add.ts": tool })
    const { config } = configure(root, { auth: "optional" })
    expect(config.nitro?.handlers).toEqual([
      { handler: join(root, ".vitehub/nitro/mcp/discovery.ts"), middleware: true, route: "/**" },
      { handler: join(root, ".vitehub/nitro/mcp/handler.ts"), route: "/mcp" },
    ])
    const entry = readFileSync(join(root, ".vitehub/nitro/mcp/handler.ts"), "utf8")
    expect(entry).toContain("verify: request => verifyMcpRequest(request),\n  optional: true,")
  })

  it("does not import or inspect tools excluded by the host", async () => {
    const root = app({ "server/mcp/tools/excluded.ts": tool })
    const { plugin } = configure(root, { auth: false }, { [VITEHUB_SERVER_DIRS]: [] })
    expect(readFileSync(join(root, ".vitehub/nitro/mcp/handler.ts"), "utf8")).not.toContain("excluded")
    const inspect = plugin.vitehub.inspect as () => ViteHubInspectionContributor
    expect(await inspect().definitions?.[0]?.list()).toEqual([])
  })

  it("uses the mounted resource path and origin-wide discovery with a non-root Nitro base", () => {
    const root = app({ "server/mcp/tools/add.ts": tool })
    const { config } = configure(root, { auth: true }, { nitro: { baseURL: "/portal/" } })
    expect(config.nitro?.handlers).toEqual([
      { handler: join(root, ".vitehub/nitro/mcp/discovery.ts"), middleware: true, route: "/**" },
      { handler: join(root, ".vitehub/nitro/mcp/handler.ts"), meta: { vitehubOwnAccess: true }, route: "/mcp" },
    ])
    expect(readFileSync(join(root, ".vitehub/nitro/mcp/handler.ts"), "utf8")).toContain('route: "/portal/mcp"')
  })

  it.each([
    { appBase: "/", base: "/_nuxt/", endpoint: "/mcp" },
    { appBase: "/portal/", base: "/portal/_nuxt/", endpoint: "/portal/mcp" },
  ])("names $endpoint in the OAuth challenge when Nuxt gives Vite the asset base $base", async ({ appBase, base, endpoint }) => {
    vi.stubEnv("NITRO_APP_BASE_URL", "/env/")
    const root = app({})
    const { plugin } = configure(root, { auth: true }, { base, [VITEHUB_APP_BASE_URL]: appBase })
    const route = /route: "([^"]+)"/.exec(readFileSync(join(root, ".vitehub/nitro/mcp/handler.ts"), "utf8"))?.[1]
    const handler = createMcpHandler({ name: "fixture-app", route: route!, tools: {}, verify: async () => [{ code: "AUTH_MCP_TOKEN_MISSING", message: "Missing token." }, undefined] })
    const req = new Request(`https://app.example.com${endpoint}`, { method: "POST" })
    const response = await handler({ req, url: new URL(req.url) } as unknown as H3Event)

    expect(response.headers.get("www-authenticate")).toBe(`Bearer resource_metadata="https://app.example.com/.well-known/oauth-protected-resource${endpoint}"`)
    expect((await devTools(plugin)).configs).toEqual([{ base: "/", endpoint }])
  })

  it("serves the tools with access: \"public\" at publicRoute without sign-in", async () => {
    const root = app({ "server/mcp/tools/add.ts": tool })
    const { config, plugin } = configure(root, { auth: true, publicRoute: "/mcp/", route: "/mcp/account" }, { nitro: { baseURL: "/portal/" } })
    expect(config.nitro?.handlers).toEqual([
      { handler: join(root, ".vitehub/nitro/mcp/discovery.ts"), middleware: true, route: "/**" },
      { handler: join(root, ".vitehub/nitro/mcp/handler.ts"), meta: { vitehubOwnAccess: true }, route: "/mcp/account" },
      { handler: join(root, ".vitehub/nitro/mcp/public.ts"), meta: { vitehubOwnAccess: true }, route: "/mcp" },
    ])
    const protectedEntry = readFileSync(join(root, ".vitehub/nitro/mcp/handler.ts"), "utf8")
    expect(protectedEntry).toContain("verify: request => verifyMcpRequest(request)")
    expect(protectedEntry).toContain('publicRoute: "/portal/mcp"')
    const entry = readFileSync(join(root, ".vitehub/nitro/mcp/public.ts"), "utf8")
    expect(entry).not.toContain("verifyMcpRequest")
    expect(entry).toContain('route: "/portal/mcp"')
    expect(entry).toContain("filter(([, tool]) => tool.access === \"public\")")
    const inspect = plugin.vitehub.inspect as () => ViteHubInspectionContributor
    expect((await inspect().definitions?.[0]?.list())?.[0]?.fields).toContainEqual({ label: "Public route", value: "/portal/mcp (tools with access: \"public\")" })
  })

  it("serves prompts and resources, the configured server info, and lists them for `vitehub inspect`", async () => {
    const root = app({
      "server/mcp/prompts/review.ts": tool,
      "server/mcp/resources/changelog.ts": tool,
      "server/mcp/tools/add.ts": tool,
    })
    const serverInfo = { icons: [{ src: "/favicon.svg" }], title: "Drop" }
    const { plugin } = configure(root, { allowedOrigins: ["https://app.example.com/"], cache: { ttlMs: 300_000 }, instructions: "Read the skill first.", publicRoute: "/mcp/public", serverInfo })
    const entry = readFileSync(join(root, ".vitehub/nitro/mcp/handler.ts"), "utf8")
    expect(entry).toContain(`import prompt0 from ${JSON.stringify(join(root, "server/mcp/prompts/review.ts"))}`)
    expect(entry).toContain(`import resource0 from ${JSON.stringify(join(root, "server/mcp/resources/changelog.ts"))}`)
    expect(entry).toContain("  prompts: { \"review\": prompt0 },")
    expect(entry).toContain("  resources: { \"changelog\": resource0 },")
    expect(entry).toContain("  instructions: \"Read the skill first.\",")
    expect(entry).toContain(`  serverInfo: ${JSON.stringify(serverInfo)},`)
    expect(entry).toContain("  allowedOrigins: [\"https://app.example.com\"],")
    expect(entry).toContain("  cacheTtlMs: 300000,")
    expect(readFileSync(join(root, ".vitehub/nitro/mcp/public.ts"), "utf8")).toContain("filter(([, prompt]) => prompt.access === \"public\")")
    expect(readFileSync(join(root, ".vitehub/nitro/mcp/public.ts"), "utf8")).toContain("  cacheTtlMs: 300000,")

    const inspect = plugin.vitehub.inspect as () => ViteHubInspectionContributor
    const inspectors = inspect().definitions ?? []
    expect(inspectors.map(inspector => inspector.kind)).toEqual(["mcp-tool", "mcp-prompt", "mcp-resource"])
    expect((await inspectors[1]?.list())?.map(entry => [entry.name, entry.file, entry.source])).toEqual([["review", "server/mcp/prompts/review.ts", "server/mcp/prompts"]])
    expect((await inspectors[2]?.list())?.[0]?.fields).toContainEqual({ label: "Public route", value: "/mcp/public (resources with access: \"public\")" })
  })

  it("serves a Markdown file in server/mcp/prompts as a prompt, with the frontmatter as its title, description, and access", async () => {
    const root = app({
      "server/mcp/prompts/design.md": "---\ntitle: Design system\ndescription: >-\n  Style charts\n  and slides.\naccess: public\n---\n\nFollow the \"design\" guide.\n",
      "server/mcp/prompts/plain.md": "Summarize the week.\n",
      "server/mcp/prompts/review.ts": tool,
      "server/mcp/tools/add.ts": tool,
    })
    const { plugin } = configure(root)
    const entry = readFileSync(join(root, ".vitehub/nitro/mcp/handler.ts"), "utf8")
    expect(entry).toContain("const prompt0 = { title: \"Design system\", description: \"Style charts and slides.\", access: \"public\", handler: () => \"Follow the \\\"design\\\" guide.\" }")
    expect(entry).toContain("const prompt1 = { handler: () => \"Summarize the week.\" }")
    expect(entry).toContain("  prompts: { \"design\": prompt0, \"plain\": prompt1, \"review\": prompt2 },")
    const inspect = plugin.vitehub.inspect as () => ViteHubInspectionContributor
    expect((await inspect().definitions?.[1]?.list())?.map(prompt => prompt.file)).toEqual(["server/mcp/prompts/design.md", "server/mcp/prompts/plain.md", "server/mcp/prompts/review.ts"])
  })

  it.each([
    ["an unknown frontmatter field", "---\narguments: [id]\n---\nText\n"],
    ["a title that is not text", "---\ntitle: [a]\n---\nText\n"],
    ["an access other than public", "---\naccess: private\n---\nText\n"],
    ["a frontmatter that is not YAML", "---\ntitle: \"a\n---\nText\n"],
    ["no text", "---\ntitle: Empty\n---\n"],
  ])("fails the build for a Markdown prompt with %s", (_, markdown) => {
    const root = app({ "server/mcp/prompts/design.md": markdown, "server/mcp/tools/add.ts": tool })
    expect(() => configure(root)).toThrow(expect.objectContaining({ name: "MCP_PROMPT_MARKDOWN_INVALID", message: expect.stringContaining("server/mcp/prompts/design.md") }))
  })

  it("fails the build when a Markdown prompt and a prompt module have the same name", () => {
    const root = app({ "server/mcp/prompts/review.md": "Text\n", "server/mcp/prompts/review.ts": tool, "server/mcp/tools/add.ts": tool })
    expect(() => configure(root)).toThrow(/Duplicate MCP prompt name "review"/)
  })

  it("passes the hooks of server/mcp.ts and types caller with what resolveCaller returns", () => {
    const root = app({
      "server/mcp.ts": "import { defineMcpHooks } from \"@vite-hub/mcp\"\n\nexport default defineMcpHooks({ resolveCaller: () => ({ teamId: \"t1\" }) })\n",
      "server/mcp/tools/team.ts": [
        "import { defineMcpTool } from \"@vite-hub/mcp\"",
        "",
        "export default defineMcpTool({ description: \"Team.\", handler: (_input, { caller }) => caller.teamId })",
        "// @ts-expect-error The caller is the app identity, not the OAuth caller.",
        "export const user = defineMcpTool({ description: \"User.\", handler: (_input, { caller }) => caller.user })",
        "",
      ].join("\n"),
    })
    configure(root)
    const entry = readFileSync(join(root, ".vitehub/nitro/mcp/handler.ts"), "utf8")
    expect(entry).toContain(`import hooks from ${JSON.stringify(join(root, "server/mcp.ts"))}`)
    expect(entry).toContain("  hooks,")

    mkdirSync(join(root, "node_modules/@vite-hub"), { recursive: true })
    symlinkSync(join(import.meta.dirname, ".."), join(root, "node_modules/@vite-hub/mcp"), "dir")
    const program = ts.createProgram([join(root, ".vitehub/types/mcp.d.ts"), join(root, "server/mcp/tools/team.ts")], {
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      noEmit: true,
      skipLibCheck: true,
      strict: true,
      target: ts.ScriptTarget.ESNext,
    })
    expect(ts.getPreEmitDiagnostics(program).map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"))).toEqual([])
  })

  it("writes no caller type without server/mcp.ts, and allows one hooks module", () => {
    const root = app({ "server/mcp/tools/add.ts": tool })
    configure(root)
    expect(readFileSync(join(root, ".vitehub/types/mcp.d.ts"), "utf8")).toBe("export {}\n")
    expect(readFileSync(join(root, ".vitehub/nitro/mcp/handler.ts"), "utf8")).not.toContain("hooks")

    const twice = app({ "app/mcp.ts": tool, "server/mcp.ts": tool })
    expect(() => configure(twice, {}, { [VITEHUB_SERVER_DIRS]: [join(twice, "server"), join(twice, "app")] })).toThrow(expect.objectContaining({ name: "MCP_B0004" }))
    for (const ttlMs of [-1, 1.5]) expect(() => configure(root, { cache: { ttlMs } })).toThrow(expect.objectContaining({ name: "MCP_CACHE_TTL_INVALID" }))
  })

  it("rejects publicRoute without auth, because every tool on route is public then", () => {
    expect(() => hubMcp({ auth: false, publicRoute: "/mcp", route: "/mcp/account" })).toThrow(expect.objectContaining({ name: "MCP_B0003" }))
    expect(() => hubMcp({ auth: "optional", publicRoute: "/mcp", route: "/mcp/account" })).toThrow(expect.objectContaining({ name: "MCP_B0003" }))
  })

  it("rejects a route that is not a path", () => {
    expect(() => hubMcp({ route: "mcp" })).toThrow(expect.objectContaining({ name: "MCP_B0001" }))
    expect(() => hubMcp({ publicRoute: "mcp" })).toThrow(expect.objectContaining({ name: "MCP_B0001" }))
    expect(() => hubMcp({ publicRoute: "/mcp/" })).toThrow(expect.objectContaining({ name: "MCP_B0001" }))
  })
})
