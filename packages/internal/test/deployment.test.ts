import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { dirname, resolve } from "node:path"

import { describe, expect, it } from "vitest"

import { finalizeDenoDeploymentOutput } from "../src/build/deno-runtime-packages.ts"
import { collectDeploymentEnv, finalizeDeploymentPlanOutput, mergeDeploymentEnv } from "../src/build/deployment-plan-output.ts"
import {
  assertDeploymentService,
  detectHost,
  findProviderHostConflict,
  hostFromNitroPreset,
  resolveBuildHost,
  resolveBuildRunner,
  resolveDeploymentPlan,
} from "../src/deployment.ts"
import { getHostingProvider } from "../src/hosting.ts"
import { readJson, tempDir, writeText } from "./support/temp.ts"

async function stagePlan(
  host: Parameters<typeof resolveDeploymentPlan>[0],
  prefix: string,
  customOutputDir?: string,
) {
  const rootDir = await tempDir(prefix)
  const plan = resolveDeploymentPlan(host)
  const outputDir = customOutputDir ? resolve(rootDir, customOutputDir) : resolve(rootDir, plan.output.directory)
  await writeText(resolve(outputDir, plan.output.entry!), "export {}\n")
  const manifestPath = resolve(outputDir, "deployment.json")
  return { manifestPath, outputDir, plan, readManifest: () => readJson(manifestPath), rootDir }
}

describe("built-in deployment plans", () => {
  it.each([
    ["aws-lambda", "aws-lambda", "node"],
    ["cloudflare", "cloudflare-module", "workerd"],
    ["netlify", "netlify", "node"],
    ["vercel", "vercel", "node"],
    ["deno", "deno-deploy", "deno"],
    ["node", "node-server", "node"],
  ] as const)(
    "resolves %s once into host, runtime, and Nitro output policy",
    (host, nitroPreset, runtime) => {
      expect(resolveDeploymentPlan(host)).toMatchObject({ host, nitroPreset, runtime })
    },
  )
  it("keeps service guarantees explicit", () => {
    expect(resolveDeploymentPlan("cloudflare").services.queue).toMatchObject({
      driver: "cloudflare",
      supported: true,
    })
    expect(resolveDeploymentPlan("node").services.queue).toEqual({
      driver: "local",
      guarantee: "single-host",
      supported: true,
    })
    expect(resolveDeploymentPlan("node").services.rateLimit).toEqual({
      driver: "memory",
      guarantee: "process-local",
      supported: true,
    })
    expect(() => assertDeploymentService(resolveDeploymentPlan("deno"), "sandbox")).toThrow(
      'The "deno" host cannot provide `sandbox`',
    )
  })
  it("says which presets provide Browser and Realtime", () => {
    const presets = ["aws-lambda", "cloudflare", "deno", "netlify", "node", "vercel"] as const
    expect(Object.fromEntries(presets.map(preset => [preset, resolveDeploymentPlan(preset).services.browser.supported]))).toEqual({
      "aws-lambda": false, cloudflare: true, deno: false, netlify: false, node: true, vercel: true,
    })
    expect(Object.fromEntries(presets.map(preset => [preset, resolveDeploymentPlan(preset).services.realtime.supported]))).toEqual({
      "aws-lambda": false, cloudflare: true, deno: false, netlify: false, node: true, vercel: true,
    })
  })
  it("keeps legacy hosting detection limited to hosted providers", () => {
    expect(
      ["cloudflare-module", "netlify", "vercel", "deno-deploy", "node-server", "aws-lambda"].map(
        getHostingProvider,
      ),
    ).toEqual(["cloudflare", "netlify", "vercel", undefined, undefined, undefined])
  })
  it("normalizes only the built-in preset families", () => {
    expect(hostFromNitroPreset("aws_lambda")).toBe("aws-lambda")
    expect(hostFromNitroPreset("aws-amplify")).toBeUndefined()
    expect(hostFromNitroPreset("cloudflare_module")).toBe("cloudflare")
    expect(hostFromNitroPreset("deno-deploy")).toBe("deno")
    expect(hostFromNitroPreset("node-server")).toBe("node")
    expect(hostFromNitroPreset("bun")).toBeUndefined()
  })
  it("detects Lambda from its function name, never from generic AWS credentials or region", () => {
    expect(detectHost({ AWS_LAMBDA_FUNCTION_NAME: "app" })).toBe("aws-lambda")
    expect(detectHost({ AWS_LAMBDA_FUNCTION_NAME: "app", NETLIFY: "true" })).toBe("netlify")
    expect(detectHost({ AWS_LAMBDA_FUNCTION_NAME: "app", VERCEL: "1" })).toBe("vercel")
    expect(detectHost({ AWS_REGION: "eu-north-1", AWS_PROFILE: "default" })).toBeUndefined()
  })
  it("finds a provider variable that names another host", () => {
    expect(findProviderHostConflict("node", { VERCEL: "1" })).toEqual({ host: "vercel", variable: "VERCEL" })
    expect(findProviderHostConflict("node", { WORKERS_CI: "1" })).toEqual({ host: "cloudflare", variable: "WORKERS_CI" })
    expect(findProviderHostConflict("vercel", { NETLIFY: "true" })).toEqual({ host: "netlify", variable: "NETLIFY" })
    expect(findProviderHostConflict("node", { DENO_DEPLOYMENT_ID: "abc" })).toEqual({ host: "deno", variable: "DENO_DEPLOYMENT_ID" })
    expect(findProviderHostConflict("vercel", { VERCEL: "1" })).toBeUndefined()
    expect(findProviderHostConflict("node", {})).toBeUndefined()
    expect(findProviderHostConflict("node", { VERCEL: " " })).toBeUndefined()
    expect(findProviderHostConflict("node", { VERCEL: "1", VITEHUB_HOST: "node" })).toBeUndefined()
    expect(findProviderHostConflict("node", { NETLIFY: "true", NITRO_PRESET: "node-server" })).toBeUndefined()
  })
  it("validates and records the whole output contract", async () => {
    for (const preset of ["aws-lambda", "cloudflare", "netlify", "vercel", "deno", "node"] as const) {
      const { plan, readManifest, rootDir } = await stagePlan(preset, "vitehub-plan-output-")
      await finalizeDeploymentPlanOutput({ plan, rootDir })
      expect(await readManifest()).toMatchObject({ host: preset, output: plan.output, runtime: plan.runtime, services: plan.services })
    }
  })
  it("validates and records a resolved custom output directory", async () => {
    const { outputDir, plan, readManifest, rootDir } = await stagePlan("node", "vitehub-plan-custom-output-", "custom-output")
    await finalizeDeploymentPlanOutput({ outputDir, plan, rootDir })
    expect((await readManifest()).output).toEqual({ ...plan.output, directory: "custom-output" })
  })
  it("reads the host entry from the resolved Nitro server directory", async () => {
    for (const host of ["cloudflare", "vercel", "node"] as const) {
      const rootDir = await tempDir("vitehub-plan-server-dir-")
      const plan = resolveDeploymentPlan(host)
      const outputDir = resolve(rootDir, "dist")
      const serverDir = resolve(outputDir, "_worker.js")
      await writeText(resolve(serverDir, "index.mjs"), "export {}\n")
      await finalizeDeploymentPlanOutput({ outputDir, plan, rootDir, serverDir })
      expect((await readJson(resolve(outputDir, "deployment.json"))).output).toEqual({ ...plan.output, directory: "dist", entry: "_worker.js/index.mjs" })
    }
  })
  it("rejects a custom Nitro server directory in the Deno packaging that runs before the manifest check", async () => {
    const rootDir = await tempDir("vitehub-plan-deno-server-dir-")
    const outputDir = resolve(rootDir, "dist")
    const serverDir = resolve(outputDir, "_worker.js")
    await writeText(resolve(serverDir, "index.mjs"), "export {}\n")

    await expect(finalizeDenoDeploymentOutput({ outputDir, rootDir, serverDir, serverPackages: { bundledPackageDirs: [], externalImports: [] } })).rejects.toMatchObject({
      code: "INTERNAL_DENO_SERVER_DIR_UNSUPPORTED",
      message: expect.stringContaining(resolve(outputDir, "server")),
    })
    expect(existsSync(resolve(outputDir, "server"))).toBe(false)
    expect(existsSync(resolve(outputDir, "deployment.json"))).toBe(false)
  })

  it("keeps the recorded entry when Nitro uses the default server directory", async () => {
    for (const host of ["cloudflare", "netlify", "vercel", "deno", "node"] as const) {
      const { outputDir, plan, readManifest, rootDir } = await stagePlan(host, "vitehub-plan-default-server-dir-")
      const nitroOutputDir = host === "netlify" ? resolve(outputDir, "v1/functions") : outputDir
      const serverDir = host === "netlify" ? resolve(nitroOutputDir, "server") : dirname(resolve(outputDir, plan.output.entry!))
      await finalizeDeploymentPlanOutput({ outputDir: nitroOutputDir, plan, rootDir, serverDir })
      expect((await readManifest()).output).toEqual(plan.output)
    }
  })
  it("records caller-resolved identity and service metadata", async () => {
    const { plan, readManifest, rootDir } = await stagePlan("node", "vitehub-plan-services-")
    const identity = { name: "example-app", source: "package.json" }
    const services = { ...plan.services, blob: { configured: true, supported: true } }
    await finalizeDeploymentPlanOutput({ identity, plan, rootDir, services })
    const manifest = await readManifest()
    expect(manifest.identity).toEqual(identity)
    expect(manifest.services).toEqual(services)
  })
  it("records Server Env names and copies no other field", async () => {
    const { manifestPath, plan, rootDir } = await stagePlan("node", "vitehub-plan-env-")
    const env = [
      { path: "env.server.token", names: ["VITEHUB_TOKEN", "VENDOR_TOKEN"], required: true, secret: true, hasDefault: false },
      { names: ["DIRECT_URL"], required: false, secret: false, hasDefault: true },
    ]
    const leaked = { ...env[0]!, value: "canary-value-91b0" }

    await finalizeDeploymentPlanOutput({ env: [leaked, env[1]!], plan, rootDir })

    const text = await readFile(manifestPath, "utf8")
    expect(JSON.parse(text).env).toEqual(env)
    expect(text).not.toContain("canary-value-91b0")
  })
  it("records the resolved envDir relative to the manifest, so the CLI reads the env files that the app reads", async () => {
    const { plan, readManifest, rootDir } = await stagePlan("node", "vitehub-plan-env-dir-")

    await finalizeDeploymentPlanOutput({ envDir: resolve(rootDir, "config"), plan, rootDir })
    expect((await readManifest()).envDir).toBe("../config")
    await finalizeDeploymentPlanOutput({ envDir: false, plan, rootDir })
    expect((await readManifest()).envDir).toBe(false)
    await finalizeDeploymentPlanOutput({ plan, rootDir })
    expect(await readManifest()).not.toHaveProperty("envDir")
  })
  it("omits env when the app has no Env plugin", async () => {
    const { plan, readManifest, rootDir } = await stagePlan("node", "vitehub-plan-no-env-")
    await finalizeDeploymentPlanOutput({ plan, rootDir })
    expect(await readManifest()).not.toHaveProperty("env")
  })
  it("collects the names that plugins contribute for the host and joins repeated names", () => {
    const hosts: string[] = []
    const plugins = [
      { name: "env", api: { deploymentEnv: () => [{ names: ["VITEHUB_SECRET"], required: false, secret: true, hasDefault: false, owners: ["env"] }] } },
      { name: "blob", api: { deploymentEnv: ({ host }: { host: string }) => {
        hosts.push(host)
        return [
          { names: ["VITEHUB_SECRET"], required: true, secret: true, hasDefault: false, owners: ["blob"] },
          { names: ["BLOB_STORE_ID", "BLOB_READ_WRITE_TOKEN"], required: true, secret: true, hasDefault: false, owners: ["blob"] },
        ]
      } } },
      { name: "no-api" },
      { name: "other-api", api: { getConfig: () => ({}) } },
      null,
    ]

    const entries = mergeDeploymentEnv(collectDeploymentEnv(plugins, { host: "vercel" }))

    expect(hosts).toEqual(["vercel"])
    expect(entries).toEqual([
      { names: ["VITEHUB_SECRET"], required: true, secret: true, hasDefault: false, owners: ["env", "blob"] },
      { names: ["BLOB_STORE_ID", "BLOB_READ_WRITE_TOKEN"], required: true, secret: true, hasDefault: false, owners: ["blob"] },
    ])
  })
  it("keeps a Server Env declaration apart from a primitive entry with the same names", () => {
    const declared = { path: "env.server.secret", names: ["VITEHUB_SECRET"], required: true, secret: true, hasDefault: false }
    const primitive = { names: ["VITEHUB_SECRET"], required: false, secret: true, hasDefault: false, owners: ["env"] }
    expect(mergeDeploymentEnv([declared, primitive])).toEqual([declared, primitive])
  })
  it("records prefixes and owners, and drops names that are not host variable names", async () => {
    const { manifestPath, plan, rootDir } = await stagePlan("node", "vitehub-plan-env-prefix-")

    await finalizeDeploymentPlanOutput({
      env: [
        { names: [], prefix: "VITEHUB_CONSOLE_KEY_", required: true, secret: false, hasDefault: false, owners: ["console"] },
        { names: ["libsql://canary-value-7c1f.turso.io"], required: true, secret: true, hasDefault: false, owners: ["database"] },
        { names: ["TURSO_AUTH_TOKEN", "canary value"], required: false, secret: true, hasDefault: false, owners: ["Database Owner"] },
      ],
      plan,
      rootDir,
    })

    const text = await readFile(manifestPath, "utf8")
    expect(JSON.parse(text).env).toEqual([
      { names: [], prefix: "VITEHUB_CONSOLE_KEY_", required: true, secret: false, hasDefault: false, owners: ["console"] },
      { names: ["TURSO_AUTH_TOKEN"], required: false, secret: true, hasDefault: false },
    ])
    expect(text).not.toContain("canary")
  })
  it("uses Netlify's deployment root above its Nitro output directory", async () => {
    const rootDir = await tempDir("vitehub-plan-netlify-v1-")
    const outputDir = resolve(rootDir, "custom-netlify", "v1", "functions")
    const plan = resolveDeploymentPlan("netlify")
    await writeText(resolve(outputDir, "server", "server.mjs"), "export {}\n")

    await finalizeDeploymentPlanOutput({ outputDir, plan, rootDir })

    const manifest = await readJson(resolve(rootDir, "custom-netlify", "deployment.json"))
    expect(manifest.output).toEqual({ ...plan.output, directory: "custom-netlify", entry: "v1/functions/server/server.mjs" })
    expect(existsSync(resolve(rootDir, "custom-netlify", "functions"))).toBe(false)
  })
})

describe("runner build", () => {
  it("reads the runner from VITEHUB_RUNNER and builds for Node", () => {
    expect(resolveBuildRunner({ VITEHUB_RUNNER: " home " })).toBe("home")
    expect(resolveBuildHost("cloudflare", { VITEHUB_RUNNER: "home" })).toBe("node")
    expect(resolveBuildRunner({ VITEHUB_RUNNER: "" })).toBeUndefined()
    expect(resolveBuildHost("cloudflare", {})).toBe("cloudflare")
  })

  it.each(["Home", "home server", "../home", "-home"])("rejects VITEHUB_RUNNER=%s", (runner) => {
    expect(() => resolveBuildRunner({ VITEHUB_RUNNER: runner })).toThrow(expect.objectContaining({ code: "INTERNAL_RUNNER_NAME_INVALID" }))
  })
})
