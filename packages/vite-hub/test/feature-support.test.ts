import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it, vi } from "vitest"

import { VITEHUB_PREPARE } from "@vite-hub/internal/build/vite"
import type { ViteHubHost } from "@vite-hub/internal/deployment"
import { resolveDeploymentPlan } from "@vite-hub/internal/deployment"
import type { FeatureId } from "@vite-hub/internal/features"
import { featureIds, features, featureSupport } from "@vite-hub/internal/features"
import type { hubAgent } from "@vite-hub/agent/vite"
import type { hubSource } from "@vite-hub/source/vite"
import type { Plugin, PluginOption } from "vite"

import { vitehub } from "../src/index.ts"

const hosts: ViteHubHost[] = ["cloudflare", "deno", "netlify", "node", "vercel"]

const checks: Partial<Record<FeatureId, { code: string, at: "vitehub" | "config" }>> = {
  email: { at: "config", code: "VITE_HUB_R0089" },
  queue: { at: "config", code: "INTERNAL_R0002" },
  rateLimit: { at: "config", code: "INTERNAL_R0002" },
  sandbox: { at: "config", code: "INTERNAL_R0002" },
}

const ownerChecked: FeatureId[] = ["daemon", "realtime", "webhooks"]

const warned: Partial<Record<FeatureId, string>> = {
  browser: "VITE_HUB_BROWSER_PROVIDER_FROM_ENV",
}

function isCallable(value: unknown): value is CallableFunction {
  return typeof value === "function"
}

function findPlugin(plugins: PluginOption[], name: string): Plugin {
  const plugin = plugins.flat().find(candidate => candidate !== null && typeof candidate === "object" && "name" in candidate && candidate.name === name)
  if (!plugin || typeof plugin !== "object" || !("name" in plugin)) throw new TypeError(`Missing plugin ${name}.`)
  return plugin
}

function runConfigHook(plugin: Plugin, config = {}): unknown {
  const hook = plugin.config
  const handler = isCallable(hook) ? hook : hook?.handler
  if (!isCallable(handler)) throw new TypeError("Expected a callable config hook.")
  return Reflect.apply(handler, undefined, [config, { command: "build", mode: "production" }])
}

function enable(id: FeatureId): Record<string, unknown> {
  return { [id]: id === "sandbox" ? { tasks: true } : true }
}

function build(host: ViteHubHost, options: Record<string, unknown>): void {
  const plugins = vitehub({ host, ...options })
  runConfigHook(findPlugin(plugins, "vite-hub/deployment-host"))
}

async function inlineTurnHints(options: Record<string, unknown>, command: "build" | "serve" = "build"): Promise<string[]> {
  const root = await mkdtemp(join(tmpdir(), "agent-inline-turns-"))
  try {
    await mkdir(join(root, "server/agents"), { recursive: true })
    for (const name of ["support", "triage"]) {
      await writeFile(join(root, `server/agents/${name}.ts`), `import { defineAgent } from "vite-hub/agent"\nexport default defineAgent({ driver: { run: () => "done" } })\n`)
    }
    const hints: string[] = []
    const config = { command, logger: { warn: (message: string) => hints.push(message) }, root }
    const plugin = vitehub({ agent: true, workflow: true, ...options }).flat().find((candidate): candidate is Plugin => candidate !== null && typeof candidate === "object" && "name" in candidate && candidate.name === "vite-hub/agent-turn-queue")
    const hook = plugin?.configResolved
    if (hook) Reflect.apply(isCallable(hook) ? hook : hook.handler, undefined, [config])
    return hints
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
}

describe("feature catalog host checks", () => {
  it("accepts explicit Daemon opt-in and opt-out", () => {
    expect(findPlugin(vitehub({ daemon: true }), "@vite-hub/daemon/vite")).toBeDefined()
    expect(() => findPlugin(vitehub({ daemon: false }), "@vite-hub/daemon/vite")).toThrow("Missing plugin")
  })

  it("activates a suffix-only Daemon and checks its deployment host", async () => {
    const root = await mkdtemp(join(tmpdir(), "daemon-host-"))
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(root)
    try {
      await mkdir(join(root, "src"))
      await writeFile(join(root, "src/reader.daemon.ts"), "export default defineDaemon({ run() {} })\n")
      const daemon = findPlugin(vitehub({ host: "netlify" }), "@vite-hub/daemon/vite")
      await expect(runConfigHook(daemon, { root, nitro: { preset: "netlify" } })).rejects.toMatchObject({ code: "DAEMON_HOST_UNSUPPORTED" })
    }
    finally {
      cwd.mockRestore()
      await rm(root, { force: true, recursive: true })
    }
  })

  it("rejects outgoing Webhooks on Deno in the Webhooks config hook", async () => {
    const root = await mkdtemp(join(tmpdir(), "webhooks-host-"))
    try {
      await mkdir(join(root, "server/webhooks"), { recursive: true })
      await writeFile(join(root, "server/webhooks/notify.ts"), 'import { defineWebhook } from "vite-hub/webhooks"\nexport default defineWebhook({ url: "NOTIFY_WEBHOOK_URL", secret: "NOTIFY_WEBHOOK_SECRET" })\n')
      const webhooks = findPlugin(vitehub({ host: "deno", queue: true }), "@vite-hub/webhooks/vite")
      await expect(runConfigHook(webhooks, { root })).rejects.toMatchObject({ code: "WEBHOOKS_QUEUE_OFF" })
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it.each(["node", "cloudflare", "vercel"] as const)("generates the Content prewarm integration for %s", async (host) => {
    const projectRoot = await mkdtemp(join(tmpdir(), "content-prewarm-host-"))
    try {
      await mkdir(join(projectRoot, "server"))
      await writeFile(join(projectRoot, "server/content.ts"), 'import { defineContent } from "vite-hub/content"\nimport { github } from "vite-hub/source"\nexport default defineContent({ sources: { docs: github({ repo: "acme/docs" }) } })\n')
      const source = findPlugin(vitehub({ host, queue: true }), "@vite-hub/source/vite") as ReturnType<typeof hubSource>
      await source.api.prepareSources({ projectRoot })
      const webhook = await readFile(join(projectRoot, ".vitehub/content/github-webhook.mjs"), "utf8")
      const queues = await source.vitehub.queues({ projectRoot, root: projectRoot })
      if (host === "vercel") {
        expect(webhook).toContain("export default defineContentGitHubWebhookHandler(content)\n")
        expect(queues).toEqual([])
      }
      else {
        expect(webhook).toContain('useQueue("vitehub-content-prewarm").send(job)')
        expect(queues).toMatchObject([{ name: "vitehub-content-prewarm" }])
      }
    }
    finally {
      await rm(projectRoot, { recursive: true, force: true })
    }
  })

  it.each(["node", "cloudflare", "vercel", "netlify"] as const)("adds the Agent turn queue for %s", async (host) => {
    const projectRoot = await mkdtemp(join(tmpdir(), "agent-turn-queue-host-"))
    try {
      const agent = findPlugin(vitehub({ agent: host === "netlify" ? { invocations: false } : true, host, queue: true, workflow: host !== "netlify" }), "@vite-hub/agent/vite") as ReturnType<typeof hubAgent>
      const queues = await agent.vitehub?.queues?.({ projectRoot, root: projectRoot })
      expect(queues).toMatchObject(host === "vercel" || host === "netlify" ? [{ name: "vitehub/agent-turns" }] : [])
    }
    finally {
      await rm(projectRoot, { recursive: true, force: true })
    }
  })

  it("names each Agent whose turns stay inline in a Vercel production build without Queue", async () => {
    const hints = await inlineTurnHints({ host: "vercel" })

    expect(hints).toHaveLength(2)
    expect(hints[0]).toContain("VITE_HUB_AGENT_TURN_QUEUE_OFF")
    expect(hints[0]).toContain("A turn of the Agent \"support\" runs in the function that accepted it, and it stops when that function stops.")
    expect(hints[0]).toContain("Set `queue: true` in `vitehub()`, and keep the Agent Invocations in a store that all instances share.")
    expect(hints[0]).toContain("server/agents/support.ts")
    expect(hints[1]).toContain("the Agent \"triage\"")
  })

  it.each([
    ["the turn travels on the queue", { host: "vercel", queue: true }, "build"],
    ["the Agents do not run on a Workflow", { host: "vercel", workflow: false }, "build"],
    ["the host is Node", { host: "node" }, "build"],
    ["the host is Cloudflare", { host: "cloudflare" }, "build"],
    ["the dev server runs", { host: "vercel" }, "serve"],
  ] as const)("does not warn about inline turns when %s", async (_case, options, command) => {
    expect(await inlineTurnHints(options, command)).toEqual([])
  })

  it("throws the existing code for every unsupported cell of the catalog", () => {
    for (const id of featureIds) {
      for (const host of hosts) {
        if (featureSupport(id, host).level !== "unsupported" || ownerChecked.includes(id) || warned[id]) continue
        const check = checks[id]
        expect(check, `${id} on ${host} has no vitehub() check`).toBeDefined()
        expect(() => build(host, enable(id)), `${id} on ${host}`).toThrow(expect.objectContaining({ code: check?.code }))
      }
    }
  })

  it("rejects discovered Webhooks on each host without a Queue driver", async () => {
    const root = await mkdtemp(join(tmpdir(), "webhooks-host-"))
    try {
      await mkdir(join(root, "server/webhooks"), { recursive: true })
      await writeFile(join(root, "server/webhooks/notify.ts"), features.webhooks.definition!.template("notify"))
      const unsupported = hosts.filter(host => featureSupport("webhooks", host).level === "unsupported")
      expect(unsupported).toContain("deno")
      for (const host of unsupported) {
        const plugin = findPlugin(vitehub({ host, database: true, queue: true }), "@vite-hub/webhooks/vite")
        await expect(runConfigHook(plugin, { root })).rejects.toMatchObject({ code: "WEBHOOKS_QUEUE_OFF" })
      }
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("warns and keeps building Browser on a host that finds its provider at runtime", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      for (const [id, code] of Object.entries(warned) as [FeatureId, string][]) {
        for (const host of hosts) {
          warn.mockClear()
          expect(() => build(host, enable(id)), `${id} on ${host}`).not.toThrow()
          const native = featureSupport(id, host).level === "native"
          expect(warn.mock.calls.some(([message]) => String(message).includes(code)), `${id} on ${host}`).toBe(!native)
        }
      }
      vi.stubEnv("BROWSER_CDP_URL", "wss://browser.example/devtools")
      warn.mockClear()
      build("netlify", { browser: true })
      expect(warn.mock.calls.some(([message]) => String(message).includes("VITE_HUB_BROWSER_PROVIDER_FROM_ENV"))).toBe(false)
    }
    finally {
      warn.mockRestore()
      vi.unstubAllEnvs()
    }
  })

  it("builds every native cell of the checked features", () => {
    for (const id of [...Object.keys(checks), ...Object.keys(warned)] as FeatureId[]) {
      for (const host of hosts) {
        if (featureSupport(id, host).level !== "native") continue
        expect(() => build(host, enable(id)), `${id} on ${host}`).not.toThrow()
      }
    }
  })

  it("fails a production build of email: true only when the host has no Email provider", () => {
    for (const host of hosts) {
      expect(() => vitehub({ host, email: true }), host).not.toThrow()
      expect(() => build(host, { email: { driver: "resend" } }), host).not.toThrow()
      if (featureSupport("email", host).level !== "explicit") continue
      expect(() => build(host, { email: true }), host).toThrow(expect.objectContaining({ code: "VITE_HUB_R0089" }))
    }
  })

  it("names the S3 bucket option and how to disable Blob on Deno", () => {
    expect(() => build("deno", { blob: true })).toThrow(expect.objectContaining({
      code: "INTERNAL_R0002",
      fix: expect.stringMatching(/Set `blob: \{ driver: "s3", bucket: "my-bucket" \}`.*or set `blob: false`/),
    }))
  })

  it.each([{}, { blob: false }] as const)("names the Blob import to remove on Deno with %j", (options) => {
    const plugin = findPlugin(vitehub({ host: "deno", ...options }), "vite-hub/deployment-host")
    const hook = plugin.resolveId
    const handler = isCallable(hook) ? hook : hook?.handler
    if (!isCallable(handler)) throw new TypeError("Expected a callable resolveId hook.")
    expect(() => Reflect.apply(handler, undefined, ["vite-hub/blob"])).toThrow(expect.objectContaining({
      code: "INTERNAL_R0002",
      fix: expect.stringContaining("or remove the `vite-hub/blob` import"),
    }))
  })

  it("gives a fix for discovered Queue when the CLI overrides the config host", async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), "queue-host-"))
    try {
      await mkdir(join(projectRoot, "server/queues"), { recursive: true })
      await writeFile(join(projectRoot, "server/queues/welcome.ts"), "export default defineQueue({ run() {} })\n")
      const cwd = vi.spyOn(process, "cwd").mockReturnValue(projectRoot)
      vi.stubEnv("VITEHUB_HOST", "deno")
      vi.stubEnv("VITEHUB_HOST_SOURCE", "cli")
      try {
        expect(() => build("cloudflare", {})).toThrow(expect.objectContaining({
          code: "INTERNAL_R0002",
          message: expect.stringContaining('The "deno" host cannot provide `queue`'),
          fix: expect.stringContaining('Build for "cloudflare", "netlify", "node", or "vercel", or set `queue: false`.'),
        }))
        expect(() => build("cloudflare", { queue: false })).not.toThrow()
      }
      finally {
        cwd.mockRestore()
        vi.unstubAllEnvs()
      }
    }
    finally {
      await rm(projectRoot, { recursive: true, force: true })
    }
  })

  it.each([
    { host: "node", driver: "netlify" },
    { host: "netlify", driver: "vercel" },
    { host: "netlify", driver: "cloudflare" },
    { host: "deno", driver: "vercel" },
    { host: "vercel", driver: "netlify" },
    { host: "vercel", driver: "cloudflare" },
    { host: "cloudflare", driver: "vercel" },
  ] as const)("rejects queue.driver $driver on the $host host, where its Queue cannot deliver jobs", ({ host, driver }) => {
    expect(() => vitehub({ host, queue: { driver } })).toThrow(expect.objectContaining({
      code: "VITE_HUB_QUEUE_DRIVER_HOST_UNSUPPORTED",
      why: expect.stringContaining(`needs the "${driver}" host, but the host is "${host}"`),
    }))
  })

  it("builds queue: true on Netlify with the netlify driver", () => {
    expect(() => build("netlify", { queue: true })).not.toThrow()
    expect(() => build("netlify", { queue: { driver: "netlify" } })).not.toThrow()
  })

  it("tells sandbox: { tasks: true } on Netlify to choose Vercel Sandbox or a host with a default driver", () => {
    expect(() => build("netlify", { sandbox: { tasks: true } })).toThrow(expect.objectContaining({
      code: "INTERNAL_R0002",
      fix: expect.stringMatching(/Set `sandbox: \{ tasks: \{ driver: "vercel" \} \}`.*Build for "cloudflare", "node", or "vercel"/),
    }))
  })

  it("allows email: true during Nuxt type preparation on every host", () => {
    for (const host of hosts) {
      const plugins = vitehub({ host, email: true })
      expect(() => runConfigHook(findPlugin(plugins, "vite-hub/deployment-host"), { [VITEHUB_PREPARE]: true }), host).not.toThrow()
    }
  })

  it("agrees with the Deployment Plan about the services that ViteHub selects", () => {
    const services = { blob: "blob", browser: "browser", queue: "queue", rateLimit: "rateLimit", sandbox: "sandbox" } as const
    for (const host of hosts) {
      const plan = resolveDeploymentPlan(host)
      for (const [service, id] of Object.entries(services) as [keyof typeof services, FeatureId][]) {
        expect(featureSupport(id, host).level === "native", `${id} on ${host}`).toBe(plan.services[service].supported)
      }
    }
  })
})
