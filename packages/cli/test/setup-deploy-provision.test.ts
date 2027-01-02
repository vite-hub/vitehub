import { existsSync } from "node:fs"
import { join } from "node:path"
import process from "node:process"

import { describe, expect, it, onTestFinished, vi } from "vitest"

import { createBlobVercelProvisionStep } from "../../blob/src/provision.ts"
import { provisionEnv } from "../src/provision.ts"
import * as deployHost from "../src/setup/deploy/host.ts"
import { buildOutput, builtProject, expectNoLeak, fakeHosts } from "./setup-deploy-helpers.ts"
import { runSetup } from "./setup-helpers.ts"
import { runCli } from "./support/cli.ts"
import { cloudflareEnv, wranglerLogin } from "./support/host.ts"
import { readJson, readText } from "./support/temp.ts"

import type { ViteHubCliSpawn } from "@vite-hub/internal/cli"
import type { HostCliRun } from "@vite-hub/internal/host-credentials"
import type { ProvisionContext, ProvisionStep } from "@vite-hub/internal/provision"
import type { SetupDeployOutput, SetupError } from "../src/setup/index.ts"

type DeployJson = SetupDeployOutput & { error?: SetupError, rerun?: string }

const migratingDeploy = "npx wrangler d1 migrations apply DB --remote --config ./server/wrangler.json && npx wrangler deploy --config ./server/wrangler.json"

function fakeD1(events: string[] = []) {
  const databases = new Map<string, string>()
  const contexts: ProvisionContext[] = []
  const step: ProvisionStep = {
    id: "database:cloudflare-d1",
    provider: "cloudflare",
    recordedState: () => [{ category: "d1", declared: ["DB"], deleteHint: () => "" }],
    async plan(context) {
      contexts.push(context)
      if (!context.env.CLOUDFLARE_API_TOKEN || !context.env.CLOUDFLARE_ACCOUNT_ID) {
        context.logger.warn("database: skipping Cloudflare D1, missing CLOUDFLARE_ACCOUNT_ID/CLOUDFLARE_API_TOKEN.")
        context.markPlanUnchecked?.()
        return []
      }
      const existing = databases.get("my-app-db")
      return [{
        kind: "cloudflare-d1",
        name: "my-app-db",
        exists: existing !== undefined,
        apply: async () => {
          let id = existing
          if (id === undefined) {
            id = `d1-${databases.size + 1}`
            databases.set("my-app-db", id)
            events.push("provision")
          }
          return { ids: { cloudflare: { d1: { DB: id } } } }
        },
      }]
    },
  }
  return { contexts, databases, step }
}

function fakeBuild(root: string, events: string[]): ViteHubCliSpawn {
  return async (command, args) => {
    expect([command, ...args]).toEqual(["pnpm", "run", "build"])
    events.push(existsSync(join(root, ".vitehub/provision.json")) ? "build with ids" : "build without ids")
    return { exitCode: 0 }
  }
}

describe("vitehub deploy provisions the host", () => {
  it("requires consent for each preview binding and never provisions a Worker version", async () => {
    const root = await builtProject("cloudflare", {
      ".output/server/wrangler.json": JSON.stringify({
        d1_databases: [{ binding: "DB", database_id: "main", preview_database_id: "other" }],
        kv_namespaces: [{ binding: "CACHE", id: "main", preview_id: "other" }],
        r2_buckets: [{ binding: "MEDIA", bucket_name: "main", preview_bucket_name: "other" }],
        queues: { producers: [{ binding: "JOBS", queue: "jobs" }] },
      }),
    })
    const hosts = await fakeHosts(cloudflareEnv)
    const provisionSteps = vi.fn(() => [fakeD1().step])
    const run = (...args: string[]) => runSetup<DeployJson>(["deploy", "--preview", "--yes", "--json", ...args], root, hosts.env, { provisionSteps, spawn: fakeBuild(root, []) })
    const blocked = await run()
    expect(blocked.json.error?.code).toBe("SETUP_DEPLOY_PREVIEW_RESOURCES")
    const resources = ["d1:DB", "kv:CACHE", "r2:MEDIA", "queue:JOBS"]
    expect(blocked.json.previewResources).toEqual(resources.map(resource => expect.objectContaining({ resource, status: "shared" })))
    const partial = await run("--no-build", "--no-provision", "--allow-shared", "d1:DB")
    expect(partial.exitCode).toBe(3)
    expect(partial.json.error?.fix).toContain("--allow-shared kv:CACHE")
    expect(await hosts.calls()).toEqual([])
    const allowed = await run(...resources.flatMap(resource => ["--allow-shared", resource]))
    expect(allowed.exitCode, allowed.stdout).toBe(0)
    expect(allowed.json.previewResources).toEqual(blocked.json.previewResources)
    expect(provisionSteps).not.toHaveBeenCalled()
    expect(existsSync(join(root, ".vitehub/provision.json"))).toBe(false)
    expect((await hosts.calls()).map(call => call.argv.slice(0, 2))).toEqual([["versions", "upload"]])
  })

  it("compares the selected Wrangler environment with all top-level targets", async () => {
    const root = await builtProject("cloudflare", {
      ".output/server/wrangler.json": JSON.stringify({
        d1_databases: [{ binding: "DB", database_id: "main" }, { binding: "LOGS", database_id: "logs" }],
        env: { staging: { d1_databases: [{ binding: "DB", database_id: "staging" }, { binding: "OTHER", database_id: "logs" }] } },
      }),
    })
    const hosts = await fakeHosts({ ...cloudflareEnv, CLOUDFLARE_ENV: "staging" })
    const result = await runSetup<DeployJson>(["deploy", "--preview", "--no-build", "--yes", "--json"], root, hosts.env)
    expect(result.json.previewResources).toMatchObject([{ resource: "d1:DB", status: "separate" }, { resource: "d1:OTHER", status: "shared" }])
    expect(await hosts.calls()).toEqual([])
  })

  it("blocks writable Wrangler bindings outside the merge catalog", async () => {
    const root = await builtProject("cloudflare", {
      ".output/server/wrangler.json": JSON.stringify({ vectorize: [{ binding: "SEARCH", index_name: "main" }] }),
    })
    const hosts = await fakeHosts(cloudflareEnv)
    const result = await runSetup<DeployJson>(["deploy", "--preview", "--no-build", "--yes", "--json"], root, hosts.env)
    expect(result.json.error?.code).toBe("SETUP_DEPLOY_PREVIEW_RESOURCES")
    expect(result.json.previewResources).toMatchObject([{ resource: "vectorize:SEARCH", status: "unverified" }])
    expect(await hosts.calls()).toEqual([])
  })

  it("checks R2 signing credentials even when the native binding is separate", async () => {
    const env = ["R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"].map(name => ({ names: [name], owners: ["blob"], required: false, secret: true }))
    const root = await builtProject("cloudflare", {
      ".output/deployment.json": JSON.stringify({ host: "cloudflare", identity: { name: "my-app" }, env }),
      ".output/server/wrangler.json": JSON.stringify({
        r2_buckets: [{ binding: "MEDIA", bucket_name: "production" }],
        env: { staging: { r2_buckets: [{ binding: "MEDIA", bucket_name: "staging" }] } },
      }),
    })
    const hosts = await fakeHosts({ ...cloudflareEnv, CLOUDFLARE_ENV: "staging", R2_ACCESS_KEY_ID: "signing-key", R2_SECRET_ACCESS_KEY: "signing-secret" })
    const result = await runSetup<DeployJson>(["deploy", "--preview", "--no-build", "--yes", "--json"], root, hosts.env)
    expect(result.json.error?.code).toBe("SETUP_DEPLOY_PREVIEW_RESOURCES")
    expect(result.json.previewResources).toMatchObject([
      { resource: "r2:MEDIA", status: "separate" },
      { resource: "blob:R2_ACCESS_KEY_ID", status: "unverified" },
      { resource: "blob:R2_SECRET_ACCESS_KEY", status: "unverified" },
    ])
    expect(await hosts.calls()).toEqual([])
    expectNoLeak([], result.stdout + result.stderr, ["signing-key", "signing-secret"])
  })

  it("refuses named-image Containers before host writes even with consent", async () => {
    const root = await builtProject("cloudflare", {
      ".output/server/wrangler.json": JSON.stringify({
        containers: [{ class_name: "JobRunner", image: "registry.example/jobs:1" }],
        durable_objects: { bindings: [{ name: "JOBS", class_name: "JobRunner" }] },
        migrations: [{ tag: "v1", new_sqlite_classes: ["JobRunner"] }],
      }),
    })
    const hosts = await fakeHosts(cloudflareEnv)
    const result = await runSetup<DeployJson>(["deploy", "--preview", "--no-build", "--no-provision", "--yes", "--json", "--allow-shared", "containers:JobRunner", "--allow-shared", "durable_objects:JOBS"], root, hosts.env)
    expect(result.json.error?.code).toBe("SETUP_DEPLOY_PREVIEW_CONTAINERS")
    expect(await hosts.calls()).toEqual([])
  })

  it.each(["federated_credentials", "oidc_tokens"])("refuses a preview upload with %s before host writes, and still deploys to production", async (section) => {
    const oidc = { [section]: [{ binding: "CLAUDE" }] }
    for (const [config, env] of [[oidc, {}], [{ env: { staging: oidc } }, { CLOUDFLARE_ENV: "staging" }]] as const) {
      const root = await builtProject("cloudflare", { ".output/server/wrangler.json": JSON.stringify({ name: "my-app", main: "index.mjs", ...config }) })
      const preview = await fakeHosts({ ...cloudflareEnv, ...env })
      const rejected = await runSetup<DeployJson>(["deploy", "--preview", "--no-build", "--no-provision", "--yes", "--json", "--allow-shared", `${section}:CLAUDE`], root, preview.env)
      expect(rejected.json.error).toMatchObject({ code: "SETUP_DEPLOY_PREVIEW_OIDC_BINDINGS", why: expect.stringContaining("CLAUDE") })
      expect(await preview.calls()).toEqual([])

      const production = await fakeHosts({ ...cloudflareEnv, ...env })
      const deployed = await runSetup<DeployJson>(["deploy", "--no-build", "--no-provision", "--yes", "--json"], root, production.env)
      expect(deployed.exitCode, deployed.stdout + deployed.stderr).toBe(0)
      expect((await production.calls()).map(call => call.argv[0])).toEqual(["deploy"])
    }
  })

  it("refuses a preview when `previews` lacks an OIDC binding, and names only the missing ones", async () => {
    const worker = { name: "my-app", main: "index.mjs", federated_credentials: [{ binding: "CLAUDE" }], oidc_tokens: [{ binding: "TOKEN" }] }
    for (const previews of [{ federated_credentials: [{ binding: "CLAUDE" }] }, { oidc_tokens: [{ binding: "CLAUDE" }, { binding: "TOKEN" }] }]) {
      const root = await builtProject("cloudflare", { ".output/server/wrangler.json": JSON.stringify({ ...worker, previews }) })
      const hosts = await fakeHosts(cloudflareEnv)
      const result = await runSetup<DeployJson>(["deploy", "--preview", "--no-build", "--no-provision", "--yes", "--json"], root, hosts.env)
      const missing = "federated_credentials" in previews ? "oidc_tokens.TOKEN" : "federated_credentials.CLAUDE"
      expect(result.json.error).toMatchObject({ code: "SETUP_DEPLOY_PREVIEW_OIDC_BINDINGS", why: expect.stringContaining(`declare ${missing}. Nothing`) })
      expect(await hosts.calls()).toEqual([])
    }
  })

  describe("a Worker with OIDC bindings that `previews` declares", () => {
    const claude = { binding: "CLAUDE", provider: "anthropic", organization_id: "org-1", federation_rule_id: "rule-1" }
    const token = { binding: "TOKEN", audience: "https://api.example.com" }
    const worker = { name: "my-app", main: "index.mjs", federated_credentials: [claude], oidc_tokens: [token], kv_namespaces: [{ binding: "CACHE", id: "main-kv" }] }
    const previewsWith = (kv: Record<string, unknown>) => ({ federated_credentials: [claude], oidc_tokens: [token], kv_namespaces: [{ binding: "CACHE", ...kv }] })
    const staging = { ...worker, kv_namespaces: [{ binding: "CACHE", id: "staging-kv" }] }
    const allow = ["--allow-shared", "federated_credentials:CLAUDE", "--allow-shared", "oidc_tokens:TOKEN"]
    const scopes = [
      { name: "top level", config: (previews: object) => ({ ...worker, previews }), env: {} },
      { name: "a named environment that inherits `previews`", config: (previews: object) => ({ ...worker, previews, env: { staging } }), env: { CLOUDFLARE_ENV: "staging" } },
      { name: "a named environment with its own `previews`", config: (previews: object) => ({ ...worker, env: { staging: { ...staging, previews } } }), env: { CLOUDFLARE_ENV: "staging" } },
    ]

    it.each(scopes)("deploys with `wrangler preview` at $name and returns its URL", async ({ config, env }) => {
      const root = await builtProject("cloudflare", { ".output/server/wrangler.json": JSON.stringify(config(previewsWith({ id: "preview-kv" }))) })
      const hosts = await fakeHosts({ ...cloudflareEnv, ...env })
      const result = await runSetup<DeployJson>(["deploy", "--preview", "--no-build", "--no-provision", "--yes", "--json", ...allow], root, hosts.env)
      expect(result.exitCode, result.stdout + result.stderr).toBe(0)
      expect(result.json).toMatchObject({ url: "https://d1-my-app.example.workers.dev", deploymentId: "deployment-1" })
      expect(result.json.previewResources).toMatchObject([
        { resource: "kv:CACHE", status: "separate" },
        { resource: "federated_credentials:CLAUDE", status: "unverified" },
        { resource: "oidc_tokens:TOKEN", status: "unverified" },
      ])
      expect((await hosts.calls()).map(call => call.argv)).toEqual([["preview", "--ignore-base-config", "--no-experimental-provision", "--config", "./server/wrangler.json"]])
    })

    it.each(scopes)("treats a `previews` binding to a production target as shared at $name", async ({ config, env }) => {
      for (const id of env.CLOUDFLARE_ENV ? ["main-kv", "staging-kv"] : ["main-kv"]) {
        const root = await builtProject("cloudflare", { ".output/server/wrangler.json": JSON.stringify(config(previewsWith({ id }))) })
        const hosts = await fakeHosts({ ...cloudflareEnv, ...env })
        const result = await runSetup<DeployJson>(["deploy", "--preview", "--no-build", "--no-provision", "--yes", "--json", ...allow], root, hosts.env)
        expect(result.json.error?.code).toBe("SETUP_DEPLOY_PREVIEW_RESOURCES")
        expect(result.json.previewResources).toContainEqual(expect.objectContaining({ resource: "kv:CACHE", status: "shared" }))
        expect(await hosts.calls()).toEqual([])
      }
    })

    it("refuses Containers and D1 bindings without IDs under `previews`", async () => {
      const cases = [
        { previews: { ...previewsWith({ id: "preview-kv" }), containers: [{ class_name: "JobRunner", image: "registry.example/jobs:1" }] }, code: "SETUP_DEPLOY_PREVIEW_CONTAINERS" },
        { previews: { ...previewsWith({ id: "preview-kv" }), d1_databases: [{ binding: "DB", database_name: "preview-db" }] }, code: "SETUP_DEPLOY_D1_DATABASE_ID_MISSING" },
      ]
      for (const { previews, code } of cases) {
        const root = await builtProject("cloudflare", { ".output/server/wrangler.json": JSON.stringify({ ...worker, previews }) })
        const hosts = await fakeHosts(cloudflareEnv)
        const result = await runSetup<DeployJson>(["deploy", "--preview", "--no-build", "--no-provision", "--yes", "--json", ...allow], root, hosts.env)
        expect(result.json.error?.code).toBe(code)
        expect(await hosts.calls()).toEqual([])
      }
    })

    it("keeps `wrangler versions upload` for a Worker without OIDC bindings and `wrangler deploy` for production", async () => {
      const { federated_credentials: _claude, oidc_tokens: _token, ...plain } = worker
      const previews = { kv_namespaces: [{ binding: "CACHE", id: "preview-kv" }], containers: [{ class_name: "JobRunner", image: "registry.example/jobs:1" }] }
      const root = await builtProject("cloudflare", { ".output/server/wrangler.json": JSON.stringify({ ...plain, previews }) })
      const preview = await fakeHosts(cloudflareEnv)
      const uploaded = await runSetup<DeployJson>(["deploy", "--preview", "--no-build", "--no-provision", "--yes", "--json", "--allow-shared", "kv:CACHE"], root, preview.env)
      expect(uploaded.exitCode, uploaded.stdout + uploaded.stderr).toBe(0)
      expect((await preview.calls()).map(call => call.argv.slice(0, 2))).toEqual([["versions", "upload"]])

      const oidc = await builtProject("cloudflare", { ".output/server/wrangler.json": JSON.stringify({ ...worker, previews: previewsWith({ id: "preview-kv" }) }) })
      const production = await fakeHosts(cloudflareEnv)
      const deployed = await runSetup<DeployJson>(["deploy", "--no-build", "--no-provision", "--yes", "--json"], oidc, production.env)
      expect(deployed.exitCode, deployed.stdout + deployed.stderr).toBe(0)
      expect((await production.calls()).map(call => call.argv[0])).toEqual(["deploy"])
    })
  })

  it.each(["shared", "separate", "unverified"])("handles a %s Netlify Blob target without env entries", async (status) => {
    const legacy = status === "unverified"
    const resource = legacy ? "blob:netlify" : "blob:netlify:default"
    const root = await builtProject("netlify", {
      ".netlify/deployment.json": JSON.stringify({ host: "netlify", identity: { name: "my-app" }, ...(legacy ? {} : { writeTargets: [{ resource, status, reason: "Netlify Blob scope" }] }) }),
    })
    const hosts = await fakeHosts({ NETLIFY_AUTH_TOKEN: "netlify-token-1" })
    const result = await runSetup<DeployJson>(["deploy", "--preview", "--no-build", "--yes", "--json"], root, hosts.env)
    expect(result.json.previewResources).toMatchObject([{ resource, status }])
    expect(result.exitCode, result.stdout + result.stderr).toBe(status === "separate" ? 0 : 3)
    expect((await hosts.calls()).map(call => call.argv[0])).toEqual(status === "separate" ? ["deploy"] : [])
  })

  it.each([false, true])("ignores Vercel Queue's region but checks a Postgres queue URL (present: %s)", async (postgres) => {
    const env = [{ names: ["QUEUE_REGION"], owners: ["queue"], required: false }, ...(postgres ? [{ names: ["QUEUE_POSTGRES_URL"], owners: ["queue"], required: true, secret: true }] : [])]
    const root = await builtProject("vercel", {
      ".vercel/output/deployment.json": JSON.stringify({ host: "vercel", identity: { name: "my-app" }, env }),
    })
    const hosts = await fakeHosts({ VERCEL_TOKEN: "vercel-token-1", VERCEL_PROJECT_ID: "prj_env" })
    const result = await runSetup<DeployJson>(["deploy", "--preview", "--no-build", "--yes", "--json"], root, hosts.env)
    expect(result.exitCode, result.stdout + result.stderr).toBe(postgres ? 3 : 0)
    expect(result.json.previewResources).toMatchObject(postgres ? [{ resource: "queue:QUEUE_POSTGRES_URL", status: "unverified" }] : [])
  })

  it("blocks unverified Vercel Blob and database writes before it can connect a store or set env", async () => {
    const env = [{ owners: ["blob"], names: ["BLOB_STORE_ID", "BLOB_READ_WRITE_TOKEN"] }, { owners: ["database"], names: ["DB_URL"] }]
    const root = await builtProject("vercel", {
      ".vercel/output/deployment.json": JSON.stringify({ host: "vercel", identity: { name: "my-app" }, env }),
    })
    const hosts = await fakeHosts({ VERCEL_TOKEN: "vercel-token-1", VERCEL_PROJECT_ID: "prj_env", BLOB_READ_WRITE_TOKEN: "private-token", DB_URL: "private-url" })
    const fetch = vi.fn<typeof globalThis.fetch>()
    const result = await runSetup<DeployJson>(["deploy", "--preview", "--yes", "--json"], root, hosts.env, {
      fetch, provisionSteps: () => [createBlobVercelProvisionStep(() => ({ driver: "vercel", access: "public" }))], spawn: fakeBuild(root, []),
    })
    expect(result.json.previewResources).toMatchObject([{ resource: "blob:BLOB_STORE_ID", status: "unverified" }, { resource: "database:DB_URL", status: "unverified" }])
    expect(fetch).not.toHaveBeenCalled()
    expect(await hosts.calls()).toEqual([])
    expectNoLeak([], result.stdout + result.stderr, ["private-token", "private-url"])
  })

  it("creates the missing resources, then builds, migrates, and deploys", async () => {
    const root = await builtProject("cloudflare", buildOutput("cloudflare", migratingDeploy))
    const hosts = await fakeHosts(cloudflareEnv)
    const events: string[] = []
    const d1 = fakeD1(events)
    const provisionSteps = vi.fn(() => [d1.step])
    const result = await runSetup<DeployJson>(["deploy", "--yes", "--json"], root, hosts.env, { provisionSteps, spawn: fakeBuild(root, events) })

    expect(result.exitCode, result.stdout + result.stderr).toBe(0)
    expect(provisionSteps).toHaveBeenCalledOnce()
    expect(events).toEqual(["provision", "build with ids"])
    expect((await hosts.calls()).map(call => call.argv.slice(0, 2))).toEqual([["d1", "migrations"], ["deploy", "--config"]])
    expect(result.json.provision).toEqual({
      changed: [{ kind: "cloudflare-d1", name: "my-app-db", status: "create", step: "database:cloudflare-d1" }],
      ids: { d1: { DB: "d1-1" } },
    })
    expect(await readJson(root, ".vitehub/provision.json")).toEqual({ cloudflare: { d1: { DB: "d1-1" } } })
  })

  it("creates nothing when package.json has no build script", async () => {
    const root = await builtProject("cloudflare", { "package.json": JSON.stringify({ name: "my-app", packageManager: "pnpm@10.0.0", type: "module" }) })
    const hosts = await fakeHosts(cloudflareEnv)
    const events: string[] = []
    const d1 = fakeD1(events)
    const result = await runSetup<DeployJson>(["deploy", "--yes", "--json"], root, hosts.env, { provisionSteps: () => [d1.step], spawn: fakeBuild(root, events) })

    expect(result.json.error?.code).toBe("SETUP_DEPLOY_BUILD_FAILED")
    expect(events).toEqual([])
    expect(d1.databases.size).toBe(0)
    expect(existsSync(join(root, ".vitehub/provision.json"))).toBe(false)
    expect(await hosts.calls()).toEqual([])
  })

  it("creates nothing on the second deploy", async () => {
    const root = await builtProject("cloudflare")
    const hosts = await fakeHosts(cloudflareEnv)
    const events: string[] = []
    const d1 = fakeD1(events)
    const options = { provisionSteps: () => [d1.step], spawn: fakeBuild(root, events) }
    expect((await runSetup(["deploy", "--yes", "--json"], root, hosts.env, options)).exitCode).toBe(0)
    const state = await readText(root, ".vitehub/provision.json")

    const second = await runSetup<DeployJson>(["deploy", "--yes"], root, hosts.env, options)
    expect(second.exitCode, second.stdout + second.stderr).toBe(0)
    expect(second.stdout).not.toContain("Provision on")
    expect(d1.databases.size).toBe(1)
    expect(events).toEqual(["provision", "build with ids", "build with ids"])
    expect(await readText(root, ".vitehub/provision.json")).toBe(state)
    expect((await hosts.state()).deploys).toBe(2)

    const json = await runSetup<DeployJson>(["deploy", "--yes", "--json"], root, hosts.env, options)
    expect(json.json.provision).toEqual({ changed: [], ids: { d1: { DB: "d1-1" } } })
  })

  it("prints what it creates", async () => {
    const root = await builtProject("cloudflare")
    const hosts = await fakeHosts(cloudflareEnv)
    const result = await runSetup(["deploy", "--yes"], root, hosts.env, { provisionSteps: () => [fakeD1().step], spawn: fakeBuild(root, []) })

    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.stdout).toContain("Provision on cloudflare:\ncreate\tcloudflare-d1\tmy-app-db\n")
    expect(result.stdout).toContain("Provisioned 1 resource on cloudflare. Ids are in .vitehub/provision.json.\n")
  })

  it("prints the path of the Provision State file under the config root of a Nuxt app", async () => {
    const root = await builtProject("cloudflare")
    const hosts = await fakeHosts(cloudflareEnv)
    const result = await runSetup(["deploy", "--yes"], root, hosts.env, { provisionRoot: join(root, "app"), provisionSteps: () => [fakeD1().step], spawn: fakeBuild(root, []) })

    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.stdout).toContain("Provisioned 1 resource on cloudflare. Ids are in app/.vitehub/provision.json.\n")
    expect(await readJson(root, "app/.vitehub/provision.json")).toEqual({ cloudflare: { d1: { DB: "d1-1" } } })
  })

  it("skips provision with --no-provision", async () => {
    const root = await builtProject("cloudflare")
    const hosts = await fakeHosts(cloudflareEnv)
    const provisionSteps = vi.fn(() => [fakeD1().step])
    const result = await runSetup<DeployJson>(["deploy", "--no-provision", "--yes", "--json"], root, hosts.env, { provisionSteps, spawn: fakeBuild(root, []) })

    expect(result.exitCode, result.stdout + result.stderr).toBe(0)
    expect(provisionSteps).not.toHaveBeenCalled()
    expect(result.json.provision).toBeUndefined()
    expect(existsSync(join(root, ".vitehub/provision.json"))).toBe(false)
    expect((await hosts.state()).deploys).toBe(1)
  })

  it("gives provision the token and account of a wrangler login", async () => {
    const root = await builtProject("cloudflare")
    const hosts = await fakeHosts()
    const d1 = fakeD1()
    const result = await runSetup<DeployJson>(["deploy", "--yes", "--json"], root, hosts.env, {
      provisionSteps: () => [d1.step],
      runHostCli: wranglerLogin([{ id: "acc-login", name: "Mine" }]).run,
      spawn: fakeBuild(root, []),
    })

    expect(result.exitCode, result.stdout + result.stderr).toBe(0)
    expect(d1.contexts.map(context => [context.env.CLOUDFLARE_API_TOKEN, context.env.CLOUDFLARE_ACCOUNT_ID])).toEqual([["wrangler-login-token", "acc-login"]])
    expect(result.json.provision?.ids).toEqual({ d1: { DB: "d1-1" } })
    expectNoLeak(await hosts.calls(), result.stdout + result.stderr, ["wrangler-login-token"])
  })

  it("takes the account of the link when the wrangler login has several", async () => {
    const link = { default: "cloudflare", schemaVersion: 2, targets: { cloudflare: { account: { id: "acc-linked" }, linkedAt: "", project: { name: "my-app" }, verified: true } } }
    const root = await builtProject("cloudflare", { ".vitehub/link.json": JSON.stringify(link) })
    const hosts = await fakeHosts()
    const d1 = fakeD1()
    const runHostCli = wranglerLogin([{ id: "acc-a", name: "A" }, { id: "acc-b", name: "B" }]).run
    const result = await runSetup(["deploy", "--yes", "--json"], root, hosts.env, { provisionSteps: () => [d1.step], runHostCli, spawn: fakeBuild(root, []) })

    expect(result.exitCode, result.stdout + result.stderr).toBe(0)
    expect(d1.contexts[0]!.env.CLOUDFLARE_ACCOUNT_ID).toBe("acc-linked")
  })

  it("reports a timed out account lookup when deploy needs the account", async () => {
    const root = await builtProject("cloudflare")
    const hosts = await fakeHosts()
    const result = await runSetup<DeployJson>(["deploy", "--yes", "--json"], root, hosts.env, {
      provisionSteps: () => [fakeD1().step],
      runHostCli: async (_, args) => args.includes("whoami")
        ? { exitCode: null, timedOut: true, stdout: "" }
        : { exitCode: 0, stdout: JSON.stringify({ type: "oauth", token: "login-token" }) },
    })

    expect(result.exitCode).toBe(1)
    expect(result.json.error?.code).toBe("SETUP_ACCOUNT_TIMEOUT")
    expect(await hosts.calls()).toEqual([])
  })

  it("fails before any deploy write when the login cannot provision", async () => {
    const root = await builtProject("cloudflare")
    const hosts = await fakeHosts()
    const events: string[] = []
    const d1 = fakeD1(events)
    const runHostCli = wranglerLogin([{ id: "acc-a", name: "A" }, { id: "acc-b", name: "B" }]).run
    const result = await runSetup<DeployJson>(["deploy", "--yes", "--json"], root, hosts.env, { provisionSteps: () => [d1.step], runHostCli, spawn: fakeBuild(root, events) })

    expect(result.exitCode).toBe(2)
    expect(result.json.error?.code).toBe("SETUP_DEPLOY_PROVISION_UNCHECKED")
    expect(result.json.error?.why).toContain("Set CLOUDFLARE_ACCOUNT_ID, or run `vitehub link --host cloudflare --account <id>`.")
    expect(result.json.rerun).toBe("vitehub deploy --no-provision --yes --json")
    expect(events).toEqual([])
    expect(await hosts.calls()).toEqual([])
    expect(existsSync(join(root, ".vitehub/provision.json"))).toBe(false)
  })

  it("asks for VERCEL_TOKEN when only a vercel login is saved", async () => {
    const root = await builtProject("vercel")
    const hosts = await fakeHosts()
    const blob: ProvisionStep = {
      id: "blob:vercel-blob",
      provider: "vercel",
      async plan(context) {
        if (!context.env.VERCEL_TOKEN) {
          context.logger.warn("blob: skipping Vercel Blob, missing VERCEL_TOKEN/VERCEL_PROJECT_ID.")
          context.markPlanUnchecked?.()
        }
        return []
      },
    }
    const runHostCli: HostCliRun = async () => ({ exitCode: 0, stdout: "saved-user\n" })
    const result = await runSetup<DeployJson>(["deploy", "--yes", "--json"], root, hosts.env, { provisionSteps: () => [blob], runHostCli, spawn: fakeBuild(root, []) })

    expect(result.exitCode).toBe(2)
    expect(result.json.error?.code).toBe("SETUP_DEPLOY_PROVISION_UNCHECKED")
    expect(result.json.error?.why).toContain("A saved `vercel login` cannot create Vercel resources. Set VERCEL_TOKEN")
    expect(await hosts.calls()).toEqual([])
  })

  it.each([
    ["folder link", "folder", false],
    ["environment", "env", false],
    ["ViteHub link", "link", true],
    ["name-only ViteHub link matching the folder", "folder", true],
  ])("uses the %s Vercel target for Blob, Env, and upload", async (target, source, hasViteHubLink) => {
    const root = await builtProject("vercel", {
      ".vercel/project.json": JSON.stringify({ orgId: "team_folder", projectId: "prj_folder", projectName: "storefront" }),
      ".vercel/output/deployment.json": JSON.stringify({ host: "vercel", identity: { name: "my-app", source: "package" }, env: [{ names: ["API_KEY"], required: true, secret: true }] }),
      "client/index.html": "<h1>app</h1>",
      ...(source === "link" ? { ".vitehub/link.json": JSON.stringify({ schemaVersion: 1, host: "vercel", account: { id: "team_link" }, project: { id: "prj_link", name: "shop" }, verified: true, linkedAt: "" }) } : {}),
      ...(target.startsWith("name-only") ? { ".vitehub/link.json": JSON.stringify({ schemaVersion: 1, host: "vercel", project: { name: "storefront" }, verified: false, linkedAt: "" }) } : {}),
    })
    const hosts = await fakeHosts({ VERCEL_TOKEN: "vercel-token-1", API_KEY: "test-key", ...(source === "folder" ? {} : { VERCEL_PROJECT_ID: "prj_env", VERCEL_TEAM_ID: "team_env" }) })
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      expect(url.searchParams.get("teamId")).toBe(`team_${source}`)
      if (url.pathname === "/v1/storage/stores/store_1/connections") {
        expect(init?.method).toBe("POST")
        expect(JSON.parse(String(init?.body))).toMatchObject({ projectId: `prj_${source}` })
        return Response.json({}, { status: 201 })
      }
      if (url.pathname === "/storage/stores/store_1") return Response.json({ store: { projectsMetadata: [] } })
      expect(url.pathname).toBe("/v1/storage/stores")
      return Response.json({ stores: [{ id: "store_1", type: "blob" }] })
    }
    const calls: (readonly string[])[] = []
    const runner = vi.spyOn(deployHost, "createDeployRun").mockReturnValue(async (command, args, options) => {
      if (command === "git") return { exitCode: 1, stdout: "", stderr: "" }
      expect(options.cwd).toBe(root)
      expect(options.env.VERCEL_PROJECT_ID).toBeUndefined()
      calls.push(args)
      const stdout = args[1] === "ls" ? JSON.stringify({ envs: [] }) : JSON.stringify({ url: "https://storefront.example" })
      return { exitCode: 0, stdout, stderr: "" }
    })
    onTestFinished(() => runner.mockRestore())
    const result = await runSetup<DeployJson>(["deploy", "--host", "vercel", "--yes", "--json"], root, hosts.env, {
      fetch,
      provisionRoot: join(root, "client"),
      provisionSteps: () => [createBlobVercelProvisionStep(() => ({ driver: "vercel", access: "public" }))],
      spawn: fakeBuild(root, []),
    })
    expect(result.exitCode, JSON.stringify(result.json) + result.stderr).toBe(0)
    expect(result.stderr.includes("the link wins")).toBe(hasViteHubLink)
    expect(result.json.provision?.changed).toEqual([expect.objectContaining({ kind: "vercel-blob-store" })])
    expect(calls.map(call => call.slice(0, 2))).toEqual([["env", "ls"], ["env", "add"], ["deploy", "--prebuilt"]])
    for (const call of calls) {
      expect(call).toEqual(expect.arrayContaining(["--project", `prj_${source}`, "--scope", `team_${source}`]))
      expect(call).not.toContain("--create-if-missing")
    }
  })

  it("does not create resources for an output built without their ids", async () => {
    const root = await builtProject("cloudflare")
    const hosts = await fakeHosts(cloudflareEnv)
    const d1 = fakeD1()
    const result = await runSetup<DeployJson>(["deploy", "--no-build", "--yes", "--json"], root, hosts.env, { provisionSteps: () => [d1.step] })

    expect(result.exitCode).toBe(3)
    expect(result.json.error?.code).toBe("SETUP_DEPLOY_PROVISION_NEEDS_BUILD")
    expect(d1.databases.size).toBe(0)
    expect(await hosts.calls()).toEqual([])
  })

  it("loads the Provision Steps and project env without replacing deploy credentials", async () => {
    const root = await builtProject("cloudflare", { ".env": "TEST_PROJECT_D1_ID=preview-id\n" })
    const hosts = await fakeHosts(cloudflareEnv)
    const d1 = fakeD1()
    const step: ProvisionStep = {
      ...d1.step,
      hasResources: ({ env }) => env.TEST_PROJECT_D1_ID === "preview-id",
      recordedState: () => [],
    }
    const hostsSeen: Array<[string | undefined, string | undefined, string]> = []
    const loadConfig = vi.fn(async (_root: string, command: "build" | "serve") => {
      hostsSeen.push([process.env.VITEHUB_HOST, process.env.VITEHUB_HOST_SOURCE, command])
      process.loadEnvFile(join(root, ".env"))
      process.env.CLOUDFLARE_ACCOUNT_ID = "discovery-account"
      process.env.CLOUDFLARE_API_TOKEN = "discovery-token"
      return { plugins: [{ vitehub: { cli: { namespaces: [], provision: [step] } } }], root, vitehubConfigResolved: true as const }
    })
    const { exitCode, stdout } = await runCli({
      args: ["deploy", "--host", "cloudflare", "--yes", "--json"],
      cwd: root,
      env: hosts.env,
      loadConfig,
      spawn: fakeBuild(root, []),
    })

    expect(exitCode, stdout).toBe(0)
    expect(hostsSeen).toEqual([["cloudflare", "cli", "build"]])
    expect(d1.contexts[0]?.env).toMatchObject({ ...cloudflareEnv, TEST_PROJECT_D1_ID: "preview-id" })
    expect((JSON.parse(stdout) as DeployJson).provision?.ids).toEqual({ d1: { DB: "d1-1" } })
  })
})

describe("linked deploy provision scope", () => {
  it("uses the linked Cloudflare account instead of the environment account", () => {
    expect(provisionEnv({ CLOUDFLARE_ACCOUNT_ID: "env" }, { ok: true, host: "cloudflare", source: "env", token: "token", accountId: "env" }, { accountId: "link" }).CLOUDFLARE_ACCOUNT_ID).toBe("link")
  })

  it.each(["team_link", "user_link"])("uses the linked Vercel project and owner %s", (accountId) => {
    const env = provisionEnv({ VERCEL_TEAM_ID: "team_env", VERCEL_ORG_ID: "team_env", VERCEL_PROJECT_ID: "prj_env" }, { ok: true, host: "vercel", source: "env", token: "token", teamId: "team_env" }, { accountId, projectId: "prj_link" })
    expect(env.VERCEL_PROJECT_ID).toBe("prj_link")
    expect(env.VERCEL_TEAM_ID).toBe(accountId.startsWith("team_") ? accountId : undefined)
    expect(env.VERCEL_ORG_ID).toBeUndefined()
  })
})
