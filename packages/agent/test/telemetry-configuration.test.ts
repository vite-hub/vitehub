import type { AgentInspectionValue } from "../src/types.ts"
import { expect, it, vi } from "vitest"
import { defineAgent, defineCapability, runAgent } from "../src/index.ts"
import { createAgentInvocationContextStore } from "../src/invocation-context.ts"
import { agentTelemetryConfigurationFingerprint, getAgentTelemetryConfiguration, hasAgentTelemetryConfiguration, setAgentTelemetryConfiguration, setAgentCapabilityInspection, updateAgentTelemetryConfiguration } from "../src/internal/agent-telemetry.ts"

it("preserves raw configuration fingerprints and public redaction across updates", async () => {
  const context = createAgentInvocationContextStore()
  const configuration = {
    driver: { kind: "provider" as const, model: { id: "model", provider: "Bearer provider-secret" } },
    runtime: { name: "node" },
    instructions: ["Authorization: Bearer instruction-secret"],
  }
  await setAgentTelemetryConfiguration(context, configuration)
  const initial = getAgentTelemetryConfiguration(context)!.value
  expect(initial.fingerprint).toBe(await agentTelemetryConfigurationFingerprint(configuration))

  await updateAgentTelemetryConfiguration(context, {})
  expect(getAgentTelemetryConfiguration(context)!.value).toEqual(initial)
  await updateAgentTelemetryConfiguration(context, { driver: { model: { id: "model" } } })
  expect(getAgentTelemetryConfiguration(context)!.value).toEqual(initial)

  await updateAgentTelemetryConfiguration(context, { driver: { model: { id: "next-model" } } })
  const updated = getAgentTelemetryConfiguration(context)!.value
  expect(updated.fingerprint).not.toBe(initial.fingerprint)
  expect(updated.fingerprint).toBe(await agentTelemetryConfigurationFingerprint({
    ...configuration,
    driver: { ...configuration.driver, model: { ...configuration.driver.model, id: "next-model" } },
  }))
  for (const value of [initial, updated]) {
    expect(JSON.stringify(value)).not.toContain("provider-secret")
    expect(JSON.stringify(value)).not.toContain("instruction-secret")
  }
})


it("redacts secret schema descendants without changing ordinary shared defaults", async () => {
  const context = createAgentInvocationContextStore()
  const shared = { default: "opaque-value", examples: ["opaque-example"], nested: { repository: "opaque-repository" } }
  const configuration = {
    driver: { kind: "provider" as const },
    runtime: { name: "node" },
    tools: [{ name: "configure", inputSchema: { properties: {
      ordinary: shared,
      apiKey: shared,
      password: { default: "opaque-password" },
    } } }],
  }
  await setAgentTelemetryConfiguration(context, configuration)
  const initial = getAgentTelemetryConfiguration(context)!.value
  expect(initial.tools?.[0]?.inputSchema).toEqual({ properties: {
    ordinary: shared,
    apiKey: { default: "[redacted]", examples: ["[redacted]"], nested: { repository: "[redacted]" } },
    password: { default: "[redacted]" },
  } })
  expect(JSON.stringify(initial)).not.toContain("opaque-password")
  expect(shared.default).toBe("opaque-value")
  expect(initial.fingerprint).toBe(await agentTelemetryConfigurationFingerprint(configuration))
  await updateAgentTelemetryConfiguration(context, {})
  expect(getAgentTelemetryConfiguration(context)!.value).toEqual(initial)
})


it("redacts repository credentials while preserving ordinary workspace repositories", async () => {
  const context = createAgentInvocationContextStore()
  await setAgentTelemetryConfiguration(context, {
    driver: { kind: "provider" },
    runtime: { name: "node" },
    tools: [{ name: "configure", inputSchema: {
      repo: "Authorization: Bearer repo-secret",
      repository: "Authorization: Bearer repository-secret",
      nested: { repository: "Authorization: Bearer nested-secret" },
    } }],
    workspace: { mode: "read", sources: [
      { id: "docs", repository: "owner/repo" },
      { id: "token-name", repository: "owner/phc_123456789012345678901234567890" },
      { id: "invalid", repository: "Authorization: Bearer source-secret" },
    ] },
  })
  const value = getAgentTelemetryConfiguration(context)!.value
  expect(value.tools?.[0]?.inputSchema).toEqual({
    repo: "Authorization: Bearer [REDACTED]",
    repository: "Authorization: Bearer [REDACTED]",
    nested: { repository: "Authorization: Bearer [REDACTED]" },
  })
  expect(value.workspace?.sources).toEqual([
    { id: "docs", repository: "owner/repo" },
    { id: "token-name", repository: "owner/[REDACTED]" },
    { id: "invalid", repository: "Authorization: Bearer [REDACTED]" },
  ])
  await updateAgentTelemetryConfiguration(context, {})
  expect(getAgentTelemetryConfiguration(context)!.value).toEqual(value)
})


it("retains the latest setup inspection through configuration initialization", async () => {
  const context = createAgentInvocationContextStore()
  await setAgentCapabilityInspection(context, "custom", { label: "Custom", state: { status: "Preparing" } })
  await setAgentCapabilityInspection(context, "custom", { label: "Custom", state: { status: "Ready", password: "private-value" } })
  const configuration = { capabilities: [{ id: "custom" }], driver: { kind: "run" as const }, runtime: { name: "unknown" } }
  await setAgentTelemetryConfiguration(context, configuration)
  const initial = getAgentTelemetryConfiguration(context)!.value
  expect(initial.capabilities?.[0]?.inspection).toEqual({ label: "Custom", state: { status: "Ready", password: "[redacted]" } })
  await setAgentTelemetryConfiguration(context, configuration)
  expect(getAgentTelemetryConfiguration(context)!.value).toEqual(initial)
  await Promise.all([
    setAgentCapabilityInspection(context, "custom", { label: "Custom", state: { status: "Finished" } }),
    updateAgentTelemetryConfiguration(context, { tools: [{ name: "lookup" }] }),
  ])
  const final = getAgentTelemetryConfiguration(context)!.value
  expect(final.capabilities?.[0]?.inspection?.state).toEqual({ status: "Finished" })
  expect(final.tools).toEqual([{ name: "lookup" }])
})

it("retains deep inspection state and marks each unsupported omission", async () => {
  const context = createAgentInvocationContextStore()
  await setAgentTelemetryConfiguration(context, { capabilities: [{ id: "custom" }], driver: { kind: "run" }, runtime: { name: "unknown" } })
  let nested: Record<string, AgentInspectionValue> = { leaf: "retained" }
  for (let index = 0; index < 16; index++) nested = { child: nested }
  await setAgentCapabilityInspection(context, "custom", { label: "Custom", state: { nested } })
  expect(getAgentTelemetryConfiguration(context)!.value.capabilities?.[0]?.inspection).toEqual({ label: "Custom", state: { nested } })
  const cycle: Record<string, AgentInspectionValue> = {}
  cycle.self = cycle
  for (const omitted of [cycle, new Date(), Infinity, () => undefined]) {
    // @ts-expect-error Exercise unsupported runtime values at the inspection boundary.
    await setAgentCapabilityInspection(context, "custom", { label: "Custom", state: { omitted } })
    expect(getAgentTelemetryConfiguration(context)!.value.capabilities?.[0]?.inspection?.truncated).toBe(true)
  }
  for (let index = 0; index < 64; index++) nested = { child: nested }
  await setAgentCapabilityInspection(context, "custom", { label: "Custom", state: { nested } })
  expect(getAgentTelemetryConfiguration(context)!.value.capabilities?.[0]?.inspection?.truncated).toBe(true)
})

it("uses a private discriminator for credentials while retaining secret changes", async () => {
  const configuration = {
    driver: { kind: "run" as const },
    runtime: { name: "node" },
    instructions: ["password=1234"],
  }
  const first = await agentTelemetryConfigurationFingerprint(configuration)
  expect(first).toMatch(/^hmac_sha256_[a-f0-9]{64}$/)
  expect(await agentTelemetryConfigurationFingerprint(configuration)).toBe(first)
  expect(await agentTelemetryConfigurationFingerprint({ ...configuration, instructions: ["password=1235"] })).not.toBe(first)
  expect(await agentTelemetryConfigurationFingerprint({ ...configuration, instructions: ["Public instructions"] })).toMatch(/^sha256_[a-f0-9]{64}$/)
})

it("excludes only capability inspection snapshots from execution fingerprints", async () => {
  const configuration = {
    driver: { kind: "run" as const },
    runtime: { name: "node" },
    capabilities: [{ id: "custom", inspection: { label: "Preparing" } }],
    tools: [{ name: "lookup", inputSchema: { properties: { inspection: { const: "first" } } } }],
  }
  const first = await agentTelemetryConfigurationFingerprint(configuration)
  expect(await agentTelemetryConfigurationFingerprint({ ...configuration, capabilities: [{ id: "custom", inspection: { label: "Ready" } }] })).toBe(first)
  expect(await agentTelemetryConfigurationFingerprint({ ...configuration, tools: [{ name: "lookup", inputSchema: { properties: { inspection: { const: "second" } } } }] })).not.toBe(first)
})

it("does not expose a repeatable credential digest across runtime instances", async () => {
  const configuration = { driver: { kind: "run" as const }, runtime: { name: "node" }, instructions: ["password=1234"] }
  const first = await agentTelemetryConfigurationFingerprint(configuration)
  vi.resetModules()
  const fresh = await import("../src/internal/agent-telemetry.ts")
  expect(await fresh.agentTelemetryConfigurationFingerprint(configuration)).not.toBe(first)
  const publicConfiguration = { ...configuration, instructions: ["Public instructions"] }
  expect(await fresh.agentTelemetryConfigurationFingerprint(publicConfiguration)).toBe(await agentTelemetryConfigurationFingerprint(publicConfiguration))
})

it("tracks telemetry configuration availability and skips unused tool inspection when telemetry is disabled", async () => {
  const context = createAgentInvocationContextStore()
  expect(hasAgentTelemetryConfiguration(context)).toBe(false)
  const pending = setAgentTelemetryConfiguration(context, { driver: { kind: "run" }, runtime: { name: "node" } })
  expect(hasAgentTelemetryConfiguration(context)).toBe(true)
  await pending

  const convertInputSchema = vi.fn(() => ({ properties: { query: { type: "string" } }, type: "object" }))
  const customTool = {
    description: "Look up a record",
    execute: async () => ({ ok: true }),
    inputSchema: {
      "~standard": {
        jsonSchema: { input: convertInputSchema, output: () => ({ type: "object" }) },
        validate: (value: unknown) => ({ value }),
        vendor: "custom-test",
        version: 1 as const,
      },
    },
    name: "lookup",
  }

  let observedWithoutTelemetry: unknown
  const withoutTelemetry = defineAgent({
    capabilities: [defineCapability({ id: "lookup-tools", tools: { lookup: customTool } })],
    driver: {
      run: async (runContext) => {
        observedWithoutTelemetry = getAgentTelemetryConfiguration(runContext.context)?.value
        return "done"
      },
    },
    name: "no-telemetry-agent",
  })
  await runAgent(withoutTelemetry, { prompt: "hello" })
  expect(convertInputSchema).not.toHaveBeenCalled()
  expect(observedWithoutTelemetry).toBeUndefined()

  let observedWithTelemetry: ReturnType<typeof getAgentTelemetryConfiguration>
  const withTelemetry = defineAgent({
    capabilities: [
      defineCapability({ id: "lookup-tools", tools: { lookup: customTool } }),
      defineCapability({
        id: "observe-config",
        telemetry: {
          exporter: () => undefined,
        },
      }),
    ],
    driver: {
      run: async (runContext) => {
        observedWithTelemetry = getAgentTelemetryConfiguration(runContext.context)
        return "done"
      },
    },
    name: "with-telemetry-agent",
  })
  await runAgent(withTelemetry, { prompt: "hello" })
  expect(convertInputSchema).toHaveBeenCalledTimes(1)
  expect(observedWithTelemetry?.value.tools).toEqual([
    {
      capabilityId: "lookup-tools",
      description: "Look up a record",
      inputSchema: { properties: { query: { type: "string" } }, type: "object" },
      name: "lookup",
    },
  ])
})

it("computes the telemetry configuration fingerprint once on a happy-path run and still captures it on setup failure", async () => {
  const digestSpy = vi.spyOn(crypto.subtle, "digest")
  try {
    const happyAgent = defineAgent({
      capabilities: [
        defineCapability({
          id: "observe-once",
          telemetry: { exporter: () => undefined },
        }),
      ],
      driver: { run: async () => "ok" },
      name: "happy-telemetry-agent",
    })
    digestSpy.mockClear()
    await runAgent(happyAgent, { prompt: "hello" })
    expect(digestSpy).toHaveBeenCalledTimes(1)

    let failedConfigFingerprint: unknown
    const failingAgent = defineAgent({
      capabilities: [
        defineCapability({
          id: "failing-cap",
          prepare() {
            throw new Error("prepare boom")
          },
        }),
        defineCapability({
          id: "observe-failure",
          telemetry: {
            exporter: (payload) => {
              if (payload.signal !== "traces") return
              const configured = payload.spans[0]?.events?.find(event => event.name === "vitehub.agent.configured")
              failedConfigFingerprint = configured?.attributes?.["vitehub.agent.configuration.fingerprint"]
            },
          },
        }),
      ],
      driver: { run: async () => "never" },
      name: "failing-telemetry-agent",
    })
    const [error] = await runAgent(failingAgent, { prompt: "hello" })
    expect(error).toBeDefined()
    expect(failedConfigFingerprint).toMatch(/^sha256_[a-f0-9]{64}$/)
  }
  finally {
    digestSpy.mockRestore()
  }
})

it("updates capability inspections without rehashing or re-redacting unchanged configuration fields", async () => {
  const context = createAgentInvocationContextStore()
  const configuration = {
    capabilities: [{ id: "custom" }, { id: "other" }],
    driver: { kind: "provider" as const, model: { id: "model-1", provider: "Bearer provider-secret" } },
    instructions: ["Authorization: Bearer instruction-secret"],
    runtime: { name: "node" },
    tools: [{ capabilityId: "custom", name: "lookup" }],
  }
  await setAgentTelemetryConfiguration(context, configuration)
  const initial = getAgentTelemetryConfiguration(context)!

  const digestSpy = vi.spyOn(crypto.subtle, "digest")
  const signSpy = vi.spyOn(crypto.subtle, "sign")
  try {
    await setAgentCapabilityInspection(context, "custom", {
      label: "Custom",
      state: { apiKey: "top-secret", note: "Authorization: Bearer inline-secret", step: 1 },
    })
    await setAgentCapabilityInspection(context, "custom", {
      label: "Custom",
      state: { step: 2 },
    })
    expect(digestSpy).not.toHaveBeenCalled()
    expect(signSpy).not.toHaveBeenCalled()

    const afterInspection = getAgentTelemetryConfiguration(context)!
    expect(afterInspection.value.fingerprint).toBe(initial.value.fingerprint)
    expect(afterInspection.value.instructions).toBe(initial.value.instructions)
    expect(afterInspection.value.tools).toBe(initial.value.tools)
    expect(afterInspection.value.capabilities?.[0]?.inspection).toEqual({ label: "Custom", state: { step: 2 } })
    expect(afterInspection.source.capabilities?.[0]?.inspection).toEqual({ label: "Custom", state: { step: 2 } })

    await updateAgentTelemetryConfiguration(context, {
      driver: { model: { id: "model-2" } },
    })
    const afterDriverPatch = getAgentTelemetryConfiguration(context)!
    expect(afterDriverPatch.value.instructions).toBe(initial.value.instructions)
    expect(afterDriverPatch.value.tools).toBe(initial.value.tools)
    expect(afterDriverPatch.value.driver.model).toEqual({ id: "model-2", provider: "Bearer [REDACTED]" })
    expect(afterDriverPatch.value.fingerprint).not.toBe(initial.value.fingerprint)
    expect(afterDriverPatch.value.fingerprint).toBe(await agentTelemetryConfigurationFingerprint({
      ...configuration,
      driver: { ...configuration.driver, model: { ...configuration.driver.model, id: "model-2" } },
    }))
  }
  finally {
    digestSpy.mockRestore()
    signSpy.mockRestore()
  }
})
