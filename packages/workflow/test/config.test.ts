import { tmpdir } from "node:os"

import { describe, expect, it } from "vitest"
import { resolve } from "pathe"
import { collectViteHubProviderOutputEntries } from "@vite-hub/internal/inspect"
import { createDefaultVercelOutputRoot } from "@vite-hub/internal/build/deployment-output"

import { tempRoot } from "./support/temp-root.ts"
import { normalizeWorkflowOptions } from "../src/config.ts"
import { createCloudflareWorkflowBindings, getCloudflareWorkflowBindingName, getCloudflareWorkflowClassName, getCloudflareWorkflowName } from "../src/integrations/cloudflare.ts"
import { getVercelWorkflowName } from "../src/integrations/vercel.ts"
import { hubWorkflow } from "../src/vite.ts"

async function resolvePlugin(plugin: ReturnType<typeof hubWorkflow>) {
  const root = await tempRoot("vitehub-workflow-config-", tmpdir())
  await (plugin.configResolved as (config: unknown) => Promise<void>)({ root })
}

describe("workflow config", () => {
  it("inspects the standalone Vercel function without a Nitro function name", async () => {
    const entries = await collectViteHubProviderOutputEntries([hubWorkflow({ driver: "vercel" })])
    expect(entries).toEqual([{
      description: "Generated Vercel Workflow function",
      owner: "workflow",
      path: resolve(createDefaultVercelOutputRoot(process.cwd()), "functions/__server.func/index.mjs"),
    }])
  })

  it("serializes shared Provider Output finalization", () => {
    expect(hubWorkflow().closeBundle).toMatchObject({ order: "post", sequential: true })
  })

  it.each(["node-server", "node-cluster", "node"])("infers openworkflow from %s hosting without storage config", (hosting) => {
    expect(normalizeWorkflowOptions(undefined, { hosting })).toEqual({
      driver: "openworkflow",
    })
    expect(normalizeWorkflowOptions({}, { hosting })).toEqual({
      driver: "openworkflow",
    })
  })

  it.each([
    ["vercel", "vercel"],
    ["cloudflare-module", "cloudflare"],
    [undefined, "vercel"],
  ] as const)("keeps the %s hosting inference", (hosting, driver) => {
    expect(normalizeWorkflowOptions({}, { hosting })).toEqual({ driver })
  })

  it.each(["cloudflare", "vercel"] as const)("keeps an explicit %s driver on node hosting", (driver) => {
    expect(normalizeWorkflowOptions({ driver }, { hosting: "node-server" })).toEqual({ driver })
  })

  it("keeps an explicit openworkflow driver on Vercel hosting", () => {
    expect(normalizeWorkflowOptions({ driver: "openworkflow" }, { hosting: "vercel" })).toEqual({ driver: "openworkflow" })
  })

  it("accepts remote for OpenWorkflow in vite dev", () => {
    expect(normalizeWorkflowOptions({ remote: true }, { hosting: "node-server" })).toEqual({ driver: "openworkflow", remote: true })
    expect(normalizeWorkflowOptions({ remote: false }, { hosting: "node-server" })).toEqual({ driver: "openworkflow" })
    expect(() => normalizeWorkflowOptions({ remote: "yes" } as never, { hosting: "node-server" })).toThrow(/workflow\.remote/)
  })

  it("accepts worker: false to keep the server from starting the worker", () => {
    expect(normalizeWorkflowOptions({ worker: false }, { hosting: "node-server" })).toEqual({
      driver: "openworkflow",
      worker: false,
    })
    expect(() => normalizeWorkflowOptions({ worker: true } as never, { hosting: "node-server" })).toThrow(/`workflow.worker` must be `false` or a plain object/)
  })

  it("infers openworkflow from node hosting with Postgres config", () => {
    expect(normalizeWorkflowOptions({
      postgres: {
        url: "postgres://localhost/vitehub",
      },
      worker: { concurrency: 2 },
    }, { hosting: "node-server" })).toEqual({
      postgres: {
        url: "postgres://localhost/vitehub",
      },
      driver: "openworkflow",
      worker: { concurrency: 2 },
    })
  })

  it("preserves SQLite filenames and trims Postgres URLs while rejecting blank values", () => {
    const sqlite = { path: " workflow.sqlite " }
    const postgres = { url: " postgres://localhost/workflow " }
    expect(normalizeWorkflowOptions({ driver: "openworkflow", sqlite })).toMatchObject({ sqlite })
    expect(normalizeWorkflowOptions({ driver: "openworkflow", postgres })).toMatchObject({ postgres: { url: "postgres://localhost/workflow" } })
    expect(() => normalizeWorkflowOptions({ driver: "openworkflow", sqlite: { path: "   " } })).toThrow(/non-empty string/)
    expect(() => normalizeWorkflowOptions({ driver: "openworkflow", postgres: { url: "   " } })).toThrow(/non-empty string/)
  })

  it("accepts runtime env declarations for OpenWorkflow SQLite storage", () => {
    const path = {
      default: "file:.data/workflow.sqlite",
      kind: "env-variable",
      source: { kind: "env", name: "VITEHUB_WORKFLOW_DATABASE_URL" },
    } as const

    expect(normalizeWorkflowOptions({
      sqlite: { path },
    }, { hosting: "node-server" })).toEqual({
      driver: "openworkflow",
      sqlite: { path },
    })
  })

  it.each([undefined, "openworkflow", "cloudflare", "vercel"])("rejects unsupported database references with provider %s", (provider) => {
    expect(() => normalizeWorkflowOptions({
      database: "workflow",
      driver: provider,
    } as never, { hosting: "node-server" })).toThrow(/workflow\.database.*not supported/)
  })

  it("ignores a deprecated database property inherited from a prototype", () => {
    const options = Object.create({ database: "legacy" }) as Record<string, unknown>
    options.driver = "cloudflare"
    expect(normalizeWorkflowOptions(options as never)).toEqual({ driver: "cloudflare" })
  })

  it("does not infer a provider for Netlify", () => {
    expect(() => normalizeWorkflowOptions(undefined, { hosting: "netlify" })).toThrow(/cannot be inferred for Netlify/)
    expect(normalizeWorkflowOptions({ driver: "vercel" }, { hosting: "netlify" })).toEqual({ driver: "vercel" })
  })

  it("directs AWS Lambda builds to Postgres and a separate worker", () => {
    const hosting = "aws-lambda"
    for (const options of [{}, { sqlite: { path: ".data/workflow.sqlite" } }]) {
      expect(() => normalizeWorkflowOptions(options, { hosting })).toThrow(expect.objectContaining({
        why: expect.stringContaining("AWS Lambda"),
        fix: expect.stringContaining("workflow.postgres.url"),
      }))
    }
    expect(normalizeWorkflowOptions({ postgres: { url: "postgres://db/workflow" } }, { hosting })).toMatchObject({ driver: "openworkflow" })
    expect(normalizeWorkflowOptions({}, { hosting, inline: true })).toEqual({ driver: "vercel" })
  })

  it("keeps Deno provider enforcement while allowing inline development", () => {
    expect(() => normalizeWorkflowOptions({}, { hosting: "deno-deploy" })).toThrow(/cannot be inferred/)
    expect(normalizeWorkflowOptions({}, { hosting: "deno-deploy", inline: true })).toEqual({ driver: "vercel" })
    expect(normalizeWorkflowOptions({}, { hosting: "node-server", inline: true })).toEqual({ driver: "openworkflow" })
    expect(normalizeWorkflowOptions({ sqlite: { path: ".data/workflow.sqlite" } }, { hosting: "deno-deploy" })).toEqual({ driver: "openworkflow", sqlite: { path: ".data/workflow.sqlite" } })
  })

  it("infers openworkflow from docker hosting without storage config", () => {
    expect(normalizeWorkflowOptions({}, { hosting: "docker" })).toEqual({
      driver: "openworkflow",
    })
  })

  it("does not prepare a Vercel schedule runtime for Cloudflare workflows", async () => {
    const plugin = hubWorkflow({ driver: "cloudflare" })
    await resolvePlugin(plugin)

    await expect(plugin.vitehub?.workflow?.prepareScheduleRuntime?.()).resolves.toBeUndefined()
  })

  it("keeps explicit Workflow provider enforcement when Schedule prepares a Netlify build", async () => {
    const plugin = hubWorkflow({}, { hosting: "netlify" })
    await resolvePlugin(plugin)

    await expect(plugin.vitehub?.workflow?.prepareScheduleRuntime?.()).rejects.toThrow(/cannot be inferred for Netlify/)
  })

  it("rejects invalid openworkflow options", () => {
    expect(() => normalizeWorkflowOptions({
      postgres: "postgres://localhost/vitehub",
      driver: "openworkflow",
    } as never)).toThrow(/workflow\.postgres/)
    expect(() => normalizeWorkflowOptions({
      driver: "openworkflow",
      worker: { concurrency: 0 },
    } as never)).toThrow(/workflow\.worker\.concurrency/)
    expect(() => normalizeWorkflowOptions({
      driver: "openworkflow",
      sqlite: "file:.data/workflow.sqlite",
    } as never)).toThrow(/workflow\.sqlite/)
    expect(() => normalizeWorkflowOptions({
      database: "workflow",
      driver: "openworkflow",
      sqlite: { path: ".data/workflow.sqlite" },
    } as never)).toThrow(/workflow\.database/)
  })

  it("rejects unknown drivers", () => {
    expect(() => normalizeWorkflowOptions({ driver: "other" } as never)).toThrow(/Unknown `workflow.driver`/)
  })

  it("creates stable provider names", () => {
    expect(getCloudflareWorkflowBindingName("welcome-email")).toBe("WORKFLOW_77656C636F6D652D656D61696C")
    expect(getCloudflareWorkflowName("welcome-email")).toBe("workflow--77656c636f6d652d656d61696c")
    expect(getCloudflareWorkflowClassName("welcome-email")).toMatch(/^ViteHubWelcomeEmail[a-f0-9]{16}Workflow$/)
    expect(getVercelWorkflowName("welcome-email")).toBe("workflow--77656c636f6d652d656d61696c")
  })

  it("bounds long Cloudflare workflow names", () => {
    const name = getCloudflareWorkflowName("notifications/onboarding/send-welcome-email")
    expect(name.length).toBeLessThanOrEqual(64)
    expect(name).toMatch(/^workflow--[a-f0-9]+-[a-f0-9]{16}$/)
  })

  it("keeps long Cloudflare workflow names distinct after truncation", () => {
    const first = "ppppppppppppppppppppppqjamwa4nbhjdw"
    const second = "ppppppppppppppppppppppqahfblo6lc9cj"

    expect(first).not.toBe(second)
    expect(getCloudflareWorkflowName(first)).not.toBe(getCloudflareWorkflowName(second))
  })

  it("keeps every Cloudflare workflow name unchanged without a name prefix", () => {
    const recovery = "vitehub-agent-invocation-recovery-welcome"
    expect(createCloudflareWorkflowBindings(
      [
        { handler: "/tmp/welcome.ts", name: "welcome", source: "agent-workflow" },
        { handler: "/tmp/welcome.ts", name: recovery, source: "agent-workflow-recovery" },
        { handler: "/tmp/send.ts", name: "notifications/onboarding/send-welcome-email" },
      ],
      normalizeWorkflowOptions({}, { hosting: "cloudflare-module" }),
    )?.map(workflow => workflow.name)).toEqual([
      "workflow--77656c636f6d65",
      "workflow--766974656875622d6167656e742d696e766f6-d74dea7ac00b7928",
      "workflow--6e6f74696669636174696f6e732f6f6e626f6-7cc679f056d08260",
    ])
  })

  it("puts the name prefix on every generated Cloudflare workflow name", () => {
    const recovery = "vitehub-agent-invocation-recovery-welcome"
    const definitions = [
      { handler: "/tmp/welcome.ts", name: "welcome", source: "agent-workflow" as const },
      { handler: "/tmp/welcome.ts", name: recovery, source: "agent-workflow-recovery" as const },
      { handler: "/tmp/send.ts", name: "notifications/onboarding/send-welcome-email" },
    ]
    const prefixed = createCloudflareWorkflowBindings(definitions, normalizeWorkflowOptions({ namePrefix: "shop-" }, { hosting: "cloudflare-module" }))!
    const plain = createCloudflareWorkflowBindings(definitions, {})!

    expect(prefixed.map(workflow => workflow.name)).toEqual([
      "shop-workflow--77656c636f6d65",
      "shop-workflow--766974656875622d6167656e742d696e-f3f2b9e18b38d409",
      "shop-workflow--6e6f74696669636174696f6e732f6f6e-929239ac4cb40171",
    ])
    expect(prefixed.every(workflow => workflow.name.length <= 64)).toBe(true)
    expect(prefixed.map(({ binding, class_name }) => ({ binding, class_name }))).toEqual(plain.map(({ binding, class_name }) => ({ binding, class_name })))
  })

  it("gives two apps different names for a long workflow name", () => {
    const name = "notifications/onboarding/send-welcome-email"
    const long = "a-very-long-application-name-for-the-staging-environment-of-shop-"
    expect(getCloudflareWorkflowName(name, "shop-")).not.toBe(getCloudflareWorkflowName(name, "blog-"))
    expect(getCloudflareWorkflowName("welcome", long)).toHaveLength(64)
    expect(getCloudflareWorkflowName("welcome", long)).not.toBe(getCloudflareWorkflowName("receipt", long))
  })

  it("rejects a name prefix that Cloudflare does not accept", () => {
    expect(normalizeWorkflowOptions({ namePrefix: "" }, { hosting: "cloudflare-module" })).toEqual({ driver: "cloudflare" })
    for (const namePrefix of ["shop staging-", "-shop-", "shop/"]) {
      expect(() => normalizeWorkflowOptions({ namePrefix }, { hosting: "cloudflare-module" })).toThrow(expect.objectContaining({ code: "WORKFLOW_NAME_PREFIX_INVALID" }))
    }
    expect(normalizeWorkflowOptions({ namePrefix: "shop staging-" }, { hosting: "vercel" })).toEqual({ driver: "vercel" })
  })

  it("creates collision-resistant Cloudflare workflow class names", () => {
    expect(getCloudflareWorkflowClassName("email/welcome")).not.toBe(getCloudflareWorkflowClassName("email-welcome"))
  })

  it("uses single-workflow Cloudflare binding overrides", () => {
    expect(createCloudflareWorkflowBindings(
      [{ handler: "/tmp/welcome.ts", name: "welcome" }],
      { binding: "WORKFLOW_CUSTOM", name: "workflow-custom" },
    )).toEqual([{
      binding: "WORKFLOW_CUSTOM",
      class_name: getCloudflareWorkflowClassName("welcome"),
      name: "workflow-custom",
    }])
  })

  it("keeps Agent recovery bindings separate from single-workflow overrides", () => {
    const recovery = "vitehub-agent-invocation-recovery-welcome"
    expect(createCloudflareWorkflowBindings(
      [
        { handler: "/tmp/welcome.ts", name: "welcome", source: "agent-workflow" },
        { handler: "/tmp/welcome.ts", name: recovery, source: "agent-workflow-recovery" },
      ],
      { binding: "WORKFLOW_CUSTOM", name: "workflow-custom" },
    )).toEqual([
      {
        binding: "WORKFLOW_CUSTOM",
        class_name: getCloudflareWorkflowClassName("welcome"),
        name: "workflow-custom",
      },
      {
        binding: getCloudflareWorkflowBindingName(recovery),
        class_name: getCloudflareWorkflowClassName(recovery),
        name: getCloudflareWorkflowName(recovery),
      },
    ])
  })

  it("rejects Cloudflare binding overrides for multiple workflows", () => {
    expect(() => createCloudflareWorkflowBindings(
      [
        { handler: "/tmp/welcome.ts", name: "welcome" },
        { handler: "/tmp/receipt.ts", name: "receipt" },
      ],
      { binding: "WORKFLOW_CUSTOM" },
    )).toThrow(/only supported when one workflow is discovered/)
  })
})
