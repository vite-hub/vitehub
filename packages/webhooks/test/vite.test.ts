import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { VITEHUB_ENV_SERVER, VITEHUB_PROJECT_ROOT } from "@vite-hub/internal/build/vite"
import { features } from "@vite-hub/internal/features"

import { defineWebhook } from "../src/define.ts"
import { hubWebhooks, readWebhookVariableNames, webhooksDevelopmentKeyFile, webhooksGeneratedFiles } from "../src/vite.ts"

import type { HubWebhooksOptions } from "../src/vite.ts"

const roots: string[] = []
const sendPlugin = { name: "fixture-send", vitehub: { webhooks: { memberEndpoints: true, reason: "Sends waiting comments to each member's agent." } } }

it("generates valid webhook variables for a digit-leading starter name", () => {
  const starter = features.webhooks.definition!.template("2fa")
  const { url, secret } = readWebhookVariableNames(starter)
  expect(url).toBe("_2FA_WEBHOOK_URL")
  expect(secret).toBe("_2FA_WEBHOOK_SECRET")
  expect(() => defineWebhook({ url: url!, secret: secret! })).not.toThrow()
})

afterEach(async () => {
  delete process.env.VITEHUB_WEBHOOKS_KEY
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

async function project(files: Record<string, string> = {}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vitehub-webhooks-vite-"))
  roots.push(root)
  for (const [file, content] of Object.entries(files)) {
    await mkdir(join(root, file, ".."), { recursive: true })
    await writeFile(join(root, file), content)
  }
  return root
}

async function configure(root: string, options: HubWebhooksOptions, plugins: unknown[], command: "build" | "serve" = "build") {
  const plugin = hubWebhooks(options)
  const config: Record<PropertyKey, unknown> = { root, plugins: [plugin, [plugins]] }
  Reflect.set(config, VITEHUB_PROJECT_ROOT, root)
  const hook = plugin.config
  if (typeof hook !== "object" || hook === null) throw new TypeError("Expected an object hook.")
  await Reflect.apply(hook.handler, undefined, [config, { command, mode: command === "serve" ? "development" : "production" }])
  return { plugin, config }
}

describe("Events at build time", () => {
  const hook = (events: string) => `import { defineWebhook } from "@vite-hub/webhooks"\nexport default defineWebhook({ url: "A_URL", secret: "A_SECRET", events: ${events} })\n`

  it("turns Events on for a webhook that lists an event of vite-hub/events, and not for failed runs only", async () => {
    const queue = { database: true, queue: true }
    const listed = await configure(await project({ "server/webhooks/a.ts": hook("[\"forms.submit\"]") }), queue, [])
    expect(listed.plugin.vitehub.events).toBe(true)
    for (const name of ["payment.failed", "queue.failed"]) {
      const shared = await configure(await project({ "server/webhooks/a.ts": hook(JSON.stringify([name])) }), queue, [])
      expect(shared.plugin.vitehub.events).toBe(true)
      const alert = await configure(await project({ "server/webhooks/a.ts": hook(JSON.stringify([`@${name}`])) }), queue, [])
      expect(alert.plugin.vitehub.events).toBe(false)
    }
    const failed = await configure(await project({ "server/webhooks/a.ts": hook("[\"workflow.failed\"]") }), queue, [])
    expect(failed.plugin.vitehub.events).toBe(false)
    const none = await configure(await project({ "server/webhooks/a.ts": hook("[]") }), queue, [])
    expect(none.plugin.vitehub.events).toBe(false)
    const unreadable = await configure(await project({ "server/webhooks/a.ts": hook("names") }), queue, [])
    expect(unreadable.plugin.vitehub.events).toBe(true)
  })

  it.each(["defineWebhook(options)", "defineWebhook({ events: ['forms.submit'], ...defaults })", "defineWebhook({ ...defaults })", "makeWebhook()"])("keeps Events on when the definition is opaque: %s", async (definition) => {
    const root = await project({ "server/webhooks/a.ts": `export default ${definition}` })
    const plugin = hubWebhooks({ database: true, queue: true })
    expect(await plugin.vitehub.discoverEvents({ projectRoot: root, root })).toBe(true)
  })

  it("turns Events on for a plugin that subscribes members, with no files", async () => {
    const root = await project()
    const subscriber = { name: "fixture-subscribe", vitehub: { webhooks: { memberEndpoints: true, events: true, reason: "Sends activity to members." } } }
    expect((await configure(root, { database: true }, [subscriber])).plugin.vitehub.events).toBe(true)
    expect((await configure(root, { database: true }, [sendPlugin])).plugin.vitehub.events).toBe(false)
    await expect(configure(root, { database: true }, [{ name: "fixture-bad", vitehub: { webhooks: { memberEndpoints: true, events: false, reason: "x" } } }])).rejects.toMatchObject({ code: "WEBHOOKS_CONTRIBUTION_INVALID" })
  })
})

describe("member endpoints at build time", () => {
  it("installs with no server/webhooks/ files and no Queue when a sibling plugin uses them", async () => {
    const root = await project()
    const { plugin, config } = await configure(root, { database: true, queue: false }, [sendPlugin])
    const files = webhooksGeneratedFiles(root)
    const registry = await readFile(files.registry, "utf8")
    expect(registry).toContain("endpoints: createDrizzleWebhookEndpointStore(db),")
    expect(registry).not.toContain("useQueue")
    expect(registry).not.toContain("wake:")
    expect(registry).not.toContain("resolveVerifiedOwner")
    await expect(readFile(files.queue, "utf8")).rejects.toMatchObject({ code: "ENOENT" })
    expect(JSON.stringify(Reflect.get(config, "nitro"))).toContain(files.plugin)
    const context = { root, projectRoot: root, rootDir: root, plugins: [plugin, sendPlugin] }
    expect(await plugin.vitehub.queues(context)).toEqual([])
    expect(await plugin.vitehub.databases(context)).toEqual([
      expect.objectContaining({ name: "webhooks", definition: { export: "webhooksSchema", module: "@vite-hub/webhooks/database" } }),
      expect.objectContaining({ name: "webhook-endpoints", definition: { export: "webhookEndpointsSchema", module: "@vite-hub/webhooks/database" }, tables: { webhookEndpoints: "vitehub_webhook_endpoints", webhookPairings: "vitehub_webhook_pairings" } }),
    ])
    expect(plugin.api.deploymentEnv({ host: "node" })).toEqual([{ names: ["VITEHUB_WEBHOOKS_KEY"], required: true, secret: true, hasDefault: false, owners: ["webhooks"] }])
  })

  it("uses the Auth resolver when the app has Auth and member endpoints", async () => {
    const root = await project()
    await configure(root, { database: true, queue: false, imports: { auth: "#vitehub/auth/server" } }, [sendPlugin])
    const registry = await readFile(webhooksGeneratedFiles(root).registry, "utf8")
    expect(registry).toContain('import { findVerifiedAuthUserId } from "#vitehub/auth/server"')
    expect(registry).toContain("resolveVerifiedOwner: findVerifiedAuthUserId,")
  })

  it("retries member deliveries through the Queue when the app has one", async () => {
    const root = await project()
    const { plugin } = await configure(root, { database: true, queue: true }, [sendPlugin])
    expect(await readFile(webhooksGeneratedFiles(root).registry, "utf8")).toContain("wake: (wake, options) => useQueue(\"vitehub-webhooks\").send(wake, options),")
    expect(await plugin.vitehub.queues({ root, projectRoot: root, plugins: [plugin, sendPlugin] })).toEqual([expect.objectContaining({ name: "vitehub-webhooks" })])
  })

  it("stays off without a sibling plugin, and a factory can turn it off", async () => {
    const root = await project()
    const off = { name: "fixture-off", vitehub: { webhooks: () => undefined } }
    const { plugin } = await configure(root, { database: true, queue: false }, [off])
    await expect(readFile(webhooksGeneratedFiles(root).registry, "utf8")).rejects.toMatchObject({ code: "ENOENT" })
    expect(await plugin.vitehub.databases({ root, projectRoot: root, plugins: [plugin, off] })).toEqual([])
    expect(plugin.api.deploymentEnv({ host: "node" })).toEqual([])
  })

  it("needs the Database, and names the plugin that uses member endpoints", async () => {
    const root = await project()
    await expect(configure(root, { database: false, queue: false }, [sendPlugin])).rejects.toMatchObject({
      code: "WEBHOOKS_DATABASE_OFF",
      message: expect.stringContaining("fixture-send: Sends waiting comments"),
    })
    await expect(configure(root, { database: true }, [{ name: "fixture-bad", vitehub: { webhooks: { memberEndpoints: "yes" } } }])).rejects.toMatchObject({ code: "WEBHOOKS_CONTRIBUTION_INVALID" })
  })

  it("passes retention to the registry, and rejects a retention that is not valid", async () => {
    const root = await project()
    await configure(root, { database: true, queue: false, retention: { sent: "1 day", dead: false } }, [sendPlugin])
    expect(await readFile(webhooksGeneratedFiles(root).registry, "utf8")).toContain(`retention: {"sent":"1 day","dead":false},`)
    expect(() => hubWebhooks({ retention: { sent: "soon" as "1 day" } })).toThrow(expect.objectContaining({ code: "RUNTIME_DURATION_INVALID" }))
  })

  it("still needs the Queue for server/webhooks/ files", async () => {
    const root = await project({ "server/webhooks/t3.ts": "export default {}\n" })
    await expect(configure(root, { database: true, queue: false }, [sendPlugin])).rejects.toMatchObject({ code: "WEBHOOKS_QUEUE_OFF" })
  })

  it("generates a development key in vite dev and keeps it across restarts", async () => {
    const first = await project()
    const root = await project()
    await configure(first, { database: true }, [sendPlugin], "serve")
    await configure(root, { database: true }, [sendPlugin], "serve")
    const file = webhooksDevelopmentKeyFile(root)
    const key = (await readFile(file, "utf8")).trim()
    expect(atob(key)).toHaveLength(32)
    expect((await readFile(webhooksDevelopmentKeyFile(first), "utf8")).trim()).not.toBe(key)
    expect(process.env.VITEHUB_WEBHOOKS_KEY).toBeUndefined()
    await configure(root, { database: true }, [sendPlugin], "serve")
    expect((await readFile(file, "utf8")).trim()).toBe(key)
    const registry = webhooksGeneratedFiles(root).registry
    expect(await readFile(registry, "utf8")).toContain(JSON.stringify(file))
    expect(await readFile(registry, "utf8")).not.toContain(key)
    await configure(root, { database: true }, [sendPlugin])
    expect(await readFile(registry, "utf8")).not.toContain(JSON.stringify(file))
  })

  it("keeps the development key file in the registry when Queue collects contributions", async () => {
    const root = await project()
    const options = { database: true, queue: true }
    const early = hubWebhooks(options)
    const files = webhooksGeneratedFiles(root)
    const contribution = [{ name: "vitehub-webhooks", definition: { module: files.queue }, reason: expect.any(String) }]
    expect(await early.vitehub.queues({ root, projectRoot: root, plugins: [early, sendPlugin] })).toEqual(contribution)
    expect(await readFile(files.queue, "utf8")).toContain("./registry.mjs")

    const { plugin } = await configure(root, options, [sendPlugin], "serve")
    expect(await plugin.vitehub.queues({ root, projectRoot: root, plugins: [plugin, sendPlugin] })).toEqual(contribution)
    expect(await readFile(files.registry, "utf8")).toContain(JSON.stringify(webhooksDevelopmentKeyFile(root)))
  })

  it("does not generate a development key when an explicit key is configured", async () => {
    const root = await project({ ".env.development": "VITEHUB_WEBHOOKS_KEY=explicit-key\n" })
    await configure(root, { database: true }, [sendPlugin], "serve")
    await expect(readFile(webhooksDevelopmentKeyFile(root), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
    expect(await readFile(webhooksGeneratedFiles(root).registry, "utf8")).not.toContain("explicit-key")
  })
})

describe("webhook Server Env", () => {
  it("reads only effective literals from the default webhook definition", () => {
    expect(readWebhookVariableNames(`
      defineWebhook({ url: "OTHER_URL", secret: "OTHER_SECRET" })
      export default defineWebhook({ /* url: "OLD_URL" */ "url": ("REAL_URL"), secret: "SECRET_" + suffix })
    `)).toEqual({ url: "REAL_URL" })
    expect(readWebhookVariableNames(`
      export default defineWebhook({ url: "OLD_URL", ...overrides, secret: "SECRET", [key]: value, ["url"]: \`REAL_URL\` })
    `)).toEqual({ url: "REAL_URL" })
    expect(readWebhookVariableNames(`
      export default defineWebhook({ url: "OLD_URL", url: otherUrl, secret: "SECRET", ...overrides })
    `)).toEqual({})
  })

  it("declares the URL and secret variables of each webhook for Server Env", async () => {
    const { describeServerEnv } = await import("@vite-hub/env/server")
    const { createRuntimeEnvRegistry, hubEnv } = await import("@vite-hub/env/vite")
    const root = await project({
      "server/webhooks/feedback.ts": "import { defineWebhook } from \"vite-hub/webhooks\"\nexport default defineWebhook({ url: \"FEEDBACK_WEBHOOK_URL\", secret: 'FEEDBACK_WEBHOOK_SECRET', debounce: \"10s\" })\n",
      "server/webhooks/slack-alerts.ts": "import { defineWebhook } from \"vite-hub/webhooks\"\nconst url = \"ALERTS_URL\"\nexport default defineWebhook({ url, secret: \"ALERTS_SECRET\" })\n",
    })
    const { config } = await configure(root, { database: true, queue: true }, [])
    const declarations = hubEnv({ server: { appName: "Feedback" } }).api.resolveDeclarations(config)
    const entries = describeServerEnv(createRuntimeEnvRegistry(declarations?.server)).entries
    expect(entries.filter(entry => entry.path?.startsWith("env.server.webhooks."))).toEqual([
      { path: "env.server.webhooks.feedback.url", description: "The receiver URL of the feedback webhook.", names: ["FEEDBACK_WEBHOOK_URL"], source: "env", secret: true, required: false, hasDefault: false, type: "string" },
      { path: "env.server.webhooks.feedback.secret", description: "Signs the feedback webhook. The receiver checks the signature with it.", names: ["FEEDBACK_WEBHOOK_SECRET"], source: "env", secret: true, required: false, hasDefault: false, type: "string" },
      { path: "env.server.webhooks.slack-alerts.secret", description: "Signs the slack-alerts webhook. The receiver checks the signature with it.", names: ["ALERTS_SECRET"], source: "env", secret: true, required: false, hasDefault: false, type: "string" },
    ])
    expect(entries.map(entry => entry.path)).toContain("env.server.appName")
  })

  it("preserves each webhook and its untouched fields when an app overrides one field", async () => {
    const { describeServerEnv } = await import("@vite-hub/env/server")
    const { createRuntimeEnvRegistry, env, hubEnv } = await import("@vite-hub/env/vite")
    const root = await project({
      "server/webhooks/stripe-v2.ts": "export default defineWebhook({ url: 'STRIPE_V2_URL', secret: 'STRIPE_V2_SECRET' })",
      "server/webhooks/stripe-v-2.ts": "export default defineWebhook({ url: 'STRIPE_OTHER_URL', secret: 'STRIPE_OTHER_SECRET' })",
    })
    const { config } = await configure(root, { database: true, queue: true }, [])
    const declarations = hubEnv({ server: { webhooks: { "stripe-v2": {
      secret: env({ source: env.source("STRIPE_V2_SECRET", { canonical: false }), secret: true, description: "Required signing secret." }),
    } } } }).api.resolveDeclarations(config)
    const entries = describeServerEnv(createRuntimeEnvRegistry(declarations?.server)).entries
    expect(entries).toHaveLength(4)
    expect(entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "env.server.webhooks.stripe-v2.secret", names: ["STRIPE_V2_SECRET"], description: "Required signing secret.", required: true }),
      expect.objectContaining({ path: "env.server.webhooks.stripe-v2.url", names: ["STRIPE_V2_URL"] }),
      expect.objectContaining({ path: "env.server.webhooks.stripe-v-2.secret", names: ["STRIPE_OTHER_SECRET"] }),
      expect.objectContaining({ path: "env.server.webhooks.stripe-v-2.url", names: ["STRIPE_OTHER_URL"] }),
    ]))
  })

  it("declares nothing without webhook files", async () => {
    const root = await project()
    const { config } = await configure(root, { database: true, queue: true }, [sendPlugin])
    expect(Reflect.get(config, VITEHUB_ENV_SERVER)).toBeUndefined()
  })
})
