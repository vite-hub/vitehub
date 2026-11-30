import { describe, expect, it } from "vitest"
import { env } from "../src/core/declarations.ts"
import { createRuntimeRegistry } from "../src/core/resolve.ts"
import { openWorkflowEnv, typesafeEnv } from "../src/presets.ts"
import { describeServerEnv } from "../src/server.ts"
import { cloudflareRequest } from "./cloudflare-request.ts"

describe("Server Env declaration inventory", () => {
  it("reserves the deployment host selector from canonical application names", () => {
    const error = expect.objectContaining({
      code: "ENV_DECLARATION_INVALID",
      cause: expect.objectContaining({ message: expect.stringContaining("VITEHUB_HOST is reserved for deployment host selection") }),
    })
    expect(() => createRuntimeRegistry({ host: env() })).toThrow(error)
    expect(() => createRuntimeRegistry({ host: env({ source: env.source("APP_HOST") }) })).toThrow(error)
    const registry = createRuntimeRegistry({ host: env({ source: env.source("APP_HOST", { canonical: false }) }) })
    expect(registry.host).toMatchObject({ source: { name: "APP_HOST", canonical: false } })
    expect(describeServerEnv(registry).entries[0]).toMatchObject({ names: ["APP_HOST"] })
    const prefixed = createRuntimeRegistry({ host: env() }, { prefix: "APP_" })
    expect(describeServerEnv(prefixed).entries[0]).toMatchObject({ names: ["APP_HOST", "HOST"] })
  })

  it("describes host, provider and literal declarations without exposing their values or storage keys", () => {
    const registry = createRuntimeRegistry({
      host: env({ secret: true, source: env.source("PRIVATE_HOST_NAME", { canonical: false }), default: "private-default" }),
      nested: { token: env({ secret: true, source: env.provider("vault", "private/storage/path") }) },
      label: "private-literal",
      optional: env({ optional: true }),
    })
    const description = describeServerEnv(registry)
    expect(description.entries).toEqual([
      { path: "env.server.host", names: ["PRIVATE_HOST_NAME"], source: "env", secret: true, required: true, hasDefault: true, type: "string" },
      { path: "env.server.nested.token", source: "provider", provider: "vault", secret: true, required: true, hasDefault: false, type: "string" },
      { path: "env.server.label", source: "literal", secret: false, required: false, hasDefault: false },
      { path: "env.server.optional", names: ["VITEHUB_OPTIONAL", "OPTIONAL"], source: "env", secret: false, required: false, hasDefault: false, type: "string" },
    ])
    const serialized = JSON.stringify(description)
    for (const value of ["private-default", "private/storage/path", "private-literal"]) expect(serialized).not.toContain(value)
  })

  it("lists every host variable name in read order", () => {
    const registry = createRuntimeRegistry({
      inferred: env(),
      aliased: env({ secret: true, source: env.source(["VENDOR_TOKEN", "LEGACY_TOKEN"]) }),
      vendorOnly: env({ source: env.source(["VENDOR_URL", "VENDOR_ENDPOINT"], { canonical: false }) }),
      canonicalAlias: env({ source: env.source(["VITEHUB_CANONICAL_ALIAS", "ALIAS"]) }),
      defaulted: env.number({ default: 3 }),
      vault: env({ secret: true, source: env.provider("vault", "api/key") }),
      nested: { region: env({ optional: true }) },
    })
    expect(describeServerEnv(registry).entries.map(({ path, names, required, secret, hasDefault }) => ({ path, names, required, secret, hasDefault }))).toEqual([
      { path: "env.server.inferred", names: ["VITEHUB_INFERRED", "INFERRED"], required: true, secret: false, hasDefault: false },
      { path: "env.server.aliased", names: ["VITEHUB_ALIASED", "VENDOR_TOKEN", "LEGACY_TOKEN"], required: true, secret: true, hasDefault: false },
      { path: "env.server.vendorOnly", names: ["VENDOR_URL", "VENDOR_ENDPOINT"], required: true, secret: false, hasDefault: false },
      { path: "env.server.canonicalAlias", names: ["VITEHUB_CANONICAL_ALIAS", "ALIAS"], required: true, secret: false, hasDefault: false },
      { path: "env.server.defaulted", names: ["VITEHUB_DEFAULTED", "DEFAULTED"], required: true, secret: false, hasDefault: true },
      { path: "env.server.vault", names: undefined, required: true, secret: true, hasDefault: false },
      { path: "env.server.nested.region", names: ["VITEHUB_NESTED_REGION", "NESTED_REGION"], required: false, secret: false, hasDefault: false },
    ])
    const unprefixed = createRuntimeRegistry({ apiKey: env({ secret: true }), token: env({ source: env.source("SERVICE_TOKEN") }) }, { prefix: false })
    expect(describeServerEnv(unprefixed).entries.map(entry => entry.names)).toEqual([["API_KEY"], ["SERVICE_TOKEN"]])
  })

  it("lists names and never values in inspection", async () => {
    const { inspectServerEnv } = await import("../src/server.ts")
    const canary = "canary-value-7f3a9c"
    const registry = createRuntimeRegistry({
      apiKey: env({ secret: true, source: env.source("VENDOR_API_KEY") }),
      region: env({ default: canary }),
    })
    const inspection = await inspectServerEnv(registry, cloudflareRequest({ VENDOR_API_KEY: canary }))
    expect(inspection.entries.map(entry => entry.names)).toEqual([["VITEHUB_API_KEY", "VENDOR_API_KEY"], ["VITEHUB_REGION", "REGION"]])
    expect(JSON.stringify(inspection)).not.toContain(canary)
    expect(JSON.stringify(describeServerEnv(registry))).not.toContain(canary)
  })

  it("returns independent metadata and withholds unsafe declaration names ", () => {
    const registry = createRuntimeRegistry({ "secret in name!": env({ source: env.provider("vault", "key") }) })
    expect(describeServerEnv(registry).entries).toEqual([{ source: "provider", provider: "vault", secret: false, required: true, hasDefault: false, type: "string" }])
    expect(describeServerEnv({})).toEqual({ entries: [] })
  })

  it("returns every description field and the status from one inspection call", async () => {
    const { inspectServerEnv } = await import("../src/server.ts")
    const registry = createRuntimeRegistry({
      apiKey: env({ secret: true, description: "Calls the model", source: env.source("VENDOR_API_KEY") }),
      retries: env.number({ description: "Retries per job", default: 3 }),
      vault: env({ secret: true, source: env.provider("vault", "api/key") }),
      label: "literal",
    })
    const inspection = await inspectServerEnv(registry, cloudflareRequest({ VENDOR_API_KEY: "value" }), { providers: { vault: { read: () => ({}) } } })
    const described = describeServerEnv(registry).entries
    expect(inspection.entries.map(({ name: _name, status: _status, via: _via, conflict: _conflict, ...entry }) => entry)).toEqual(described)
    expect(inspection.entries.map(({ path, secret, required, hasDefault, type, status }) => ({ path, secret, required, hasDefault, type, status }))).toEqual([
      { path: "env.server.apiKey", secret: true, required: true, hasDefault: false, type: "string", status: "available" },
      { path: "env.server.retries", secret: false, required: true, hasDefault: true, type: "number", status: "defaulted" },
      { path: "env.server.vault", secret: true, required: true, hasDefault: false, type: "string", status: "missing" },
      { path: "env.server.label", secret: false, required: false, hasDefault: false, type: undefined, status: "available" },
    ])
  })

  it("uses the same paths for inventory and status inspection", async () => {
    const { inspectServerEnv } = await import("../src/server.ts")
    const registry = createRuntimeRegistry({
      nested: { token: env({ source: env.source("NESTED_TOKEN") }) },
      "nested.token": env({ source: env.source("DOTTED_TOKEN") }),
    })
    const inspection = await inspectServerEnv(registry, cloudflareRequest({ DOTTED_TOKEN: "dotted" }))
    expect(inspection.entries.map(entry => entry.path)).toEqual(describeServerEnv(registry).entries.map(entry => entry.path))
    expect(inspection.entries).toEqual([
      { names: ["VITEHUB_NESTED_TOKEN", "NESTED_TOKEN"], path: "env.server.nested.token", source: "env", secret: false, required: true, hasDefault: false, type: "string", status: "missing" },
      { name: "DOTTED_TOKEN", names: ["DOTTED_TOKEN"], source: "env", secret: false, required: true, hasDefault: false, type: "string", status: "available" },
    ])
  })

  it("reports which kind of name supplied a value and flags conflicting names", async () => {
    const { inspectServerEnv } = await import("../src/server.ts")
    const registry = createRuntimeRegistry({
      apiKey: env({ secret: true, source: env.source("VENDOR_API_KEY") }),
      region: env(),
      url: env(),
    })
    const inspection = await inspectServerEnv(registry, cloudflareRequest({ VITEHUB_API_KEY: "canonical-value-1", VENDOR_API_KEY: "vendor-value-2", VITEHUB_REGION: "eu", REGION: "eu", URL: "https://example.test" }))
    expect(inspection.entries).toEqual([
      { name: "VITEHUB_API_KEY", names: ["VITEHUB_API_KEY", "VENDOR_API_KEY"], path: "env.server.apiKey", source: "env", secret: true, required: true, hasDefault: false, type: "string", status: "available", via: "canonical", conflict: true },
      { name: "VITEHUB_REGION", names: ["VITEHUB_REGION", "REGION"], path: "env.server.region", source: "env", secret: false, required: true, hasDefault: false, type: "string", status: "available", via: "canonical" },
      { name: "URL", names: ["VITEHUB_URL", "URL"], path: "env.server.url", source: "env", secret: false, required: true, hasDefault: false, type: "string", status: "available", via: "conventional" },
    ])
    for (const value of ["canonical-value-1", "vendor-value-2", "https://example.test"]) expect(JSON.stringify(inspection)).not.toContain(value)
  })

  it("omits origin metadata when canonical lookup is disabled", async () => {
    const { inspectServerEnv } = await import("../src/server.ts")
    const registry = createRuntimeRegistry({
      channel: env({ source: env.source("CHANNEL_TOKEN", { canonical: false }) }),
    })
    const inspection = await inspectServerEnv(registry, cloudflareRequest({ CHANNEL_TOKEN: "token" }))
    expect(inspection.entries).toEqual([
      { name: "CHANNEL_TOKEN", names: ["CHANNEL_TOKEN"], path: "env.server.channel", source: "env", secret: false, required: true, hasDefault: false, type: "string", status: "available" },
    ])
  })

  it("returns each declaration's description from description and inspection", async () => {
    const { inspectServerEnv } = await import("../src/server.ts")
    const registry = createRuntimeRegistry({
      slack: {
        botToken: env({ secret: true, description: "Posts replies in Slack", source: env.source("SLACK_BOT_TOKEN", { canonical: false }) }),
        enabled: env.boolean({ description: "Turns on the Slack bot", default: false }),
        signingSecret: env({ secret: true, description: "Signs Slack requests", source: env.provider("vault", "slack/signing") }),
      },
      region: env({ default: "eu" }),
    })
    const built = JSON.parse(JSON.stringify(registry))
    expect(describeServerEnv(built).entries.map(entry => [entry.path, entry.description])).toEqual([
      ["env.server.slack.botToken", "Posts replies in Slack"],
      ["env.server.slack.enabled", "Turns on the Slack bot"],
      ["env.server.slack.signingSecret", "Signs Slack requests"],
      ["env.server.region", undefined],
    ])
    const inspection = await inspectServerEnv(built, cloudflareRequest({ SLACK_BOT_TOKEN: "xoxb-1" }), { providers: { vault: { read: () => ({}) } } })
    expect(inspection.entries.map(entry => [entry.path, entry.description, entry.status])).toEqual([
      ["env.server.slack.botToken", "Posts replies in Slack", "available"],
      ["env.server.slack.enabled", "Turns on the Slack bot", "defaulted"],
      ["env.server.slack.signingSecret", "Signs Slack requests", expect.any(String)],
      ["env.server.region", undefined, "defaulted"],
    ])
    expect(inspection.entries[3]).not.toHaveProperty("description")
  })

  it.each([["typesafeEnv()", typesafeEnv()], ["openWorkflowEnv()", openWorkflowEnv()]])("describes each declaration of %s", (_name, declarations) => {
    const entries = describeServerEnv(createRuntimeRegistry({ preset: declarations })).entries
    expect(entries.length).toBeGreaterThan(0)
    expect(entries.filter(entry => !entry.description?.trim()).map(entry => entry.path)).toEqual([])
  })
})
