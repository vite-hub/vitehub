import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { createConsoleKeyPair } from "@vite-hub/internal/console-signature"
import { withViteStageServer } from "@vite-hub/internal/vite-stage"
import { formatRuntimeDiagnosticError } from "@vite-hub/runtime"
import { afterEach, describe, expect, it, vi } from "vitest"

import { operationRpcRequest, operationRpcResponse } from "../../internal/test-utils/operation-rpc.ts"
import { createEnvCliContributor } from "../src/cli.ts"
import { isBlockingServerEnvEntry } from "../src/server.ts"
import { hubEnv } from "../src/vite.ts"

import type { ViteHubCliContext, ViteHubCliFeature } from "@vite-hub/internal/cli"
import type { EnvCliInspectInput } from "../src/cli.ts"
import type { ServerEnvInspection } from "../src/types.ts"

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..")
const secretValue = "stage-secret-value-7f3a"
const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

function captureContext(rootDir: string, env: NodeJS.ProcessEnv = {}) {
  const output = { stderr: "", stdout: "" }
  const context: ViteHubCliContext = {
    cwd: rootDir,
    env,
    rootDir,
    spawn: async () => ({ exitCode: 0 }),
    stderr: { write: (chunk) => { output.stderr += String(chunk) } },
    stdout: { write: (chunk) => { output.stdout += String(chunk) } },
  }
  return { context, output }
}

function feature(name: "check" | "example" | "list", inspect?: (input: EnvCliInspectInput) => Promise<ServerEnvInspection>): ViteHubCliFeature {
  const contributor = createEnvCliContributor({ describe: inspect, inspect, resolveProjectRoot: root => root })
  const found = contributor.namespaces[0]?.features.find(item => item.name === name)
  if (!found) throw new Error(`Missing env ${name} feature.`)
  return found
}

const healthy: ServerEnvInspection = {
  entries: [
    { secret: true, hasDefault: false, path: "env.server.apiToken", required: true, source: "env", status: "available" },
    { secret: false, path: "env.server.region", hasDefault: true, required: true, source: "env", status: "defaulted" },
    { secret: false, hasDefault: false, path: "env.server.label", required: false, source: "env", status: "missing" },
    { secret: true, hasDefault: false, path: "env.server.remote", provider: "vault", required: true, source: "provider", status: "available" },
  ],
}

const broken: ServerEnvInspection = {
  entries: [
    { secret: true, hasDefault: false, path: "env.server.apiToken", required: true, source: "env", status: "missing" },
    { secret: false, hasDefault: false, path: "env.server.label", required: false, source: "env", status: "missing" },
  ],
}

describe("env CLI", () => {
  it("registers inspect and check under env, and generate, derive, and console-key under secret", () => {
    const contributor = hubEnv().vitehub.cli()
    expect(contributor.namespaces.map(namespace => namespace.name)).toEqual(["env", "secret"])
    expect(contributor.namespaces[0]?.features.map(item => item.name)).toEqual(["list", "check", "example"])
    expect(contributor.namespaces[1]?.features.map(item => item.name)).toEqual(["generate", "derive", "console-key"])
  })

  it("treats only failing loadServerEnv() conditions as blocking", () => {
    expect(isBlockingServerEnvEntry({ secret: false, hasDefault: false, required: false, source: "env", status: "missing" })).toBe(false)
    expect(isBlockingServerEnvEntry({ secret: false, hasDefault: false, required: true, source: "env", status: "missing" })).toBe(true)
    expect(isBlockingServerEnvEntry({ secret: false, hasDefault: false, required: false, source: "env", status: "invalid" })).toBe(true)
    expect(isBlockingServerEnvEntry({ secret: false, hasDefault: false, required: false, source: "provider", status: "error" })).toBe(true)
    expect(isBlockingServerEnvEntry({ secret: false, hasDefault: false, required: true, source: "env", status: "defaulted" })).toBe(false)
  })

  it("prints a status table and passes the selected stage", async () => {
    const inputs: EnvCliInspectInput[] = []
    const { context, output } = captureContext("/app", { KEEP: "1" })
    const exitCode = await feature("list", async (input) => {
      inputs.push(input)
      return healthy
    }).run(["--stage", "staging"], context)

    expect(exitCode).toBe(0)
    expect(inputs).toEqual([{ env: { KEEP: "1" }, rootDir: "/app", stage: "staging", stderr: context.stderr }])
    expect(output.stdout).toContain("Server Env (stage: staging)")
    expect(output.stdout).toMatch(/apiToken\s+available\s+host env\s+yes\s+yes/)
    expect(output.stdout).toMatch(/remote\s+available\s+provider:vault\s+yes\s+yes/)
    expect(output.stdout).toContain("4 variables checked. Values are not shown.")
  })

  it("defaults to the development stage", async () => {
    const stages: string[] = []
    const { context } = captureContext("/app")
    await feature("list", async (input) => {
      stages.push(input.stage)
      return healthy
    }).run([], context)
    expect(stages).toEqual(["development"])
  })

  it("exits with 1 from check when a required value is missing", async () => {
    const { context, output } = captureContext("/app")
    expect(await feature("check", async () => broken).run(["--stage=production"], context)).toBe(1)
    expect(output.stdout).toMatch(/apiToken\s+missing !/)
    expect(output.stdout).toMatch(/label\s+missing\s/)
    expect(output.stdout).toContain("1 of 2 variables would make loadServerEnv() fail.")
    expect(output.stdout).toContain("Server Env check failed.")
  })

  it("exits with 0 from check when optional values are missing", async () => {
    const { context, output } = captureContext("/app")
    expect(await feature("check", async () => healthy).run([], context)).toBe(0)
    expect(output.stdout).toContain("Server Env check passed.")
  })

  it("writes .env.example from the declarations without values", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-env-example-"))
    roots.push(root)
    const inspection: ServerEnvInspection = {
      entries: [
        { description: "Guards the management API.", hasDefault: false, names: ["ACCESS_TOKEN"], path: "env.server.accessToken", required: true, secret: true, source: "env", status: "available" },
        { hasDefault: true, names: ["MAX_PER_HOUR"], path: "env.server.maxPerHour", required: true, secret: false, source: "env", status: "defaulted" },
        { hasDefault: false, names: ["HANDLE", "LEGACY_HANDLE"], path: "env.server.handle", required: false, secret: false, source: "env", status: "missing" },
        { hasDefault: false, path: "env.server.remote", provider: "vault", required: true, secret: true, source: "provider", status: "available" },
      ],
    }
    const write = captureContext(root)
    expect(await feature("example", async () => inspection).run([], write.context)).toBe(0)
    expect(await readFile(join(root, ".env.example"), "utf8")).toBe([
      "# Generated by `vitehub env example` from the Env declarations. Values are never written.",
      "",
      "# Guards the management API.",
      "# @required @sensitive",
      "ACCESS_TOKEN=",
      "",
      "# @optional",
      "MAX_PER_HOUR=",
      "",
      "# @optional",
      "HANDLE=",
      "",
    ].join("\n"))

    const check = captureContext(root)
    expect(await feature("example", async () => inspection).run(["--check"], check.context)).toBe(0)
    expect(check.output.stdout).toContain(".env.example has every declared variable.")

    await writeFile(join(root, ".env.example"), "LEGACY_HANDLE=\nMAX_PER_HOUR=60\nOLD_NAME=\"\nACCESS_TOKEN=\n\"\n")
    const drift = captureContext(root)
    expect(await feature("example", async () => inspection).run(["--check", "--json"], drift.context)).toBe(1)
    expect(JSON.parse(drift.output.stdout)).toEqual({ file: join(root, ".env.example"), missing: [["ACCESS_TOKEN"]], ok: false, unknown: ["OLD_NAME"] })
  })

  it("rejects --check outside env example", async () => {
    const { context, output } = captureContext("/app")
    expect(await feature("check", async () => healthy).run(["--check"], context)).toBe(1)
    expect(output.stderr).toContain("Unknown option: --check")
  })

  it("reports problems from inspect without failing", async () => {
    const { context } = captureContext("/app")
    expect(await feature("list", async () => broken).run([], context)).toBe(0)
  })

  it("prints JSON with the check result", async () => {
    const { context, output } = captureContext("/app")
    expect(await feature("check", async () => broken).run(["--json", "--stage", "preview"], context)).toBe(1)
    expect(JSON.parse(output.stdout)).toEqual({ entries: broken.entries, ok: false, stage: "preview" })
  })

  it("rejects invalid arguments with usage and exit code 1", async () => {
    for (const args of [["--stage"], ["--stage", "--json"], ["--unknown"]]) {
      const { context, output } = captureContext("/app")
      expect(await feature("check", async () => healthy).run(args, context)).toBe(1)
      expect(output.stderr).toContain("Usage: vitehub env check [--stage <name>] [--json]")
      expect(output.stdout).toBe("")
    }
  })

  it("prints help without inspecting", async () => {
    const { context, output } = captureContext("/app")
    expect(await feature("list", async () => {
      throw new Error("must not inspect")
    }).run(["--help"], context)).toBe(0)
    expect(output.stdout).toContain("Usage: vitehub env list [--stage <name> | --url <app>] [--json]")
  })
})

async function createStageFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vitehub-env-cli-"))
  roots.push(root)
  await mkdir(join(root, "node_modules", "@vite-hub"), { recursive: true })
  await symlink(packageRoot, join(root, "node_modules", "@vite-hub", "env"), "dir")
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "env-cli-fixture", private: true, type: "module" }), "utf8")
  await mkdir(join(root, "server"), { recursive: true })
  await writeFile(join(root, "server", "region-provider.mjs"), [
    "import { defineEnvProvider } from \"@vite-hub/env\"",
    "export default defineEnvProvider({",
    "  read: ({ env }) => ({ regionToken: env.region === \"process-region\" ? \"process-won\" : undefined }),",
    "})",
    "",
  ].join("\n"), "utf8")
  await writeFile(join(root, "vite.config.mjs"), [
    "import { env, hubEnv } from \"@vite-hub/env/vite\"",
    "export default {",
    "  plugins: [hubEnv({",
    "    diagnostics: \"off\",",
    "    providers: { region: \"./server/region-provider.mjs\" },",
    "    server: {",
    "      apiToken: env({ secret: true, source: env.source(\"ENV_CLI_API_TOKEN\") }),",
    "      label: env({ optional: true, source: env.source(\"ENV_CLI_LABEL\") }),",
    "      region: env({ source: env.source(\"ENV_CLI_REGION\") }),",
    "      regionToken: env({ secret: true, source: env.provider(\"region\", \"regionToken\") }),",
    "    },",
    "  })],",
    "}",
    "",
  ].join("\n"), "utf8")
  await writeFile(join(root, ".env.staging"), `ENV_CLI_API_TOKEN=${secretValue}\nENV_CLI_REGION=stage-region\n`, "utf8")
  return root
}

function realFeature(name: "check" | "example" | "list", projectRoot?: string): ViteHubCliFeature {
  const found = hubEnv({ projectRoot }).vitehub.cli().namespaces[0]?.features.find(item => item.name === name)
  if (!found) throw new Error(`Missing env ${name} feature.`)
  return found
}

it("writes and checks a Vite stage template without resolving values", async () => {
  const root = await createStageFixture()
  await writeFile(join(root, "server/region-provider.mjs"), 'throw new Error("must not load the provider")\n')
  await writeFile(join(root, "vite.config.mjs"), `
    import { env, hubEnv } from "@vite-hub/env/vite"
    export default ({ mode }) => ({ plugins: [hubEnv({
      prefix: false,
      public: { title: env({ source: env.source("ENV_EXAMPLE_PUBLIC") }) },
      define: { __BUILD__: env({ source: env.source("ENV_EXAMPLE_BUILD") }) },
      providers: { region: "./server/region-provider.mjs" },
      server: {
        [mode]: env({ source: env.source("ENV_EXAMPLE_STAGE") }),
        region: env({ source: env.provider("region", "region") }),
      },
    })] })
  `)
  const { context } = captureContext(root)
  expect(await realFeature("example").run(["--stage", "staging"], context)).toBe(0)
  const template = await readFile(join(root, ".env.example"), "utf8")
  expect(template.split("\n").filter(line => line.endsWith("="))).toEqual(["ENV_EXAMPLE_STAGE=", "VITEHUB_SECRET="])
  expect(await realFeature("example").run(["--stage", "staging", "--check"], context)).toBe(0)
}, 60_000)

it("counts the variables that ViteHub reads as declared in a defineEnv() app", async () => {
  const root = await createStageFixture()
  await writeFile(join(root, "server/env.mjs"), `
    import { defineEnv, env } from "@vite-hub/env"
    export default defineEnv({
      prefix: false,
      server: { accessToken: env({ secret: true, source: env.source("ACCESS_TOKEN") }) },
    })
  `)
  await writeFile(join(root, "vite.config.mjs"), `
    import { hubEnv } from "@vite-hub/env/vite"
    import appEnv from "./server/env.mjs"
    export default { plugins: [hubEnv({ ...appEnv, diagnostics: "off" })] }
  `)
  const { context } = captureContext(root)
  expect(await realFeature("example").run([], context)).toBe(0)
  const template = await readFile(join(root, ".env.example"), "utf8")
  expect(template).toContain("# ViteHub variables")
  expect(template.split("\n").filter(line => line.endsWith("="))).toEqual(["ACCESS_TOKEN=", "VITEHUB_SECRET="])

  await writeFile(join(root, ".env.example"), "ACCESS_TOKEN=\nVITEHUB_SECRET=\nOLD_NAME=\n")
  const check = captureContext(root)
  expect(await realFeature("example").run(["--check", "--json"], check.context)).toBe(0)
  expect(JSON.parse(check.output.stdout)).toEqual({ file: join(root, ".env.example"), missing: [], ok: true, unknown: ["OLD_NAME"] })
}, 60_000)

it("uses the resolved deployment host and merges shared ViteHub variables", async () => {
  const root = await createStageFixture()
  await writeFile(join(root, "vite.config.mjs"), `
    import { env, hubEnv } from "@vite-hub/env/vite"
    export default {
      plugins: [hubEnv({ prefix: false, server: { token: env({ source: env.source("APP_TOKEN") }) } }), {
        name: "deployment-fixture",
        config: () => ({ __vitehubDeploymentHost: "vercel" }),
        api: {
          deploymentEnv: ({ host }) => [
            { names: ["VITEHUB_SECRET"], required: true, secret: true, hasDefault: false },
            { names: [], prefix: "VITEHUB_CONSOLE_KEY_", required: true, secret: false, hasDefault: false },
            ...(host === "vercel" ? [{ names: ["CRON_SECRET"], required: true, secret: true, hasDefault: false }] : []),
          ],
        },
      }],
    }
  `)
  const { context } = captureContext(root, { VITEHUB_HOST: "node" })
  expect(await realFeature("example").run([], context)).toBe(0)
  const file = join(root, ".env.example")
  const template = await readFile(file, "utf8")
  expect(template.split("\n").filter(line => line.endsWith("="))).toEqual(["APP_TOKEN=", "VITEHUB_SECRET=", "CRON_SECRET="])
  expect(template).toContain("# @required @sensitive\nVITEHUB_SECRET=")

  await writeFile(file, "APP_TOKEN=\nCRON_SECRET=\nVITEHUB_CONSOLE_KEY_PROD=\n")
  const check = captureContext(root, { VITEHUB_HOST: "node" })
  expect(await realFeature("example").run(["--check", "--json"], check.context)).toBe(0)
  expect(JSON.parse(check.output.stdout)).toEqual({ file, missing: [], ok: true, unknown: [] })
}, 60_000)

describe("Env CLI stage regeneration for Nuxt", () => {
  it("loads Nuxt from the application root with custom Vite and Env output roots", async () => {
    const root = await createStageFixture()
    await writeFile(join(root, "nuxt.config.mjs"), "export default {}\n")
    const kitRoot = join(root, "node_modules", "nuxt")
    await mkdir(kitRoot, { recursive: true })
    await writeFile(join(kitRoot, "package.json"), JSON.stringify({ type: "module", exports: { "./kit": "./kit.mjs" } }))
    await writeFile(join(kitRoot, "kit.mjs"), [
      'import { hubEnv, env } from "@vite-hub/env/vite"',
      'export async function loadNuxt(options) {',
      `  if (options.cwd !== ${JSON.stringify(root)}) throw new Error("Incorrect application root")`,
      '  if (process.env.ENV_CLI_REGION !== "stage-region") throw new Error("Application env file not loaded")',
      '  return { close: async () => {}, options: { vite: { plugins: [hubEnv({ projectRoot: "packages/config", diagnostics: "off", server: { [options.envName]: env({ source: env.source("ENV_CLI_API_TOKEN") }) } })] } } }',
      '}',
    ].join("\n"))
    const { context, output } = captureContext(root, {})
    context.rootDir = join(root, "app")
    await mkdir(context.rootDir, { recursive: true })
    expect(await realFeature("list", "packages/discovery").run(["--stage", "staging", "--json"], context)).toBe(0)
    expect(JSON.parse(output.stdout)).toMatchObject({ entries: [{ path: "env.server.staging", status: "available" }], stage: "staging" })
    expect(output.stdout).not.toContain(secretValue)
  }, 60_000)

  it("keeps process precedence when the input environment is process.env itself", async () => {
    const root = await createStageFixture()
    await writeFile(join(root, "nuxt.config.mjs"), "export default {}\n")
    const kitRoot = join(root, "node_modules", "nuxt")
    await mkdir(kitRoot, { recursive: true })
    await writeFile(join(kitRoot, "package.json"), JSON.stringify({ type: "module", exports: { "./kit": "./kit.mjs" } }))
    await writeFile(join(kitRoot, "kit.mjs"), [
      'import { hubEnv, env } from "@vite-hub/env/vite"',
      'export async function loadNuxt() {',
      '  return { close: async () => {}, options: { vite: { plugins: [hubEnv({ diagnostics: "off", server: { [process.env.ENV_CLI_REGION]: env({ source: env.source("ENV_CLI_API_TOKEN") }) } })] } } }',
      '}',
    ].join("\n"))
    const previous = process.env.ENV_CLI_REGION
    process.env.ENV_CLI_REGION = "process-region"
    try {
      const { context, output } = captureContext(root, process.env)
      expect(await realFeature("list").run(["--stage", "staging", "--json"], context)).toBe(0)
      expect(JSON.parse(output.stdout)).toMatchObject({ entries: [{ path: "env.server.process-region" }] })
      expect(process.env.ENV_CLI_REGION).toBe("process-region")
    }
    finally {
      if (previous === undefined) delete process.env.ENV_CLI_REGION
      else process.env.ENV_CLI_REGION = previous
    }
  }, 60_000)

  it("reloads Nuxt stage declarations instead of retaining discovery output", async () => {
    const root = await createStageFixture()
    await writeFile(join(root, "nuxt.config.mjs"), "export default {}\n")
    const kitRoot = join(root, "node_modules", "nuxt")
    await mkdir(kitRoot, { recursive: true })
    await writeFile(join(kitRoot, "package.json"), JSON.stringify({ type: "module", exports: { "./kit": "./kit.mjs" } }))
    await writeFile(join(kitRoot, "kit.mjs"), [
      'import { hubEnv, env } from "@vite-hub/env/vite"',
      'export async function loadNuxt(options) {',
      '  if (!options.overrides.vitehubCliDiscovery || options.overrides.vite.mode !== options.envName) throw new Error("Incorrect Nuxt stage")',
      '  return { close: async () => {}, options: { vite: { plugins: [hubEnv({ diagnostics: "off", server: { [options.envName]: env({ source: env.source("ENV_CLI_API_TOKEN") }) } })] } } }',
      '}',
    ].join("\n"))
    for (const stage of ["development", "production"]) {
      const { context, output } = captureContext(root, { ENV_CLI_API_TOKEN: secretValue })
      expect(await realFeature("list").run(["--stage", stage, "--json"], context)).toBe(0)
      expect(JSON.parse(output.stdout)).toMatchObject({ entries: [{ path: `env.server.${stage}` }], stage })
      expect(output.stdout).not.toContain(secretValue)
    }
  }, 60_000)
  it.each(["check", "list"] as const)("runs %s with provider aliases and plugins when Nuxt gives the ssr environment to Nitro", async (command) => {
    const root = await createStageFixture()
    const events = join(root, "runtime.log")
    await symlink(join(packageRoot, "node_modules", "vite"), join(root, "node_modules", "vite"), "dir")
    await mkdir(join(root, "server", "utils"), { recursive: true })
    await writeFile(join(root, "server", "utils", "token.mjs"), 'export const token = "untransformed"\n')
    await writeFile(join(root, "server", "token-provider.mjs"), [
      'import { defineEnvProvider } from "@vite-hub/env"',
      'import { token } from "#server/utils/token.mjs"',
      'import { stage } from "virtual:env-stage"',
      `export default defineEnvProvider({ read: () => ({ token: stage === "production" && token === ${JSON.stringify(secretValue)} ? token : undefined }) })`,
    ].join("\n"))
    await writeFile(join(root, "nuxt.config.mjs"), "export default {}\n")
    const kitRoot = join(root, "node_modules", "nuxt")
    await mkdir(kitRoot, { recursive: true })
    await writeFile(join(kitRoot, "package.json"), JSON.stringify({ type: "module", exports: { "./kit": "./kit.mjs" } }))
    await writeFile(join(kitRoot, "kit.mjs"), [
      'import { appendFileSync } from "node:fs"',
      'import { DevEnvironment } from "vite"',
      'import { hubEnv, env } from "@vite-hub/env/vite"',
      `const record = event => appendFileSync(${JSON.stringify(events)}, event + "\\n")`,
      'const unused = { dev: { createEnvironment() { throw new Error("Unrelated environment started") } } }',
      'export async function loadNuxt() {',
      '  return { close: async () => { record("nuxt close") }, options: { vite: {',
      '    environments: { client: unused, worker: unused, ssr: { dev: { moduleRunnerTransform: false, createEnvironment(name, config) {',
      '      record("ssr create")',
      '      const environment = new DevEnvironment(name, config, { hot: false })',
      '      const close = environment.close.bind(environment)',
      '      environment.close = async () => { record("ssr close"); await close() }',
      '      return environment',
      '    } } } },',
      `    resolve: { alias: { "#server": ${JSON.stringify(join(root, "server"))} } },`,
      '    plugins: [hubEnv({ diagnostics: "off", providers: { vault: "./server/token-provider.mjs" }, server: { apiToken: env({ secret: true, source: env.source("ENV_CLI_API_TOKEN") }), label: env({ source: env.source("ENV_CLI_LABEL") }), remote: env({ secret: true, source: env.provider("vault", "token") }) } }), {',
      '      name: "env-provider-transforms",',
      '      applyToEnvironment: environment => environment.name === "ssr",',
      '      closeBundle: () => { record("plugins close") },',
      '      resolveId: id => id === "virtual:env-stage" ? "\\0virtual:env-stage" : undefined,',
      '      load(id) {',
      '        if (process.env.ENV_CLI_FAIL_IMPORT && id.endsWith("/env/server.mjs")) throw new Error("Fallback import failed")',
      '        return id === "\\0virtual:env-stage" ? "export const stage = import.meta.env.MODE" : undefined',
      '      },',
      `      transform: (code, id) => id.endsWith("/utils/token.mjs") ? code.replace('"untransformed"', ${JSON.stringify(JSON.stringify(secretValue))}) : undefined,`,
      '    }],',
      '  } } }',
      '}',
    ].join("\n"))
    const { context, output } = captureContext(root, { ENV_CLI_API_TOKEN: secretValue })
    expect(await realFeature(command).run(["--stage", "production", "--json"], context)).toBe(command === "check" ? 1 : 0)
    expect(JSON.parse(output.stdout)).toMatchObject({
      entries: [{ path: "env.server.apiToken", status: "available" }, { path: "env.server.label", status: "missing" }, { path: "env.server.remote", source: "provider", status: "available" }],
      ok: false,
    })
    expect(output.stdout).not.toContain(secretValue)
    expect((await readFile(events, "utf8")).trim().split("\n")).toEqual([
      "ssr create", "plugins close", "ssr close", "plugins close", "nuxt close",
    ])
    await writeFile(events, "")
    const failure = captureContext(root, { ENV_CLI_FAIL_IMPORT: "1" })
    await expect(realFeature(command).run(["--stage", "production"], failure.context)).rejects.toThrow("Fallback import failed")
    expect((await readFile(events, "utf8")).trim().split("\n")).toEqual([
      "ssr create", "plugins close", "ssr close", "plugins close", "nuxt close",
    ])
  }, 60_000)
})

describe("env CLI with Vite stage files", () => {
  it.each(["none", "early", "partial"])("closes the SSR environment after a stage load failure (%s)", async (failInit) => {
    const root = await createStageFixture()
    const events = join(root, "runtime.log")
    await symlink(join(packageRoot, "node_modules", "vite"), join(root, "node_modules", "vite"), "dir")
    await writeFile(join(root, "vite.config.mjs"), [
      'import { appendFileSync } from "node:fs"',
      'import { DevEnvironment } from "vite"',
      'import { env, hubEnv } from "@vite-hub/env/vite"',
      'export default {',
      '  plugins: [hubEnv({ diagnostics: "off", server: { apiToken: env({ source: env.source("ENV_CLI_API_TOKEN") }) } })],',
      '  environments: { ssr: { dev: { createEnvironment(name, config) {',
      '    const environment = new DevEnvironment(name, config, { hot: false })',
      '    const init = environment.init.bind(environment)',
      `    environment.init = async () => { if (${failInit !== "early"}) await init(); if (${failInit !== "none"}) throw new Error("Runtime initialization failed") }`,
      '    const close = environment.close.bind(environment)',
      `    environment.close = async () => { appendFileSync(${JSON.stringify(events)}, "close\\n"); await close() }`,
      '    return environment',
      '  } } } },',
      '}',
    ].join("\n"))
    const { context } = captureContext(root, { ENV_CLI_API_TOKEN: secretValue })
    const message = failInit === "none" ? "The SSR environment does not support runnable imports." : "Runtime initialization failed"
    await expect(realFeature("check").run(["--json"], context)).rejects.toMatchObject({ message })
    expect(await readFile(events, "utf8").then(String, () => "")).toBe("close\n")
  }, 60_000)

  it("keeps the load error when closing the SSR environment also fails", async () => {
    const root = await createStageFixture()
    await symlink(join(packageRoot, "node_modules", "vite"), join(root, "node_modules", "vite"), "dir")
    await writeFile(join(root, "vite.config.mjs"), [
      'import { DevEnvironment } from "vite"',
      'import { env, hubEnv } from "@vite-hub/env/vite"',
      'export default {',
      '  plugins: [hubEnv({ diagnostics: "off", server: { apiToken: env({ source: env.source("ENV_CLI_API_TOKEN") }) } })],',
      '  environments: { ssr: { dev: { createEnvironment(name, config) {',
      '    const environment = new DevEnvironment(name, config, { hot: false })',
      '    environment.close = async () => { throw new Error("Runtime close failed") }',
      '    return environment',
      '  } } } },',
      '}',
    ].join("\n"))
    const { context } = captureContext(root, { ENV_CLI_API_TOKEN: secretValue })
    const error: unknown = await Promise.resolve(realFeature("check").run(["--json"], context)).then(() => undefined, (error: unknown) => error)
    expect(error).toBeInstanceOf(AggregateError)
    expect(error).toMatchObject({
      cause: { message: "The SSR environment does not support runnable imports." },
      errors: [{ message: "The SSR environment does not support runnable imports." }, { message: "Runtime close failed" }],
    })
    const diagnostic = formatRuntimeDiagnosticError(error)
    expect(diagnostic).toContain("ENV_R0030")
    expect(diagnostic).toContain("Configure Vite's SSR environment with a RunnableDevEnvironment")
  }, 60_000)

  it.each(["check", "list"] as const)("uses the configured SSR runtime for %s without starting other environments", async (command) => {
    for (const host of ["vite", "nuxt"]) {
      const root = await createStageFixture()
      const events = join(root, "runtime.log")
      await writeFile(events, "")
      await symlink(join(packageRoot, "node_modules", "vite"), join(root, "node_modules", "vite"), "dir")
      await writeFile(join(root, "stage.config.mjs"), [
        'import { appendFileSync } from "node:fs"',
        'import { createRunnableDevEnvironment, createServerModuleRunner } from "vite"',
        'import { env, hubEnv } from "@vite-hub/env/vite"',
        `const record = event => appendFileSync(${JSON.stringify(events)}, event + "\\n")`,
        'const unused = { dev: { createEnvironment() { throw new Error("Unrelated environment started") } } }',
        'export default {',
        '  plugins: [hubEnv({ diagnostics: "off", server: { apiToken: env({ secret: true, source: env.source("ENV_CLI_API_TOKEN") }) } })],',
        '  environments: { client: unused, worker: unused, ssr: { dev: {',
        '    async createEnvironment(name, config, { ws }) {',
        '      if (name !== "ssr" || ws.clients.size !== 0) throw new Error("Incorrect runtime context")',
        '      record("create")',
        '      const environment = createRunnableDevEnvironment(name, config, { hot: false, runner(environment, options) {',
        '        record("runner")',
        '        return createServerModuleRunner(environment, options)',
        '      } })',
        '      const close = environment.close.bind(environment)',
        '      environment.close = async () => { record("close"); await close() }',
        '      return environment',
        '    },',
        '  } } },',
        '}',
      ].join("\n"))
      await writeFile(join(root, "vite.config.mjs"), 'export { default } from "./stage.config.mjs"\n')
      if (host === "nuxt") {
        await writeFile(join(root, "nuxt.config.mjs"), "export default {}\n")
        const kitRoot = join(root, "node_modules", "nuxt")
        await mkdir(kitRoot, { recursive: true })
        await writeFile(join(kitRoot, "package.json"), JSON.stringify({ type: "module", exports: { "./kit": "./kit.mjs" } }))
        await writeFile(join(kitRoot, "kit.mjs"), [
          'import config from "../../stage.config.mjs"',
          'export async function loadNuxt() { return { close: async () => {}, options: { vite: config } } }',
        ].join("\n"))
      }
      const { context, output } = captureContext(root, { ENV_CLI_API_TOKEN: secretValue })
      expect(await realFeature(command).run(["--stage", "staging", "--json"], context)).toBe(0)
      expect(JSON.parse(output.stdout)).toMatchObject({ entries: [{ path: "env.server.apiToken", status: "available" }], ok: true, stage: "staging" })
      expect(await readFile(events, "utf8")).toBe("create\nrunner\nclose\n")
      expect(output.stdout).not.toContain(secretValue)
    }
  }, 60_000)

  it("loads the module generated by a stage-specific Env project root", async () => {
    const root = await createStageFixture()
    await writeFile(join(root, "vite.config.mjs"), [
      'import { env, hubEnv } from "@vite-hub/env/vite"',
      'export default ({ mode }) => ({ plugins: [hubEnv({ projectRoot: mode === "production" ? "prod" : "dev", diagnostics: "off", server: { [mode]: env({ source: env.source("ENV_CLI_API_TOKEN") }) } })] })',
    ].join("\n"))
    const { context, output } = captureContext(root, { ENV_CLI_API_TOKEN: secretValue })
    expect(await realFeature("list").run(["--stage", "production", "--json"], context)).toBe(0)
    expect(JSON.parse(output.stdout)).toMatchObject({ entries: [{ path: "env.server.production" }] })
  }, 60_000)

  it("loads stage files, lets process env win, and never prints values", async () => {
    const root = await createStageFixture()
    const before = { ...process.env }

    const human = captureContext(root, { ...process.env, ENV_CLI_REGION: "process-region" })
    expect(await realFeature("check").run(["--stage", "staging"], human.context)).toBe(0)
    expect(human.output.stdout).toMatch(/apiToken\s+available\s+host env\s+yes\s+yes/)
    expect(human.output.stdout).toMatch(/region\s+available\s+host env\s+yes\s+no/)
    expect(human.output.stdout).toMatch(/regionToken\s+available\s+provider:region\s+yes\s+yes/)
    expect(human.output.stdout).toMatch(/label\s+missing\s+host env\s+no\s+no/)

    const json = captureContext(root, { ...process.env, ENV_CLI_REGION: "process-region" })
    expect(await realFeature("list").run(["--stage", "staging", "--json"], json.context)).toBe(0)
    expect(JSON.parse(json.output.stdout)).toMatchObject({ ok: true, stage: "staging" })
    const names = Object.fromEntries(JSON.parse(json.output.stdout).entries.map((entry: { path: string, names?: string[] }) => [entry.path, entry.names]))
    expect(names).toEqual({
      "env.server.apiToken": ["VITEHUB_API_TOKEN", "ENV_CLI_API_TOKEN"],
      "env.server.label": ["VITEHUB_LABEL", "ENV_CLI_LABEL"],
      "env.server.region": ["VITEHUB_REGION", "ENV_CLI_REGION"],
      "env.server.regionToken": undefined,
    })

    for (const text of [human.output.stdout, human.output.stderr, json.output.stdout, json.output.stderr]) {
      expect(text).not.toContain(secretValue)
      expect(text).not.toContain("process-region")
      expect(text).not.toContain("stage-region")
      expect(text).not.toContain("process-won")
    }
    expect(process.env).toEqual(before)
  }, 60_000)

  it("uses stage values when the process does not set them", async () => {
    const root = await createStageFixture()
    const { context, output } = captureContext(root, { ...process.env })
    expect(await realFeature("check").run(["--stage", "staging", "--json"], context)).toBe(1)
    const report: { entries: Array<{ path?: string, status: string }>, ok: boolean } = JSON.parse(output.stdout)
    expect(report.ok).toBe(false)
    expect(report.entries.find(entry => entry.path === "env.server.region")?.status).toBe("available")
    expect(report.entries.find(entry => entry.path === "env.server.regionToken")?.status).toBe("missing")
  }, 60_000)

  it("fails check for a stage without env files", async () => {
    const root = await createStageFixture()
    const { context, output } = captureContext(root, { ...process.env })
    expect(await realFeature("check").run(["--stage", "production"], context)).toBe(1)
    expect(output.stdout).toMatch(/apiToken\s+missing !/)
    expect(output.stdout).toContain("Server Env check failed.")
  }, 60_000)

  it("restores process env after the stage server closes", async () => {
    const root = await createStageFixture()
    const before = { ...process.env }
    const seen = await withViteStageServer(await import("vite"), {
      env: { ...process.env, ENV_CLI_REGION: "process-region" },
      rootDir: root,
      stage: "staging",
    }, async () => ({ region: process.env.ENV_CLI_REGION, token: process.env.ENV_CLI_API_TOKEN }))
    expect(seen).toEqual({ region: "process-region", token: secretValue })
    expect(process.env).toEqual(before)
  }, 60_000)
})

describe("vitehub env list --url", () => {
  it("asks the app through env.inspect and prints its report without values", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "vitehub-env-list-url-"))
    roots.push(rootDir)
    const calls: string[] = []
    const { context, output } = captureContext(rootDir)
    context.fetch = async (url, init) => {
      calls.push(`${String(url)} ${operationRpcRequest(url, init?.body).operation}`)
      return operationRpcResponse(url, { ok: true, output: { entries: [{ blocking: true, path: "env.server.apiToken", required: true, secret: true, source: "env", status: "missing" }], ok: false } })
    }
    expect(await feature("list").run(["--url", "https://app.example.com"], context)).toBe(0)
    expect(calls).toEqual(["https://app.example.com/_vitehub/rpc/env.inspect env.inspect"])
    expect(output.stdout).toContain("Server Env (app: https://app.example.com)")
    expect(output.stdout).toContain("apiToken  missing !  host env  yes       yes")
    expect(output.stdout).toContain("1 of 1 variables would make loadServerEnv() fail.")
  })

  it("asks the app through the Console after vitehub login", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "vitehub-env-list-url-"))
    roots.push(rootDir)
    const calls: string[] = []
    const { context } = captureContext(rootDir)
    context.consoleRoute = async () => ({ authorization: "Bearer vhk_secret", target: "https://console.example.com/p/a1" })
    context.fetch = async (url, init) => {
      calls.push(`${String(url)} ${operationRpcRequest(url, init?.body).operation} ${new Headers(init?.headers).get("authorization")}`)
      return operationRpcResponse(url, { ok: true, output: { entries: [], ok: true } })
    }
    expect(await feature("list").run(["--url", "https://app.example.com"], context)).toBe(0)
    expect(calls).toEqual(["https://console.example.com/p/a1/_vitehub/rpc/env.inspect env.inspect Bearer vhk_secret"])
  })

  it("refuses --stage with --url", async () => {
    const { context, output } = captureContext(process.cwd())
    expect(await feature("list").run(["--url", "https://app.example.com", "--stage", "production"], context)).toBe(1)
    expect(output.stderr).toContain("not both")
  })

  it.each([
    ["not-a-url", "must be a URL"],
    ["http://app.example.com", "must use HTTPS"],
    ["https://user:pass@app.example.com", "must not contain credentials"],
    ["https://app.example.com/?a=b", "must not contain credentials"],
    ["https://app.example.com/#fragment", "must not contain credentials"],
    ["https://app.example.com/prefix/_vitehub", "Pass --url https://app.example.com/prefix"],
  ])("rejects %s before dispatch", async (url, message) => {
    const { privateKey } = await createConsoleKeyPair()
    const { context, output } = captureContext(process.cwd(), { VITEHUB_CONSOLE_PRIVATE_KEY_TEST: privateKey })
    const fetch = vi.fn<typeof globalThis.fetch>()
    context.fetch = fetch
    expect(await feature("list").run(["--url", url], context)).toBe(1)
    expect(output.stderr).toContain(message)
    expect(fetch).not.toHaveBeenCalled()
  })
})
