import { execFile } from "node:child_process"
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"

import { afterEach, describe, expect, it, vi } from "vitest"

import cliPackageManifest from "../package.json" with { type: "json" }

import { runViteHubCli, runViteHubCliEntrypoint } from "../src/index.ts"
import { setupCommands } from "../src/setup/commands.ts"
import { cliProcess } from "./setup-deploy-helpers.ts"
import { setupCommandNames } from "@vite-hub/internal/operations"
import { rethrowCliViteImportError } from "@vite-hub/internal/cli"

import type { HostCliRun } from "@vite-hub/internal/host-credentials"
import type { ProvisionContext } from "@vite-hub/internal/provision"

const noHostCli: HostCliRun = async () => ({ exitCode: 1, stdout: "" })

const directories: string[] = []
const execFileAsync = promisify(execFile)

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(directories.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

async function createTempDir() {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-cli-provision-"))
  directories.push(rootDir)
  return rootDir
}

function provisionPlugin(apply: () => Promise<{ ids?: unknown }>, overrides: { exists?: boolean, pending?: boolean, update?: string } = {}) {
  return {
    vitehub: {
      cli: {
        namespaces: [],
        provision: [{
          id: "test:cloudflare",
          provider: "cloudflare",
          plan: async () => [{ kind: "test-resource", name: "demo", exists: false, ...overrides, apply }],
        }],
      },
    },
  }
}

function missingVite() {
  const importer = "/empty/node_modules/vite-hub/dist/cli-config.js"
  const error = Object.assign(new Error(`Cannot find package 'vite' imported from ${importer}`), { code: "ERR_MODULE_NOT_FOUND" })
  return { error, loadConfig: async () => rethrowCliViteImportError(error, importer) }
}

function stream() {
  let value = ""
  return {
    output: () => value,
    write(chunk: string | Uint8Array) {
      value += String(chunk)
    },
  }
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
    const stderr = stream()
    const stdout = stream()
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never)
    runViteHubCliEntrypoint({
      args: ["agent", "get"],
      loadConfig: async () => { throw error },
      stderr,
      stdout,
    })
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1))
    for (const text of expected) expect(stderr.output()).toContain(text)
    expect(stderr.output()).not.toContain("Private")
    expect(stdout.output()).toBe("")
  })

  it("passes the contributed public URL to commands", async () => {
    const run = vi.fn()
    const exitCode = await runViteHubCli({
      args: ["channels", "sync"],
      loadConfig: async () => ({
        plugins: [
          { name: "vite-hub/public-url", vitehub: { cli: () => ({ namespaces: [], publicUrl: "https://app.example.com" }) } },
          { name: "agent", vitehub: { cli: { namespaces: [{ features: [{ name: "sync", run }], name: "channels" }] } } },
        ],
        root: "/repo",
      }),
      stderr: stream(),
      stdout: stream(),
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
      const stdout = stream()
      const stderr = stream()
      expect(await runViteHubCli({
        args: ["channels", feature, "--stage", "production"],
        cwd: rootDir,
        env: { ...process.env, VITEHUB_TEST_PUBLIC_URL: override },
        stderr,
        stdout,
      })).toBe(0)
      expect(stderr.output()).toBe("")
      expect(JSON.parse(stdout.output())).toEqual({ mode: "production", publicUrl: override ?? "https://production.example.com" })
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
    const stdout = stream()
    const stderr = stream()

    vi.stubEnv("NODE_ENV", undefined)
    try {
      expect(await runViteHubCli({ args: ["probe", "root"], cwd: rootDir, stderr, stdout })).toBe(0)
    }
    finally {
      vi.unstubAllEnvs()
    }
    expect(stderr.output()).toBe("")
    expect(stdout.output()).toBe(join(rootDir, "web"))
  })

  it.each(["--version", "-v"])("prints the packaged version for %s without loading project config", async (flag) => {
    const stdout = stream()
    const stderr = stream()
    const loadConfig = vi.fn()

    const exitCode = await runViteHubCli({ args: [flag], loadConfig, stderr, stdout })

    expect(exitCode).toBe(0)
    expect(stdout.output()).toBe(`${cliPackageManifest.version}\n`)
    expect(stderr.output()).toBe("")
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
    const createStream = () => ({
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
    const stdout = createStream()
    const stderr = createStream()
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never)

    runViteHubCliEntrypoint({
      args: ["--help"],
      loadConfig: async () => ({
        plugins: [],
        root: "/repo",
      }),
      stderr,
      stdout,
    })
    await vi.waitFor(() => expect(callbacks).toHaveLength(2))

    expect(stdout.output).toContain("Usage: vitehub")
    expect(exit).not.toHaveBeenCalled()
    callbacks.shift()!()
    expect(exit).not.toHaveBeenCalled()
    callbacks.shift()!()
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0))
  })

  it("exits unsuccessfully when a configured entrypoint stream fails to flush", async () => {
    const stdout = {
      flush: () => Promise.reject(new Error("flush failed")),
      write: vi.fn(),
    }
    const stderr = {
      flush: () => undefined,
      write: vi.fn(),
    }
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never)

    runViteHubCliEntrypoint({
      args: ["--help"],
      loadConfig: async () => ({
        plugins: [],
        root: "/repo",
      }),
      stderr,
      stdout,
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
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never)

    runViteHubCliEntrypoint({
      args: ["--help"],
      loadConfig: async () => ({
        plugins: [],
        root: "/repo",
      }),
      stderr: stream(),
    })

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1))
    expect(stdoutWrite).toHaveBeenCalledWith("", expect.any(Function))
  })

  it("exits with callback-less configured entrypoint streams", async () => {
    const stdout = stream()
    const stderr = stream()
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never)

    runViteHubCliEntrypoint({
      args: ["--help"],
      loadConfig: async () => ({
        plugins: [],
        root: "/repo",
      }),
      stderr,
      stdout,
    })

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0))
    expect(stdout.output()).toContain("Usage: vitehub")
  })

  it("awaits asynchronous callback-less entrypoint streams before exiting", async () => {
    const flushes: Array<() => void> = []
    const createStream = () => ({
      output: "",
      write(chunk: string | Uint8Array) {
        this.output += String(chunk)
        return new Promise<void>(resolve => flushes.push(resolve))
      },
    })
    const stdout = createStream()
    const stderr = createStream()
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never)

    runViteHubCliEntrypoint({
      args: ["--help"],
      loadConfig: async () => ({
        plugins: [],
        root: "/repo",
      }),
      stderr,
      stdout,
    })
    await vi.waitFor(() => expect(flushes).toHaveLength(1))

    expect(stdout.output).toContain("Usage: vitehub")
    expect(exit).not.toHaveBeenCalled()
    flushes.shift()!()
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0))
  })

  it("exits unsuccessfully when an asynchronous callback-less write fails", async () => {
    const flush = vi.fn()
    const stdout = {
      flush,
      write: () => Promise.reject(new Error("write failed")),
    }
    const stderr = stream()
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never)

    runViteHubCliEntrypoint({
      args: ["--help"],
      loadConfig: async () => ({
        plugins: [],
        root: "/repo",
      }),
      stderr,
      stdout,
    })

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1))
    expect(flush).toHaveBeenCalledOnce()
  })

  it("flushes and exits when reporting an error throws synchronously", async () => {
    const stdoutFlush = vi.fn()
    const stderrFlush = vi.fn()
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never)

    runViteHubCliEntrypoint({
      args: ["missing"],
      loadConfig: async () => ({
        plugins: [],
        root: "/repo",
      }),
      stderr: {
        flush: stderrFlush,
        write: () => {
          throw new Error("write failed")
        },
      },
      stdout: {
        flush: stdoutFlush,
        write: vi.fn(),
      },
    })

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1))
    expect(stdoutFlush).toHaveBeenCalledOnce()
    expect(stderrFlush).toHaveBeenCalledOnce()
  })

  it("routes package-contributed CLI features", async () => {
    const stdout = stream()
    const stderr = stream()
    const run = vi.fn(() => 0)

    const exitCode = await runViteHubCli({
      args: ["agent", "eval", "support"],
      cwd: "/repo",
      loadConfig: async () => ({
        plugins: [{
          vitehub: {
            cli: {
              namespaces: [{
                features: [{ name: "eval", run }],
                name: "agent",
              }],
            },
          },
        }],
        root: "/repo",
      }),
      stderr,
      stdout,
    })

    expect(exitCode).toBe(0)
    expect(run).toHaveBeenCalledWith(["support"], expect.objectContaining({ rootDir: "/repo" }))
    expect(stderr.output()).toBe("")
  })

  it("passes positional arguments to the default feature when they name no other feature", async () => {
    const run = vi.fn(() => 0)
    const other = vi.fn(() => 0)
    const config = async () => ({
      plugins: [{ vitehub: { cli: { namespaces: [{ defaultFeature: "pull", features: [{ name: "pull", run }, { name: "other", run: other }], name: "pull" }] } } }],
      root: "/repo",
    })

    expect(await runViteHubCli({ args: ["pull", "site", "--dir", "content"], cwd: "/repo", loadConfig: config, stderr: stream(), stdout: stream() })).toBe(0)
    expect(await runViteHubCli({ args: ["pull", "other"], cwd: "/repo", loadConfig: config, stderr: stream(), stdout: stream() })).toBe(0)

    expect(run).toHaveBeenCalledWith(["site", "--dir", "content"], expect.objectContaining({ rootDir: "/repo" }))
    expect(other).toHaveBeenCalledWith([], expect.anything())
  })

  it("sends --help to the command of a namespace that is one command", async () => {
    const run = vi.fn(() => 0)
    const config = async () => ({ plugins: [{ vitehub: { cli: { namespaces: [{ defaultFeature: "pull", features: [{ name: "pull", run }], name: "pull" }] } } }], root: "/repo" })

    expect(await runViteHubCli({ args: ["pull", "--help"], cwd: "/repo", loadConfig: config, stderr: stream(), stdout: stream() })).toBe(0)

    expect(run).toHaveBeenCalledWith(["--help"], expect.anything())
  })

  it("passes a Workspace named like the command to a namespace that is one command", async () => {
    const run = vi.fn(() => 0)
    const config = async () => ({ plugins: [{ vitehub: { cli: { namespaces: [{ defaultFeature: "push", features: [{ name: "push", run }], name: "push" }] } } }], root: "/repo" })

    expect(await runViteHubCli({ args: ["push", "push"], cwd: "/repo", loadConfig: config, stderr: stream(), stdout: stream() })).toBe(0)
    expect(await runViteHubCli({ args: ["push"], cwd: "/repo", loadConfig: config, stderr: stream(), stdout: stream() })).toBe(0)

    expect(run).toHaveBeenNthCalledWith(1, ["push"], expect.anything())
    expect(run).toHaveBeenNthCalledWith(2, [], expect.anything())
  })

  it("reserves the inspect namespace for built-in commands", async () => {
    const stdout = stream()
    const stderr = stream()
    const run = vi.fn(() => 0)

    const exitCode = await runViteHubCli({
      args: ["inspect", "definitions"],
      cwd: "/repo",
      loadConfig: async () => ({
        plugins: [{ vitehub: { cli: { namespaces: [{ features: [{ name: "definitions", run }], name: "inspect" }] } } }],
        root: "/repo",
      }),
      stderr,
      stdout,
    })

    expect(exitCode).toBe(0)
    expect(run).not.toHaveBeenCalled()
  })

  it.each([
    {
      name: "runtime namespace",
      loadConfig: async () => ({ plugins: [], root: "/repo" }),
      runtimeNamespaces: [{ features: [{ name: "run", run: () => 42 }], name: "provision" }],
    },
    {
      name: "project contribution",
      loadConfig: async () => ({
        plugins: [{ vitehub: { cli: { namespaces: [{ features: [{ name: "run", run: () => 42 }], name: "provision" }] } } }],
        root: "/repo",
      }),
      runtimeNamespaces: undefined,
    },
  ])("reserves the provision namespace from a $name", async ({ loadConfig, runtimeNamespaces }) => {
    const stdout = stream()
    const stderr = stream()
    const exitCode = await runViteHubCli({
      runHostCli: noHostCli, args: ["provision", "run", "--host", "netlify"],
      cwd: "/repo",
      loadConfig,
      runtimeNamespaces,
      stderr,
      stdout,
    })

    expect(exitCode).toBe(1)
    expect(stderr.output()).toContain("Provision requires --host cloudflare|vercel.")
    expect(stdout.output()).toBe("")
  })

  it.each([
    { args: ["inspect", "definitions"], expectedExitCode: 0, feature: "definitions", loadsConfig: 1 },
    { runHostCli: noHostCli, args: ["provision", "run"], expectedExitCode: 1, feature: "run", loadsConfig: 0 },
  ])("reserves built-in namespaces from runtime features ($args)", async ({ args, expectedExitCode, feature, loadsConfig }) => {
    const runtime = vi.fn(() => 42)
    const stdout = stream()
    const stderr = stream()
    const loadConfig = vi.fn(async () => ({ plugins: [], root: "/repo" }))
    const runtimeFeatures = [{ name: args[0], features: [{ name: feature, run: runtime }] }]

    const exitCode = await runViteHubCli({ args, cwd: "/repo", loadConfig, runtimeFeatures, stderr, stdout })

    expect(exitCode).toBe(expectedExitCode)
    expect(runtime).not.toHaveBeenCalled()
    expect(loadConfig).toHaveBeenCalledTimes(loadsConfig)
  })

  it("runs runtime namespaces without loading the project config", async () => {
    const stdout = stream()
    const stderr = stream()
    const run = vi.fn(() => 0)
    const loadConfig = vi.fn(async () => ({ plugins: [], root: "/repo" }))
    const runtimeNamespaces = [{ description: "Runtime commands.", features: [{ name: "serve", run }], name: "sandbox" }]

    expect(await runViteHubCli({ args: ["sandbox", "serve", "--port", "1"], cwd: "/app", loadConfig, runtimeNamespaces, stderr, stdout })).toBe(0)
    expect(run).toHaveBeenCalledWith(["--port", "1"], expect.objectContaining({ cwd: "/app", rootDir: "/app" }))
    expect(loadConfig).not.toHaveBeenCalled()

    expect(await runViteHubCli({ args: ["sandbox", "--help"], cwd: "/app", loadConfig, runtimeNamespaces, stderr, stdout })).toBe(0)
    expect(loadConfig).not.toHaveBeenCalled()
    expect(stdout.output()).toContain("Usage: vitehub sandbox")
    expect(stderr.output()).toBe("")
  })

  it("answers project help from a help namespace without loading the project config", async () => {
    const stdout = stream()
    const stderr = stream()
    const migrate = vi.fn((args: string[], context: { stdout: { write: (chunk: string) => unknown } }) => {
      context.stdout.write(args.includes("--help") ? "Usage: vitehub database migrate\n" : "migrated\n")
      return 0
    })
    const loadConfig = vi.fn(async () => ({
      plugins: [{ vitehub: { cli: { namespaces: [{ features: [{ name: "migrate", run: migrate }, { name: "custom", run: () => 0 }], name: "database" }] } } }],
      root: "/repo",
    }))
    const helpNamespaces = { database: vi.fn(async () => ({ description: "Database development workflows.", features: [{ name: "migrate", run: migrate }], name: "database" })) }

    expect(await runViteHubCli({ args: ["database", "migrate", "--help"], cwd: "/app", helpNamespaces, loadConfig, stderr, stdout })).toBe(0)
    expect(await runViteHubCli({ args: ["database", "-h"], cwd: "/app", helpNamespaces, loadConfig, stderr, stdout })).toBe(0)
    expect(loadConfig).not.toHaveBeenCalled()
    expect(stdout.output()).toContain("Usage: vitehub database migrate\n")
    expect(stdout.output()).toContain("Usage: vitehub database <feature>")
    expect(migrate).toHaveBeenCalledWith(["--help"], expect.objectContaining({ cwd: "/app", rootDir: "/app" }))

    expect(await runViteHubCli({ args: ["database", "custom", "--help"], cwd: "/app", helpNamespaces, loadConfig, stderr, stdout })).toBe(0)
    expect(await runViteHubCli({ args: ["database", "migrate"], cwd: "/app", helpNamespaces, loadConfig, stderr, stdout })).toBe(0)
    expect(loadConfig).toHaveBeenCalledTimes(2)
    expect(stdout.output()).toContain("migrated\n")
    expect(stderr.output()).toBe("")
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
    const stdout = stream()
    const run = vi.fn(() => 0)
    const code = await runViteHubCli({
      args: ["agent", "--help"],
      loadConfig: missingVite().loadConfig,
      runtimeFeatureGuard: async (_, name) => name !== "eval",
      runtimeFeatures: [
        { name: "agent", features: [{ name: "eval", run }, { name: "invocations", run }] },
        { name: "agent", features: [{ name: "emulator", run }] },
      ],
      stderr: stream(),
      stdout,
    })

    expect(code).toBe(0)
    expect(stdout.output().match(/^ {2}\S+/gm)).toEqual(["  invocations", "  emulator"])
    expect(run).not.toHaveBeenCalled()
  })

  it("runs a runtime feature without the project config and loads it for the other features", async () => {
    const stdout = stream()
    const runtime = vi.fn(() => 0)
    const project = vi.fn(() => 0)
    const loadConfig = vi.fn(async () => ({
      plugins: [{ vitehub: { cli: { namespaces: [{ features: [{ name: "invocations", run: project }, { name: "get", run: project }], name: "agent" }] } } }],
      root: "/repo",
    }))
    const runtimeFeatures = [{ features: [{ name: "invocations", run: runtime }], name: "agent" }]

    expect(await runViteHubCli({ args: ["agent", "invocations", "list"], cwd: "/app", loadConfig, runtimeFeatures, stdout })).toBe(0)
    expect(runtime).toHaveBeenCalledWith(["list"], expect.objectContaining({ cwd: "/app", rootDir: "/app" }))
    expect(loadConfig).not.toHaveBeenCalled()

    expect(await runViteHubCli({ args: ["agent", "get"], cwd: "/app", loadConfig, runtimeFeatures, stdout })).toBe(0)
    expect(project).toHaveBeenCalledOnce()
    expect(await runViteHubCli({ args: ["agent", "--help"], cwd: "/app", loadConfig, runtimeFeatures, stdout })).toBe(0)
    expect(loadConfig).toHaveBeenCalledTimes(2)
    expect(stdout.output()).toContain("Usage: vitehub agent <feature>")
    expect(stdout.output()).toContain("  get")
    expect(runtime).toHaveBeenCalledOnce()
  })

  it.each([{ args: [] }, { args: ["--help"] }, { args: ["-h"] }])("loads project namespaces for root help with runtime commands ($args)", async ({ args }) => {
    const stdout = stream()
    const loadConfig = vi.fn(async () => ({
      plugins: [{ vitehub: { cli: { namespaces: [{ description: "Blob commands.", features: [], name: "blob" }] } } }],
      root: "/repo",
    }))
    const runtimeNamespaces = [{ description: "Runtime commands.", features: [], name: "sandbox" }]

    expect(await runViteHubCli({ args, cwd: "/app", loadConfig, runtimeNamespaces, stdout })).toBe(0)
    expect(loadConfig).toHaveBeenCalledWith("/app", "serve")
    expect(stdout.output()).toMatch(/^  sandbox +Runtime commands\.$/m)
    expect(stdout.output()).toMatch(/^  blob +Blob commands\./m)
    expect(stdout.output()).toContain("  inspect")
    expect(stdout.output()).toContain("  provision")
  })

  it.each([{ args: [] }, { args: ["--help"] }, { args: ["-h"] }])("prints the commands that need no project when root help cannot load the project ($args)", async ({ args }) => {
    const stdout = stream()
    const stderr = stream()
    const loadConfig = vi.fn(async () => {
      throw new Error("SWEEP_CONFIG_WAS_LOADED")
    })
    const runtimeNamespaces = [{ description: "Runtime commands.", features: [], name: "sandbox" }]

    expect(await runViteHubCli({ args, cwd: "/app", loadConfig, runtimeNamespaces, stderr, stdout })).toBe(1)
    expect(stderr.output()).toContain("SWEEP_CONFIG_WAS_LOADED\n")
    expect(stderr.output()).toContain("only `deploy`, `provision run`, and `provision status` load the config")
    const help = stdout.output()
    expect(help).toMatch(/^  status +Show the host/m)
    expect(help).toMatch(/^  sandbox +Runtime commands\.$/m)
    expect(help).toContain("  provision")
    expect(help).toContain("  env")
    expect(help).not.toContain("  inspect")
  })

  it.each([{ args: ["env", "--help"] }, { args: ["env", "-h"] }])("prints the env commands that need no config when env help cannot load the project ($args)", async ({ args }) => {
    const stdout = stream()
    const stderr = stream()
    const loadConfig = vi.fn(async () => {
      throw new Error("SWEEP_CONFIG_WAS_LOADED")
    })

    expect(await runViteHubCli({ args, cwd: "/app", loadConfig, stderr, stdout })).toBe(1)
    expect(stderr.output()).toContain("SWEEP_CONFIG_WAS_LOADED\n")
    expect(stdout.output()).toContain("Usage: vitehub env <feature>")
    expect(stdout.output().match(/^ {2}\S+/gm)).toEqual(["  diff", "  push", "  pull"])
  })

  it.each([{ args: [] }, { args: ["--help"] }, { args: ["-h"] }, { args: ["env", "--help"] }, { args: ["kv", "--help"] }, { args: ["inspect", "-h"] }])("prints help and exits 0 when vite is not installed ($args)", async ({ args }) => {
    const stdout = stream()
    const stderr = stream()
    const { loadConfig } = missingVite()

    expect(await runViteHubCli({ args, cwd: "/empty", loadConfig, stderr, stdout })).toBe(0)
    expect(stderr.output()).not.toContain("ERR_MODULE_NOT_FOUND")
    expect(stderr.output()).not.toContain("did not load")
    expect(stderr.output()).toContain("Vite is not installed here")
    expect(stdout.output()).toMatch(/^Usage: vitehub /)
  })

  it.each([
    { args: ["cache", "delete", "--yes", "--", "--help"] },
    { args: ["cache", "list", "--prefix", "-h"] },
  ])("does not treat a literal argument as help without Vite ($args)", async ({ args }) => {
    const stdout = stream()
    const { error, loadConfig } = missingVite()

    await expect(runViteHubCli({ args, cwd: "/empty", loadConfig, stderr: stream(), stdout })).rejects.toBe(error)
    expect(stdout.output()).toBe("")
  })

  it("keeps a load failure of another missing package in root help", async () => {
    const stderr = stream()
    const loadConfig = vi.fn(async () => {
      throw Object.assign(new Error("Cannot find package '@vitejs/plugin-vue' imported from /app/vite.config.ts"), { code: "ERR_MODULE_NOT_FOUND" })
    })

    expect(await runViteHubCli({ args: ["--help"], cwd: "/app", loadConfig, stderr, stdout: stream() })).toBe(1)
    expect(stderr.output()).toContain("@vitejs/plugin-vue")
    expect(stderr.output()).toContain("The project config did not load")
  })

  it("lists project env commands in env help when the project loads", async () => {
    const stdout = stream()
    const loadConfig = vi.fn(async () => ({
      plugins: [{ vitehub: { cli: { namespaces: [{ description: "Server Env inspection workflows.", features: [{ name: "list", run: vi.fn() }], name: "env" }] } } }],
      root: "/repo",
    }))

    expect(await runViteHubCli({ args: ["env", "--help"], cwd: "/app", loadConfig, stdout })).toBe(0)
    expect(stdout.output()).toContain("Server Env inspection workflows.")
    expect(stdout.output().match(/^ {2}\S+/gm)).toEqual(["  list", "  diff", "  push", "  pull"])
  })

  it.each([{ args: ["blob", "--help"] }, { args: ["env"] }])("keeps a project load failure for other commands ($args)", async ({ args }) => {
    const loadConfig = vi.fn(async () => {
      throw new Error("SWEEP_CONFIG_WAS_LOADED")
    })

    await expect(runViteHubCli({ args, cwd: "/app", loadConfig, stderr: stream(), stdout: stream() })).rejects.toThrow("SWEEP_CONFIG_WAS_LOADED")
  })

  it("lists a namespace once when a runtime namespace replaces a project one", async () => {
    const stdout = stream()
    const loadConfig = vi.fn(async () => ({
      plugins: [{ vitehub: { cli: { namespaces: [{ description: "Project secrets.", features: [], name: "secret" }] } } }],
      root: "/repo",
    }))
    const runtimeNamespaces = [{ description: "Runtime secrets.", features: [], name: "secret" }]

    expect(await runViteHubCli({ args: ["--help"], cwd: "/app", loadConfig, runtimeNamespaces, stdout })).toBe(0)
    expect(stdout.output().match(/^  secret /gm)).toHaveLength(1)
    expect(stdout.output()).toMatch(/^  secret +Runtime secrets\./m)
  })

  it("lists project commands in root help", async () => {
    const stdout = stream()
    const loadConfig = vi.fn(async () => ({ plugins: [], root: "/repo" }))

    expect(await runViteHubCli({ args: ["--help"], cwd: "/app", loadConfig, stdout })).toBe(0)
    const help = stdout.output()
    expect(help).toMatch(/^Project:\n  init +Create a ViteHub app/m)
    expect(help).toMatch(/^  add +Turn on features/m)
    expect(help).toMatch(/^  remove +Turn off features/m)
    expect(help).toMatch(/^  catalog +List every ViteHub feature/m)
    expect(help).toMatch(/^  status +Show the host/m)
    expect(help).toMatch(/^  drain +Drain a running Node server/m)
    expect(help.indexOf("Project:")).toBeLessThan(help.indexOf("Available namespaces:"))
  })

  it("runs `vitehub drain` without loading the project", async () => {
    const stdout = stream()
    const stderr = stream()
    const loadConfig = vi.fn(async () => ({ plugins: [], root: "/repo" }))

    expect(await runViteHubCli({ args: ["drain", "--help"], cwd: "/app", loadConfig, stderr, stdout })).toBe(0)
    expect(stdout.output()).toBe("Usage: vitehub drain MAINPID [STATUS_URL]\n")
    expect(await runViteHubCli({ args: ["drain", "nope"], cwd: "/app", loadConfig, stderr, stdout })).toBe(2)
    expect(stderr.output()).toBe("usage: vitehub drain MAINPID [STATUS_URL]\n")
    expect(loadConfig).not.toHaveBeenCalled()
  })

  it("knows the name of every setup command before it imports them", () => {
    expect(setupCommandNames).toEqual(expect.arrayContaining(setupCommands.map(command => command.name)))
  })

  it("dispatches setup commands before config loading", async () => {
    const stdout = stream()
    const run = vi.fn(async () => 3)
    const loadConfig = vi.fn(async () => {
      throw new Error("config must not load")
    })
    const commands = [{ description: "Show status.", name: "status", run, usage: "vitehub status" }]

    expect(await runViteHubCli({ args: ["status", "--json"], commands, cwd: "/app", loadConfig, stdout })).toBe(3)
    expect(run).toHaveBeenCalledWith(["--json"], expect.objectContaining({ cwd: "/app", rootDir: "/app" }))
    expect(loadConfig).not.toHaveBeenCalled()
  })

  it("prints namespace help", async () => {
    const stdout = stream()
    const exitCode = await runViteHubCli({
      args: ["agent"],
      loadConfig: async () => ({
        plugins: [{
          vitehub: {
            cli: {
              namespaces: [{
                description: "Agent development workflows.",
                features: [{ description: "Run ViteHub Agent Evals.", name: "eval", run: () => undefined, usage: "vitehub agent eval [path] [--watch]" }],
                name: "agent",
              }],
            },
          },
        }],
        root: "/repo",
      }),
      stdout,
    })

    expect(exitCode).toBe(0)
    expect(stdout.output()).toContain("Usage: vitehub agent <feature>")
    expect(stdout.output()).toContain("eval")
    expect(stdout.output()).toContain("Usage: vitehub agent eval [path] [--watch]")
  })

  it("routes feature help to the package feature", async () => {
    const run = vi.fn(() => 0)
    const exitCode = await runViteHubCli({
      args: ["agent", "eval", "--help"],
      loadConfig: async () => ({
        plugins: [{
          vitehub: {
            cli: {
              namespaces: [{
                features: [{ name: "eval", run }],
                name: "agent",
              }],
            },
          },
        }],
        root: "/repo",
      }),
    })

    expect(exitCode).toBe(0)
    expect(run).toHaveBeenCalledWith(["--help"], expect.objectContaining({ rootDir: "/repo" }))
  })

  it("returns one for unknown namespaces", async () => {
    const stderr = stream()
    const exitCode = await runViteHubCli({
      args: ["kv", "list"],
      loadConfig: async () => ({ plugins: [], root: "/repo" }),
      stderr,
    })

    expect(exitCode).toBe(1)
    expect(stderr.output()).toContain("Unknown ViteHub CLI namespace: kv")
    expect(stderr.output()).toContain("No ViteHub integration contributed the \"kv\" commands")
  })

  it("resolves the provision host like deploy, and names --host when that host has no provision", async () => {
    const rootDir = await createTempDir()
    await writeFile(join(rootDir, "package.json"), `${JSON.stringify({ name: "app" })}\n`)
    const stdout = stream()
    const stderr = stream()
    const exitCode = await runViteHubCli({
      runHostCli: noHostCli, args: ["provision", "run"], cwd: rootDir,
      loadConfig: async () => ({ plugins: [], root: rootDir }),
      stderr,
      stdout,
    })

    expect(exitCode).toBe(1)
    expect(stderr.output()).toMatch(/The host of this project is \S+, and provision supports cloudflare and vercel\. Pass --host cloudflare\|vercel/)
    expect(stdout.output()).toBe("")
  })

  it.each([
    { provider: "cloudflare" as const, args: ["run", "--dry-run"], env: { CLOUDFLARE_API_TOKEN: "token", CLOUDFLARE_ACCOUNT_ID: "shell-account" }, expected: { CLOUDFLARE_ACCOUNT_ID: "linked-account" } },
    { provider: "vercel" as const, args: ["status"], env: { VERCEL_TOKEN: "token", VERCEL_TEAM_ID: "team_shell", VERCEL_PROJECT_ID: "prj_shell" }, expected: { VERCEL_TEAM_ID: "team_linked", VERCEL_PROJECT_ID: "prj_linked" } },
  ])("uses the linked $provider scope for provision $args", async ({ provider, args, env, expected }) => {
    const rootDir = await createTempDir()
    await writeFile(join(rootDir, "package.json"), '{"name":"app"}\n')
    await mkdir(join(rootDir, ".vitehub"))
    await writeFile(join(rootDir, ".vitehub/link.json"), JSON.stringify({
      schemaVersion: 2,
      targets: { [provider]: {
        account: { id: provider === "cloudflare" ? "linked-account" : "team_linked" },
        project: { id: "prj_linked", name: "app" },
        verified: true, linkedAt: "2026-11-19T00:00:00.000Z",
      } },
    }))
    const plan = vi.fn(async (_context: ProvisionContext) => [])
    const plugin = { vitehub: { cli: { namespaces: [], provision: [{ id: `test:${provider}`, provider, plan }] } } }
    await expect(runViteHubCli({
      args: ["provision", ...args], cwd: rootDir, env, runHostCli: noHostCli,
      loadConfig: async () => ({ plugins: [plugin], root: rootDir }), stderr: stream(), stdout: stream(),
    })).resolves.toBe(0)
    expect(plan).toHaveBeenCalledWith(expect.objectContaining({ env: expect.objectContaining(expected) }))
  })

  it.each([
    [["--host"], "Option --host requires a value."],
    [["--host="], "Option --host requires a value."],
    [["--host", "cloudflare", "unexpected"], "Unknown provision argument: unexpected"],
  ])("rejects invalid provision arguments", async (args, message) => {
    const stderr = stream()
    const exitCode = await runViteHubCli({
      runHostCli: noHostCli, args: ["provision", "run", ...args],
      loadConfig: async () => ({ plugins: [], root: "/repo" }),
      stderr,
      stdout: stream(),
    })

    expect(exitCode).toBe(1)
    expect(stderr.output()).toContain(message)
  })

  it("dry-run prints the create-if-absent plan without applying", async () => {
    const rootDir = await createTempDir()
    const apply = vi.fn(async () => ({ ids: { cloudflare: { test: { demo: "id" } } } }))
    const stdout = stream()

    const exitCode = await runViteHubCli({
      runHostCli: noHostCli, args: ["provision", "run", "--host", "cloudflare", "--dry-run"],
      cwd: rootDir,
      loadConfig: async () => ({ plugins: [provisionPlugin(apply)], root: rootDir }),
      stdout,
    })

    expect(exitCode).toBe(0)
    expect(apply).not.toHaveBeenCalled()
    expect(stdout.output()).toContain("create\ttest-resource\tdemo")
  })

  it.each([["run", "--dry-run"], ["status"]])("loads the config of a build for the --host of provision %s, as deploy does", async (...args) => {
    const rootDir = await createTempDir()
    const apply = vi.fn(async () => ({}))
    const hostsSeen: Array<[string | undefined, string | undefined, string]> = []
    const loadConfig = vi.fn(async (_root: string, command: "build" | "serve") => {
      hostsSeen.push([process.env.VITEHUB_HOST, process.env.VITEHUB_HOST_SOURCE, command])
      return { plugins: process.env.VITEHUB_HOST === "cloudflare" ? [provisionPlugin(apply)] : [], root: rootDir, vitehubConfigResolved: true as const }
    })
    const stdout = stream()

    const exitCode = await runViteHubCli({
      runHostCli: noHostCli, args: ["provision", ...args, "--host", "cloudflare"],
      cwd: rootDir,
      env: { CLOUDFLARE_ACCOUNT_ID: "test-account", CLOUDFLARE_API_TOKEN: "test-token" },
      loadConfig,
      stderr: stream(),
      stdout,
    })

    expect(exitCode).toBe(0)
    expect(hostsSeen).toEqual([["cloudflare", "cli", "build"]])
    expect(stdout.output()).toContain("create\ttest-resource\tdemo")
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
    const stdout = stream()
    const stderr = stream()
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

    const exitCode = await runViteHubCli({
      runHostCli: noHostCli, args: ["provision", "run", "--host", provider, "--dry-run"],
      cwd: rootDir,
      env,
      loadConfig: async () => ({ plugins: [plugin], root: rootDir }),
      stderr,
      stdout,
    })

    expect(exitCode).toBe(0)
    expect(stdout.output()).toBe("provision: plan not checked.\n")
    expect(stderr.output()).toBe(`${warning}\n`)

    const json = stream()
    await expect(runViteHubCli({
      runHostCli: noHostCli, args: ["provision", "run", "--host", provider, "--dry-run", "--json"],
      cwd: rootDir,
      env,
      loadConfig: async () => ({ plugins: [plugin], root: rootDir }),
      stderr: stream(),
      stdout: json,
    })).resolves.toBe(0)
    expect(JSON.parse(json.output())).toEqual({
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
    const rootDir = await createTempDir()
    await writeFile(join(rootDir, "package.json"), "{}\n")
    await mkdir(join(rootDir, ".vercel"))
    await writeFile(join(rootDir, ".vercel/project.json"), JSON.stringify({ orgId: "team_folder", projectId: "prj_folder" }))
    if (linked) {
      await mkdir(join(rootDir, ".vitehub"))
      await writeFile(join(rootDir, ".vitehub/link.json"), JSON.stringify({ schemaVersion: 1, host: "vercel", account: { id: "team_link" }, project: { id: "prj_link", name: "shop" }, verified: true, linkedAt: "" }))
    }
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
      await expect(runViteHubCli({
        runHostCli: noHostCli, args: ["provision", ...args, "--host", "vercel"],
        cwd: rootDir,
        env: { VERCEL_TOKEN: "test-token" },
        loadConfig: async () => ({ plugins: [plugin], root: join(rootDir, "client") }),
        stderr: stream(),
        stdout: stream(),
      })).resolves.toBe(0)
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
    const loadConfig = async () => ({ plugins: [{ vitehub: { cli: contributor } }], root: rootDir })
    for (const revision of [1, 2]) {
      const stdout = stream()
      await expect(runViteHubCli({
        runHostCli: noHostCli, args: ["provision", ...args, "--host", "cloudflare", "--json"],
        cwd: rootDir,
        env: { CLOUDFLARE_ACCOUNT_ID: "test-account", CLOUDFLARE_API_TOKEN: "test-token" },
        loadConfig,
        stdout,
      })).resolves.toBe(0)
      expect(stdout.output()).toContain(`revision-${revision}`)
      expect(contributor).toHaveBeenCalledTimes(revision)
    }
    expect(apply).not.toHaveBeenCalled()
  })

  it("collects provision steps installed by Nuxt modules", async () => {
    const rootDir = await createTempDir()
    const apply = vi.fn(async () => ({ ids: { cloudflare: { test: { demo: "id" } } } }))
    const plan = vi.fn(async () => [{ kind: "test-resource", name: "demo", exists: false, apply }])
    const stdout = stream()

    const exitCode = await runViteHubCli({
      runHostCli: noHostCli, args: ["provision", "run", "--host", "cloudflare"],
      cwd: rootDir,
      env: { CLOUDFLARE_ACCOUNT_ID: "test-account", CLOUDFLARE_API_TOKEN: "test-token" },
      loadNuxtViteConfig: async () => ({
        plugins: [{ vitehub: { cli: { namespaces: [], provision: [{ id: "test:cloudflare", provider: "cloudflare", plan }] } } }],
        root: join(rootDir, "app"),
      }),
      stdout,
    })

    expect(exitCode).toBe(0)
    expect(plan).toHaveBeenCalledOnce()
    expect(apply).toHaveBeenCalledOnce()
    expect(JSON.parse(await readFile(join(rootDir, "app", ".vitehub", "provision.json"), "utf8")))
      .toEqual({ cloudflare: { test: { demo: "id" } } })
  })

  it.each([
    { args: ["run", "--dry-run"] },
    { args: ["run"] },
    { args: ["status"] },
  ])("uses values from Nuxt .env for provision $args", { timeout: 30_000 }, async ({ args }) => {
    const rootDir = await createTempDir()
    await mkdir(join(rootDir, "node_modules"))
    await symlink(resolve(import.meta.dirname, "../node_modules/nuxt"), join(rootDir, "node_modules/nuxt"), "dir")
    await writeFile(join(rootDir, "package.json"), "{}\n")
    await writeFile(join(rootDir, ".env"), "VERCEL_TOKEN=dotenv-token\nVERCEL_PROJECT_ID=dotenv-project\n")
    await writeFile(join(rootDir, "nuxt.config.ts"), `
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
`)
    const stdout = stream()
    const originalToken = process.env.VERCEL_TOKEN

    await expect(runViteHubCli({
      args: ["provision", ...args, "--host", "vercel"],
      cwd: rootDir,
      env: { VITEHUB_HOST: "node" },
      runHostCli: noHostCli,
      stderr: stream(),
      stdout,
    })).resolves.toBe(0)

    expect(stdout.output()).toContain("create\ttest-resource\tdemo")
    expect(process.env.VERCEL_TOKEN).toBe(originalToken)
  })

  it("provisions with the token and account of a wrangler login", async () => {
    const rootDir = await createTempDir()
    const plan = vi.fn(async (_context: ProvisionContext) => [])
    const runHostCli: HostCliRun = async (_command, args) => args.includes("auth")
      ? { exitCode: 0, stdout: JSON.stringify({ token: "login-token", type: "oauth" }) }
      : { exitCode: 0, stdout: JSON.stringify({ accounts: [{ id: "login-account", name: "Mine" }], loggedIn: true }) }

    const exitCode = await runViteHubCli({
      args: ["provision", "run", "--host", "cloudflare"],
      cwd: rootDir,
      env: {},
      loadConfig: async () => ({ plugins: [{ vitehub: { cli: { namespaces: [], provision: [{ id: "test:cloudflare", provider: "cloudflare", plan }] } } }], root: rootDir }),
      runHostCli,
      stdout: stream(),
    })

    expect(exitCode).toBe(0)
    expect(plan.mock.calls.map(([context]) => [context.env.CLOUDFLARE_API_TOKEN, context.env.CLOUDFLARE_ACCOUNT_ID])).toEqual([["login-token", "login-account"]])
  })

  it("does not append raw Nuxt plugins to an already resolved config", async () => {
    const resolvedPlugin = { name: "resolved" }
    const loadNuxtViteConfig = vi.fn()

    await runViteHubCli({
      args: ["--help"],
      loadConfig: async () => ({ plugins: [resolvedPlugin], root: "/repo", vitehubConfigResolved: true }),
      loadNuxtViteConfig,
      stdout: stream(),
    })

    expect(loadNuxtViteConfig).not.toHaveBeenCalled()
  })

  it("loads Nuxt plugins when a Nuxt app also has a Vite config", async () => {
    const rootDir = await createTempDir()
    await writeFile(join(rootDir, "vite.config.ts"), "export default {}\n")
    await writeFile(join(rootDir, "nuxt.config.ts"), "export default {}\n")
    const stdout = stream()
    const namespacePlugin = (name: string) => ({
      vitehub: { cli: { namespaces: [{ features: [], name }] } },
    })
    const loadNuxtViteConfig = vi.fn(async () => ({
      plugins: [namespacePlugin("nuxt-only")],
      root: join(rootDir, "app"),
    }))

    await runViteHubCli({
      args: ["--help"],
      cwd: rootDir,
      loadConfig: async () => ({ plugins: [namespacePlugin("vite-only")], root: rootDir }),
      loadNuxtViteConfig,
      stdout,
    })

    expect(loadNuxtViteConfig).toHaveBeenCalledOnce()
    expect(stdout.output()).toContain("nuxt-only")
    expect(stdout.output()).not.toContain("vite-only")
  })

  it("marks standalone Vite config loading as CLI discovery", async () => {
    const rootDir = await createTempDir()
    await writeFile(join(rootDir, "vite.config.ts"), `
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
`)

    await expect(runViteHubCli({
      args: ["test", "run"],
      cwd: rootDir,
      stdout: stream(),
    })).resolves.toBe(0)
  })

  it.each([
    { stage: undefined, vite: {}, directory: undefined },
    { stage: "production", vite: {}, directory: "." },
    { stage: "production", vite: { root: "client" }, directory: "client" },
    { stage: "production", vite: { root: "client", envDir: "../config" }, directory: "config" },
    { stage: "production", vite: { envDir: false }, directory: undefined },
  ])("loads development-only Nuxt contributors during CLI discovery ($stage, $directory)", { timeout: 30_000 }, async ({ stage, vite, directory }) => {
    const rootDir = await createTempDir()
    await mkdir(join(rootDir, "node_modules"))
    await symlink(resolve(import.meta.dirname, "../node_modules/nuxt"), join(rootDir, "node_modules/nuxt"), "dir")
    await writeFile(join(rootDir, "package.json"), "{}\n")
    await writeFile(join(rootDir, ".env.production"), "VITEHUB_TEST_NUXT_PUBLIC_URL=https://wrong.example.com\n")
    if (directory !== undefined) {
      await mkdir(join(rootDir, directory), { recursive: true })
      await writeFile(join(rootDir, directory, ".env.production"), "VITEHUB_TEST_NUXT_PUBLIC_URL=https://env.production.example.com\n")
    }
    await writeFile(join(rootDir, "nuxt.config.ts"), `
export default {
  configuredEnv: process.env.VITEHUB_TEST_NUXT_PUBLIC_URL,
  modules: ["./discovery-module.ts"],
  testOrigin: "https://development.example.com",
  $production: { vite: ${JSON.stringify(vite)}, testOrigin: "https://production.example.com" },
}
`)
    await writeFile(join(rootDir, "discovery-module.ts"), `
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
`)

    const stdout = stream()
    await expect(runViteHubCli({
      args: ["channels", "sync", ...stage ? ["--stage", stage] : []],
      cwd: rootDir,
      env: { ...process.env, VITEHUB_TEST_NUXT_PUBLIC_URL: undefined },
      stdout,
    })).resolves.toBe(0)
    expect(JSON.parse(stdout.output())).toEqual({
      fromConfigEnv: directory === undefined ? undefined : "https://env.production.example.com",
      fromEnv: directory === undefined ? undefined : "https://env.production.example.com",
      publicUrl: directory === undefined ? `https://${stage ?? "development"}.example.com` : "https://env.production.example.com",
    })
  })

  it("prints no env value with DEBUG=vite:env when it loads a Nuxt --stage config", { timeout: 60_000 }, async () => {
    const rootDir = await createTempDir()
    const canary = "stage-secret-canary-7f3a"
    await mkdir(join(rootDir, "node_modules"))
    await symlink(resolve(import.meta.dirname, "../node_modules/nuxt"), join(rootDir, "node_modules/nuxt"), "dir")
    await writeFile(join(rootDir, "package.json"), "{}\n")
    await writeFile(join(rootDir, ".env.production"), `VITEHUB_TEST_STAGE_SECRET=${canary}\n`)
    await writeFile(join(rootDir, "nuxt.config.ts"), `export default { modules: ["./discovery-module.ts"] }\n`)
    await writeFile(join(rootDir, "discovery-module.ts"), `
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
`)

    const result = await cliProcess(["channels", "sync", "--stage", "production"], rootDir, { ...process.env, DEBUG: "vite:env", VITEHUB_TEST_STAGE_SECRET: undefined }).exited

    expect(result.code, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({ loaded: canary.length })
    expect(result.stderr).not.toContain(canary)
  })

  it("fails closed when provision credentials are missing", async () => {
    const rootDir = await createTempDir()
    const apply = vi.fn(async () => ({}))
    const stderr = stream()

    const exitCode = await runViteHubCli({
      runHostCli: noHostCli, args: ["provision", "run", "--host", "cloudflare"],
      cwd: rootDir,
      env: {},
      loadConfig: async () => ({ plugins: [provisionPlugin(apply)], root: rootDir }),
      stderr,
      stdout: stream(),
    })

    expect(exitCode).toBe(1)
    expect(apply).not.toHaveBeenCalled()
    expect(stderr.output()).toContain("CLOUDFLARE_ACCOUNT_ID")
  })

  it.each(["malformed", "empty", "directory"])("rejects %s provision state before applying resources", async (kind) => {
    const rootDir = await createTempDir()
    const statePath = join(rootDir, ".vitehub", "provision.json")
    await mkdir(join(rootDir, ".vitehub"))
    const contents = kind === "malformed" ? "{broken" : ""
    if (kind === "directory") await mkdir(statePath)
    else await writeFile(statePath, contents)
    const apply = vi.fn(async () => ({ ids: { cloudflare: { test: { demo: "id-1" } } } }))
    const options = {
      cwd: rootDir,
      env: { CLOUDFLARE_ACCOUNT_ID: "test-account", CLOUDFLARE_API_TOKEN: "test-token" },
      loadConfig: async () => ({ plugins: [provisionPlugin(apply)], root: rootDir }),
      stdout: stream(),
    }

    for (const flags of [[], ["--json"]]) {
      await expect(runViteHubCli({
        ...options,
        runHostCli: noHostCli, args: ["provision", "run", "--host", "cloudflare", ...flags],
      })).rejects.toMatchObject({ code: "INTERNAL_R0014" })
      expect(apply).not.toHaveBeenCalled()
    }
    if (kind !== "directory") expect(await readFile(statePath, "utf8")).toBe(contents)

    await expect(runViteHubCli({
      ...options,
      runHostCli: noHostCli, args: ["provision", "run", "--host", "cloudflare", "--dry-run"],
    })).resolves.toBe(0)
    expect(apply).not.toHaveBeenCalled()
  })

  it("applies provision steps and writes ids to provision state", async () => {
    const rootDir = await createTempDir()
    const apply = vi.fn(async () => ({ ids: { cloudflare: { test: { demo: "id-1" } } } }))

    const exitCode = await runViteHubCli({
      runHostCli: noHostCli, args: ["provision", "run", "--host", "cloudflare"],
      cwd: rootDir,
      env: { CLOUDFLARE_ACCOUNT_ID: "test-account", CLOUDFLARE_API_TOKEN: "test-token" },
      loadConfig: async () => ({ plugins: [provisionPlugin(apply)], root: rootDir }),
      stdout: stream(),
    })

    expect(exitCode).toBe(0)
    expect(apply).toHaveBeenCalledTimes(1)
    const raw = await readFile(join(rootDir, ".vitehub", "provision.json"), "utf8")
    expect(JSON.parse(raw)).toEqual({ cloudflare: { test: { demo: "id-1" } } })
  })

  it("prints one JSON result for provision run", async () => {
    const rootDir = await createTempDir()
    const apply = vi.fn(async () => ({ ids: { cloudflare: { test: { demo: "id-1" } } } }))
    const stdout = stream()

    const exitCode = await runViteHubCli({
      runHostCli: noHostCli, args: ["provision", "run", "--host", "cloudflare", "--json"],
      cwd: rootDir,
      env: { CLOUDFLARE_ACCOUNT_ID: "test-account", CLOUDFLARE_API_TOKEN: "secret-token" },
      loadConfig: async () => ({ plugins: [provisionPlugin(apply)], root: rootDir }),
      stdout,
    })

    expect(exitCode).toBe(0)
    expect(apply).toHaveBeenCalledOnce()
    expect(stdout.output()).not.toContain("secret-token")
    expect(JSON.parse(stdout.output())).toEqual({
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
    const stdout = stream()
    const stderr = stream()
    const plan = vi.fn(async (context: { logger: { log: (message: string) => void, warn: (message: string) => void } }) => {
      context.logger.log("test: listing resources")
      context.logger.warn("test: skipping optional lookup")
      return [{ kind: "test-resource", name: "demo", exists: true, apply }]
    })

    const exitCode = await runViteHubCli({
      runHostCli: noHostCli, args: ["provision", "run", "--host", "cloudflare", "--dry-run", "--json"],
      cwd: rootDir,
      env: {},
      loadConfig: async () => ({
        plugins: [{ vitehub: { cli: { namespaces: [], provision: [{ id: "test:cloudflare", provider: "cloudflare", plan }] } } }],
        root: rootDir,
      }),
      stderr,
      stdout,
    })

    expect(exitCode).toBe(0)
    expect(apply).not.toHaveBeenCalled()
    expect(stderr.output()).toBe("test: listing resources\n")
    expect(JSON.parse(stdout.output())).toEqual({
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
    const projectDir = await createTempDir()
    const rootDir = join(projectDir, "app")
    await mkdir(join(rootDir, ".vitehub"), { recursive: true })
    await writeFile(join(rootDir, ".vitehub", "provision.json"), JSON.stringify({ cloudflare: { d1: { default: "database-id" } } }))
    const env = { CLOUDFLARE_ACCOUNT_ID: "test-account", CLOUDFLARE_API_TOKEN: "secret-token" }
    const loadConfig = async () => ({ plugins: [provisionPlugin(async () => ({ ids: { cloudflare: { test: { demo: "id" } } } }))], root: rootDir })

    const status = stream()
    await expect(runViteHubCli({ runHostCli: noHostCli, args: ["provision", "status", "--host", "cloudflare"], cwd: projectDir, env, loadConfig, stdout: status })).resolves.toBe(0)
    expect(status.output()).toContain("recorded cloudflare ids (app/.vitehub/provision.json):\n")
    expect(status.output()).toContain("then remove the entry from app/.vitehub/provision.json.\n")

    const statusJson = stream()
    await expect(runViteHubCli({ runHostCli: noHostCli, args: ["provision", "status", "--host", "cloudflare", "--json"], cwd: projectDir, env, loadConfig, stdout: statusJson })).resolves.toBe(0)
    expect(JSON.parse(statusJson.output())).toMatchObject({ stateFile: "app/.vitehub/provision.json" })

    const run = stream()
    await expect(runViteHubCli({ runHostCli: noHostCli, args: ["provision", "run", "--host", "cloudflare"], cwd: projectDir, env, loadConfig, stdout: run })).resolves.toBe(0)
    expect(run.output()).toContain("provision: wrote ids to app/.vitehub/provision.json\n")
    expect(JSON.parse(await readFile(join(rootDir, ".vitehub", "provision.json"), "utf8"))).toMatchObject({ cloudflare: { test: { demo: "id" } } })
  })

  it("shows recorded ids and pending actions without applying", async () => {
    const rootDir = await createTempDir()
    await mkdir(join(rootDir, ".vitehub"), { recursive: true })
    await writeFile(join(rootDir, ".vitehub", "provision.json"), JSON.stringify({
      cloudflare: { d1: { default: "database-id" } },
      vercel: { other: { key: "vercel-id" } },
    }))
    const apply = vi.fn(async () => ({}))
    const env = { CLOUDFLARE_ACCOUNT_ID: "test-account", CLOUDFLARE_API_TOKEN: "secret-token" }
    const loadConfig = async () => ({ plugins: [provisionPlugin(apply)], root: rootDir })

    const human = stream()
    await expect(runViteHubCli({ runHostCli: noHostCli, args: ["provision", "status", "--host", "cloudflare"], cwd: rootDir, env, loadConfig, stdout: human }))
      .resolves.toBe(0)
    expect(human.output()).toBe([
      "recorded cloudflare ids (.vitehub/provision.json):",
      "d1\tdefault\tdatabase-id\tnot declared",
      "fix: d1 \"default\": No Definition declares it. If no deployment uses database-id, delete resource database-id in the Cloudflare dashboard, then remove the entry from .vitehub/provision.json.",
      "create\ttest-resource\tdemo",
      "plan: 1 pending action. Run `vitehub provision run --host cloudflare` to apply.",
      "",
    ].join("\n"))

    const json = stream()
    await expect(runViteHubCli({ runHostCli: noHostCli, args: ["provision", "status", "--host=cloudflare", "--json"], cwd: rootDir, env, loadConfig, stdout: json }))
      .resolves.toBe(0)
    expect(json.output()).not.toContain("secret-token")
    expect(JSON.parse(json.output())).toEqual({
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

  it("marks recorded ids that no Definition declares, also without credentials", async () => {
    const rootDir = await createTempDir()
    await mkdir(join(rootDir, ".vitehub"), { recursive: true })
    await writeFile(join(rootDir, ".vitehub", "provision.json"), JSON.stringify({
      cloudflare: {
        d1: { main: "db-main", old: "db-old", primary: "db-main" },
        kv: { cache: "ns-cache" },
      },
    }))
    const plan = vi.fn(async () => [])
    const loadConfig = async () => ({
      plugins: [{
        vitehub: {
          cli: {
            namespaces: [],
            provision: [{
              id: "test:cloudflare",
              plan,
              provider: "cloudflare",
              recordedState: () => [{ category: "d1", declared: ["main"], declaredResourceIdentity: () => "db-main", deleteHint: ({ id }: { id: string }) => `run \`delete-db ${id}\`` }],
            }],
          },
        },
      }],
      root: rootDir,
    })

    const human = stream()
    const stderr = stream()
    await expect(runViteHubCli({ runHostCli: noHostCli, args: ["provision", "status", "--host", "cloudflare"], cwd: rootDir, env: {}, loadConfig, stderr, stdout: human }))
      .resolves.toBe(0)
    expect(human.output()).toBe([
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

    const json = stream()
    await expect(runViteHubCli({ runHostCli: noHostCli, args: ["provision", "status", "--host", "cloudflare", "--json"], cwd: rootDir, env: {}, loadConfig, stderr, stdout: json }))
      .resolves.toBe(0)
    expect(JSON.parse(json.output()).undeclared).toEqual([
      { category: "d1", fix: expect.stringContaining("run `delete-db db-old`"), id: "db-old", key: "old" },
      { category: "d1", fix: expect.stringContaining("d1 \"main\" uses the same id"), id: "db-main", key: "primary" },
      { category: "kv", fix: expect.stringContaining("delete resource ns-cache in the Cloudflare dashboard"), id: "ns-cache", key: "cache" },
    ])
    expect(plan).not.toHaveBeenCalled()
    expect(JSON.parse(await readFile(join(rootDir, ".vitehub", "provision.json"), "utf8")).cloudflare.d1.old).toBe("db-old")
  })

  it.each([
    ["d1", "d1"], ["kv", "kv"], ["d1Nuxt", "d1Nuxt"], ["d1", "d1Nuxt"], ["d1Nuxt", "d1"],
  ])("defers %s deletion guidance for renamed %s Definitions, including stale target keys", async (category, declaredCategory) => {
    const rootDir = await createTempDir()
    const stateFile = join(rootDir, ".vitehub", "provision.json")
    await mkdir(join(rootDir, ".vitehub"), { recursive: true })
    const initialState = JSON.stringify({ cloudflare: { [category]: { old: "resource-id" } } })
    await writeFile(stateFile, initialState)
    const plan = vi.fn(async () => [])
    const deleteHint = vi.fn(() => "run `delete-resource resource-id`")
    const loadConfig = async () => ({
      plugins: [{ vitehub: { cli: { namespaces: [], provision: [{
        id: "test:cloudflare",
        plan,
        provider: "cloudflare",
        recordedState: () => category === declaredCategory
          ? [{ category, declared: ["renamed"], deleteHint }]
          : [{ category, declared: [], deleteHint }, { category: declaredCategory, declared: ["renamed"], deleteHint }],
      }] } } }],
      root: rootDir,
    })
    for (const json of [false, true]) {
      const stdout = stream()
      await expect(runViteHubCli({ runHostCli: noHostCli, args: ["provision", "status", "--host", "cloudflare", ...(json ? ["--json"] : [])], cwd: rootDir, env: {}, loadConfig, stderr: stream(), stdout })).resolves.toBe(0)
      expect(stdout.output()).toContain("Verify its resource id before deleting anything")
      expect(stdout.output()).not.toContain("delete-resource")
    }
    expect(deleteHint).not.toHaveBeenCalled()
    expect(plan).not.toHaveBeenCalled()
    expect(await readFile(stateFile, "utf8")).toBe(initialState)

    const recorded: Record<string, Record<string, string>> = { [category]: { old: "resource-id" } }
    recorded[declaredCategory] = { ...recorded[declaredCategory], renamed: "resource-id" }
    await writeFile(stateFile, JSON.stringify({ cloudflare: recorded }))
    const stdout = stream()
    await runViteHubCli({ runHostCli: noHostCli, args: ["provision", "status", "--host", "cloudflare", "--json"], cwd: rootDir, env: {}, loadConfig, stderr: stream(), stdout })
    expect(JSON.parse(stdout.output()).undeclared).toEqual([
      { category, key: "old", id: "resource-id", fix: expect.stringContaining("keep the resource and only remove the entry") },
    ])

    recorded[declaredCategory] = { ...recorded[declaredCategory], renamed: "different-resource-id" }
    await writeFile(stateFile, JSON.stringify({ cloudflare: recorded }))
    const different = stream()
    await runViteHubCli({ runHostCli: noHostCli, args: ["provision", "status", "--host", "cloudflare", "--json"], cwd: rootDir, env: {}, loadConfig, stderr: stream(), stdout: different })
    expect(JSON.parse(different.output()).undeclared[0].fix).toContain("Verify its resource id before deleting anything")
    expect(JSON.parse(different.output()).undeclared[0].fix).not.toContain("delete-resource")
  })

  it.each([
    { currentId: "default/assets", staleId: "eu/assets", shared: false, deferred: false },
    { currentId: "default/assets", staleId: "default/assets", shared: true, deferred: false },
    { currentId: "default/assets", staleId: "assets", shared: false, deferred: true },
    { currentId: "assets", staleId: "assets", shared: false, deferred: true },
    { currentId: "default/other", staleId: "default/assets", shared: false, deferred: true },
  ])("uses provider resource identity when matching R2 $currentId with $staleId", async ({ currentId, staleId, shared, deferred }) => {
    const rootDir = await createTempDir()
    await mkdir(join(rootDir, ".vitehub"), { recursive: true })
    await writeFile(join(rootDir, ".vitehub", "provision.json"), JSON.stringify({
      cloudflare: { r2: { current: currentId, old: staleId } },
    }))
    const loadConfig = async () => ({
      plugins: [{ vitehub: { cli: { namespaces: [], provision: [{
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
      }] } } }],
      root: rootDir,
    })
    const stdout = stream()
    await runViteHubCli({ runHostCli: noHostCli, args: ["provision", "status", "--host", "cloudflare", "--json"], cwd: rootDir, env: {}, loadConfig, stderr: stream(), stdout })
    const entry = JSON.parse(stdout.output()).undeclared.find((entry: { key: string }) => entry.key === "old")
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
    const rootDir = await createTempDir()
    const stateFile = join(rootDir, ".vitehub", "provision.json")
    await mkdir(join(rootDir, ".vitehub"), { recursive: true })
    const initialState = JSON.stringify({ cloudflare: { [category]: { current: recordedId, old: recordedId } } })
    await writeFile(stateFile, initialState)
    const plan = vi.fn(async () => [])
    const deleteHint = vi.fn(() => "delete the resource")
    const loadConfig = async () => ({
      plugins: [{ vitehub: { cli: { namespaces: [], provision: [{
        id: "test:cloudflare",
        plan,
        provider: "cloudflare",
        recordedState: () => [{ category, declared: ["current"], declaredResourceIdentity: () => expectedId, deleteHint }],
      }] } } }],
      root: rootDir,
    })

    const human = stream()
    await expect(runViteHubCli({ runHostCli: noHostCli, args: ["provision", "status", "--host", "cloudflare"], cwd: rootDir, env: {}, loadConfig, stderr: stream(), stdout: human })).resolves.toBe(0)
    expect(human.output()).toContain(`${category}\tcurrent\t${recordedId}\tnot declared`)

    const stdout = stream()
    await expect(runViteHubCli({ runHostCli: noHostCli, args: ["provision", "status", "--host", "cloudflare", "--json"], cwd: rootDir, env: {}, loadConfig, stderr: stream(), stdout })).resolves.toBe(0)
    expect(JSON.parse(stdout.output()).undeclared).toEqual(["current", "old"].map(key => ({
      category,
      key,
      id: recordedId,
      fix: expect.stringContaining("Verify its resource id before deleting anything"),
    })))
    expect(deleteHint).not.toHaveBeenCalled()
    expect(plan).not.toHaveBeenCalled()
    expect(await readFile(stateFile, "utf8")).toBe(initialState)
  })

  it("counts existing but incomplete actions as pending", async () => {
    const rootDir = await createTempDir()
    const apply = vi.fn(async () => ({}))
    const stdout = stream()
    const loadConfig = async () => ({
      plugins: [provisionPlugin(apply, { exists: true, pending: true })],
      root: rootDir,
    })

    await expect(runViteHubCli({
      runHostCli: noHostCli, args: ["provision", "status", "--host", "cloudflare", "--json"],
      cwd: rootDir,
      env: { CLOUDFLARE_ACCOUNT_ID: "test-account", CLOUDFLARE_API_TOKEN: "test-token" },
      loadConfig,
      stdout,
    })).resolves.toBe(0)

    expect(JSON.parse(stdout.output())).toMatchObject({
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
    const env = { CLOUDFLARE_ACCOUNT_ID: "test-account", CLOUDFLARE_API_TOKEN: "test-token" }
    const loadConfig = async () => ({
      plugins: [provisionPlugin(apply, { exists: true, pending: true, update: "read replication: disabled -> auto" })],
      root: rootDir,
    })

    const status = stream()
    await expect(runViteHubCli({ runHostCli: noHostCli, args: ["provision", "status", "--host", "cloudflare"], cwd: rootDir, env, loadConfig, stdout: status }))
      .resolves.toBe(0)
    expect(status.output()).toBe([
      "recorded cloudflare ids: none in .vitehub/provision.json",
      "update\ttest-resource\tdemo\tread replication: disabled -> auto",
      "plan: 1 pending action. Run `vitehub provision run --host cloudflare` to apply.",
      "",
    ].join("\n"))

    const dryRun = stream()
    await expect(runViteHubCli({ runHostCli: noHostCli, args: ["provision", "run", "--host", "cloudflare", "--dry-run"], cwd: rootDir, env, loadConfig, stdout: dryRun }))
      .resolves.toBe(0)
    expect(dryRun.output()).toBe("update\ttest-resource\tdemo\tread replication: disabled -> auto\n")

    const json = stream()
    await expect(runViteHubCli({ runHostCli: noHostCli, args: ["provision", "run", "--host", "cloudflare", "--dry-run", "--json"], cwd: rootDir, env, loadConfig, stdout: json }))
      .resolves.toBe(0)
    expect(JSON.parse(json.output()).actions).toEqual([
      { exists: true, kind: "test-resource", name: "demo", pending: true, step: "test:cloudflare", update: "read replication: disabled -> auto" },
    ])
    expect(apply).not.toHaveBeenCalled()
  })

  it("fails a provision run without applying anything when the plan is not checked", async () => {
    const rootDir = await createTempDir()
    const apply = vi.fn(async () => ({ ids: { vercel: { test: { demo: "id-1" } } } }))
    const warning = "blob: skipping Vercel Blob, missing VERCEL_TOKEN/VERCEL_PROJECT_ID."
    const loadConfig = async () => ({
      plugins: [{
        vitehub: {
          cli: {
            namespaces: [],
            provision: [{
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
            }],
          },
        },
      }],
      root: rootDir,
    })
    const env = { VERCEL_TOKEN: "test-token" }

    const stdout = stream()
    const stderr = stream()
    await expect(runViteHubCli({ runHostCli: noHostCli, args: ["provision", "run", "--host", "vercel"], cwd: rootDir, env, loadConfig, stderr, stdout }))
      .resolves.toBe(1)
    expect(stdout.output()).toBe("provision: plan not checked.\n")
    expect(stderr.output()).toBe(`${warning}\nprovision: nothing applied. Fix the warnings above, or preview with --dry-run.\n`)

    const json = stream()
    const jsonErrors = stream()
    await expect(runViteHubCli({ runHostCli: noHostCli, args: ["provision", "run", "--host", "vercel", "--json"], cwd: rootDir, env, loadConfig, stderr: jsonErrors, stdout: json }))
      .resolves.toBe(1)
    expect(JSON.parse(json.output())).toEqual({
      actions: [{ exists: false, kind: "test-resource", name: "demo", step: "test:vercel" }],
      checked: false,
      ids: {},
      mode: "apply",
      provider: "vercel",
      schemaVersion: 1,
      stateFile: null,
      warnings: [warning],
    })
    expect(jsonErrors.output()).toBe("provision: plan not checked, nothing applied. Read warnings in the JSON result.\n")
    expect(apply).not.toHaveBeenCalled()
    await expect(readFile(join(rootDir, ".vitehub/provision.json"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  })

  it.each([false, true])("uses structured skipped-plan state rather than warnings with unchecked=%s", async (unchecked) => {
    const rootDir = await createTempDir()
    const apply = vi.fn(async () => ({}))
    const env = { CLOUDFLARE_ACCOUNT_ID: "test-account", CLOUDFLARE_API_TOKEN: "secret-token" }
    const loadConfig = async () => ({
      plugins: [provisionPlugin(apply), {
        vitehub: {
          cli: {
            namespaces: [],
            provision: [{
              id: "test:optional",
              provider: "cloudflare",
              plan: async (context: ProvisionContext) => {
                if (unchecked) context.markPlanUnchecked?.()
                context.logger.warn("test: lookup warning")
                return []
              },
            }],
          },
        },
      }],
      root: rootDir,
    })
    const stdout = stream()
    const stderr = stream()

    await expect(runViteHubCli({ runHostCli: noHostCli, args: ["provision", "status", "--host", "cloudflare", "--json"], cwd: rootDir, env, loadConfig, stderr, stdout }))
      .resolves.toBe(0)
    expect(JSON.parse(stdout.output())).toMatchObject({
      plan: {
        actions: [{ exists: false, kind: "test-resource", name: "demo", step: "test:cloudflare" }],
        checked: !unchecked,
        pending: 1,
      },
      warnings: ["test: lookup warning"],
    })
    expect(stderr.output()).toBe("")

    const human = stream()
    await expect(runViteHubCli({
      runHostCli: noHostCli, args: ["provision", "run", "--host", "cloudflare", "--dry-run"],
      cwd: rootDir,
      env,
      loadConfig,
      stderr,
      stdout: human,
    })).resolves.toBe(0)
    expect(human.output()).toBe(`${unchecked ? "provision: plan not checked.\n" : ""}create\ttest-resource\tdemo\n`)
    expect(stderr.output()).toBe("test: lookup warning\n")
    expect(apply).not.toHaveBeenCalled()
  })

  it("reports an unchecked status plan when provider credentials are missing", async () => {
    const rootDir = await createTempDir()
    const plan = vi.fn(async () => [])
    const loadConfig = async () => ({
      plugins: [{ vitehub: { cli: { namespaces: [], provision: [{ id: "test:cloudflare", provider: "cloudflare", plan }] } } }],
      root: rootDir,
    })

    const human = stream()
    const stderr = stream()
    await expect(runViteHubCli({ runHostCli: noHostCli, args: ["provision", "status", "--host", "cloudflare"], cwd: rootDir, env: {}, loadConfig, stderr, stdout: human }))
      .resolves.toBe(0)
    expect(human.output()).toBe("recorded cloudflare ids: none in .vitehub/provision.json\nplan: not checked\n")
    expect(stderr.output()).toContain("missing CLOUDFLARE_ACCOUNT_ID and a Cloudflare login (`wrangler login` or CLOUDFLARE_API_TOKEN)")

    const json = stream()
    await expect(runViteHubCli({ runHostCli: noHostCli, args: ["provision", "status", "--host", "cloudflare", "--json"], cwd: rootDir, env: {}, loadConfig, stdout: json }))
      .resolves.toBe(0)
    expect(JSON.parse(json.output())).toMatchObject({
      plan: { actions: [], checked: false, pending: 0 },
      recorded: {},
      warnings: ["provision: plan not checked, missing CLOUDFLARE_ACCOUNT_ID and a Cloudflare login (`wrangler login` or CLOUDFLARE_API_TOKEN)."],
    })
    expect(plan).not.toHaveBeenCalled()
  })

  it("rejects --dry-run for provision status", async () => {
    const stderr = stream()
    const exitCode = await runViteHubCli({
      runHostCli: noHostCli, args: ["provision", "status", "--host", "cloudflare", "--dry-run"],
      loadConfig: async () => ({ plugins: [], root: "/repo" }),
      stderr,
      stdout: stream(),
    })

    expect(exitCode).toBe(1)
    expect(stderr.output()).toContain("Unknown provision argument: --dry-run")
    expect(stderr.output()).toContain("Usage: vitehub provision status")
  })

  it("keeps --version off the command graph in the built CLI entry", async () => {
    const entry = resolve(import.meta.dirname, "../dist/index.js")
    const source = await readFile(entry, "utf8")
    const staticImports = [...source.matchAll(/^import\s+[^\n]+from\s+["']([^"']+)["'];?$/gm)].map(match => match[1]!)
    expect(staticImports.every(specifier => specifier.startsWith("node:") || specifier.startsWith("./routing-args-"))).toBe(true)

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
