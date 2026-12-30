import type { ReadonlyWorkspaceFacade, WorkspaceDefinition } from "@vite-hub/workspace"
import { normalizeWorkspaceSourcesMetadata } from "@vite-hub/workspace/source-metadata"
import { isRuntimeRecord } from "./runtime-type.ts"
import { redactCredentialText } from "./credential-redaction.ts"
import { agentInvocationConfigurationUpdatedContextKey } from "../invocation-context.ts"
import { inspectAgentTools } from "../tool-inspection.ts"
import type {
  AgentDriverKind,
  AgentInspectionValue,
  AgentCapabilityInspection,
  AgentInvocationContextStore,
  AgentTelemetryConfiguration,
  AgentToolSet,
} from "../types.ts"

interface AgentTelemetryConfigurationState {
  value: AgentTelemetryConfiguration
  source: AgentTelemetryConfiguration
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

const configurationByContext = new WeakMap<AgentInvocationContextStore, AgentTelemetryConfigurationState>()
const configuredContexts = new WeakSet<AgentInvocationContextStore>()
const inspectionsByContext = new WeakMap<AgentInvocationContextStore, Map<string, AgentCapabilityInspection>>()
const configurationUpdates = new WeakMap<AgentInvocationContextStore, Promise<void>>()

function enqueueConfigurationUpdate(context: AgentInvocationContextStore, update: () => Promise<void>): Promise<void> {
  const previous = configurationUpdates.get(context) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(update)
  configurationUpdates.set(context, next)
  return next
}

export async function setAgentCapabilityInspection(
  context: AgentInvocationContextStore,
  id: string,
  inspection: AgentCapabilityInspection,
): Promise<void> {
  const budget = { maxDepth: 64, truncated: false }
  const safe = safeMetadataValue(inspection, "", 0, new WeakSet(), budget)
  if (!safe || Array.isArray(safe) || typeof safe !== "object") return
  // SAFETY: Serialization preserves the inspection fields and only omits unsupported values.
  const snapshot = { ...safe, ...(budget.truncated ? { truncated: true } : {}) } as AgentCapabilityInspection
  await enqueueConfigurationUpdate(context, async () => {
    let inspections = inspectionsByContext.get(context)
    if (!inspections) inspectionsByContext.set(context, inspections = new Map())
    inspections.set(id, snapshot)
    const current = configurationByContext.get(context)
    if (!current) return
    const nextSource = withSingleCapabilityInspection(current.source, id, snapshot)
    const nextValue = withSingleCapabilityInspection(current.value, id, snapshot)
    configurationByContext.set(context, { value: nextValue, source: nextSource })
    await context.get(agentInvocationConfigurationUpdatedContextKey)?.()
  })
}

function withSingleCapabilityInspection(
  configuration: AgentTelemetryConfiguration,
  id: string,
  snapshot: AgentCapabilityInspection,
): AgentTelemetryConfiguration {
  if (!configuration.capabilities?.some(capability => capability.id === id)) return configuration
  return {
    ...configuration,
    capabilities: configuration.capabilities.map(capability => (
      capability.id === id ? { ...capability, inspection: snapshot } : capability
    )),
  }
}

function withCapabilityInspections(context: AgentInvocationContextStore, configuration: AgentTelemetryConfiguration): AgentTelemetryConfiguration {
  const inspections = inspectionsByContext.get(context)
  if (!inspections?.size) return configuration
  return {
    ...configuration,
    capabilities: configuration.capabilities?.map(capability => ({
      ...capability,
      ...(inspections.has(capability.id) ? { inspection: inspections.get(capability.id) } : {}),
    })),
  }
}

function secretMetadataKey(key: string): boolean {
  if (/^(?:max|min)[-_]?tokens?$/i.test(key)) return false
  const normalized = key
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
  return /(?:^|[-_])(?:api[-_]?key|auth(?:entication|orization)?|cookies?|credentials?|passwords?|private[-_]?key|secrets?|sessions?|signing[-_]?key|tokens?)(?:$|[-_])/i.test(normalized)
    || /^[A-Z0-9]+$/.test(key) && /(?:APIKEY|AUTH|COOKIE|CREDENTIAL|PASSWORD|PRIVATEKEY|SECRET|SESSION|SIGNINGKEY|TOKEN)/.test(key)
}

function safeMetadataValue(
  value: unknown,
  key = "",
  depth = 0,
  seen = new WeakSet<object>(),
  budget?: { maxDepth: number, truncated: boolean },
): AgentInspectionValue | undefined {
  if (secretMetadataKey(key)) return "[redacted]"
  if (typeof value === "string") return redactCredentialText(value)
  if (value === null || typeof value === "boolean") return value
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (!value || typeof value !== "object" || depth >= (budget?.maxDepth ?? 16) || seen.has(value)) {
    if (budget) budget.truncated = true
    return
  }

  seen.add(value)
  try {
    if (Array.isArray(value)) {
      return value.flatMap((item) => {
        const child = safeMetadataValue(item, "", depth + 1, seen, budget)
        return child === undefined ? [] : [child]
      })
    }
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) {
      if (budget) budget.truncated = true
      return
    }
    return Object.fromEntries(Object.entries(value)
      .sort(([left], [right]) => compareCodeUnits(left, right))
      .flatMap(([childKey, item]) => {
        const child = safeMetadataValue(item, childKey, depth + 1, seen, budget)
        return child === undefined ? [] : [[childKey, child]]
      }))
  }
  catch {
    if (budget) budget.truncated = true
    return
  }
  finally {
    seen.delete(value)
  }
}

export function safeAgentTelemetryMetadata(value: unknown): Record<string, AgentInspectionValue> | undefined {
  const safe = safeMetadataValue(value)
  return safe && !Array.isArray(safe) && typeof safe === "object" && Object.keys(safe).length
    ? safe
    : undefined
}

const freeFormSecretPattern = /(?:api[_-]?key|access[_-]?token|password|secret|credential|authorization|bearer|private[_-]?key)/i

function serializeConfigurationNode(
  value: unknown,
  key: string,
  secretAncestor: boolean,
  checkFreeForm: boolean,
  isTopLevel: boolean,
  state: { containsSecrets: boolean },
): string | undefined {
  const secret = secretAncestor || secretMetadataKey(key)
  if (value === undefined) {
    if (secret) state.containsSecrets = true
    return undefined
  }
  if (typeof value === "string") {
    if (!state.containsSecrets) {
      if (secret) {
        if (value !== "[redacted]") state.containsSecrets = true
      }
      else if (redactCredentialText(value) !== value) {
        state.containsSecrets = true
      }
      else if (checkFreeForm && freeFormSecretPattern.test(value)) {
        state.containsSecrets = true
      }
    }
    return JSON.stringify(value)
  }
  if (value === null || typeof value === "boolean" || typeof value === "number") {
    if (secret) state.containsSecrets = true
    return JSON.stringify(value)
  }
  if (typeof value !== "object") {
    if (secret) state.containsSecrets = true
    return undefined
  }
  if (Array.isArray(value)) {
    const parts: string[] = []
    for (const item of value) {
      parts.push(serializeConfigurationNode(item, "", secret, checkFreeForm, false, state) ?? "null")
    }
    return `[${parts.join(",")}]`
  }
  const entries = Object.entries(value).sort(([left], [right]) => compareCodeUnits(left, right))
  const parts: string[] = []
  for (const [childKey, child] of entries) {
    const childFreeForm = checkFreeForm || (isTopLevel && (childKey === "instructions" || childKey === "tools" || childKey === "metadata"))
    if (childFreeForm && !state.containsSecrets && child !== undefined && freeFormSecretPattern.test(childKey)) {
      state.containsSecrets = true
    }
    const serializedChild = serializeConfigurationNode(child, childKey, secret, childFreeForm, false, state)
    if (serializedChild !== undefined) parts.push(`${JSON.stringify(childKey)}:${serializedChild}`)
  }
  return `{${parts.join(",")}}`
}

let configurationFingerprintKey: ReturnType<typeof crypto.subtle.importKey> | undefined

export async function agentTelemetryConfigurationFingerprint(
  configuration: AgentTelemetryConfiguration,
): Promise<string> {
  const { fingerprint: _fingerprint, ...value } = configuration
  const facts = {
    ...value,
    capabilities: value.capabilities?.map(({ inspection: _inspection, ...capability }) => capability),
    ...(value.tools ? { tools: value.tools.map(({ icon: _icon, label: _label, ...tool }) => tool) } : {}),
  }
  const state = { containsSecrets: false }
  const serialized = serializeConfigurationNode(facts, "", false, false, true, state) ?? "{}"
  const bytes = new TextEncoder().encode(serialized)
  const containsSecrets = state.containsSecrets
  let digest: ArrayBuffer
  if (containsSecrets) {
    configurationFingerprintKey ??= globalThis.crypto.subtle.generateKey(
      { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
    )
    digest = await globalThis.crypto.subtle.sign("HMAC", await configurationFingerprintKey, bytes)
  }
  else {
    digest = await globalThis.crypto.subtle.digest("SHA-256", bytes)
  }
  return `${containsSecrets ? "hmac_sha256" : "sha256"}_${[...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("")}`
}

async function withConfigurationFingerprint(
  configuration: AgentTelemetryConfiguration,
): Promise<AgentTelemetryConfiguration> {
  return {
    ...configuration,
    fingerprint: await agentTelemetryConfigurationFingerprint(configuration),
  }
}

function redactConfigurationValue(
  value: unknown,
  seen = { public: new WeakMap<object, unknown>(), secret: new WeakMap<object, unknown>() },
  key = "",
  secretAncestor = false,
): unknown {
  const secret = secretAncestor || secretMetadataKey(key)
  if (typeof value === "string") {
    if (secret) return "[redacted]"
    return redactCredentialText(value)
  }
  if (!value || typeof value !== "object") return secret ? "[redacted]" : value
  const visited = secret ? seen.secret : seen.public
  const existing = visited.get(value)
  if (existing) return existing
  if (Array.isArray(value)) {
    const result: unknown[] = []
    visited.set(value, result)
    for (const child of value) result.push(redactConfigurationValue(child, seen, "", secret))
    return result
  }
  const result: Record<string, unknown> = {}
  visited.set(value, result)
  for (const [childKey, child] of Object.entries(value)) result[childKey] = redactConfigurationValue(child, seen, childKey, secret)
  return result
}

function redactTelemetryConfiguration(configuration: AgentTelemetryConfiguration): AgentTelemetryConfiguration {
  // SAFETY: Redaction preserves configuration structure; secret primitive values become redaction markers.
  const redacted = redactConfigurationValue(configuration) as AgentTelemetryConfiguration
  return redacted
}

export function markAgentTelemetryConfiguration(
  context: AgentInvocationContextStore,
): void {
  configuredContexts.add(context)
}

export async function setAgentTelemetryConfiguration(
  context: AgentInvocationContextStore,
  value: AgentTelemetryConfiguration,
): Promise<void> {
  configuredContexts.add(context)
  await enqueueConfigurationUpdate(context, async () => {
    const source = withCapabilityInspections(context, value)
    const fingerprinted = await withConfigurationFingerprint(source)
    configurationByContext.set(context, { value: redactTelemetryConfiguration(fingerprinted), source })
  })
}

export function hasAgentTelemetryConfiguration(context: AgentInvocationContextStore): boolean {
  return configuredContexts.has(context)
}

export async function updateAgentTelemetryConfiguration(
  context: AgentInvocationContextStore,
  patch: Partial<Pick<AgentTelemetryConfiguration, "instructions" | "tools" | "workspace">> & {
    driver?: Partial<AgentTelemetryConfiguration["driver"]>
  },
): Promise<void> {
  await enqueueConfigurationUpdate(context, async () => {
    const current = configurationByContext.get(context)
    if (!current) return
    const { driver, ...valuePatch } = patch
    const source = current.source
    if (valuePatch.tools) {
      const owners = new Map(source.tools?.map(tool => [tool.name, tool.capabilityId]))
      valuePatch.tools = valuePatch.tools.map(tool => {
        const capabilityId = tool.capabilityId ?? owners.get(tool.name)
        return capabilityId ? { ...tool, capabilityId } : tool
      })
    }
    const hasPatch = Boolean(driver)
      || "instructions" in valuePatch
      || "tools" in valuePatch
      || "workspace" in valuePatch
    if (!hasPatch) {
      await context.get(agentInvocationConfigurationUpdatedContextKey)?.()
      return
    }
    const next = {
      ...source,
      ...valuePatch,
      ...(driver
        ? {
            driver: {
              ...source.driver,
              ...driver,
              kind: driver.kind ?? source.driver.kind,
              ...(driver.model
                ? { model: { ...source.driver.model, ...driver.model } }
                : {}),
            },
          }
        : {}),
    }
    const fingerprint = await agentTelemetryConfigurationFingerprint(next)
    const redactedPatch: Partial<AgentTelemetryConfiguration> = {}
    if ("instructions" in valuePatch) {
      // SAFETY: Redaction preserves the instructions structure; credential text is replaced in place.
      redactedPatch.instructions = redactConfigurationValue(valuePatch.instructions, undefined, "instructions", false) as AgentTelemetryConfiguration["instructions"]
    }
    if ("tools" in valuePatch) {
      // SAFETY: Redaction preserves the tools array structure; secret primitive values become redaction markers.
      redactedPatch.tools = redactConfigurationValue(valuePatch.tools, undefined, "tools", false) as AgentTelemetryConfiguration["tools"]
    }
    if ("workspace" in valuePatch) {
      // SAFETY: Redaction preserves the workspace structure; credential text is replaced in place.
      redactedPatch.workspace = redactConfigurationValue(valuePatch.workspace, undefined, "workspace", false) as AgentTelemetryConfiguration["workspace"]
    }
    const redactedDriver = driver
      ? (() => {
          // SAFETY: Redaction preserves the driver patch shape while masking secret fields.
          const redactedPatchDriver = redactConfigurationValue(driver, undefined, "driver", false) as Partial<AgentTelemetryConfiguration["driver"]>
          return {
            ...current.value.driver,
            ...redactedPatchDriver,
            kind: redactedPatchDriver.kind ?? current.value.driver.kind,
            ...(driver.model
              ? {
                  model: {
                    ...current.value.driver.model,
                    // SAFETY: Redaction preserves the driver model patch shape while masking secret fields.
                    ...(redactConfigurationValue(driver.model, undefined, "model", false) as NonNullable<AgentTelemetryConfiguration["driver"]["model"]>),
                  },
                }
              : {}),
          }
        })()
      : undefined
    const nextValue: AgentTelemetryConfiguration = {
      ...current.value,
      ...redactedPatch,
      ...(redactedDriver ? { driver: redactedDriver } : {}),
      fingerprint,
    }
    configurationByContext.set(context, { value: nextValue, source: next })
    await context.get(agentInvocationConfigurationUpdatedContextKey)?.()
  })
}

export function getAgentTelemetryConfiguration(
  context: AgentInvocationContextStore,
): AgentTelemetryConfigurationState | undefined {
  return configurationByContext.get(context)
}

export async function observeAgentWorkspaceRevision(workspace: ReadonlyWorkspaceFacade) {
  try {
    return await workspace.history.head()
  }
  catch {
    return undefined
  }
}

export function agentTelemetryWorkspaceSources(sources: WorkspaceDefinition["sources"]): Array<string | { id: string; repository: string }> {
  return Object.entries(sources ?? {}).sort(([left], [right]) => compareCodeUnits(left, right)).map(([key, entry]) => {
    if (typeof entry === "string") return key
    const source = normalizeWorkspaceSourcesMetadata({ [key]: entry })[0]?.source
    const rawFingerprint = isRuntimeRecord(source) && isRuntimeRecord(source.fingerprint) ? source.fingerprint : undefined
    let fingerprint = rawFingerprint
    while (fingerprint && "sourceResolution" in fingerprint && isRuntimeRecord(fingerprint.source)) fingerprint = fingerprint.source
    const sourceOptions = fingerprint && isRuntimeRecord(fingerprint.options) ? fingerprint.options : undefined
    const githubSource = isRuntimeRecord(source) && source.name === "github"
    const repo = githubSource ? (fingerprint && typeof fingerprint.repo === "string" ? fingerprint.repo : sourceOptions?.repo) : undefined
    const repository = typeof repo === "string" && /^[\w.-]+\/[\w.-]+$/.test(repo)
      ? repo
      : undefined
    return repository ? { id: key, repository } : key
  })
}

export interface BuildAgentTelemetryConfigurationInput {
  activeWorkspace?: ReadonlyWorkspaceFacade
  activeWorkspaceDefinition?: WorkspaceDefinition
  agent?: { name?: string, version?: string }
  capabilities: ReadonlyArray<{ id: string, inspection?: AgentCapabilityInspection, metadata?: unknown }>
  channels?: Record<string, { kind: string }>
  configuredDriverProvider?: string
  driverContributions: ReadonlyArray<{ capabilityId: string, kind: string, names?: readonly string[] }>
  driverKind: AgentDriverKind
  instructions?: string
  runtimeName: string
  telemetryMetadata: ReadonlyArray<{ capabilityId: string, metadata: unknown }>
  toolOriginalNames: ReadonlyMap<string, string>
  tools?: AgentToolSet
  workspaceMode: "read" | "write"
}

export async function buildAgentTelemetryConfiguration(
  input: BuildAgentTelemetryConfigurationInput,
): Promise<AgentTelemetryConfiguration> {
  const capabilityTelemetryMetadata = new Map<string, Record<string, AgentInspectionValue>>()
  const addCapabilityTelemetryMetadata = (id: string, metadata: unknown) => {
    if (!capabilityTelemetryMetadata.has(id)) capabilityTelemetryMetadata.set(id, {})
    const safeMetadata = safeAgentTelemetryMetadata(metadata)
    if (!safeMetadata) return
    capabilityTelemetryMetadata.set(id, { ...capabilityTelemetryMetadata.get(id), ...safeMetadata })
  }
  for (const capability of input.capabilities) {
    addCapabilityTelemetryMetadata(capability.id, capability.metadata)
  }
  for (const contribution of input.telemetryMetadata) {
    addCapabilityTelemetryMetadata(contribution.capabilityId, contribution.metadata)
  }
  const toolOwners = new Map(input.driverContributions
    .filter(contribution => contribution.kind === "Capability tools")
    .flatMap(contribution => (contribution.names || []).map(name => [name, contribution.capabilityId] as const)))
  const inspectedTools = inspectAgentTools(input.tools)?.map(tool => ({
    ...tool,
    ...(toolOwners.has(input.toolOriginalNames.get(tool.name) ?? tool.name) ? { capabilityId: toolOwners.get(input.toolOriginalNames.get(tool.name) ?? tool.name) } : {}),
  }))
  const workspaceRevision = input.activeWorkspace && input.driverKind !== "provider"
    ? await observeAgentWorkspaceRevision(input.activeWorkspace)
    : undefined
  return {
    agent: {
      ...(input.agent?.name ? { name: input.agent.name } : {}),
      ...(input.agent?.version ? { version: input.agent.version } : {}),
    },
    capabilities: [...capabilityTelemetryMetadata.entries()]
      .map(([id, metadata]) => {
        const inspection = input.capabilities.find(capability => capability.id === id)?.inspection
        return { id, ...(inspection ? { inspection } : {}), ...(Object.keys(metadata).length ? { metadata } : {}) }
      })
      .sort((left, right) => left.id.localeCompare(right.id)),
    ...(input.channels
      ? {
          channels: Object.entries(input.channels)
            .map(([id, channel]) => ({ id, kind: channel.kind }))
            .sort((left, right) => left.id.localeCompare(right.id)),
        }
      : {}),
    driver: {
      kind: input.driverKind,
      ...(input.configuredDriverProvider ? { provider: input.configuredDriverProvider } : {}),
    },
    ...(input.instructions ? { instructions: [input.instructions] } : {}),
    runtime: {
      name: input.runtimeName,
    },
    ...(inspectedTools ? { tools: inspectedTools } : {}),
    ...(input.activeWorkspaceDefinition
      ? {
          workspace: {
            mode: input.workspaceMode,
            ...(input.activeWorkspaceDefinition.name ? { name: input.activeWorkspaceDefinition.name } : {}),
            ...(workspaceRevision ? { ref: workspaceRevision.ref, revision: workspaceRevision.id } : {}),
            ...(input.activeWorkspaceDefinition.sources ? { sources: agentTelemetryWorkspaceSources(input.activeWorkspaceDefinition.sources) } : {}),
          },
        }
      : {}),
  }
}
