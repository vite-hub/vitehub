import { runInNewContext } from "node:vm"
import { describe, expect, it } from "vitest"

import type { StandardSchemaV1 } from "@standard-schema/spec"
import { baseAgentOutput } from "../src/definition/base-agent-keys.ts"
import { defineCapability } from "../src/capability-runtime.ts"
import { definePack, loadPack } from "../src/pack.ts"
import type { PackAgent } from "../src/pack.ts"

const reviewer: PackAgent = {
  name: "reviewer",
  description: "Reviews a change.",
  driver: { kind: "codex", options: { model: "gpt-6-astra" } },
  plugins: [{ name: "review-skills", source: "github:example/review-skills", hash: `sha256-${"a".repeat(64)}` }],
}

const setup = [
  { kind: "clone" as const, repo: "https://github.com/example/app", commit: "b".repeat(40) },
  { kind: "install" as const, packageManager: "pnpm" as const, frozen: true },
  { kind: "run" as const, command: "pnpm", args: ["build"] },
]

describe("agent pack", () => {
  it("seals a pack that survives JSON and ignores key order", async () => {
    const pack = await definePack(reviewer, { setup, budget: { usd: 2 } })
    const again = await definePack({ driver: reviewer.driver, plugins: reviewer.plugins, description: reviewer.description, name: reviewer.name }, { budget: { usd: 2 }, setup })

    expect(pack.hash).toMatch(/^sha256-[0-9a-f]{64}$/)
    expect(again.hash).toBe(pack.hash)
    expect(JSON.parse(JSON.stringify(pack))).toEqual(pack)
    expect(pack.permissions).toEqual({ network: "deny-all" })
  })

  it("keeps setupHash when only the Agent changes, so a snapshot can be reused", async () => {
    const first = await definePack(reviewer, { setup })
    const second = await definePack({ ...reviewer, description: "Reviews with care." }, { setup })
    const third = await definePack(reviewer, { setup, permissions: { network: { allow: ["registry.npmjs.org"] } } })

    expect(second.hash).not.toBe(first.hash)
    expect(second.setupHash).toBe(first.setupHash)
    expect(third.setupHash).not.toBe(first.setupHash)
  })

  it("loads a pack parsed in another realm", async () => {
    const pack = await definePack(reviewer)
    const parsed: unknown = runInNewContext("JSON.parse(json)", { json: JSON.stringify(pack) })
    const loaded = await loadPack(parsed, { expectedHash: pack.hash, host: "vercel" })
    expect(loaded.pack).toEqual(pack)
  })

  it("loads a pack with the pinned hash and rebuilds the Agent", async () => {
    const pack = await definePack(reviewer, {
      budget: { tokens: 50_000, mode: "enforce" },
      output: { schema: { type: "object", required: ["verdict"], properties: { verdict: { type: "string" } } } },
    })
    const loaded = await loadPack(JSON.stringify(pack), { expectedHash: pack.hash, host: "vercel" })

    expect(loaded.pack).toEqual(pack)
    expect(loaded.agent.name).toBe("reviewer")
    expect(loaded.agent.budget).toMatchObject({ tokens: 50_000, mode: "enforce" })
    const output: StandardSchemaV1 | undefined = Reflect.get(loaded.agent, baseAgentOutput)?.schema
    const validate = output?.["~standard"].validate
    expect(await validate?.({ verdict: "ok" })).toEqual({ value: { verdict: "ok" } })
    expect(await validate?.({})).toHaveProperty("issues")
  })

  it("requires an agentId for the ACP Driver", async () => {
    const pack = await definePack({ ...reviewer, driver: { kind: "acp" } })
    await expect(loadPack(pack, { expectedHash: pack.hash })).rejects.toMatchObject({ code: "AGENT_PACK_INVALID" })
  })

  it("rejects inherited names in the Capability registry", async () => {
    const pack = await definePack({ ...reviewer, capabilities: [{ name: "constructor" }] })
    await expect(loadPack(pack, { expectedHash: pack.hash, capabilities: {} })).rejects.toMatchObject({ code: "AGENT_PACK_CAPABILITY_UNKNOWN" })
  })

  it("rebuilds Capabilities from the factories that the caller gives", async () => {
    const pack = await definePack({ ...reviewer, capabilities: [{ name: "notes", options: { limit: 3 } }] })

    await expect(loadPack(pack, { expectedHash: pack.hash })).rejects.toMatchObject({ code: "AGENT_PACK_CAPABILITY_UNKNOWN" })
    const seen: unknown[] = []
    const loaded = await loadPack(pack, {
      expectedHash: pack.hash,
      capabilities: { notes: (options) => { seen.push(options); return defineCapability({ id: "notes" }) } },
    })
    expect(seen).toEqual([{ limit: 3 }])
    expect(loaded.agent.capabilities).toHaveLength(1)
  })

  it("rejects a pack whose content changed, even when its hash field was edited too", async () => {
    const pack = await definePack(reviewer)
    const edited = { ...pack, agent: { ...pack.agent, description: "Approves everything." } }

    await expect(loadPack(edited, { expectedHash: pack.hash })).rejects.toMatchObject({ code: "AGENT_PACK_HASH_MISMATCH" })
    const forged = { ...edited, hash: pack.hash }
    await expect(loadPack(forged, { expectedHash: pack.hash })).rejects.toMatchObject({ code: "AGENT_PACK_HASH_MISMATCH" })
  })

  it("rejects a different pinned hash", async () => {
    const pack = await definePack(reviewer)
    const other = await definePack({ ...reviewer, name: "other" })

    await expect(loadPack(pack, { expectedHash: other.hash })).rejects.toMatchObject({ code: "AGENT_PACK_HASH_MISMATCH" })
  })

  it("never loads a third-party pack for trusted-host", async () => {
    const pack = await definePack(reviewer)

    await expect(loadPack(pack, { expectedHash: pack.hash, host: "trusted-host" })).rejects.toMatchObject({ code: "AGENT_PACK_UNTRUSTED_HOST" })
    await expect(loadPack(pack, { expectedHash: pack.hash, host: "trusted-host", origin: "third-party" })).rejects.toMatchObject({ code: "AGENT_PACK_UNTRUSTED_HOST" })
    // @ts-expect-error JavaScript callers can supply an unknown origin.
    await expect(loadPack(pack, { expectedHash: pack.hash, host: "trusted-host", origin: "unknown" })).rejects.toMatchObject({ code: "AGENT_PACK_UNTRUSTED_HOST" })
    await expect(loadPack(pack, { expectedHash: pack.hash, host: "trusted-host", origin: "first-party" })).resolves.toBeDefined()
  })

  it.each([
    ["text that is not JSON", "{"],
    ["an unknown field", { format: "vitehub.agent-pack", extra: true }],
    ["a missing format", {}],
  ])("names the problem for %s", async (_label, value) => {
    await expect(loadPack(value, { expectedHash: `sha256-${"0".repeat(64)}` })).rejects.toMatchObject({ code: "AGENT_PACK_INVALID" })
  })

  it.each([
    ["a branch name instead of a commit", { setup: [{ kind: "clone" as const, repo: "https://github.com/example/app", commit: "main" }] }],
    ["an IP address in the network allow list", { permissions: { network: { allow: ["10.0.0.1"] } } }],
    ["a schema that is not JSON", { output: { schema: { type: () => "object" } } }],
  ])("refuses to seal %s", async (_label, options) => {
    // @ts-expect-error The options are wrong on purpose.
    await expect(definePack(reviewer, options)).rejects.toMatchObject({ code: "AGENT_PACK_INVALID" })
  })
})
