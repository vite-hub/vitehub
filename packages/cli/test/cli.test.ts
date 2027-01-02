import { execFile } from "node:child_process"
import { cp, mkdir, symlink, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"

import { cloudflareProvisionSkipWarning } from "@vite-hub/internal/provision"
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

import cliPackageManifest from "../package.json" with { type: "json" }

import { runViteHubCli, runViteHubCliEntrypoint } from "../src/index.ts"
import { setupCommands } from "../src/setup/commands.ts"
import { cliProcess } from "./setup-deploy-helpers.ts"
import { noHostCli } from "./setup-helpers.ts"
import { createStream, runCli } from "./support/cli.ts"
import { cloudflareEnv, wranglerLogin } from "./support/host.ts"
import { createProject, readJson, readText, tempDir } from "./support/temp.ts"
import { setupCommandNames } from "@vite-hub/internal/operations"
import { rethrowCliViteImportError } from "@vite-hub/internal/cli"

import type { CliRunOptions } from "./support/cli.ts"
import type { ProvisionContext } from "@vite-hub/internal/provision"

const execFileAsync = promisify(execFile)
const cfSecretEnv = { ...cloudflareEnv, CLOUDFLARE_API_TOKEN: "secret-token" }

afterEach(() => {
  vi.restoreAllMocks()
})

const createTempDir = () => tempDir("vitehub-cli-provision-")
const emptyConfig = async () => ({ plugins: [], root: "/repo" })
const failingLoadConfig = (message = "SWEEP_CONFIG_WAS_LOADED") => vi.fn(async () => { throw new Error(message) })
const spyProcessExit = () => vi.spyOn(process, "exit").mockImplementation((() => undefined) as never)
const pluginsConfig = (plugins: readonly unknown[], root = "/repo") => async () => ({ plugins, root })
const namespacePlugin = (namespaces: readonly unknown[]) => ({ vitehub: { cli: { namespaces } } })
const provisionStepPlugin = (provision: readonly unknown[]) => ({ vitehub: { cli: { namespaces: [], provision } } })
const provisionProject = (files: Record<string, string>) => createProject(files, "vitehub-cli-provision-")
const provisionStateProject = (state: unknown) => provisionProject({ ".vitehub/provision.json": typeof state === "string" ? state : JSON.stringify(state) })
const stepOptions = (rootDir: string, steps: readonly unknown[], env: Record<string, string | undefined> = {}) => ({
  cwd: rootDir,
  env,
  loadConfig: pluginsConfig([provisionStepPlugin(steps)], rootDir),
})
const provisionOptions = (
  rootDir: string,
  apply: () => Promise<{ ids?: unknown }>,
  options: { cwd?: string, env?: Record<string, string | undefined>, extraPlugins?: readonly unknown[], overrides?: { exists?: boolean, pending?: boolean, update?: string } } = {},
) => ({
  cwd: options.cwd ?? rootDir,
  env: options.env ?? cloudflareEnv,
  loadConfig: pluginsConfig([provisionPlugin(apply, options.overrides), ...(options.extraPlugins ?? [])], rootDir),
})

function runProvision(args: string[], options: Omit<CliRunOptions, "args"> = {}) {
  return runCli({ runHostCli: noHostCli, ...options, args: ["provision", ...args] })
}

async function nuxtDiscoveryProject(files: Record<string, string>) {
  const rootDir = await provisionProject({ "package.json": "{}\n", ...files })
  await mkdir(join(rootDir, "node_modules"))
  await symlink(resolve(import.meta.dirname, "../node_modules/nuxt"), join(rootDir, "node_modules/nuxt"), "dir")
  return rootDir
}

function provisionPlugin(apply: () => Promise<{ ids?: unknown }>, overrides: { exists?: boolean, pending?: boolean, update?: string } = {}) {
  return provisionStepPlugin([{
    id: "test:cloudflare",
    provider: "cloudflare",
    plan: async () => [{ kind: "test-resource", name: "demo", exists: false, ...overrides, apply }],
  }])
}

function missingVite() {
  const importer = "/empty/node_modules/vite-hub/dist/cli-config.js"
  const error = Object.assign(new Error(`Cannot find package 'vite' imported from ${importer}`), { code: "ERR_MODULE_NOT_FOUND" })
  return { error, loadConfig: async () => rethrowCliViteImportError(error, importer) }
}

describe("ViteHub CLI", () => {
  it.each([
    {
      error: new Error("Config load failed"),
      expected: ["Config load failed\n"],
    },
    {
      error: {
        cause: new Error("Private provider failure"),
        docs: "https://vitehub.dev/docs/agent",
        fix: "Set a model in the Agent Definition.",
        name: "AGENT_MODEL_NOT_FOUND",
        sources: ["agents/support.ts:4:2"],
        stack: "Private stack",
        why: "The Agent has no model.",
      },
      expected: [
        "[AGENT_MODEL_NOT_FOUND] The Agent has no model.",
        "Set a model in the Agent Definition.",
        "agents/support.ts:4:2",
        "https://vitehub.dev/docs/agent",
      ],
    },
  ])("prints caught failures to stderr and exits with 1 ($error.name)", async ({ error, expected }) => {
    const stderr = createStream()
    const stdout = createStream()
    const exit = spyProcessExit()
    runViteHubCliEntrypoint({ args: ["agent", "get"], loadConfig: async () => { throw error }, stderr, stdout })
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1))
    for (const text of expected) expect(stderr.output()).toContain(text)
    expect(stderr.output()).not.toContain("Private")
    expect(stdout.output()).toBe("")
  })

  it("passes the terminal flag to commands when stderr defaults to process.stderr", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(process.stderr, "isTTY")
    Object.defineProperty(process.stderr, "isTTY", { configurable: true, value: true })
    onTestFinished(() => {
      if (descriptor) Object.defineProperty(process.stderr, "isTTY", descriptor)
      else Reflect.deleteProperty(process.stderr, "isTTY")
    })

    const run = vi.fn()
    const loadConfig = pluginsConfig([namespacePlugin([{ name: "probe", features: [{ name: "terminal", run }] }])])
    expect(await runViteHubCli({ args: ["probe", "terminal"], loadConfig })).toBe(0)
    expect(run).toHaveBeenCalledWith([], expect.objectContaining({ stderr: expect.objectContaining({ isTTY: true }) }))
  })

  it("passes the contributed public URL to commands", async () => {
    const run = vi.fn()
    const { exitCode } = await runCli({
      args: ["channels", "sync"],
      loadConfig: pluginsConfig([
        { name: "vite-hub/public-url", vitehub: { cli: () => ({ namespaces: [], publicUrl: "https://app.example.com" }) } },
        { name: "agent", ...namespacePlugin([{ features: [{ name: "sync", run }], name: "channels" }]) },
      ]),
    })

    expect(exitCode).toBe(0)
    expect(run).toHaveBeenCalledWith([], expect.objectContaining({ publicUrl: "https://app.example.com" }))
  })

  it.each(["sync", "history"])("discovers the public URL in the selected stage for channels %s", async (feature) => {
    const rootDir = await createTempDir()
    await symlink(resolve(import.meta.dirname, "../node_modules"), join(rootDir, "node_modules"), "dir")
    await writeFile(join(rootDir, ".env.development"), "VITEHUB_TEST_PUBLIC_URL=https://development.example.com\n")
    await writeFile(join(rootDir, ".env.production"), "VITEHUB_TEST_PUBLIC_URL=https://production.example.com\n")
    await writeFile(join(rootDir, "vite.config.mjs"), `
import { loadEnv } from "vite"
export default ({ mode }) => ({
  plugins: [{
    name: "stage-contributor",
    vitehub: { cli: {
      publicUrl: loadEnv(mode, ${JSON.stringify(rootDir)}, "").VITEHUB_TEST_PUBLIC_URL,
      namespaces: [{ name: "channels", features: ["sync", "history"].map(name => ({
        name,
        run(args, context) {
          context.stdout.write(JSON.stringify({ mode, publicUrl: context.publicUrl }))
          return 0
        },
      })) }],
    } },
  }],
})
`)
    const previous = process.env.VITEHUB_TEST_PUBLIC_URL
    for (const override of [undefined, "https://override.example.com"]) {
      const result = await runCli({
        args: ["channels", feature, "--stage", "production"],
        cwd: rootDir,
        env: { ...process.env, VITEHUB_TEST_PUBLIC_URL: override },
      })
      expect(result.exitCode).toBe(0)
      expect(result.stderr).toBe("")
      expect(JSON.parse(result.stdout)).toEqual({ mode: "production", publicUrl: override ?? "https://production.example.com" })
      expect(process.env.VITEHUB_TEST_PUBLIC_URL).toBe(previous)
    }
  })

  it("passes the root selected by Vite's config environment to commands", async () => {
    const rootDir = await createTempDir()
    await symlink(resolve(import.meta.dirname, "../node_modules"), join(rootDir, "node_modules"), "dir")
    await mkdir(join(rootDir, "web"))
    await writeFile(join(rootDir, "vite.config.mjs"), `
export default {
  root: process.env.NODE_ENV === "development" ? "web" : "wrong",
  plugins: [{
    name: "root-contributor",
    vitehub: { cli: { namespaces: [{ name: "probe", features: [{ name: "root", run(args, context) { context.stdout.write(context.rootDir); return 0 } }] }] } },
  }],
}
`)
    vi.stubEnv("NODE_ENV", undefined)
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })
    const result = await runCli({ args: ["probe", "root"], cwd: rootDir })
    expect(result.exitCode).toBe(0)
    expect(result.stderr).toBe("")
    expect(result.stdout).toBe(join(rootDir, "web"))
  })

  it.each(["--version", "-v"])("prints the packaged version for %s without loading project config", async (flag) => {
    const loadConfig = vi.fn()

    const { exitCode, stderr, stdout } = await runCli({ args: [flag], loadConfig })

    expect(exitCode).toBe(0)
    expect(stdout).toBe(`${cliPackageManifest.version}\n`)
    expect(stderr).toBe("")
    expect(loadConfig).not.toHaveBeenCalled()
  })

  it("prints the installed manifest version through the built entrypoint outside a project", async () => {
    const rootDir = await createTempDir()
    const packageDir = join(rootDir, "package")
    await mkdir(packageDir, { recursive: true })
    await cp(resolve(import.meta.dirname, "../dist"), join(packageDir, "dist"), { recursive: true })
    await writeFile(join(packageDir, "package.json"), JSON.stringify({ type: "module", version: "0.0.0-preview.1174" }))
    await symlink(resolve(import.meta.dirname, "../node_modules"), join(packageDir, "node_modules"), "dir")

    const entry = join(packageDir, "bin.mjs")
    await writeFile(entry, `import { runViteHubCliEntrypoint } from "./dist/index.js"\nrunViteHubCliEntrypoint()\n`)
    const { stderr, stdout } = await execFileAsync(process.execPath, [entry, "--version"], {
      cwd: rootDir,
    })

    expect(stdout).toBe("0.0.0-preview.1174\n")
    expect(stderr).toBe("")
  })

  it("flushes configured entrypoint streams before exiting", async () => {
    const callbacks: Array<() => void> = []
    const createFlushStream = () => ({
      output: "",
      flush() {
        return new Promise<void>(resolve => callbacks.push(resolve))
      },
      write(chunk: string | Uint8Array, callback: () => void = () => {}) {
        this.output += String(chunk)
        callback()
        return true
      },
    })
    const stdout = createFlushStream()
    const stderr = createFlushStream()
    const exit = spyProcessExit()

    runViteHubCliEntrypoint({ args: ["--help"], loadConfig: emptyConfig, stderr, stdout })
    await vi.waitFor(() => expect(callbacks).toHaveLength(2))

    expect(stdout.output).toContain("Usage: vitehub")
    expect(exit).not.toHaveBeenCalled()
    callbacks.shift()!()
    expect(exit).not.toHaveBeenCalled()
    callbacks.shift()!()
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0))
  })

  it("exits unsuccessfully when a configured entrypoint stream fails to flush", async () => {
    const exit = spyProcessExit()
    runViteHubCliEntrypoint({
      args: ["--help"],
      loadConfig: emptyConfig,
      stderr: { flush: () => undefined, write: vi.fn() },
      stdout: { flush: () => Promise.reject(new Error("flush failed")), write: vi.fn() },
    })

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1))
  })

  it("exits unsuccessfully when the process stream fails to flush", async () => {
    const stdoutWrite = vi.spyOn(process.stdout, "write").mockImplementation(((
      _chunk: string | Uint8Array,
      callback?: (error?: Error | null) => void,
    ) => {
      callback?.(new Error("write failed"))
      return false
    }) as typeof process.stdout.write)
    const exit = spyProcessExit()

    runViteHubCliEntrypoint({ args: ["--help"], loadConfig: emptyConfig, stderr: createStream() })

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1))
    expect(stdoutWrite).toHaveBeenCalledWith("", expect.any(Function))
  })

  it("exits with callback-less configured entrypoint streams", async () => {
    const stdout = createStream()
    const exit = spyProcessExit()

    runViteHubCliEntrypoint({ args: ["--help"], loadConfig: emptyConfig, stderr: createStream(), stdout })

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0))
    expect(stdout.output()).toContain("Usage: vitehub")
  })

  it("awaits asynchronous callback-less entrypoint streams before exiting", async () => {
    const flushes: Array<() => void> = []
    const createAsyncStream = () => ({
      output: "",
      write(chunk: string | Uint8Array) {
        this.output += String(chunk)
        return new Promise<void>(resolve => flushes.push(resolve))
      },
    })
    const stdout = createAsyncStream()
    const exit = spyProcessExit()

    runViteHubCliEntrypoint({ args: ["--help"], loadConfig: emptyConfig, stderr: createAsyncStream(), stdout })
    await vi.waitFor(() => expect(flushes).toHaveLength(1))

    expect(stdout.output).toContain("Usage: vitehub")
    expect(exit).not.toHaveBeenCalled()
    flushes.shift()!()
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0))
  })

  it("exits unsuccessfully when an asynchronous callback-less write fails", async () => {
    const flush = vi.fn()
    const exit = spyProcessExit()

    runViteHubCliEntrypoint({
      args: ["--help"],
      loadConfig: emptyConfig,
      stderr: createStream(),
      stdout: { flush, write: () => Promise.reject(new Error("write failed")) },
    })

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1))
    expect(flush).toHaveBeenCalledOnce()
  })

  it("flushes and exits when reporting an error throws synchronously", async () => {
    const stdoutFlush = vi.fn()
    const stderrFlush = vi.fn()
    const exit = spyProcessExit()

    runViteHubCliEntrypoint({
      args: ["missing"],
      loadConfig: emptyConfig,
      stderr: { flush: stderrFlush, write: () => { throw new Error("write failed") } },
      stdout: { flush: stdoutFlush, write: vi.fn() },
    })

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1))
    expect(stdoutFlush).toHaveBeenCalledOnce()
    expect(stderrFlush).toHaveBeenCalledOnce()
  })

  it("routes package-contributed CLI features", async () => {
    const run = vi.fn(() => 0)

    const { exitCode, stderr } = await runCli({
      args: ["agent", "eval", "support"],
      cwd: "/repo",
      loadConfig: pluginsConfig([namespacePlugin([{ features: [{ name: "eval", run }], name: "agent" }])]),
    })

    expect(exitCode).toBe(0)
    expect(run).toHaveBeenCalledWith(["support"], expect.objectContaining({ rootDir: "/repo" }))
    expect(stderr).toBe("")
  })

  it("passes positional arguments to the default feature when they name no other feature", async () => {
    const run = vi.fn(() => 0)
    const other = vi.fn(() => 0)
    const loadConfig = pluginsConfig([namespacePlugin([{ defaultFeature: "pull", features: [{ name: "pull", run }, { name: "other", run: other }], name: "pull" }])])

    expect((await runCli({ args: ["pull", "site", "--dir", "content"], cwd: "/repo", loadConfig })).exitCode).toBe(0)
    expect((await runCli({ args: ["pull", "other"], cwd: "/repo", loadConfig })).exitCode).toBe(0)

    expect(run).toHaveBeenCalledWith(["site", "--dir", "content"], expect.objectContaining({ rootDir: "/repo" }))
    expect(other).toHaveBeenCalledWith([], expect.anything())
  })

  it("sends --help to the command of a namespace that is one command", async () => {
    const run = vi.fn(() => 0)
    const loadConfig = pluginsConfig([namespacePlugin([{ defaultFeature: "pull", features: [{ name: "pull", run }], name: "pull" }])])

    expect((await runCli({ args: ["pull", "--help"], cwd: "/repo", loadConfig })).exitCode).toBe(0)

    expect(run).toHaveBeenCalledWith(["--help"], expect.anything())
  })

  it("passes a Workspace named like the command to a namespace that is one command", async () => {
    const run = vi.fn(() => 0)
    const loadConfig = pluginsConfig([namespacePlugin([{ defaultFeature: "push", features: [{ name: "push", run }], name: "push" }])])

    expect((await runCli({ args: ["push", "push"], cwd: "/repo", loadConfig })).exitCode).toBe(0)
    expect((await runCli({ args: ["push"], cwd: "/repo", loadConfig })).exitCode).toBe(0)

    expect(run).toHaveBeenNthCalledWith(1, ["push"], expect.anything())
    expect(run).toHaveBeenNthCalledWith(2, [], expect.anything())
  })

  it("reserves the inspect namespace for built-in commands", async () => {
    const run = vi.fn(() => 0)

    const { exitCode } = await runCli({
      args: ["inspect", "definitions"],
      cwd: "/repo",
      loadConfig: pluginsConfig([namespacePlugin([{ features: [{ name: "definitions", run }], name: "inspect" }])]),
    })

    expect(exitCode).toBe(0)
    expect(run).not.toHaveBeenCalled()
  })

  it.each([
    {
      name: "runtime namespace",
      loadConfig: emptyConfig,
      runtimeNamespaces: [{ features: [{ name: "run", run: () => 42 }], name: "provision" }],
    },
    {
      name: "project contribution",
      loadConfig: pluginsConfig([namespacePlugin([{ features: [{ name: "run", run: () => 42 }], name: "provision" }])]),
      runtimeNamespaces: undefined,
    },
  ])("reserves the provision namespace from a $name", async ({ loadConfig, runtimeNamespaces }) => {
    const { exitCode, stderr, stdout } = await runProvision(["run", "--host", "netlify"], {
      cwd: "/repo",
      loadConfig,
      runtimeNamespaces,
    })

    expect(exitCode).toBe(1)
    expect(stderr).toContain("Provision requires --host cloudflare|vercel.")
    expect(stdout).toBe("")
  })

  it.each([
    { args: ["inspect", "definitions"], expectedExitCode: 0, feature: "definitions", loadsConfig: 1 },
    { runHostCli: noHostCli, args: ["provision", "run"], expectedExitCode: 1, feature: "run", loadsConfig: 0 },
  ])("reserves built-in namespaces from runtime features ($args)", async ({ args, expectedExitCode, feature, loadsConfig }) => {
    const runtime = vi.fn(() => 42)
    const loadConfig = vi.fn(emptyConfig)
    const runtimeFeatures = [{ name: args[0], features: [{ name: feature, run: runtime }] }]

    const { exitCode } = await runCli({ args, cwd: "/repo", loadConfig, runtimeFeatures })

    expect(exitCode).toBe(expectedExitCode)
    expect(runtime).not.toHaveBeenCalled()
    expect(loadConfig).toHaveBeenCalledTimes(loadsConfig)
  })

  it("runs runtime namespaces without loading the project config", async () => {
    const run = vi.fn(() => 0)
    const loadConfig = vi.fn(emptyConfig)
    const runtimeNamespaces = [{ description: "Runtime commands.", features: [{ name: "serve", run }], name: "sandbox" }]

    expect((await runCli({ args: ["sandbox", "serve", "--port", "1"], cwd: "/app", loadConfig, runtimeNamespaces })).exitCode).toBe(0)
    expect(run).toHaveBeenCalledWith(["--port", "1"], expect.objectContaining({ cwd: "/app", rootDir: "/app" }))
    expect(loadConfig).not.toHaveBeenCalled()

    const help = await runCli({ args: ["sandbox", "--help"], cwd: "/app", loadConfig, runtimeNamespaces })
    expect(help.exitCode).toBe(0)
    expect(loadConfig).not.toHaveBeenCalled()
    expect(help.stdout).toContain("Usage: vitehub sandbox")
    expect(help.stderr).toBe("")
  })

  it("answers project help from a help namespace without loading the project config", async () => {
    const migrate = vi.fn((args: string[], context: { stdout: { write: (chunk: string) => unknown } }) => {
      context.stdout.write(args.includes("--help") ? "Usage: vitehub database migrate\n" : "migrated\n")
      return 0
    })
    const loadConfig = vi.fn(pluginsConfig([namespacePlugin([{ features: [{ name: "migrate", run: migrate }, { name: "custom", run: () => 0 }], name: "database" }])]))
    const helpNamespaces = { database: vi.fn(async () => ({ description: "Database development workflows.", features: [{ name: "migrate", run: migrate }], name: "database" })) }

    const migrateHelp = await runCli({ args: ["database", "migrate", "--help"], cwd: "/app", helpNamespaces, loadConfig })
    const dbHelp = await runCli({ args: ["database", "-h"], cwd: "/app", helpNamespaces, loadConfig })
    expect(migrateHelp.exitCode).toBe(0)
    expect(dbHelp.exitCode).toBe(0)
    expect(loadConfig).not.toHaveBeenCalled()
    expect(migrateHelp.stdout).toContain("Usage: vitehub database migrate\n")
    expect(dbHelp.stdout).toContain("Usage: vitehub database <feature>")
    expect(migrate).toHaveBeenCalledWith(["--help"], expect.objectContaining({ cwd: "/app", rootDir: "/app" }))

    const customHelp = await runCli({ args: ["database", "custom", "--help"], cwd: "/app", helpNamespaces, loadConfig })
    const migrated = await runCli({ args: ["database", "migrate"], cwd: "/app", helpNamespaces, loadConfig })
    expect(customHelp.exitCode).toBe(0)
    expect(migrated.exitCode).toBe(0)
    expect(loadConfig).toHaveBeenCalledTimes(2)
    expect(migrated.stdout).toContain("migrated\n")
    expect(migrateHelp.stderr + dbHelp.stderr + customHelp.stderr + migrated.stderr).toBe("")
  })

  it.each([
    { feature: "invocations", flag: "--help", namespace: "agent" },
    { feature: "list", flag: "-h", namespace: "connections" },
  ])("lists $namespace runtime features outside a project", async ({ feature, flag, namespace }) => {
    const bin = resolve(import.meta.dirname, "../../vite-hub/dist/bin.js")
    const { stdout, stderr } = await execFileAsync(process.execPath, [bin, namespace, flag], { cwd: await createTempDir() })

    expect(stderr).toBe("")
    expect(stdout).toContain(`Usage: vitehub ${namespace} <feature>`)
    expect(stdout).toContain(`  ${feature}`)
  })

  it("lists only enabled runtime features when Vite is missing", async () => {
    const run = vi.fn(() => 0)
    const { exitCode, stdout } = await runCli({
      args: ["agent", "--help"],
      loadConfig: missingVite().loadConfig,
      runtimeFeatureGuard: async (_, name) => name !== "eval",
      runtimeFeatures: [
        { name: "agent", features: [{ name: "eval", run }, { name: "invocations", run }] },
        { name: "agent", features: [{ name: "emulator", run }] },
      ],
    })

    expect(exitCode).toBe(0)
    expect(stdout.match(/^ {2}\S+/gm)).toEqual(["  invocations", "  emulator"])
    expect(run).not.toHaveBeenCalled()
  })

  it("runs a runtime feature without the project config and loads it for the other features", async () => {
    const runtime = vi.fn(() => 0)
    const project = vi.fn(() => 0)
    const loadConfig = vi.fn(pluginsConfig([namespacePlugin([{ features: [{ name: "invocations", run: project }, { name: "get", run: project }], name: "agent" }])]))
    const runtimeFeatures = [{ features: [{ name: "invocations", run: runtime }], name: "agent" }]

    expect((await runCli({ args: ["agent", "invocations", "list"], cwd: "/app", loadConfig, runtimeFeatures })).exitCode).toBe(0)
    expect(runtime).toHaveBeenCalledWith(["list"], expect.objectContaining({ cwd: "/app", rootDir: "/app" }))
    expect(loadConfig).not.toHaveBeenCalled()

    expect((await runCli({ args: ["agent", "get"], cwd: "/app", loadConfig, runtimeFeatures })).exitCode).toBe(0)
    expect(project).toHaveBeenCalledOnce()
    const help = await runCli({ args: ["agent", "--help"], cwd: "/app", loadConfig, runtimeFeatures })
    expect(help.exitCode).toBe(0)
    expect(loadConfig).toHaveBeenCalledTimes(2)
    expect(help.stdout).toContain("Usage: vitehub agent <feature>")
    expect(help.stdout).toContain("  get")
    expect(runtime).toHaveBeenCalledOnce()
  })

  it.each([{ args: [] }, { args: ["--help"] }, { args: ["-h"] }])("loads project namespaces for root help with runtime commands ($args)", async ({ args }) => {
    const loadConfig = vi.fn(pluginsConfig([namespacePlugin([{ description: "Blob commands.", features: [], name: "blob" }])]))
    const runtimeNamespaces = [{ description: "Runtime commands.", features: [], name: "sandbox" }]

    const { exitCode, stdout } = await runCli({ args, cwd: "/app", loadConfig, runtimeNamespaces })
    expect(exitCode).toBe(0)
    expect(loadConfig).toHaveBeenCalledWith("/app", "serve")
    expect(stdout).toMatch(/^  sandbox +Runtime commands\.$/m)
    expect(stdout).toMatch(/^  blob +Blob commands\./m)
    expect(stdout).toContain("  inspect")
    expect(stdout).toContain("  provision")
  })

  it.each([{ args: [] }, { args: ["--help"] }, { args: ["-h"] }])("prints the commands that need no project when root help cannot load the project ($args)", async ({ args }) => {
    const loadConfig = failingLoadConfig()
    const runtimeNamespaces = [{ description: "Runtime commands.", features: [], name: "sandbox" }]

    const { exitCode, stderr, stdout } = await runCli({ args, cwd: "/app", loadConfig, runtimeNamespaces })
    expect(exitCode).toBe(1)
    expect(stderr).toContain("SWEEP_CONFIG_WAS_LOADED\n")
    expect(stderr).toContain("only `deploy`, `provision run`, and `provision status` load the config")
    expect(stdout).toMatch(/^  status +Show the host/m)
    expect(stdout).toMatch(/^  sandbox +Runtime commands\.$/m)
    expect(stdout).toContain("  provision")
    expect(stdout).toContain("  env")
    expect(stdout).not.toContain("  inspect")
  })

  it.each([{ args: ["env", "--help"] }, { args: ["env", "-h"] }])("prints the env commands that need no config when env help cannot load the project ($args)", async ({ args }) => {
    const { exitCode, stderr, stdout } = await runCli({ args, cwd: "/app", loadConfig: failingLoadConfig() })
    expect(exitCode).toBe(1)
    expect(stderr).toContain("SWEEP_CONFIG_WAS_LOADED\n")
    expect(stdout).toContain("Usage: vitehub env <feature>")
    expect(stdout.match(/^ {2}\S+/gm)).toEqual(["  diff", "  push", "  pull"])
  })

  it.each([{ args: [] }, { args: ["--help"] }, { args: ["-h"] }, { args: ["env", "--help"] }, { args: ["kv", "--help"] }, { args: ["blob", "-h"] }])("prints help and exits 0 when vite is not installed ($args)", async ({ args }) => {
    const { loadConfig } = missingVite()

    const { exitCode, stderr, stdout } = await runCli({ args, cwd: "/empty", loadConfig })
    expect(exitCode).toBe(0)
    expect(stderr).not.toContain("ERR_MODULE_NOT_FOUND")
    expect(stderr).not.toContain("did not load")
    expect(stderr).toContain("Vite is not installed here")
    expect(stdout).toMatch(/^Usage: vitehub /)
  })

  it.each([
    { args: ["deplyo"], hint: "Did you mean `deploy`?\n" },
    { args: ["kv", "list"], hint: "" },
  ])("names the closest built-in command when vite is not installed ($args)", async ({ args, hint }) => {
    const stderr = createStream()

    await expect(runViteHubCli({ args, cwd: "/empty", loadConfig: missingVite().loadConfig, stderr, stdout: createStream() })).rejects.toThrow("Cannot find package 'vite'")
    expect(stderr.output()).toBe(hint)
  })

  it.each([
    { args: ["cache", "delete", "--yes", "--", "--help"] },
    { args: ["cache", "list", "--prefix", "-h"] },
  ])("does not treat a literal argument as help without Vite ($args)", async ({ args }) => {
    const stdout = createStream()
    const { error, loadConfig } = missingVite()

    await expect(runViteHubCli({ args, cwd: "/empty", loadConfig, stderr: createStream(), stdout })).rejects.toBe(error)
    expect(stdout.output()).toBe("")
  })

  it("keeps a load failure of another missing package in root help", async () => {
    const loadConfig = vi.fn(async () => {
      throw Object.assign(new Error("Cannot find package '@vitejs/plugin-vue' imported from /app/vite.config.ts"), { code: "ERR_MODULE_NOT_FOUND" })
    })

    const { exitCode, stderr } = await runCli({ args: ["--help"], cwd: "/app", loadConfig })
    expect(exitCode).toBe(1)
    expect(stderr).toContain("@vitejs/plugin-vue")
    expect(stderr).toContain("The project config did not load")
  })

  it("lists project env commands in env help when the project loads", async () => {
    const loadConfig = vi.fn(pluginsConfig([namespacePlugin([{ description: "Server Env inspection workflows.", features: [{ name: "list", run: vi.fn() }], name: "env" }])]))

    const { exitCode, stdout } = await runCli({ args: ["env", "--help"], cwd: "/app", loadConfig })
    expect(exitCode).toBe(0)
    expect(stdout).toContain("Server Env inspection workflows.")
    expect(stdout.match(/^ {2}\S+/gm)).toEqual(["  list", "  diff", "  push", "  pull"])
  })

  it.each([{ args: ["blob", "--help"] }, { args: ["env"] }])("keeps a project load failure for other commands ($args)", async ({ args }) => {
    await expect(runCli({ args, cwd: "/app", loadConfig: failingLoadConfig() })).rejects.toThrow("SWEEP_CONFIG_WAS_LOADED")
  })

  it("lists a namespace once when a runtime namespace replaces a project one", async () => {
    const loadConfig = vi.fn(pluginsConfig([namespacePlugin([{ description: "Project secrets.", features: [], name: "secret" }])]))
    const runtimeNamespaces = [{ description: "Runtime secrets.", features: [], name: "secret" }]

    const { exitCode, stdout } = await runCli({ args: ["--help"], cwd: "/app", loadConfig, runtimeNamespaces })
    expect(exitCode).toBe(0)
    expect(stdout.match(/^  secret /gm)).toHaveLength(1)
    expect(stdout).toMatch(/^  secret +Runtime secrets\./m)
  })

  it("lists project commands in root help", async () => {
    const loadConfig = vi.fn(emptyConfig)

    const { exitCode, stdout: help } = await runCli({ args: ["--help"], cwd: "/app", loadConfig })
    expect(exitCode).toBe(0)
    expect(help).toMatch(/^Project:\n  init +Create a ViteHub app/m)
    expect(help).toMatch(/^  add +Turn on features/m)
    expect(help).toMatch(/^  remove +Turn off features/m)
    expect(help).toMatch(/^  catalog +List every ViteHub feature/m)
    expect(help).toMatch(/^  status +Show the host/m)
    expect(help).toMatch(/^  drain +Drain a running Node server/m)
    expect(help.indexOf("Project:")).toBeLessThan(help.indexOf("Available namespaces:"))
  })

  it("lists the Console account commands after the project commands and the namespaces", async () => {
    const { stdout: help } = await runCli({ args: ["--help"], cwd: "/app", loadConfig: vi.fn(emptyConfig) })
    const project = help.slice(help.indexOf("Project:"), help.indexOf("Available namespaces:"))
    const account = help.slice(help.indexOf("Console account:"))

    expect(help.indexOf("Available namespaces:")).toBeLessThan(help.indexOf("Console account:"))
    expect(project).toMatch(/^  deploy /m)
    for (const name of ["login", "whoami", "apps", "teams", "trash", "members", "invitations", "keys", "mcp-connections", "app-env", "access"]) {
      expect(account).toMatch(new RegExp(`^  ${name} `, "m"))
      expect(project).not.toMatch(new RegExp(`^  ${name} `, "m"))
    }
  })

  it("fits every root help entry of the built-in commands and namespaces on one line", async () => {
    const { stdout: help } = await runCli({ args: ["--help"], cwd: "/app", loadConfig: vi.fn(emptyConfig) })
    const entries = help.split("\n").filter(line => line.startsWith("  "))

    expect(entries.length).toBeGreaterThan(setupCommands.length)
    for (const entry of entries) expect(entry.length, entry).toBeLessThanOrEqual(100)
  })

  it("keeps the whole description in the help of a command", async () => {
    const { stdout } = await runCli({ args: ["status", "--help"], cwd: "/app", loadConfig: vi.fn(emptyConfig) })

    expect(stdout).toContain("--offline skips the host request.")
  })

  it.each([
    { args: ["deplyo"], suggestion: "Did you mean `deploy`?" },
    { args: ["inspcet"], suggestion: "Did you mean `inspect`?" },
    { args: ["provision", "statsu"], suggestion: "Did you mean `provision status`?" },
  ])("names the closest command for $args", async ({ args, suggestion }) => {
    const { exitCode, stderr } = await runCli({ args, cwd: "/app", loadConfig: emptyConfig })

    expect(exitCode).toBe(1)
    expect(stderr).toContain(suggestion)
    expect(stderr).not.toContain("Available namespaces:")
  })

  it("runs `vitehub drain` without loading the project", async () => {
    const loadConfig = vi.fn(emptyConfig)

    const help = await runCli({ args: ["drain", "--help"], cwd: "/app", loadConfig })
    expect(help.exitCode).toBe(0)
    expect(help.stdout).toBe("Usage: vitehub drain MAINPID [STATUS_URL]\n\nDrain a running Node server before it stops, for systemd ExecStop. Needs no project.\n")
    const bad = await runCli({ args: ["drain", "nope"], cwd: "/app", loadConfig })
    expect(bad.exitCode).toBe(2)
    expect(bad.stderr).toBe("usage: vitehub drain MAINPID [STATUS_URL]\n")
    expect(loadConfig).not.toHaveBeenCalled()
  })

  it("knows the name of every setup command before it imports them", () => {
    expect(setupCommandNames).toEqual(expect.arrayContaining(setupCommands.map(command => command.name)))
  })

  it("dispatches setup commands before config loading", async () => {
    const run = vi.fn(async () => 3)
    const loadConfig = failingLoadConfig("config must not load")
    const commands = [{ description: "Show status.", name: "status", run, usage: "vitehub status" }]

    expect((await runCli({ args: ["status", "--json"], commands, cwd: "/app", loadConfig })).exitCode).toBe(3)
    expect(run).toHaveBeenCalledWith(["--json"], expect.objectContaining({ cwd: "/app", rootDir: "/app" }))
    expect(loadConfig).not.toHaveBeenCalled()
  })

  it("prints namespace help", async () => {
    const { exitCode, stdout } = await runCli({
      args: ["agent"],
      loadConfig: pluginsConfig([namespacePlugin([{
        description: "Agent development workflows.",
        features: [{ description: "Run ViteHub Agent Evals.", name: "eval", run: () => undefined, usage: "vitehub agent eval [path] [--watch]" }],
        name: "agent",
      }])]),
    })

    expect(exitCode).toBe(0)
    expect(stdout).toContain("Usage: vitehub agent <feature>")
    expect(stdout).toContain("eval")
    expect(stdout).toContain("Usage: vitehub agent eval [path] [--watch]")
  })

  it("routes feature help to the package feature", async () => {
    const run = vi.fn(() => 0)
    const { exitCode } = await runCli({
      args: ["agent", "eval", "--help"],
      loadConfig: pluginsConfig([namespacePlugin([{ features: [{ name: "eval", run }], name: "agent" }])]),
    })

    expect(exitCode).toBe(0)
    expect(run).toHaveBeenCalledWith(["--help"], expect.objectContaining({ rootDir: "/repo" }))
  })

  it("returns one for unknown namespaces", async () => {
    const { exitCode, stderr } = await runCli({
      args: ["kv", "list"],
      loadConfig: emptyConfig,
    })

    expect(exitCode).toBe(1)
    expect(stderr).toContain("Unknown ViteHub CLI command: kv")
    expect(stderr).toContain("No ViteHub integration contributed the \"kv\" commands")
    expect(stderr).not.toContain("Did you mean")
  })

  it("resolves the provision host like deploy, and names --host when that host has no provision", async () => {
    const rootDir = await provisionProject({ "package.json": `${JSON.stringify({ name: "app" })}\n` })
    const { exitCode, stderr, stdout } = await runProvision(["run"], {
      cwd: rootDir,
      loadConfig: pluginsConfig([], rootDir),
    })

    expect(exitCode).toBe(1)
    expect(stderr).toMatch(/The host of this project is \S+, and provision supports cloudflare and vercel\. Pass --host cloudflare\|vercel/)
    expect(stdout).toBe("")
  })

  it.each([
    { provider: "cloudflare" as const, args: ["run", "--dry-run"], env: { CLOUDFLARE_API_TOKEN: "token", CLOUDFLARE_ACCOUNT_ID: "shell-account" }, expected: { CLOUDFLARE_ACCOUNT_ID: "linked-account" } },
    { provider: "vercel" as const, args: ["status"], env: { VERCEL_TOKEN: "token", VERCEL_TEAM_ID: "team_shell", VERCEL_PROJECT_ID: "prj_shell" }, expected: { VERCEL_TEAM_ID: "team_linked", VERCEL_PROJECT_ID: "prj_linked" } },
  ])("uses the linked $provider scope for provision $args", async ({ provider, args, env, expected }) => {
    const rootDir = await provisionProject({
      "package.json": '{"name":"app"}\n',
      ".vitehub/link.json": JSON.stringify({
        schemaVersion: 2,
        targets: {
          [provider]: {
            account: { id: provider === "cloudflare" ? "linked-account" : "team_linked" },
            project: { id: "prj_linked", name: "app" },
            verified: true,
            linkedAt: "2026-11-19T00:00:00.000Z",
          },
        },
      }),
    })
    const plan = vi.fn(async (_context: ProvisionContext) => [])
    const result = await runProvision(args, stepOptions(rootDir, [{ id: `test:${provider}`, provider, plan }], env))
    expect(result.exitCode).toBe(0)
    expect(plan).toHaveBeenCalledWith(expect.objectContaining({ env: expect.objectContaining(expected) }))
  })

  it.each([
    [["--host"], "Option --host requires a value."],
    [["--host="], "Option --host requires a value."],
    [["--host", "cloudflare", "unexpected"], "Unknown provision argument: unexpected"],
  ])("rejects invalid provision arguments", async (args, message) => {
    const { exitCode, stderr } = await runProvision(["run", ...args], { loadConfig: emptyConfig })

    expect(exitCode).toBe(1)
    expect(stderr).toContain(message)
  })

  it("dry-run prints the create-if-absent plan without applying", async () => {
    const rootDir = await createTempDir()
    const apply = vi.fn(async () => ({ ids: { cloudflare: { test: { demo: "id" } } } }))

    const { exitCode, stdout } = await runProvision(["run", "--host", "cloudflare", "--dry-run"], {
      cwd: rootDir,
      loadConfig: pluginsConfig([provisionPlugin(apply)], rootDir),
    })

    expect(exitCode).toBe(0)
    expect(apply).not.toHaveBeenCalled()
    expect(stdout).toContain("create\ttest-resource\tdemo")
  })

  it.each([["run", "--dry-run"], ["status"]])("loads the config of a build for the --host of provision %s, as deploy does", async (...args) => {
    const rootDir = await createTempDir()
    const apply = vi.fn(async () => ({}))
    const hostsSeen: Array<[string | undefined, string | undefined, string]> = []
    const loadConfig = vi.fn(async (_root: string, command: "build" | "serve") => {
      hostsSeen.push([process.env.VITEHUB_HOST, process.env.VITEHUB_HOST_SOURCE, command])
      return { plugins: process.env.VITEHUB_HOST === "cloudflare" ? [provisionPlugin(apply)] : [], root: rootDir, vitehubConfigResolved: true as const }
    })

    const { exitCode, stdout } = await runProvision([...args, "--host", "cloudflare"], {
      cwd: rootDir,
      env: cloudflareEnv,
      loadConfig,
    })

    expect(exitCode).toBe(0)
    expect(hostsSeen).toEqual([["cloudflare", "cli", "build"]])
    expect(stdout).toContain("create\ttest-resource\tdemo")
    expect(apply).not.toHaveBeenCalled()
  })

  it.each([
    {
      env: {},
      provider: "cloudflare",
      warning: "test: skipping, missing CLOUDFLARE_ACCOUNT_ID/CLOUDFLARE_API_TOKEN.",
    },
    {
      env: { VERCEL_TOKEN: "test-token" },
      provider: "vercel",
      warning: "blob: skipping Vercel Blob, missing VERCEL_TOKEN/VERCEL_PROJECT_ID.",
    },
  ])("reports an unchecked $provider dry-run without guessing missing settings", async ({ env, provider, warning }) => {
    const rootDir = await createTempDir()
    const plugin = {
      vitehub: {
        cli: async () => ({
          namespaces: [],
          provision: [{
            id: `test:${provider}`,
            provider,
            plan: async (context: ProvisionContext) => {
              context.logger.warn(warning)
              context.markPlanUnchecked?.()
              return []
            },
          }],
        }),
      },
    }
    const loadConfig = pluginsConfig([plugin], rootDir)

    const human = await runProvision(["run", "--host", provider, "--dry-run"], { cwd: rootDir, env, loadConfig })
    expect(human.exitCode).toBe(0)
    expect(human.stdout).toBe("provision: plan not checked.\n")
    expect(human.stderr).toBe(`${warning}\n`)

    const json = await runProvision(["run", "--host", provider, "--dry-run", "--json"], { cwd: rootDir, env, loadConfig })
    expect(json.exitCode).toBe(0)
    expect(JSON.parse(json.stdout)).toEqual({
      actions: [],
      checked: false,
      ids: {},
      mode: "dry-run",
      provider,
      schemaVersion: 1,
      stateFile: null,
      warnings: [warning],
    })
  })

  it.each([false, true])("uses the Vercel target in run and status (ViteHub link: %s)", async (linked) => {
    const rootDir = await provisionProject({
      "package.json": "{}\n",
      ".vercel/project.json": JSON.stringify({ orgId: "team_folder", projectId: "prj_folder" }),
      ...(linked ? { ".vitehub/link.json": JSON.stringify({ schemaVersion: 1, host: "vercel", account: { id: "team_link" }, project: { id: "prj_link", name: "shop" }, verified: true, linkedAt: "" }) } : {}),
    })
    const seen: Array<[string | undefined, string | undefined]> = []
    const plugin = {
      vitehub: {
        cli: async () => ({
          namespaces: [],
          provision: [{
            id: "test:vercel",
            provider: "vercel" as const,
            plan: async (context: ProvisionContext) => {
              seen.push([context.env.VERCEL_PROJECT_ID, context.env.VERCEL_TEAM_ID])
              return []
            },
          }],
        }),
      },
    }

    for (const args of [["run", "--dry-run"], ["status"]]) {
      const result = await runProvision([...args, "--host", "vercel"], {
        cwd: rootDir,
        env: { VERCEL_TOKEN: "test-token" },
        loadConfig: pluginsConfig([plugin], join(rootDir, "client")),
      })
      expect(result.exitCode).toBe(0)
    }
    const target = linked ? ["prj_link", "team_link"] : ["prj_folder", "team_folder"]
    expect(seen).toEqual([target, target])
  })

  it.each([
    ["run", "--dry-run"],
    ["status"],
  ])("resolves contributors once per %s invocation and refreshes the next invocation", async (...args) => {
    const rootDir = await createTempDir()
    const apply = vi.fn(async () => ({}))
    const contributor = vi.fn(async () => {
      const revision = contributor.mock.calls.length
      return {
        namespaces: [],
        provision: [{
          id: "test:cloudflare",
          provider: "cloudflare",
          plan: async () => [{ kind: "test-resource", name: `revision-${revision}`, exists: false, apply }],
        }],
      }
    })
    const loadConfig = pluginsConfig([{ vitehub: { cli: contributor } }], rootDir)
    for (const revision of [1, 2]) {
      const result = await runProvision([...args, "--host", "cloudflare", "--json"], {
        cwd: rootDir,
        env: cloudflareEnv,
        loadConfig,
      })
      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain(`revision-${revision}`)
      expect(contributor).toHaveBeenCalledTimes(revision)
    }
    expect(apply).not.toHaveBeenCalled()
  })

  it("collects provision steps installed by Nuxt modules", async () => {
    const rootDir = await createTempDir()
    const apply = vi.fn(async () => ({ ids: { cloudflare: { test: { demo: "id" } } } }))
    const plan = vi.fn(async () => [{ kind: "test-resource", name: "demo", exists: false, apply }])

    const { exitCode } = await runProvision(["run", "--host", "cloudflare"], {
      cwd: rootDir,
      env: cloudflareEnv,
      loadNuxtViteConfig: pluginsConfig([provisionStepPlugin([{ id: "test:cloudflare", provider: "cloudflare", plan }])], join(rootDir, "app")),
    })

    expect(exitCode).toBe(0)
    expect(plan).toHaveBeenCalledOnce()
    expect(apply).toHaveBeenCalledOnce()
    expect(await readJson(rootDir, "app/.vitehub/provision.json"))
      .toEqual({ cloudflare: { test: { demo: "id" } } })
  })

  it.each([
    { args: ["run", "--dry-run"] },
    { args: ["run"] },
    { args: ["status"] },
  ])("uses values from Nuxt .env for provision $args", { timeout: 30_000 }, async ({ args }) => {
    const rootDir = await nuxtDiscoveryProject({
      ".env": "VERCEL_TOKEN=dotenv-token\nVERCEL_PROJECT_ID=dotenv-project\n",
      "nuxt.config.ts": `
export default {
  vite: { plugins: process.env.VITEHUB_HOST === "vercel" ? [{
    name: "fixture-vercel-provision",
    vitehub: { cli: { namespaces: [], provision: [{
      id: "test:vercel",
      provider: "vercel",
      plan: ({ env }) => {
        if (env.VERCEL_TOKEN !== "dotenv-token" || env.VERCEL_PROJECT_ID !== "dotenv-project") throw new Error("Missing .env values")
        if (env.VITEHUB_HOST !== "node" || env.VITEHUB_HOST_SOURCE !== undefined) throw new Error("Discovery host override leaked")
        return [{ kind: "test-resource", name: "demo", exists: false, apply: () => ({}) }]
      },
    }] } },
  }] : [] },
}
`,
    })
    const originalToken = process.env.VERCEL_TOKEN

    const result = await runProvision([...args, "--host", "vercel"], { cwd: rootDir, env: { VITEHUB_HOST: "node" } })
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain("create\ttest-resource\tdemo")
    expect(process.env.VERCEL_TOKEN).toBe(originalToken)
  })

  it("reports a Wrangler timeout before applying provision steps", async () => {
    const rootDir = await createTempDir()
    const { exitCode, stderr } = await runCli({
      args: ["provision", "run", "--host", "cloudflare"],
      ...stepOptions(rootDir, [{ id: "test:cloudflare", provider: "cloudflare", plan: async () => [] }]),
      runHostCli: async () => ({ exitCode: null, timedOut: true, stdout: "" }),
    })

    expect(exitCode).toBe(1)
    expect(stderr).toContain("Wrangler did not answer")
    expect(stderr).not.toContain("Provision requires")
  })

  it("keeps a dry run unchecked when the Wrangler account lookup times out", async () => {
    const rootDir = await createTempDir()
    const plan = async (context: ProvisionContext) => {
      expect(context.env.CLOUDFLARE_API_TOKEN).toBe("login-token")
      context.markPlanUnchecked?.()
      context.logger.warn(cloudflareProvisionSkipWarning("skipping", context.loginTimeout))
      return []
    }
    const { exitCode, stdout } = await runCli({
      args: ["provision", "run", "--host", "cloudflare", "--dry-run", "--json"],
      ...stepOptions(rootDir, [{ id: "test:cloudflare", provider: "cloudflare", plan }]),
      runHostCli: async (_, args) => args.includes("whoami")
        ? { exitCode: null, timedOut: true, stdout: "" }
        : { exitCode: 0, stdout: JSON.stringify({ type: "oauth", token: "login-token" }) },
    })

    expect(exitCode).toBe(0)
    expect(JSON.parse(stdout)).toMatchObject({ checked: false, warnings: [expect.stringContaining("Wrangler did not answer")] })
    expect(stdout).not.toContain("wrangler login")
  })

  it("provisions with the token and account of a wrangler login", async () => {
    const rootDir = await createTempDir()
    const plan = vi.fn(async (_context: ProvisionContext) => [])

    const { exitCode } = await runCli({
      args: ["provision", "run", "--host", "cloudflare"],
      ...stepOptions(rootDir, [{ id: "test:cloudflare", provider: "cloudflare", plan }]),
      runHostCli: wranglerLogin([{ id: "login-account", name: "Mine" }], { token: "login-token" }).run,
    })

    expect(exitCode).toBe(0)
    expect(plan.mock.calls.map(([context]) => [context.env.CLOUDFLARE_API_TOKEN, context.env.CLOUDFLARE_ACCOUNT_ID])).toEqual([["login-token", "login-account"]])
  })

  it("does not append raw Nuxt plugins to an already resolved config", async () => {
    const resolvedPlugin = { name: "resolved" }
    const loadNuxtViteConfig = vi.fn()

    await runCli({
      args: ["--help"],
      loadConfig: async () => ({ plugins: [resolvedPlugin], root: "/repo", vitehubConfigResolved: true }),
      loadNuxtViteConfig,
    })

    expect(loadNuxtViteConfig).not.toHaveBeenCalled()
  })

  it("loads Nuxt plugins when a Nuxt app also has a Vite config", async () => {
    const rootDir = await provisionProject({
      "vite.config.ts": "export default {}\n",
      "nuxt.config.ts": "export default {}\n",
    })
    const loadNuxtViteConfig = vi.fn(pluginsConfig([namespacePlugin([{ features: [], name: "nuxt-only" }])], join(rootDir, "app")))

    const { stdout } = await runCli({
      args: ["--help"],
      cwd: rootDir,
      loadConfig: pluginsConfig([namespacePlugin([{ features: [], name: "vite-only" }])], rootDir),
      loadNuxtViteConfig,
    })

    expect(loadNuxtViteConfig).toHaveBeenCalledOnce()
    expect(stdout).toContain("nuxt-only")
    expect(stdout).not.toContain("vite-only")
  })

  it("marks standalone Vite config loading as CLI discovery", async () => {
    const rootDir = await provisionProject({
      "vite.config.ts": `
export default {
  plugins: [{
    config(config) {
      if (config.vitehubCliDiscovery !== true) throw new Error("fixture state was consumed during CLI discovery")
    },
    name: "fixture-discovery-test",
    vitehub: {
      cli: {
        namespaces: [{ features: [{ name: "run", run: () => 0 }], name: "test" }],
      },
    },
  }],
}
`,
    })

    const result = await runCli({ args: ["test", "run"], cwd: rootDir })
    expect(result.exitCode).toBe(0)
  })

  it.each([
    { stage: undefined, vite: {}, directory: undefined },
    { stage: "production", vite: {}, directory: "." },
    { stage: "production", vite: { root: "client" }, directory: "client" },
    { stage: "production", vite: { root: "client", envDir: "../config" }, directory: "config" },
    { stage: "production", vite: { envDir: false }, directory: undefined },
  ])("loads development-only Nuxt contributors during CLI discovery ($stage, $directory)", { timeout: 30_000 }, async ({ stage, vite, directory }) => {
    const rootDir = await nuxtDiscoveryProject({
      ".env.production": "VITEHUB_TEST_NUXT_PUBLIC_URL=https://wrong.example.com\n",
      ...(directory !== undefined ? { [join(directory, ".env.production")]: "VITEHUB_TEST_NUXT_PUBLIC_URL=https://env.production.example.com\n" } : {}),
      "nuxt.config.ts": `
export default {
  configuredEnv: process.env.VITEHUB_TEST_NUXT_PUBLIC_URL,
  modules: ["./discovery-module.ts"],
  testOrigin: "https://development.example.com",
  $production: { vite: ${JSON.stringify(vite)}, testOrigin: "https://production.example.com" },
}
`,
      "discovery-module.ts": `
export default function (_options, nuxt) {
  if (nuxt.options.vitehubCliDiscovery !== true) throw new Error("fixture state was consumed during CLI discovery")
  if (nuxt.options.devtools.enabled !== false) throw new Error("Nuxt DevTools started during CLI discovery")
  if (!nuxt.options.dev) return
  nuxt.options.vite.plugins ||= []
  const fromEnv = process.env.VITEHUB_TEST_NUXT_PUBLIC_URL
  const plugin = {
    name: "fixture-discovery-test",
    vitehub: {
      cli: {
        publicUrl: nuxt.options.configuredEnv ?? nuxt.options.testOrigin,
        namespaces: [{ features: [{ name: "sync", run: (_args, context) => { context.stdout.write(JSON.stringify({ fromConfigEnv: nuxt.options.configuredEnv, fromEnv, publicUrl: context.publicUrl })); return 0 } }], name: "channels" }],
      },
    },
  }
  nuxt.options.vite.plugins.push(plugin)
}
`,
    })

    const result = await runCli({
      args: ["channels", "sync", ...stage ? ["--stage", stage] : []],
      cwd: rootDir,
      env: { ...process.env, VITEHUB_TEST_NUXT_PUBLIC_URL: undefined },
    })
    expect(result.exitCode).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({
      fromConfigEnv: directory === undefined ? undefined : "https://env.production.example.com",
      fromEnv: directory === undefined ? undefined : "https://env.production.example.com",
      publicUrl: directory === undefined ? `https://${stage ?? "development"}.example.com` : "https://env.production.example.com",
    })
  })

  it("prints no env value with DEBUG=vite:env when it loads a Nuxt --stage config", { timeout: 60_000 }, async () => {
    const canary = "stage-secret-canary-7f3a"
    const rootDir = await nuxtDiscoveryProject({
      ".env.production": `VITEHUB_TEST_STAGE_SECRET=${canary}\n`,
      "nuxt.config.ts": `export default { modules: ["./discovery-module.ts"] }\n`,
      "discovery-module.ts": `
export default function (_options, nuxt) {
  const loaded = process.env.VITEHUB_TEST_STAGE_SECRET?.length
  nuxt.options.vite.plugins ||= []
  nuxt.options.vite.plugins.push({
    name: "fixture-stage-secret",
    vitehub: { cli: { namespaces: [{ name: "channels", features: [{ name: "sync", run: (_args, context) => {
      context.stdout.write(JSON.stringify({ loaded }))
      return 0
    } }] }] } },
  })
}
`,
    })

    const result = await cliProcess(["channels", "sync", "--stage", "production"], rootDir, { ...process.env, DEBUG: "vite:env", VITEHUB_TEST_STAGE_SECRET: undefined }).exited

    expect(result.code, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({ loaded: canary.length })
    expect(result.stderr).not.toContain(canary)
  })

  it("fails closed when provision credentials are missing", async () => {
    const rootDir = await createTempDir()
    const apply = vi.fn(async () => ({}))

    const { exitCode, stderr } = await runProvision(["run", "--host", "cloudflare"], provisionOptions(rootDir, apply, { env: {} }))

    expect(exitCode).toBe(1)
    expect(apply).not.toHaveBeenCalled()
    expect(stderr).toContain("CLOUDFLARE_ACCOUNT_ID")
  })

  it.each(["malformed", "empty", "directory"])("rejects %s provision state before applying resources", async (kind) => {
    const rootDir = await createTempDir()
    const statePath = join(rootDir, ".vitehub", "provision.json")
    await mkdir(join(rootDir, ".vitehub"))
    const contents = kind === "malformed" ? "{broken" : ""
    if (kind === "directory") await mkdir(statePath)
    else await writeFile(statePath, contents)
    const apply = vi.fn(async () => ({ ids: { cloudflare: { test: { demo: "id-1" } } } }))
    const options = provisionOptions(rootDir, apply)

    for (const flags of [[], ["--json"]]) {
      await expect(runProvision(["run", "--host", "cloudflare", ...flags], options)).rejects.toMatchObject({ code: "INTERNAL_R0014" })
      expect(apply).not.toHaveBeenCalled()
    }
    if (kind !== "directory") expect(await readText(rootDir, ".vitehub/provision.json")).toBe(contents)

    const dryRun = await runProvision(["run", "--host", "cloudflare", "--dry-run"], options)
    expect(dryRun.exitCode).toBe(0)
    expect(apply).not.toHaveBeenCalled()
  })

  it("applies provision steps and writes ids to provision state", async () => {
    const rootDir = await createTempDir()
    const apply = vi.fn(async () => ({ ids: { cloudflare: { test: { demo: "id-1" } } } }))

    const { exitCode } = await runProvision(["run", "--host", "cloudflare"], provisionOptions(rootDir, apply))

    expect(exitCode).toBe(0)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(await readJson(rootDir, ".vitehub/provision.json")).toEqual({ cloudflare: { test: { demo: "id-1" } } })
  })

  it("prints one JSON result for provision run", async () => {
    const rootDir = await createTempDir()
    const apply = vi.fn(async () => ({ ids: { cloudflare: { test: { demo: "id-1" } } } }))

    const { exitCode, stdout } = await runProvision(["run", "--host", "cloudflare", "--json"], provisionOptions(rootDir, apply, { env: cfSecretEnv }))

    expect(exitCode).toBe(0)
    expect(apply).toHaveBeenCalledOnce()
    expect(stdout).not.toContain("secret-token")
    expect(JSON.parse(stdout)).toEqual({
      actions: [{ exists: false, kind: "test-resource", name: "demo", step: "test:cloudflare" }],
      checked: true,
      ids: { test: { demo: "id-1" } },
      mode: "apply",
      provider: "cloudflare",
      schemaVersion: 1,
      stateFile: ".vitehub/provision.json",
      warnings: [],
    })
  })

  it("prints the dry-run plan as JSON and keeps step messages off stdout", async () => {
    const rootDir = await createTempDir()
    const apply = vi.fn(async () => ({}))
    const plan = vi.fn(async (context: { logger: { log: (message: string) => void, warn: (message: string) => void } }) => {
      context.logger.log("test: listing resources")
      context.logger.warn("test: skipping optional lookup")
      return [{ kind: "test-resource", name: "demo", exists: true, apply }]
    })

    const { exitCode, stderr, stdout } = await runProvision(["run", "--host", "cloudflare", "--dry-run", "--json"], stepOptions(rootDir, [{ id: "test:cloudflare", provider: "cloudflare", plan }]))

    expect(exitCode).toBe(0)
    expect(apply).not.toHaveBeenCalled()
    expect(stderr).toBe("test: listing resources\n")
    expect(JSON.parse(stdout)).toEqual({
      actions: [{ exists: true, kind: "test-resource", name: "demo", step: "test:cloudflare" }],
      checked: true,
      ids: {},
      mode: "dry-run",
      provider: "cloudflare",
      schemaVersion: 1,
      stateFile: null,
      warnings: ["test: skipping optional lookup"],
    })
  })

  it("names the Provision State file under the config root, such as the Nuxt srcDir", async () => {
    const projectDir = await provisionProject({
      "app/.vitehub/provision.json": JSON.stringify({ cloudflare: { d1: { default: "database-id" } } }),
    })
    const rootDir = join(projectDir, "app")
    const options = provisionOptions(rootDir, async () => ({ ids: { cloudflare: { test: { demo: "id" } } } }), { cwd: projectDir, env: cfSecretEnv })

    const status = await runProvision(["status", "--host", "cloudflare"], options)
    expect(status.exitCode).toBe(0)
    expect(status.stdout).toContain("recorded cloudflare ids (app/.vitehub/provision.json):\n")
    expect(status.stdout).toContain("then remove the entry from app/.vitehub/provision.json.\n")

    const statusJson = await runProvision(["status", "--host", "cloudflare", "--json"], options)
    expect(statusJson.exitCode).toBe(0)
    expect(JSON.parse(statusJson.stdout)).toMatchObject({ stateFile: "app/.vitehub/provision.json" })

    const run = await runProvision(["run", "--host", "cloudflare"], options)
    expect(run.exitCode).toBe(0)
    expect(run.stdout).toContain("provision: wrote ids to app/.vitehub/provision.json\n")
    expect(await readJson(rootDir, ".vitehub/provision.json")).toMatchObject({ cloudflare: { test: { demo: "id" } } })
  })

  it("shows recorded ids and pending actions without applying", async () => {
    const rootDir = await provisionStateProject({
      cloudflare: { d1: { default: "database-id" } },
      vercel: { other: { key: "vercel-id" } },
    })
    const apply = vi.fn(async () => ({}))
    const options = provisionOptions(rootDir, apply, { env: cfSecretEnv })

    const human = await runProvision(["status", "--host", "cloudflare"], options)
    expect(human.exitCode).toBe(0)
    expect(human.stdout).toBe([
      "recorded cloudflare ids (.vitehub/provision.json):",
      "d1\tdefault\tdatabase-id\tnot declared",
      "fix: d1 \"default\": No Definition declares it. If no deployment uses database-id, delete resource database-id in the Cloudflare dashboard, then remove the entry from .vitehub/provision.json.",
      "create\ttest-resource\tdemo",
      "plan: 1 pending action. Run `vitehub provision run --host cloudflare` to apply.",
      "",
    ].join("\n"))

    const json = await runProvision(["status", "--host=cloudflare", "--json"], options)
    expect(json.exitCode).toBe(0)
    expect(json.stdout).not.toContain("secret-token")
    expect(JSON.parse(json.stdout)).toEqual({
      plan: {
        actions: [{ exists: false, kind: "test-resource", name: "demo", step: "test:cloudflare" }],
        checked: true,
        pending: 1,
      },
      provider: "cloudflare",
      recorded: { d1: { default: "database-id" } },
      schemaVersion: 1,
      stateFile: ".vitehub/provision.json",
      undeclared: [{ category: "d1", fix: expect.stringContaining("No Definition declares it."), id: "database-id", key: "default" }],
      warnings: [],
    })
    expect(apply).not.toHaveBeenCalled()
  })

  it("checks the same recorded key separately in each provision category", async () => {
    const rootDir = await provisionStateProject({ cloudflare: { d1: { main: "db" }, kv: { main: "ns" } } })
    const options = stepOptions(rootDir, [{
      id: "test:cloudflare",
      provider: "cloudflare",
      recordedState: () => [{ category: "d1", declared: ["main"], deleteHint: () => "delete database" }],
    }])

    const { stdout } = await runProvision(["status", "--host", "cloudflare"], options)
    expect(stdout).toContain("d1\tmain\tdb\nkv\tmain\tns\tnot declared\n")
  })

  it("marks recorded ids that no Definition declares, also without credentials", async () => {
    const rootDir = await provisionStateProject({
      cloudflare: {
        d1: { main: "db-main", old: "db-old", primary: "db-main" },
        kv: { cache: "ns-cache" },
      },
    })
    const plan = vi.fn(async () => [])
    const options = stepOptions(rootDir, [{
      id: "test:cloudflare",
      plan,
      provider: "cloudflare",
      recordedState: () => [{ category: "d1", declared: ["main"], declaredResourceIdentity: () => "db-main", deleteHint: ({ id }: { id: string }) => `run \`delete-db ${id}\`` }],
    }])

    const human = await runProvision(["status", "--host", "cloudflare"], options)
    expect(human.exitCode).toBe(0)
    expect(human.stdout).toBe([
      "recorded cloudflare ids (.vitehub/provision.json):",
      "d1\tmain\tdb-main",
      "d1\told\tdb-old\tnot declared",
      "d1\tprimary\tdb-main\tnot declared",
      "kv\tcache\tns-cache\tnot declared",
      "fix: d1 \"old\": No Definition declares it. If no deployment uses db-old, run `delete-db db-old`, then remove the entry from .vitehub/provision.json.",
      "fix: d1 \"primary\": d1 \"main\" uses the same id, so keep the resource and only remove the entry from .vitehub/provision.json.",
      "fix: kv \"cache\": No Definition declares it. If no deployment uses ns-cache, delete resource ns-cache in the Cloudflare dashboard, then remove the entry from .vitehub/provision.json.",
      "plan: not checked",
      "",
    ].join("\n"))

    const json = await runProvision(["status", "--host", "cloudflare", "--json"], options)
    expect(json.exitCode).toBe(0)
    expect(JSON.parse(json.stdout).undeclared).toEqual([
      { category: "d1", fix: expect.stringContaining("run `delete-db db-old`"), id: "db-old", key: "old" },
      { category: "d1", fix: expect.stringContaining("d1 \"main\" uses the same id"), id: "db-main", key: "primary" },
      { category: "kv", fix: expect.stringContaining("delete resource ns-cache in the Cloudflare dashboard"), id: "ns-cache", key: "cache" },
    ])
    expect(plan).not.toHaveBeenCalled()
    expect((await readJson<{ cloudflare: { d1: { old: string } } }>(rootDir, ".vitehub/provision.json")).cloudflare.d1.old).toBe("db-old")
  })

  it.each([
    ["d1", "d1"], ["kv", "kv"], ["d1Nuxt", "d1Nuxt"], ["d1", "d1Nuxt"], ["d1Nuxt", "d1"],
  ])("defers %s deletion guidance for renamed %s Definitions, including stale target keys", async (category, declaredCategory) => {
    const initialState = JSON.stringify({ cloudflare: { [category]: { old: "resource-id" } } })
    const rootDir = await provisionStateProject(initialState)
    const stateFile = join(rootDir, ".vitehub", "provision.json")
    const plan = vi.fn(async () => [])
    const deleteHint = vi.fn(() => "run `delete-resource resource-id`")
    const options = stepOptions(rootDir, [{
      id: "test:cloudflare",
      plan,
      provider: "cloudflare",
      recordedState: () => category === declaredCategory
        ? [{ category, declared: ["renamed"], deleteHint }]
        : [{ category, declared: [], deleteHint }, { category: declaredCategory, declared: ["renamed"], deleteHint }],
    }])
    for (const json of [false, true]) {
      const result = await runProvision(["status", "--host", "cloudflare", ...(json ? ["--json"] : [])], options)
      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain("Verify its resource id before deleting anything")
      expect(result.stdout).not.toContain("delete-resource")
    }
    expect(deleteHint).not.toHaveBeenCalled()
    expect(plan).not.toHaveBeenCalled()
    expect(await readText(rootDir, ".vitehub/provision.json")).toBe(initialState)

    const recorded: Record<string, Record<string, string>> = { [category]: { old: "resource-id" } }
    recorded[declaredCategory] = { ...recorded[declaredCategory], renamed: "resource-id" }
    await writeFile(stateFile, JSON.stringify({ cloudflare: recorded }))
    const shared = await runProvision(["status", "--host", "cloudflare", "--json"], options)
    expect(JSON.parse(shared.stdout).undeclared).toEqual([
      { category, key: "old", id: "resource-id", fix: expect.stringContaining("keep the resource and only remove the entry") },
    ])

    recorded[declaredCategory] = { ...recorded[declaredCategory], renamed: "different-resource-id" }
    await writeFile(stateFile, JSON.stringify({ cloudflare: recorded }))
    const different = await runProvision(["status", "--host", "cloudflare", "--json"], options)
    expect(JSON.parse(different.stdout).undeclared[0].fix).toContain("Verify its resource id before deleting anything")
    expect(JSON.parse(different.stdout).undeclared[0].fix).not.toContain("delete-resource")
  })

  it.each([
    { currentId: "default/assets", staleId: "eu/assets", shared: false, deferred: false },
    { currentId: "default/assets", staleId: "default/assets", shared: true, deferred: false },
    { currentId: "default/assets", staleId: "assets", shared: false, deferred: true },
    { currentId: "assets", staleId: "assets", shared: false, deferred: true },
    { currentId: "default/other", staleId: "default/assets", shared: false, deferred: true },
  ])("uses provider resource identity when matching R2 $currentId with $staleId", async ({ currentId, staleId, shared, deferred }) => {
    const rootDir = await provisionStateProject({ cloudflare: { r2: { current: currentId, old: staleId } } })
    const { stdout } = await runProvision(["status", "--host", "cloudflare", "--json"], stepOptions(rootDir, [{
      id: "test:r2",
      plan: async () => [],
      provider: "cloudflare",
      recordedState: () => [{
        category: "r2",
        declared: ["current"],
        declaredResourceIdentity: () => "r2:default/assets",
        resourceIdentity: ({ id }: { id: string }) => id.includes("/") ? `r2:${id}` : undefined,
        deleteHint: () => "delete the bucket in its jurisdiction",
      }],
    }]))
    const entry = JSON.parse(stdout).undeclared.find((entry: { key: string }) => entry.key === "old")
    expect(entry).toMatchObject({ category: "r2", key: "old", id: staleId })
    expect(entry.fix.includes("keep the resource")).toBe(shared)
    if (deferred) {
      expect(entry.fix).toContain("Verify its resource id before deleting anything")
      expect(entry.fix).not.toContain("delete the bucket")
    }
    else if (!shared) expect(entry.fix).toContain("delete the bucket in its jurisdiction")
  })

  it.each([
    { category: "r2", recordedId: "default/assets", expectedId: "default/new-assets" },
    { category: "r2", recordedId: "default/assets", expectedId: "eu/assets" },
    { category: "queue", recordedId: "old-jobs", expectedId: "new-jobs" },
  ])("reports $category resources when a declared key changes identity to $expectedId", async ({ category, recordedId, expectedId }) => {
    const initialState = JSON.stringify({ cloudflare: { [category]: { current: recordedId, old: recordedId } } })
    const rootDir = await provisionStateProject(initialState)
    const plan = vi.fn(async () => [])
    const deleteHint = vi.fn(() => "delete the resource")
    const options = stepOptions(rootDir, [{
      id: "test:cloudflare",
      plan,
      provider: "cloudflare",
      recordedState: () => [{ category, declared: ["current"], declaredResourceIdentity: () => expectedId, deleteHint }],
    }])

    const human = await runProvision(["status", "--host", "cloudflare"], options)
    expect(human.exitCode).toBe(0)
    expect(human.stdout).toContain(`${category}\tcurrent\t${recordedId}\tnot declared`)

    const json = await runProvision(["status", "--host", "cloudflare", "--json"], options)
    expect(json.exitCode).toBe(0)
    expect(JSON.parse(json.stdout).undeclared).toEqual(["current", "old"].map(key => ({
      category,
      key,
      id: recordedId,
      fix: expect.stringContaining("Verify its resource id before deleting anything"),
    })))
    expect(deleteHint).not.toHaveBeenCalled()
    expect(plan).not.toHaveBeenCalled()
    expect(await readText(rootDir, ".vitehub/provision.json")).toBe(initialState)
  })

  it("counts existing but incomplete actions as pending", async () => {
    const rootDir = await createTempDir()
    const apply = vi.fn(async () => ({}))

    const { exitCode, stdout } = await runProvision(["status", "--host", "cloudflare", "--json"], provisionOptions(rootDir, apply, { overrides: { exists: true, pending: true } }))

    expect(exitCode).toBe(0)
    expect(JSON.parse(stdout)).toMatchObject({
      plan: {
        actions: [{ exists: true, kind: "test-resource", name: "demo", pending: true, step: "test:cloudflare" }],
        checked: true,
        pending: 1,
      },
    })
    expect(apply).not.toHaveBeenCalled()
  })

  it("shows a planned update of an existing resource in status, dry run, and JSON", async () => {
    const rootDir = await createTempDir()
    const apply = vi.fn(async () => ({}))
    const options = provisionOptions(rootDir, apply, { overrides: { exists: true, pending: true, update: "read replication: disabled -> auto" } })

    const status = await runProvision(["status", "--host", "cloudflare"], options)
    expect(status.exitCode).toBe(0)
    expect(status.stdout).toBe([
      "recorded cloudflare ids: none in .vitehub/provision.json",
      "update\ttest-resource\tdemo\tread replication: disabled -> auto",
      "plan: 1 pending action. Run `vitehub provision run --host cloudflare` to apply.",
      "",
    ].join("\n"))

    const dryRun = await runProvision(["run", "--host", "cloudflare", "--dry-run"], options)
    expect(dryRun.exitCode).toBe(0)
    expect(dryRun.stdout).toBe("update\ttest-resource\tdemo\tread replication: disabled -> auto\n")

    const json = await runProvision(["run", "--host", "cloudflare", "--dry-run", "--json"], options)
    expect(json.exitCode).toBe(0)
    expect(JSON.parse(json.stdout).actions).toEqual([
      { exists: true, kind: "test-resource", name: "demo", pending: true, step: "test:cloudflare", update: "read replication: disabled -> auto" },
    ])
    expect(apply).not.toHaveBeenCalled()
  })

  it("fails a provision run without applying anything when the plan is not checked", async () => {
    const rootDir = await createTempDir()
    const apply = vi.fn(async () => ({ ids: { vercel: { test: { demo: "id-1" } } } }))
    const warning = "blob: skipping Vercel Blob, missing VERCEL_TOKEN/VERCEL_PROJECT_ID."
    const options = stepOptions(rootDir, [{
      id: "test:vercel",
      provider: "vercel",
      plan: async () => [{ kind: "test-resource", name: "demo", exists: false, apply }],
    }, {
      id: "blob:vercel-blob",
      provider: "vercel",
      plan: async (context: ProvisionContext) => {
        context.logger.warn(warning)
        context.markPlanUnchecked?.()
        return []
      },
    }], { VERCEL_TOKEN: "test-token" })

    const human = await runProvision(["run", "--host", "vercel"], options)
    expect(human.exitCode).toBe(1)
    expect(human.stdout).toBe("provision: plan not checked.\n")
    expect(human.stderr).toBe(`${warning}\nprovision: nothing applied. Fix the warnings above, or preview with --dry-run.\n`)

    const json = await runProvision(["run", "--host", "vercel", "--json"], options)
    expect(json.exitCode).toBe(1)
    expect(JSON.parse(json.stdout)).toEqual({
      actions: [{ exists: false, kind: "test-resource", name: "demo", step: "test:vercel" }],
      checked: false,
      ids: {},
      mode: "apply",
      provider: "vercel",
      schemaVersion: 1,
      stateFile: null,
      warnings: [warning],
    })
    expect(json.stderr).toBe("provision: plan not checked, nothing applied. Read warnings in the JSON result.\n")
    expect(apply).not.toHaveBeenCalled()
    await expect(readText(rootDir, ".vitehub/provision.json")).rejects.toMatchObject({ code: "ENOENT" })
  })

  it.each([false, true])("uses structured skipped-plan state rather than warnings with unchecked=%s", async (unchecked) => {
    const rootDir = await createTempDir()
    const apply = vi.fn(async () => ({}))
    const options = provisionOptions(rootDir, apply, {
      env: cfSecretEnv,
      extraPlugins: [provisionStepPlugin([{
        id: "test:optional",
        provider: "cloudflare",
        plan: async (context: ProvisionContext) => {
          if (unchecked) context.markPlanUnchecked?.()
          context.logger.warn("test: lookup warning")
          return []
        },
      }])],
    })

    const status = await runProvision(["status", "--host", "cloudflare", "--json"], options)
    expect(status.exitCode).toBe(0)
    expect(JSON.parse(status.stdout)).toMatchObject({
      plan: {
        actions: [{ exists: false, kind: "test-resource", name: "demo", step: "test:cloudflare" }],
        checked: !unchecked,
        pending: 1,
      },
      warnings: ["test: lookup warning"],
    })
    expect(status.stderr).toBe("")

    const human = await runProvision(["run", "--host", "cloudflare", "--dry-run"], options)
    expect(human.exitCode).toBe(0)
    expect(human.stdout).toBe(`${unchecked ? "provision: plan not checked.\n" : ""}create\ttest-resource\tdemo\n`)
    expect(human.stderr).toBe("test: lookup warning\n")
    expect(apply).not.toHaveBeenCalled()
  })

  it("reports an unchecked status plan when provider credentials are missing", async () => {
    const rootDir = await createTempDir()
    const plan = vi.fn(async () => [])
    const options = stepOptions(rootDir, [{ id: "test:cloudflare", provider: "cloudflare", plan }])

    const human = await runProvision(["status", "--host", "cloudflare"], options)
    expect(human.exitCode).toBe(0)
    expect(human.stdout).toBe("recorded cloudflare ids: none in .vitehub/provision.json\nplan: not checked\n")
    expect(human.stderr).toContain("missing CLOUDFLARE_ACCOUNT_ID and a Cloudflare login (`wrangler login` or CLOUDFLARE_API_TOKEN)")

    const json = await runProvision(["status", "--host", "cloudflare", "--json"], options)
    expect(json.exitCode).toBe(0)
    expect(JSON.parse(json.stdout)).toMatchObject({
      plan: { actions: [], checked: false, pending: 0 },
      recorded: {},
      warnings: ["provision: plan not checked, missing CLOUDFLARE_ACCOUNT_ID and a Cloudflare login (`wrangler login` or CLOUDFLARE_API_TOKEN)."],
    })
    expect(plan).not.toHaveBeenCalled()
  })

  it("rejects --dry-run for provision status", async () => {
    const { exitCode, stderr } = await runProvision(["status", "--host", "cloudflare", "--dry-run"], {
      loadConfig: emptyConfig,
    })

    expect(exitCode).toBe(1)
    expect(stderr).toContain("Unknown provision argument: --dry-run")
    expect(stderr).toContain("Usage: vitehub provision status")
  })

  it("loads the built setup commands without the optional Vite peer", async () => {
    const entry = pathToFileURL(resolve(import.meta.dirname, "../dist/setup/index.js")).href
    await execFileAsync(process.execPath, ["--input-type=module", "-e", `
      import { registerHooks } from "node:module"
      registerHooks({
        resolve(id, context, next) {
          if (id === "vite") throw new Error("Vite is not installed")
          return next(id, context)
        },
      })
      await import(${JSON.stringify(entry)})
    `])
  })

  it("keeps --version off the command graph in the built CLI entry", async () => {
    const entry = resolve(import.meta.dirname, "../dist/index.js")
    const source = await readText(resolve(import.meta.dirname, "../dist"), "index.js")
    const staticImports = [...source.matchAll(/^import\s+[^\n]+from\s+["']([^"']+)["'];?$/gm)].map(match => match[1]!)
    expect(staticImports.every(specifier => /^(node:|\.\/(routing-args|package-version)-)/.test(specifier))).toBe(true)

    const { stdout } = await execFileAsync(process.execPath, [
      "--input-type=module",
      "-e",
      `
        import { registerHooks } from "node:module"
        const loaded = []
        registerHooks({
          load(url, context, nextLoad) {
            loaded.push(url)
            return nextLoad(url, context)
          },
        })
        const { runViteHubCli } = await import(${JSON.stringify(pathToFileURL(entry).href)})
        const code = await runViteHubCli({ args: ["--version"] })
        console.log(JSON.stringify({ code, loaded }))
      `,
    ])
    const [version, trace] = stdout.trim().split("\n")
    const result = JSON.parse(trace!) as { code: number, loaded: string[] }
    expect(result.code).toBe(0)
    expect(version).toBe(cliPackageManifest.version)
    expect(result.loaded.length).toBeLessThanOrEqual(4)
  })

  it("keeps --version and cached root help on stdout during config discovery", async () => {
    const cwd = await createTempDir()
    await writeFile(join(cwd, "vite.config.ts"), "export default {}\n")
    const entry = pathToFileURL(resolve(import.meta.dirname, "../dist/index.js")).href
    const { stdout, stderr } = await execFileAsync(process.execPath, [
      "--input-type=module",
      "-e",
      `
        import assert from "node:assert/strict"
        const { runViteHubCli } = await import(${JSON.stringify(entry)})
        const common = { commands: [], cwd: ${JSON.stringify(cwd)}, env: {} }
        const config = { plugins: [], root: common.cwd }
        const silent = { write: () => true }
        assert.equal(await runViteHubCli({ ...common, args: ["--help"], helpCache: true,
          loadConfig: async () => config, stdout: silent,
        }), 0)

        const started = Promise.withResolvers()
        const release = Promise.withResolvers()
        const discovery = runViteHubCli({ ...common, args: ["--help"], stdout: silent,
          loadConfig: async () => {
            process.stdout.write("discovery log\\n")
            started.resolve()
            await release.promise
            return config
          },
        })
        await Promise.race([started.promise, discovery.then(() => assert.fail("Config discovery did not start"))])
        let extraLoads = 0
        try {
          assert.equal(await runViteHubCli({ args: ["--version"] }), 0)
          assert.equal(await runViteHubCli({ ...common, args: ["--help"], helpCache: true,
            loadConfig: async () => { extraLoads++; return config },
          }), 0)
        }
        finally {
          release.resolve()
          assert.equal(await discovery, 0)
        }
        assert.equal(extraLoads, 0)
      `,
    ], { timeout: 5000 })
    expect(stderr).toBe("discovery log\n")
    expect(stdout.startsWith(`${cliPackageManifest.version}\nUsage: vitehub`)).toBe(true)
  })
})
