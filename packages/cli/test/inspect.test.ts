import { mkdir, readFile, symlink, writeFile } from "node:fs/promises"
import { dirname, join, relative, resolve } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { runCli } from "./support/cli.ts"
import { tempDir } from "./support/temp.ts"

afterEach(() => {
  vi.unstubAllEnvs()
})

const createTempDir = () => tempDir("vitehub-cli-inspect-")

function inspectPlugins(rootDir: string) {
  return [
    {
      name: "queue",
      vitehub: {
        inspect: () => ({
          definitions: [{
            kind: "queue",
            label: "Queues",
            list: () => [{ fields: [{ label: "Kind", value: "Queue" }], file: "server/queues/email.ts", name: "email", source: "server-queue" }],
          }],
        }),
      },
    },
    {
      name: "rate-limit",
      vitehub: {
        inspect: {
          definitions: [{
            kind: "rate-limit",
            label: "Rate limits",
            list: async () => [{ fields: [{ label: "Api token", value: "secret-token-value" }], file: "server/api/login.ts", name: "login", source: "require-rate-limit" }],
          }],
          providerOutput: [
            { description: "Rate Limit manifest", owner: "rate-limit", path: join(rootDir, ".vitehub/rate-limit/manifest.json") },
            { description: "Generated Cloudflare Worker config", owner: "vite-hub", path: join(rootDir, "dist/server/wrangler.json") },
            { description: "Deployment manifest", owner: "vite-hub", path: join(rootDir, "dist/deployment.json") },
          ],
        },
      },
    },
  ]
}

function run(rootDir: string, args: string[], plugins: unknown[] = inspectPlugins(rootDir)) {
  return runCli({
    args,
    cwd: rootDir,
    loadConfig: async () => ({ plugins, root: rootDir }),
    loadNuxtViteConfig: async () => undefined,
  })
}

describe("vitehub inspect", () => {
  it("lists the inspect namespace in root help", async () => {
    const rootDir = await createTempDir()
    const result = await run(rootDir, ["--help"])

    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain("inspect")
    expect(result.stdout).toMatch(/^  inspect +Inspect what ViteHub resolves for this app\.$/m)
  })

  it("prints every contributed Definition kind in human output", async () => {
    const rootDir = await createTempDir()
    const result = await run(rootDir, ["inspect", "definitions"])

    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain("Queues (queue): 1")
    expect(result.stdout).toContain("  email  server/queues/email.ts  [server-queue]")
    expect(result.stdout).toContain("    Kind: Queue")
    expect(result.stdout).toContain("Rate limits (rate-limit): 1")
    expect(result.stdout).toContain("    Api token: [redacted]")
    expect(result.stdout).not.toContain("secret-token-value")
  })

  it.each([
    [["--kind", "queue"]],
    [["--kind=queue"]],
  ])("filters Definitions by kind (%j)", async (flags) => {
    const rootDir = await createTempDir()
    const result = await run(rootDir, ["inspect", "definitions", ...flags])

    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain("Queues (queue): 1")
    expect(result.stdout).not.toContain("Rate limits")
  })

  it("rejects an unknown kind and lists the available kinds", async () => {
    const rootDir = await createTempDir()
    const result = await run(rootDir, ["inspect", "definitions", "--kind", "blob"])

    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain("Unknown Definition kind: blob")
    expect(result.stderr).toContain("Available kinds: queue, rate-limit")
  })

  it("prints redacted JSON Definitions", async () => {
    const rootDir = await createTempDir()
    const result = await run(rootDir, ["inspect", "definitions", "--json"])

    expect(result.exitCode).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({
      definitions: [
        {
          definitions: [{ fields: [{ label: "Kind", value: "Queue" }], file: "server/queues/email.ts", name: "email", source: "server-queue" }],
          kind: "queue",
          label: "Queues",
        },
        {
          definitions: [{ fields: [{ label: "Api token", value: "[redacted]" }], file: "server/api/login.ts", name: "login", source: "require-rate-limit" }],
          kind: "rate-limit",
          label: "Rate limits",
        },
      ],
    })
  })

  it("reports present and missing Provider Output", async () => {
    const rootDir = await createTempDir()
    await mkdir(join(rootDir, ".vitehub/rate-limit"), { recursive: true })
    await writeFile(join(rootDir, ".vitehub/rate-limit/manifest.json"), JSON.stringify({ ids: ["login"] }))
    const result = await run(rootDir, ["inspect", "output"])

    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain("Provider Output: 1 of 4 present")
    expect(result.stdout).toContain("  .vitehub/rate-limit/manifest.json  (rate-limit) Rate Limit manifest")
    expect(result.stdout).toContain("Not generated:")
    expect(result.stdout).toContain("  .vitehub/provision.json  (cli)")
    expect(result.stdout).toContain("  dist/server/wrangler.json  (vite-hub)")
  })

  it("resolves build-only Provider Output in production mode", async () => {
    const rootDir = await createTempDir()
    await writeFile(join(rootDir, "vite.config.mjs"), `
export default ({ command, mode }) => ({
  plugins: command === "build" && mode === "production" ? [{
    name: "production-output",
    apply: "build",
    vitehub: { inspect: { providerOutput: [{ description: "Production manifest", owner: "test", path: ${JSON.stringify(join(rootDir, ".vitehub/production.json"))} }] } },
  }] : [],
})
`)
    const { exitCode, stdout } = await runCli({
      args: ["inspect", "output", "--json"],
      cwd: rootDir,
    })

    expect(exitCode).toBe(0)
    expect(JSON.parse(stdout).providerOutput).toEqual(expect.arrayContaining([
      expect.objectContaining({ owner: "test", path: ".vitehub/production.json" }),
    ]))
  })

  it("passes build discovery to project and Nuxt config loaders", async () => {
    const rootDir = await createTempDir()
    const loadConfig = vi.fn(async () => ({ plugins: [], root: rootDir }))
    const loadNuxtViteConfig = vi.fn(async () => ({ plugins: inspectPlugins(rootDir), root: rootDir }))
    const { exitCode, stdout } = await runCli({
      args: ["inspect", "output", "--json"],
      cwd: rootDir,
      loadConfig,
      loadNuxtViteConfig,
    })

    expect(exitCode).toBe(0)
    expect(loadConfig).toHaveBeenCalledWith(rootDir, "build")
    expect(loadNuxtViteConfig).toHaveBeenCalledWith(rootDir, "build")
    expect(JSON.parse(stdout).providerOutput).toEqual(expect.arrayContaining([
      expect.objectContaining({ owner: "rate-limit", path: ".vitehub/rate-limit/manifest.json" }),
    ]))
  })

  it("redacts secrets in Provider Output JSON content", async () => {
    const rootDir = await createTempDir()
    await mkdir(join(rootDir, "dist/server"), { recursive: true })
    await writeFile(join(rootDir, "dist/server/wrangler.json"), JSON.stringify({
      d1_databases: [{ binding: "DB", database_id: "db-id" }],
      name: "app",
      vars: { PUBLIC_FLAG: "on", STRIPE_KEY: "sk_live_value" },
    }))
    const result = await run(rootDir, ["inspect", "output", "--json"])

    expect(result.exitCode).toBe(0)
    expect(result.stdout).not.toContain("sk_live_value")
    const parsed = JSON.parse(result.stdout)
    const wrangler = parsed.providerOutput.find((entry: { path: string }) => entry.path === "dist/server/wrangler.json")
    expect(wrangler).toMatchObject({
      content: {
        d1_databases: [{ binding: "DB", database_id: "db-id" }],
        name: "app",
        vars: { PUBLIC_FLAG: "[redacted]", STRIPE_KEY: "[redacted]" },
      },
      exists: true,
      owner: "vite-hub",
      type: "file",
    })
    expect(parsed.providerOutput.find((entry: { path: string }) => entry.path === ".vitehub/provision.json")).toMatchObject({ exists: false, owner: "cli" })
  })

  it("keeps the boolean secret flags of deployment.json env entries and redacts credentials", async () => {
    const rootDir = await createTempDir()
    await mkdir(join(rootDir, "dist"), { recursive: true })
    await mkdir(join(rootDir, ".vitehub/rate-limit"), { recursive: true })
    await writeFile(join(rootDir, "dist/deployment.json"), JSON.stringify({
      env: [
        { hasDefault: false, names: ["VITEHUB_SECRET"], owners: ["env"], required: false, secret: true },
        { hasDefault: true, names: ["PUBLIC_URL"], required: true, secret: false },
        { hasDefault: false, names: ["LEAKED"], required: false, secret: "sk_live_value" },
      ],
      host: "node",
      services: { database: { token: "db-token-value", url: "libsql://user:db-password@example.com" } },
    }))
    await writeFile(join(rootDir, ".vitehub/rate-limit/manifest.json"), JSON.stringify({ env: [{ secret: true }] }))
    const result = await run(rootDir, ["inspect", "output", "--json"])

    expect(result.exitCode).toBe(0)
    expect(result.stdout).not.toContain("sk_live_value")
    expect(result.stdout).not.toContain("db-token-value")
    expect(result.stdout).not.toContain("db-password")
    const parsed = JSON.parse(result.stdout)
    const manifest = parsed.providerOutput.find((entry: { path: string }) => entry.path === "dist/deployment.json")
    expect(manifest.content).toEqual({
      env: [
        { hasDefault: false, names: ["VITEHUB_SECRET"], owners: ["env"], required: false, secret: true },
        { hasDefault: true, names: ["PUBLIC_URL"], required: true, secret: false },
        { hasDefault: false, names: ["LEAKED"], required: false, secret: "[redacted]" },
      ],
      host: "node",
      services: { database: { token: "[redacted]", url: "[redacted]" } },
    })
    const other = parsed.providerOutput.find((entry: { path: string }) => entry.path === ".vitehub/rate-limit/manifest.json")
    expect(other.content).toEqual({ env: [{ secret: "[redacted]" }] })
  })

  it("preserves provisioned resource names in Provider Output JSON", async () => {
    const rootDir = await createTempDir()
    await mkdir(join(rootDir, ".vitehub"), { recursive: true })
    await writeFile(join(rootDir, ".vitehub/provision.json"), JSON.stringify({
      vercel: { blob: { api_key: "resource-id", invalid: 42, credentials: "https://user:secret@example.com/store" } },
    }))
    const result = await run(rootDir, ["inspect", "output", "--json"])

    expect(result.exitCode).toBe(0)
    const parsed = JSON.parse(result.stdout)
    const report = parsed.providerOutput.find((entry: { path: string }) => entry.path === ".vitehub/provision.json")
    expect(report).toMatchObject({ exists: true, owner: "cli" })
    expect(report.content).toEqual({
      vercel: { blob: { api_key: "resource-id", credentials: "[redacted]" } },
    })
    expect(result.stdout).not.toContain("user:secret")
  })

  it.each(["{invalid", ""])("preserves the corruption diagnostic for invalid provision-state JSON %j", async (raw) => {
    const rootDir = await createTempDir()
    await mkdir(join(rootDir, ".vitehub"), { recursive: true })
    const path = join(rootDir, ".vitehub/provision.json")
    await writeFile(path, raw)
    const result = await run(rootDir, ["inspect", "output", "--json"])

    expect(result.exitCode).toBe(0)
    expect(result.stderr).toBe("")
    expect(JSON.parse(result.stdout).providerOutput.find((entry: { path: string }) => entry.path === ".vitehub/provision.json")).toMatchObject({
      content: "[unreadable JSON]",
      exists: true,
      owner: "cli",
    })
    expect(await readFile(path, "utf8")).toBe(raw)
  })

  it("reports a directory at the provision-state path without reading it as state", async () => {
    const rootDir = await createTempDir()
    await mkdir(join(rootDir, ".vitehub/provision.json"), { recursive: true })
    const result = await run(rootDir, ["inspect", "output", "--json"])

    expect(result.exitCode).toBe(0)
    expect(result.stderr).toBe("")
    const report = JSON.parse(result.stdout).providerOutput.find((entry: { path: string }) => entry.path === ".vitehub/provision.json")
    expect(report).toMatchObject({ exists: true, owner: "cli", type: "directory" })
    expect(report).not.toHaveProperty("content")
  })

  it("rejects unknown arguments", async () => {
    const rootDir = await createTempDir()
    const result = await run(rootDir, ["inspect", "output", "--kind", "queue"])

    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain("Unknown inspect argument: --kind")
  })
})

describe("vitehub inspect resources", () => {
  function runResources(rootDir: string, args: string[], wranglerPath = join(rootDir, "dist/server/wrangler.json")) {
    return run(rootDir, ["inspect", "resources", ...args], [{
      name: "resources",
      vitehub: {
        inspect: {
          providerOutput: [{ description: "Generated Cloudflare Worker config", owner: "vite-hub", path: wranglerPath }],
          resources: () => [
            { binding: "DB", definition: "default", host: "cloudflare", id: "db-state", kind: "cloudflare-d1", name: "app-db", owner: "database", source: "provision-state" },
            { binding: "KV", definition: "default", host: "cloudflare", kind: "cloudflare-kv-namespace", name: "app-cache", owner: "kv" },
            { binding: "BLOB", definition: "default", host: "cloudflare", kind: "cloudflare-r2-bucket", name: "uploads", owner: "blob", source: "name" },
            { definition: "media", host: "vercel", kind: "vercel-blob-store", note: "Vercel sets `BLOB_STORE_ID` for the store that is connected to the project. Off Vercel, set `BLOB_READ_WRITE_TOKEN`.", owner: "blob" },
          ],
        },
      },
    }])
  }

  it("shows each resource with its id source and reads missing ids from generated Wrangler config", async () => {
    const rootDir = await createTempDir()
    await mkdir(join(rootDir, "dist/server"), { recursive: true })
    await writeFile(join(rootDir, "dist/server/wrangler.json"), JSON.stringify({
      d1_databases: [{ binding: "DB", database_id: "db-built", database_name: "app-db" }],
      kv_namespaces: [{ binding: "KV", id: "ns-built" }],
    }))

    const human = await runResources(rootDir, [])
    expect(human).toMatchObject({ exitCode: 0, stderr: "" })
    expect(human.stdout).toBe([
      "cloudflare\tcloudflare-d1\tdefault",
      "  Name: app-db",
      "  Binding: DB",
      "  Id: db-state",
      "  Source: .vitehub/provision.json",
      "cloudflare\tcloudflare-kv-namespace\tdefault",
      "  Name: app-cache",
      "  Binding: KV",
      "  Id: ns-built",
      "  Source: generated provider output",
      "cloudflare\tcloudflare-r2-bucket\tdefault",
      "  Name: uploads",
      "  Binding: BLOB",
      "  Source: bound by name",
      "vercel\tvercel-blob-store\tmedia",
      "  Source: none",
      "  Note: Vercel sets `BLOB_STORE_ID` for the store that is connected to the project. Off Vercel, set `BLOB_READ_WRITE_TOKEN`.",
      "",
    ].join("\n"))

    const json = await runResources(rootDir, ["--json"])
    expect(JSON.parse(json.stdout).resources.map(({ id, kind, source }: { id?: string, kind: string, source?: string }) => ({ id, kind, source }))).toEqual([
      { id: "db-state", kind: "cloudflare-d1", source: "provision-state" },
      { id: "ns-built", kind: "cloudflare-kv-namespace", source: "provider-output" },
      { kind: "cloudflare-r2-bucket", source: "name" },
      { kind: "vercel-blob-store" },
    ])
  })

  it("reads missing resource ids from a Wrangler path with Windows separators", async () => {
    const rootDir = await createTempDir()
    const wranglerPath = join(rootDir, "dist\\server\\wrangler.json")
    await mkdir(dirname(wranglerPath), { recursive: true })
    await writeFile(wranglerPath, JSON.stringify({ kv_namespaces: [{ binding: "KV", id: "windows-namespace" }] }))

    const result = await runResources(rootDir, ["--json"], wranglerPath)
    expect(result).toMatchObject({ exitCode: 0, stderr: "" })
    expect(JSON.parse(result.stdout).resources).toContainEqual(expect.objectContaining({
      binding: "KV", id: "windows-namespace", source: "provider-output",
    }))
  })

  it("reports when no Definition maps to a host resource", async () => {
    const rootDir = await createTempDir()
    const result = await run(rootDir, ["inspect", "resources"], [])
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe("No Definition maps to a host resource.\n")
  })
})

describe("vitehub inspect routes", () => {
  async function createRoutesProject() {
    const tempDir = await createTempDir()
    const rootDir = join(tempDir, "app")
    const agentDir = join(tempDir, "packages/agent")
    await mkdir(rootDir, { recursive: true })
    await mkdir(agentDir, { recursive: true })
    await writeFile(join(agentDir, "package.json"), JSON.stringify({ name: "@vite-hub/agent" }))
    await symlink(resolve(import.meta.dirname, "../node_modules"), join(rootDir, "node_modules"), "dir")
    await writeFile(join(rootDir, "vite.config.mjs"), `
export default {
  plugins: [
    {
      name: "blob",
      config: () => ({ nitro: { handlers: [
        { handler: ${JSON.stringify(join(rootDir, ".vitehub/nitro/blob/serve.mjs"))}, method: "get", route: "/_blob/**" },
        { handler: ${JSON.stringify(join(rootDir, ".vitehub/auth/access-middleware.mjs"))}, middleware: true, route: "/**" },
      ] } }),
    },
    {
      name: "agent",
      config: () => ({ nitro: { handlers: [
        { handler: ${JSON.stringify(join(agentDir, "dist/health.mjs"))}, method: ["get", "head"], route: "/_agent/health" },
        { handler: "server/handlers/status.ts", route: "/status" },
      ] } }),
    },
  ],
}
`)
    return rootDir
  }

  function runRoutes(rootDir: string, args: string[]) {
    return runCli({ args: ["inspect", "routes", ...args], cwd: rootDir })
  }

  it("lists the routes of the build with method, path, owner, and handler", async () => {
    const rootDir = await createRoutesProject()
    const result = await runRoutes(rootDir, [])

    expect(result).toMatchObject({ exitCode: 0, stderr: "" })
    expect(result.stdout).toBe([
      "METHOD    PATH            OWNER            HANDLER",
      "*         /**             auth             .vitehub/auth/access-middleware.mjs  (middleware)",
      "GET       /_blob/**       blob             .vitehub/nitro/blob/serve.mjs",
      "GET,HEAD  /_agent/health  @vite-hub/agent  @vite-hub/agent/dist/health.mjs",
      "*         /status         app              server/handlers/status.ts",
      "",
    ].join("\n"))
  })

  it("prints the routes as JSON", async () => {
    const rootDir = await createRoutesProject()
    const result = await runRoutes(rootDir, ["--json"])

    expect(result.exitCode).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({
      routes: [
        { handler: ".vitehub/auth/access-middleware.mjs", method: "*", middleware: true, owner: "auth", route: "/**" },
        { handler: ".vitehub/nitro/blob/serve.mjs", method: "GET", owner: "blob", route: "/_blob/**" },
        { handler: "@vite-hub/agent/dist/health.mjs", method: "GET,HEAD", owner: "@vite-hub/agent", route: "/_agent/health" },
        { handler: "server/handlers/status.ts", method: "*", owner: "app", route: "/status" },
      ],
    })
  })

  it("resolves Nitro aliases, roots, and templates while preserving virtual handlers", async () => {
    const rootDir = await createRoutesProject()
    const configPath = join(rootDir, "vite.config.mjs")
    await writeFile(configPath, `export default { nitro: {
      rootDir: ${JSON.stringify(join(rootDir, "backend"))},
      alias: { "#health": ${JSON.stringify(join(rootDir, "../packages/agent/dist/health.mjs"))} },
      handlers: [
        { handler: "#health", route: "/health" },
        { handler: "handlers/status.ts", route: "/status" },
        { handler: "{{ rootDir }}/handlers/template.ts", route: "/template" },
        { handler: "#virtual-handler", route: "/virtual" },
        { handler: "\\u0000virtual-handler", route: "/null-virtual" },
      ],
    } }`)
    const result = await runRoutes(rootDir, ["--json"])
    expect(result.exitCode).toBe(0)
    expect(JSON.parse(result.stdout).routes).toEqual([
      { handler: "@vite-hub/agent/dist/health.mjs", owner: "@vite-hub/agent", method: "*", route: "/health" },
      { handler: "backend/handlers/status.ts", owner: "app", method: "*", route: "/status" },
      { handler: "backend/handlers/template.ts", owner: "app", method: "*", route: "/template" },
      { handler: "#virtual-handler", owner: "app", method: "*", route: "/virtual" },
      { handler: "\u0000virtual-handler", owner: "app", method: "*", route: "/null-virtual" },
    ])
  })

  it("says so when no plugin adds a route", async () => {
    const rootDir = await createTempDir()
    const result = await run(rootDir, ["inspect", "routes"], [])

    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe("No plugin adds a server route.\n")
  })
})

describe("vitehub inspect config", () => {
  const runConfig = (rootDir: string, args: string[], plugins: unknown[]) => run(rootDir, ["inspect", "config", ...args], plugins)

  function configPlugin(rootDir: string) {
    return {
      name: "vite-hub/config-file",
      vitehub: {
        inspect: {
          config: {
            file: join(rootDir, "vitehub.config.ts"),
            options: { host: "node", kv: true, observability: { posthog: { apiKey: "phc_secret" } } },
            sources: { host: "default", kv: "file", observability: "inline" },
          },
        },
      },
    }
  }

  it("prints each option with its source", async () => {
    const rootDir = await createTempDir()
    const result = await runConfig(rootDir, [], [configPlugin(rootDir)])

    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain("Config file: vitehub.config.ts")
    expect(result.stdout).toMatch(/kv\s+file\s+true/)
    expect(result.stdout).toMatch(/host\s+default\s+"node"/)
    expect(result.stdout).not.toContain("phc_secret")
  })

  it("prints the options and sources as redacted JSON", async () => {
    const rootDir = await createTempDir()
    const result = await runConfig(rootDir, ["--json"], [configPlugin(rootDir)])

    expect(result.exitCode).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({
      file: "vitehub.config.ts",
      options: { host: "node", kv: true, observability: { posthog: { apiKey: "[redacted]" } } },
      sources: { host: "default", kv: "file", observability: "inline" },
    })
  })

  it.each([false, true])("masks Blob credentials from both default and named stores (JSON: %s)", async (json) => {
    vi.stubEnv("AZURE_STORAGE_KEY", "azure-fixture-value")
    vi.stubEnv("R2_ACCESS_KEY_ID", "r2-fixture-value")
    const rootDir = await createTempDir()
    const plugin = configPlugin(rootDir)
    const config = plugin.vitehub.inspect.config
    const result = await runConfig(rootDir, json ? ["--json"] : [], [{ vitehub: { inspect: { config: {
      ...config,
      options: { ...config.options, blob: {
        accountName: "public-account",
        accountKey: process.env.AZURE_STORAGE_KEY,
        stores: { images: { bucketName: "public-bucket", accessKeyId: process.env.R2_ACCESS_KEY_ID } },
      } },
      sources: { ...config.sources, blob: "file" },
    } } } }])
    expect(result.exitCode).toBe(0)
    expect(result.stdout).not.toContain("fixture-value")
    expect(result.stdout).toMatch(/"accountKey":\s*"\[redacted\]"/)
    expect(result.stdout).toMatch(/"accessKeyId":\s*"\[redacted\]"/)
    expect(result.stdout).toContain("public-account")
    expect(result.stdout).toContain("public-bucket")
  })

  it("fails when the project does not use ViteHub", async () => {
    const rootDir = await createTempDir()
    const result = await runConfig(rootDir, [], [])

    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain("No ViteHub options found.")
  })
})

describe("vitehub inspect capabilities", () => {
  interface CapabilityReport {
    driver: string
    flags: Record<string, unknown>
    primitive: string
    reasons: Record<string, string>
  }

  async function createPrimitiveProject(primitive = "workflow") {
    const rootDir = await createTempDir()
    await mkdir(join(rootDir, "node_modules/@vite-hub"), { recursive: true })
    await symlink(resolve(import.meta.dirname, `../../${primitive}`), join(rootDir, `node_modules/@vite-hub/${primitive}`), "dir")
    await writeFile(join(rootDir, "package.json"), JSON.stringify({ name: "app" }))
    return rootDir
  }

  async function inspectCapabilities(primitive: string, pkg = primitive, checkFalseReasons = true) {
    const rootDir = await createPrimitiveProject(pkg)
    const result = await run(rootDir, ["inspect", "capabilities", primitive, "--json"])
    expect(result).toMatchObject({ exitCode: 0, stderr: "" })
    const reports: CapabilityReport[] = JSON.parse(result.stdout).capabilities
    if (checkFalseReasons) {
      for (const report of reports) {
        for (const [key, value] of Object.entries(report.flags)) if (value === false) expect(report.reasons[key], `${report.driver}.${key}`).toBeTruthy()
      }
    }
    return { byDriver: Object.fromEntries(reports.map(report => [report.driver, report])), reports }
  }

  it("prints the flags and reasons of every Queue driver as JSON", async () => {
    const { byDriver, reports } = await inspectCapabilities("queue")
    expect(reports.map(report => report.driver).sort()).toEqual(["cloudflare", "local", "netlify", "postgres", "vercel"])
    expect(byDriver.cloudflare!.flags).toMatchObject({ delay: { max: "24h" }, jobs: false })
    expect(byDriver.vercel!.reasons.jobs).toContain("Vercel dashboard")
    expect(byDriver.postgres!.flags).toMatchObject({ jobs: true, transaction: true })
  })

  it("prints the flags and reasons of every Database driver as JSON", async () => {
    const { byDriver, reports } = await inspectCapabilities("database")
    expect(reports.map(report => report.driver).sort()).toEqual(["d1", "d1-http", "libsql", "pglite", "postgres", "sqlite"])
    expect(byDriver.d1!.flags).toMatchObject({ batch: true, transaction: false })
    expect(byDriver.d1!.reasons.transaction).toContain("db.batch")
    expect(byDriver.postgres!.flags).toMatchObject({ batch: true, replicas: true, transaction: true })
  })

  it("prints the flags and reasons of every Workflow driver as JSON", async () => {
    const { byDriver, reports } = await inspectCapabilities("workflow")
    expect(reports.map(report => report.driver).sort()).toEqual(["cloudflare", "inline", "openworkflow", "vercel"])
    expect(reports.every(report => report.primitive === "workflow")).toBe(true)
    expect(byDriver.inline!.flags).toMatchObject({ cancel: true, durable: false, startBatch: true })
    expect(byDriver.cloudflare!.flags).toMatchObject({ list: false })
    expect(byDriver.cloudflare!.reasons.list).toContain("no call that lists")
    expect(byDriver.vercel!.flags).toMatchObject({ concurrency: false, pause: false, restart: false, resume: false })
    expect(byDriver.vercel!.reasons.pause).toContain("Workflow DevKit")
  })

  it("prints the flags and reasons of every Schedule driver as JSON", async () => {
    const { byDriver, reports } = await inspectCapabilities("schedule")
    expect(reports.map(report => report.driver).sort()).toEqual(["cloudflare", "deno", "netlify", "process", "vercel"])
    expect(byDriver.process!.flags).toEqual({ catchUp: true, details: true, history: true, list: true, start: true })
    expect(byDriver.deno!.reasons.start).toContain("Deno.cron")
  })

  it("prints one line for each flag of each driver in human output", async () => {
    const rootDir = await createPrimitiveProject()
    const result = await run(rootDir, ["inspect", "capabilities", "workflow"])

    expect(result.exitCode).toBe(0)
    for (const driver of ["cloudflare", "inline", "openworkflow", "vercel"]) expect(result.stdout).toContain(`workflow  driver: ${driver}`)
    expect(result.stdout).toMatch(/ {2}durable +false +Inline runs live in the memory/)
    expect(result.stdout).toMatch(/ {2}pause +false +Workflow DevKit has no call that pauses a run\./)
  })

  it("prints the flags and reasons of every Blob driver as JSON", async () => {
    const { reports } = await inspectCapabilities("blob")
    expect(reports.map(report => report.driver).sort()).toEqual([...new Set(reports.map(report => report.driver))].sort())
    expect(new Set(reports.map(report => report.driver))).toEqual(new Set(["azure", "cloudflare", "fs", "gcs", "minio", "netlify-blobs", "s3", "vercel"]))
    expect(reports.every(report => report.primitive === "blob")).toBe(true)
    expect(reports.find(report => report.driver === "netlify-blobs")?.flags).toMatchObject({ multipart: false, signPut: false })
  })

  it("prints the flags and reasons of every KV driver as JSON", async () => {
    const { reports } = await inspectCapabilities("kv")
    expect(reports.map(report => report.driver).sort()).toEqual(["cloudflare", "database", "deno-kv", "fs-lite", "redis", "upstash"])
    expect(reports.every(report => report.primitive === "kv")).toBe(true)
    const cloudflare = reports.find(report => report.driver === "cloudflare")
    expect(cloudflare?.flags).toMatchObject({ lock: false, setIfAbsent: false })
    expect(cloudflare?.reasons.setIfAbsent).toContain("eventually consistent")
  })

  it("prints the flags and reasons of every Sandbox driver as JSON", async () => {
    const { byDriver, reports } = await inspectCapabilities("sandbox")
    expect(reports.map(report => report.driver).sort()).toEqual(["cloudflare", "container", "crabbox", "trusted-host", "vercel"])
    expect(byDriver.crabbox!.flags).toMatchObject({ execStdin: false })
    expect(byDriver.crabbox!.reasons.execStdin).toContain("SSH")
  })

  it("prints the flags and reasons of every Browser driver as JSON", async () => {
    const { reports } = await inspectCapabilities("browser")
    expect(reports.map(report => report.driver).sort()).toEqual(["cdp", "cdp", "cloudflare", "local"])
    const cdpReports = reports.filter(report => report.driver === "cdp")
    expect(cdpReports.map(report => report.flags.publicNetwork).sort()).toEqual([["connections"], ["requests"]])
    for (const report of cdpReports) {
      expect(report.flags).toMatchObject({ actions: ["accessibilityTree", "content", "links", "markdown", "pdf", "scrape", "screenshot", "snapshot"], liveHandoff: false })
      expect(report.reasons.liveHandoff).toContain("Browser Context")
    }
    expect(reports.find(report => report.driver === "local")?.reasons.actions).toContain("Browser Run")
  })

  it("prints the flags and reasons of every Email driver as JSON", async () => {
    const { byDriver } = await inspectCapabilities("email")
    expect(Object.keys(byDriver).sort()).toEqual(["cloudflare", "log", "posthog", "resend", "smtp"])
    expect(byDriver.cloudflare!.flags).toMatchObject({ multipleRecipients: true, delay: false })
    expect(byDriver.cloudflare!.reasons.delay).toContain("no delayed delivery")
    expect(byDriver.resend!.flags).toMatchObject({ idempotencyKey: true, delay: true })
  })

  it("prints the flags and reasons of every Workspace Store as JSON", async () => {
    const { byDriver, reports } = await inspectCapabilities("workspace")
    expect(reports.map(report => report.driver).sort()).toEqual(["blob-database", "cloudflare", "github", "local", "memory", "vercel"])
    expect(byDriver.vercel!.flags).toMatchObject({ conditionalWrites: false })
    expect(byDriver.local!.flags).toMatchObject({ retainedHistory: false })
  })

  it("prints reuse and warmStart of every Sandbox Task driver as JSON", async () => {
    const { byDriver } = await inspectCapabilities("sandbox-task", "sandbox")
    expect(Object.keys(byDriver).sort()).toEqual(["cloudflare", "container", "local", "vercel"])
    expect(byDriver.vercel!.flags).toMatchObject({ reuse: true, warmStart: true })
    expect(byDriver.cloudflare!.flags).toMatchObject({ reuse: true, warmStart: false })
    expect(byDriver.cloudflare!.reasons.warmStart).toContain("Cloudflare Sandbox 1.0")
  })

  it("prints exactCost of every Rate Limit driver as JSON", async () => {
    const { byDriver } = await inspectCapabilities("rate-limit", "rate-limit", false)
    expect(Object.keys(byDriver).sort()).toEqual(["cloudflare", "durable-object", "kv", "memory"])
    expect(byDriver.memory!.flags).toMatchObject({ exactCost: true })
    expect(byDriver.cloudflare!.flags).toMatchObject({ exactCost: false })
    expect(byDriver.cloudflare!.reasons.exactCost).toContain("up to its cost")
  })

  it("prints the flags and reasons of every Shell driver as JSON", async () => {
    const { reports } = await inspectCapabilities("shell")
    expect(reports.map(report => report.driver).sort()).toEqual(["just-bash", "sandbox"])
  })

  it("rejects a primitive that has no reader", async () => {
    const rootDir = await createTempDir()
    const result = await run(rootDir, ["inspect", "capabilities", "nope"])

    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain("Unknown primitive: nope")
    expect(result.stderr).toContain("Available primitives: blob, browser, channels, database, email, kv, queue, rate-limit, realtime, sandbox, sandbox-task, schedule, shell, source, workflow, workspace")
  })

  it("runs inspect capabilities without loading the project config, even when vite.config.ts throws or cwd is relative", async () => {
    const rootDir = await createPrimitiveProject("database")
    await writeFile(join(rootDir, "vite.config.mjs"), 'throw new Error("BROKEN_VITE_CONFIG")\n')
    const loadConfig = vi.fn(async () => {
      throw new Error("loadConfig must not run")
    })
    const loadNuxtViteConfig = vi.fn(async () => {
      throw new Error("loadNuxtViteConfig must not run")
    })

    const json = await runCli({ args: ["inspect", "capabilities", "database", "--json"], cwd: rootDir, loadConfig, loadNuxtViteConfig })
    expect(json).toMatchObject({ exitCode: 0, stderr: "" })
    expect(JSON.parse(json.stdout).capabilities.map((entry: CapabilityReport) => entry.driver).sort()).toEqual(["d1", "d1-http", "libsql", "pglite", "postgres", "sqlite"])

    const realBrokenConfig = await runCli({ args: ["inspect", "capabilities", "database", "--json"], cwd: rootDir })
    expect(realBrokenConfig).toEqual(json)

    const relativeCwd = relative(process.cwd(), rootDir)
    const fromRelative = await runCli({ args: ["inspect", "capabilities", "database", "--json"], cwd: relativeCwd, loadConfig, loadNuxtViteConfig })
    expect(fromRelative).toEqual(json)

    const badFlag = await runCli({ args: ["inspect", "capabilities", "--bad-flag"], cwd: rootDir, loadConfig, loadNuxtViteConfig })
    expect(badFlag.exitCode).toBe(1)
    expect(badFlag.stdout).toBe("")
    expect(badFlag.stderr).toBe("Unknown inspect argument: --bad-flag\nUsage: vitehub inspect capabilities [primitive] [--json]\n")

    const extraArg = await runCli({ args: ["inspect", "capabilities", "database", "extra"], cwd: rootDir, loadConfig, loadNuxtViteConfig })
    expect(extraArg.exitCode).toBe(1)
    expect(extraArg.stdout).toBe("")
    expect(extraArg.stderr).toBe("Unexpected argument: extra\nUsage: vitehub inspect capabilities [primitive] [--json]\n")

    const urlFlag = await runCli({ args: ["--url", "https://app.example.com", "inspect", "capabilities"], cwd: rootDir, loadConfig, loadNuxtViteConfig })
    expect(urlFlag.exitCode).toBe(1)
    expect(urlFlag.stdout).toBe("")
    expect(urlFlag.stderr).toBe("Unknown inspect argument: --url\nUsage: vitehub inspect capabilities [primitive] [--json]\n")

    expect(loadConfig).not.toHaveBeenCalled()
    expect(loadNuxtViteConfig).not.toHaveBeenCalled()
  })

  it.each([
    { args: ["inspect"], expected: "Usage: vitehub inspect <feature> [args...]" },
    { args: ["inspect", "--help"], expected: "Usage: vitehub inspect <feature> [args...]" },
    { args: ["inspect", "-h"], expected: "Usage: vitehub inspect <feature> [args...]" },
    { args: ["--url", "https://app.example.com", "inspect", "--help"], expected: "Usage: vitehub inspect <feature> [args...]" },
    { args: ["inspect", "capabilities", "--help"], expected: "Usage: vitehub inspect capabilities [primitive] [--json]" },
    { args: ["inspect", "capabilities", "-h"], expected: "Usage: vitehub inspect capabilities [primitive] [--json]" },
    { args: ["inspect", "config", "--help"], expected: "Usage: vitehub inspect config [--json]" },
    { args: ["inspect", "definitions", "--help"], expected: "Usage: vitehub inspect definitions [--kind <kind>] [--json]" },
    { args: ["inspect", "definitions", "--kind", "queue", "--help"], expected: "Usage: vitehub inspect definitions [--kind <kind>] [--json]" },
    { args: ["inspect", "definitions", "--kind", "-h"], expected: "Usage: vitehub inspect definitions [--kind <kind>] [--json]" },
    { args: ["inspect", "output", "-h"], expected: "Usage: vitehub inspect output [--json]" },
    { args: ["inspect", "resources", "--help"], expected: "Usage: vitehub inspect resources [--json]" },
    { args: ["inspect", "routes", "--help"], expected: "Usage: vitehub inspect routes [--json]" },
  ])("prints inspect help without loading the project config ($args)", async ({ args, expected }) => {
    const rootDir = await createTempDir()
    const loadConfig = vi.fn(async () => {
      throw new Error("loadConfig must not run")
    })
    const loadNuxtViteConfig = vi.fn(async () => {
      throw new Error("loadNuxtViteConfig must not run")
    })

    const result = await runCli({ args, cwd: rootDir, loadConfig, loadNuxtViteConfig })
    expect(result.exitCode).toBe(0)
    expect(result.stderr).toBe("")
    expect(result.stdout).toContain(expected)
    expect(loadConfig).not.toHaveBeenCalled()
    expect(loadNuxtViteConfig).not.toHaveBeenCalled()
  })

  it.each([
    { args: ["inspect", "bogus"], asked: "inspect bogus", suggestion: undefined },
    { args: ["inspect", "bogus", "--help"], asked: "inspect bogus", suggestion: undefined },
    { args: ["inspect", "bogus", "-h"], asked: "inspect bogus", suggestion: undefined },
    { args: ["inspect", "capabilites"], asked: "inspect capabilites", suggestion: "Did you mean `inspect capabilities`?" },
  ])("keeps unknown inspect feature parity ($args)", async ({ args, asked, suggestion }) => {
    const rootDir = await createTempDir()
    const loadConfig = vi.fn(async () => ({ plugins: [], root: rootDir }))

    const result = await runCli({ args, cwd: rootDir, loadConfig, loadNuxtViteConfig: async () => undefined })
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe("")
    expect(result.stderr).toContain(`Unknown ViteHub CLI feature: ${asked}`)
    expect(result.stderr).toContain("Usage: vitehub inspect <feature> [args...]")
    if (suggestion) expect(result.stderr).toContain(suggestion)
    expect(loadConfig).toHaveBeenCalledTimes(1)
  })

  it("still loads the project config for non-help inspect definitions --kind=-h", async () => {
    const rootDir = await createTempDir()
    const loadConfig = vi.fn(async () => ({ plugins: inspectPlugins(rootDir), root: rootDir }))

    const result = await runCli({ args: ["inspect", "definitions", "--kind=-h"], cwd: rootDir, loadConfig, loadNuxtViteConfig: async () => undefined })
    expect(loadConfig).toHaveBeenCalledTimes(1)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain("Unknown Definition kind: -h")
  })
})
