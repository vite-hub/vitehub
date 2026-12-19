/**
 * Agent packs: the portable, hash-pinned JSON form of an Agent Definition.
 * A pack holds data only: the Driver kind and its JSON options, Capabilities and plugins by reference, a Workspace by
 * name, ordered `setup` steps, a network permission, a budget, and an output contract. It holds no function.
 * `definePack()` seals a pack with a content hash. `loadPack()` checks the hash that the caller pinned, then rebuilds an
 * Agent Definition. Packing is separate from running: the caller picks the host, and a third-party pack never loads for
 * `trusted-host`. `setupHash` changes only when `setup` or `permissions` change, so a queue can prepare one snapshot
 * and start many Invocations from it.
 * This module does not run setup steps, fetch plugins, or enforce permissions. The host does.
 */
import { Validator } from "@cfworker/json-schema"
import type { StandardSchemaV1 } from "@standard-schema/spec"
import * as v from "valibot"

import { packDiagnostics as agentDiagnostics } from "./pack-diagnostics.ts"
import { canonicalJson } from "./internal/canonical.ts"
import { acpDriver, antigravityDriver, claudeCodeDriver, codexDriver, cursorDriver, fxDriver, geminiDriver, kimiDriver, kiroDriver, museDriver, opencodeDriver, piDriver } from "./definition/driver-factories.ts"
import { defineAgent } from "./index.ts"
import type { AgentCapabilityDefinition, AgentDefinition, BuiltInAgentDriver } from "./types.ts"

export type PackJson = null | boolean | number | string | PackJson[] | { [key: string]: PackJson }
export type PackJsonObject = { [key: string]: PackJson }

/** The kinds of provider Driver that a pack can name. */
export const packDriverKinds = ["acp", "antigravity", "claude-code", "codex", "cursor", "fx", "gemini", "kimi", "kiro", "muse", "opencode", "pi"] as const
export type PackDriverKind = (typeof packDriverKinds)[number]

/** The hosts that can run a pack. Only `trusted-host` runs code with the authority of the app itself. */
export type PackHost = "container" | "cloudflare" | "crabbox" | "trusted-host" | "vercel"

export interface PackCapabilityRef {
  name: string
  options?: PackJsonObject
}

/** A plugin by reference, in the Agent Plugins layout (`plugin.json`, `skills/`, `mcp.json`, `hooks.json`). The hash pins its content. */
export interface PackPluginRef {
  name: string
  source: string
  hash: string
}

export type PackSetupStep =
  | { kind: "install", packageManager: "bun" | "npm" | "pnpm" | "yarn", frozen?: boolean }
  | { kind: "clone", repo: string, commit: string, path?: string }
  | { kind: "run", command: string, args?: string[], cwd?: string }

export type PackNetwork = "allow-all" | "deny-all" | { allow: string[] }

export interface PackAgent {
  name: string
  description?: string
  version?: string
  driver: { kind: PackDriverKind, options?: PackJsonObject }
  capabilities?: PackCapabilityRef[]
  plugins?: PackPluginRef[]
}

export interface PackOptions {
  setup?: PackSetupStep[]
  permissions?: { network: PackNetwork }
  budget?: { tokens?: number, usd?: number | string, mode?: "enforce" | "observe" }
  output?: { schema: PackJsonObject }
}

export interface AgentPack {
  format: "vitehub.agent-pack"
  version: 1
  agent: PackAgent
  setup: PackSetupStep[]
  permissions: { network: PackNetwork }
  budget?: NonNullable<PackOptions["budget"]>
  output?: NonNullable<PackOptions["output"]>
  /** `sha256-` and the hex digest of every other field, as canonical JSON. */
  hash: string
  /** The same digest for `setup` and `permissions` only. Use it as the key of a prepared snapshot. */
  setupHash: string
}

export interface LoadPackOptions {
  /** The hash that you pinned when you reviewed the pack. */
  expectedHash: string
  /** `third-party` is the default. A third-party pack never loads for `trusted-host`. */
  origin?: "first-party" | "third-party"
  host?: PackHost
  /** Capability factories by name. A pack that names a Capability that is not here does not load. */
  capabilities?: Record<string, (options: PackJsonObject) => AgentCapabilityDefinition>
}

export interface LoadedPack {
  pack: AgentPack
  agent: AgentDefinition
}

const text = v.pipe(v.string(), v.minLength(1))
const commit = v.pipe(v.string(), v.regex(/^[0-9a-f]{40}$/, "must be a full 40-character commit hash"))
const digest = v.pipe(v.string(), v.regex(/^sha256-[0-9a-f]{64}$/, "must look like sha256-<64 hex digits>"))
const hostname = v.pipe(v.string(), v.regex(/^(?:\*\.)?(?:[a-z0-9-]+\.)+[a-z]{2,}$/i, "must be a hostname such as api.example.com or *.example.com"))
const jsonObject = v.custom<PackJsonObject>(value => isJsonObject(value), "must be a plain JSON object")

function isJson(value: unknown): value is PackJson {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true
  if (typeof value === "number") return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(isJson)
  return isJsonObject(value)
}

function isJsonObject(value: unknown): value is PackJsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const prototype = Reflect.getPrototypeOf(value)
  return (prototype === Object.prototype || prototype === null) && Object.values(value).every(isJson)
}

const packSchema = v.strictObject({
  format: v.literal("vitehub.agent-pack"),
  version: v.literal(1),
  agent: v.strictObject({
    name: text,
    description: v.optional(v.string()),
    version: v.optional(v.string()),
    driver: v.strictObject({ kind: v.picklist(packDriverKinds), options: v.optional(jsonObject) }),
    capabilities: v.optional(v.array(v.strictObject({ name: text, options: v.optional(jsonObject) }))),
    plugins: v.optional(v.array(v.strictObject({ name: text, source: text, hash: digest }))),
  }),
  setup: v.array(v.variant("kind", [
    v.strictObject({ kind: v.literal("install"), packageManager: v.picklist(["bun", "npm", "pnpm", "yarn"]), frozen: v.optional(v.boolean()) }),
    v.strictObject({ kind: v.literal("clone"), repo: text, commit, path: v.optional(text) }),
    v.strictObject({ kind: v.literal("run"), command: text, args: v.optional(v.array(v.string())), cwd: v.optional(text) }),
  ])),
  permissions: v.strictObject({
    network: v.union([v.literal("allow-all"), v.literal("deny-all"), v.strictObject({ allow: v.array(hostname) })]),
  }),
  budget: v.optional(v.strictObject({
    tokens: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
    usd: v.optional(v.union([v.pipe(v.number(), v.minValue(0)), text])),
    mode: v.optional(v.picklist(["enforce", "observe"])),
  })),
  output: v.optional(v.strictObject({ schema: jsonObject })),
  hash: digest,
  setupHash: digest,
})

async function sha256(value: unknown): Promise<string> {
  const bytes = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson(value)))
  return `sha256-${[...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, "0")).join("")}`
}

async function sealPack(body: Omit<AgentPack, "hash" | "setupHash">): Promise<AgentPack> {
  const setupHash = await sha256({ setup: body.setup, permissions: body.permissions })
  const hash = await sha256({ ...body, setupHash })
  return { ...body, hash, setupHash }
}

function checkedPack(value: unknown): AgentPack {
  const result = v.safeParse(packSchema, value)
  if (!result.success) {
    const problem = result.issues.map((issue) => {
      const path = issue.path?.map(part => String(part.key)).join(".")
      return `${path ? `${path}: ` : ""}${issue.message}`
    }).join("; ")
    throw agentDiagnostics.AGENT_PACK_INVALID({ problem })
  }
  return result.output
}

/**
 * Seal the data of an Agent into a pack with a content hash. The result is plain JSON: store it with `JSON.stringify()`.
 * `permissions.network` defaults to `"deny-all"`.
 */
export async function definePack(agent: PackAgent, options: PackOptions = {}): Promise<AgentPack> {
  const { setup = [], permissions = { network: "deny-all" }, budget, output } = options
  const body = { format: "vitehub.agent-pack" as const, version: 1 as const, agent, setup, permissions, ...(budget && { budget }), ...(output && { output }) }
  return checkedPack(await sealPack(body))
}

type DriverFactory = (options: PackJsonObject) => BuiltInAgentDriver

function driverOptions<TOptions>(options: PackJsonObject): TOptions {
  // SAFETY: JSON that a pack holds has no type of its own, and the Driver factory reads the fields it knows.
  return options as TOptions
}

const driverFactories: Record<PackDriverKind, DriverFactory> = {
  acp: options => acpDriver(driverOptions(options)),
  antigravity: options => antigravityDriver(driverOptions(options)),
  "claude-code": options => claudeCodeDriver(driverOptions(options)),
  codex: options => codexDriver(driverOptions(options)),
  cursor: options => cursorDriver(driverOptions(options)),
  fx: options => fxDriver(driverOptions(options)),
  gemini: options => geminiDriver(driverOptions(options)),
  kimi: options => kimiDriver(driverOptions(options)),
  kiro: options => kiroDriver(driverOptions(options)),
  muse: options => museDriver(driverOptions(options)),
  opencode: options => opencodeDriver(driverOptions(options)),
  pi: options => piDriver(driverOptions(options)),
}

function jsonSchemaOutput(schema: PackJsonObject): StandardSchemaV1<unknown, unknown> {
  const validator = new Validator(schema, "2020-12")
  return {
    "~standard": {
      version: 1,
      vendor: "vitehub-pack",
      validate(value) {
        const result = validator.validate(value)
        return result.valid ? { value } : { issues: result.errors.map(error => ({ message: error.error })) }
      },
    },
  }
}

/**
 * Check a pack, verify its hash against `expectedHash`, and rebuild its Agent Definition.
 * `json` is the text of a pack or its parsed value. The hash is computed again from the content, so a pack that was
 * edited after it was sealed does not load, even when its `hash` field was edited to match.
 */
export async function loadPack(json: unknown, options: LoadPackOptions): Promise<LoadedPack> {
  let value = json
  if (typeof json === "string") {
    try {
      value = JSON.parse(json)
    }
    catch (error) {
      throw agentDiagnostics.AGENT_PACK_INVALID({ problem: `The text is not JSON: ${error instanceof Error ? error.message : String(error)}` })
    }
  }
  const pack = checkedPack(value)
  const { hash, setupHash, ...rest } = pack
  const setupActual = await sha256({ setup: pack.setup, permissions: pack.permissions })
  const actual = await sha256({ ...rest, setupHash: setupActual })
  if (actual !== options.expectedHash || actual !== hash || setupActual !== setupHash) {
    throw agentDiagnostics.AGENT_PACK_HASH_MISMATCH({ expected: options.expectedHash, actual })
  }
  if (options.host === "trusted-host" && (options.origin ?? "third-party") === "third-party") {
    throw agentDiagnostics.AGENT_PACK_UNTRUSTED_HOST({ name: pack.agent.name })
  }
  const capabilities = (pack.agent.capabilities ?? []).map((ref) => {
    const factory = options.capabilities?.[ref.name]
    if (!factory) throw agentDiagnostics.AGENT_PACK_CAPABILITY_UNKNOWN({ name: ref.name })
    return factory(ref.options ?? {})
  })
  const { agent: definition, budget, output } = pack
  const agent = defineAgent({
    name: definition.name,
    ...(definition.description && { description: definition.description }),
    ...(definition.version && { version: definition.version }),
    driver: { ...driverFactories[definition.driver.kind](definition.driver.options ?? {}), ...(output && { output: { schema: jsonSchemaOutput(output.schema) } }) },
    ...(capabilities.length > 0 && { capabilities }),
    ...(budget && { budget }),
  })
  return { pack, agent }
}
