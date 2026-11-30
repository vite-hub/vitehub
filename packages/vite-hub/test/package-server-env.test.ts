import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { resolveConfig } from "vite"
import { afterEach, describe, expect, it } from "vitest"

import { hubBlob } from "@vite-hub/blob/vite"
import { hubDatabase } from "@vite-hub/database/vite"
import { hubEmail } from "@vite-hub/email/vite"
import { describeServerEnv } from "@vite-hub/env/server"
import { createRuntimeEnvRegistry, env, hubEnv } from "@vite-hub/env/vite"
import { forgeEnv } from "@vite-hub/internal/forge"
import { hubKV } from "@vite-hub/kv/vite"
import { hubRealtime } from "@vite-hub/realtime/vite"
import { hubSandboxTask } from "@vite-hub/sandbox/task/vite"
import { hubWorkflow } from "@vite-hub/workflow/vite"
import { forgeServerEnvPlugin } from "../src/internal/forge-server-env.ts"

import type { DeploymentEnvContext, DeploymentEnvEntry } from "@vite-hub/internal/build/deployment-plan-output"
import type { Plugin } from "vite"

type Host = Extract<DeploymentEnvContext["host"], "cloudflare" | "node" | "vercel">
interface OwnerPlugin { api: { deploymentEnv: (context: DeploymentEnvContext) => readonly DeploymentEnvEntry[] } }
interface Case {
  name: string
  host: Host
  plugin: () => Plugin & OwnerPlugin
  files?: Record<string, string>
}

const presets: Record<Host, string> = { cloudflare: "cloudflare-module", node: "node-server", vercel: "vercel" }

const cases: Case[] = [
  { name: "Email reads the Resend key from env()", host: "node", plugin: () => hubEmail({ driver: "resend", options: { apiKey: env({ secret: true, source: env.source("RESEND_API_KEY") }) } }) },
  { name: "Database reads a Turso URL and token from env()", host: "vercel", plugin: () => hubDatabase({ connection: { url: env({ source: env.source("TURSO_DATABASE_URL") }), authToken: env({ secret: true, source: env.source("TURSO_AUTH_TOKEN") }) } }) },
  { name: "KV reads the Upstash REST credentials", host: "vercel", plugin: () => hubKV({ driver: "upstash" }) },
  { name: "Blob reads the Vercel Blob token", host: "vercel", plugin: () => hubBlob({ driver: "vercel" }) },
  { name: "Blob reads the R2 credentials outside Cloudflare", host: "node", plugin: () => hubBlob({ driver: "cloudflare", bucketName: "uploads" }) },
  { name: "Realtime reads the Redis bus on Node", host: "node", plugin: () => hubRealtime({ driver: "redis" }), files: { "server/realtime/board.ts": "export default {}\n" } },
  { name: "Realtime reads a bus on Vercel", host: "vercel", plugin: () => hubRealtime(), files: { "server/realtime/board.ts": "export default {}\n" } },
  { name: "Sandbox reads the Vercel credentials outside Vercel", host: "node", plugin: () => hubSandboxTask({ driver: "vercel" }), files: { "src/build.sandbox-task.ts": "export default { handler: () => ({}) }\n" } },
  { name: "Workflow reads an OpenWorkflow Postgres URL from env()", host: "node", plugin: () => hubWorkflow({ driver: "openworkflow", postgres: { url: { kind: "env-variable", source: { kind: "env", name: "JOBS_DATABASE_URL" } } } }) },
]

function isOneSentence(description: string | undefined) {
  return typeof description === "string" && /^[A-Z].*\.$/.test(description) && !/\.\s/.test(description) && !description.includes("—") && description.length <= 100
}

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

async function serverEnvEntries(host: Host, plugins: Plugin[], files: Record<string, string> = {}) {
  const root = await mkdtemp(join(tmpdir(), "vitehub-package-server-env-"))
  roots.push(root)
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "package-server-env-fixture", private: true, type: "module" }))
  for (const [file, contents] of Object.entries(files)) {
    await mkdir(join(root, file, ".."), { recursive: true })
    await writeFile(join(root, file), contents)
  }
  const envPlugin = hubEnv()
  // SAFETY: Vite does not type framework fields such as `nitro`, which ViteHub packages read to find the host.
  const inline = { root, configFile: false, logLevel: "silent", nitro: { preset: presets[host] }, plugins: [...plugins, envPlugin as Plugin] } as Parameters<typeof resolveConfig>[0]
  const resolved = await resolveConfig(inline, "build")
  const declarations = envPlugin.api.resolveDeclarations(resolved)
  return { root, entries: describeServerEnv(createRuntimeEnvRegistry(declarations?.server)).entries }
}

describe("Server Env of the provider keys that ViteHub packages read", () => {
  it.each(cases)("$name", async ({ host, plugin, files }) => {
    const owner = plugin()
    const { entries } = await serverEnvEntries(host, [owner], files)
    const deploymentEnv: OwnerPlugin["api"]["deploymentEnv"] = owner.api.deploymentEnv
    const read = deploymentEnv({ host }).filter(entry => !entry.names.includes("VITEHUB_SECRET"))
    expect(read.length).toBeGreaterThan(0)
    const undeclared = read.flatMap(entry => entry.names).filter(name => !entries.some(declared => declared.names?.includes(name)))
    expect(undeclared).toEqual([])
    for (const entry of read) {
      const declared = entries.filter(candidate => candidate.names?.some(name => entry.names.includes(name)))
      for (const candidate of declared) expect(candidate, entry.names.join("|")).toMatchObject({ required: false, secret: entry.secret })
    }
    expect(entries.filter(entry => !isOneSentence(entry.description)).map(entry => entry.path)).toEqual([])
  })

  it("declares no Vercel credentials of the Sandbox on Vercel, where the deployment uses OIDC", async () => {
    const { entries } = await serverEnvEntries("vercel", [hubSandboxTask({ driver: "vercel" })], { "src/build.sandbox-task.ts": "export default { handler: () => ({}) }\n" })
    expect(entries.flatMap(entry => entry.names ?? [])).not.toContain("VERCEL_TOKEN")
  })

  it("declares no connection of a D1 binding on Cloudflare", async () => {
    const { entries } = await serverEnvEntries("cloudflare", [hubDatabase({ driver: "cloudflare" })])
    expect(entries).toEqual([])
  })

  it("declares the GitHub Env of useForge() when the app installs @vite-hub/forge", async () => {
    const missing = await serverEnvEntries("node", [forgeServerEnvPlugin()])
    expect(missing.entries).toEqual([])
    const { entries } = await serverEnvEntries("node", [forgeServerEnvPlugin()], { "node_modules/@vite-hub/forge/package.json": JSON.stringify({ name: "@vite-hub/forge" }) })
    for (const field of [forgeEnv.github.token, forgeEnv.github.appId, forgeEnv.github.privateKey, forgeEnv.github.baseUrl]) {
      expect(entries.find(entry => entry.names?.[0] === field.names[0])).toMatchObject({ required: false, secret: field.secret === true, description: field.description })
    }
  })

  it("keeps the declaration of the app over a package field", async () => {
    const envPlugin = hubEnv({ server: { email: { apiKey: env({ secret: true, description: "The key of the app.", source: env.source("APP_RESEND_KEY") }) } } })
    const root = await mkdtemp(join(tmpdir(), "vitehub-package-server-env-"))
    roots.push(root)
    // SAFETY: Vite does not type framework fields such as `nitro`, which ViteHub packages read to find the host.
    const inline = { root, configFile: false, logLevel: "silent", nitro: { preset: "node-server" }, plugins: [hubEmail({ driver: "resend", options: { apiKey: env({ secret: true, source: env.source("RESEND_API_KEY") }) } }), envPlugin as Plugin] } as Parameters<typeof resolveConfig>[0]
    const resolved = await resolveConfig(inline, "build")
    const entries = describeServerEnv(createRuntimeEnvRegistry(envPlugin.api.resolveDeclarations(resolved)?.server)).entries
    const apiKey = entries.filter(entry => entry.path === "env.server.email.apiKey")
    expect(apiKey).toMatchObject([{ description: "The key of the app." }])
    expect(apiKey[0]?.names).toContain("APP_RESEND_KEY")
    expect(entries.flatMap(entry => entry.names ?? [])).not.toContain("RESEND_API_KEY")
  })
})
