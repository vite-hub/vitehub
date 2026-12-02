import { invariant } from "@vite-hub/internal/invariant"
import { agentDiagnostics } from "./agent-diagnostics.ts"
import { discoveredAgentName, discoveredAgentWorkspace } from "./internal/discovered-agent-name.ts"
import { agentDefinitionSourceSymbol } from "./internal/agent-definition-source.ts"
import { declaredAgentWorkspace, registeredWorkspaceAgentNames } from "./internal/workspace-agent-registration.ts"
import { resolveAgentPresetExtension } from "./agent-presets.ts"
import { mergeAgentChannels } from "./internal/named-channels.ts"
import { joinInstructionParts, resolveAgentInstructions } from "./agent-instructions.ts"
import type { AgentAdapterInstructions, AgentAdapterMetadataContext, AgentDefinition, AgentInterceptOutputCarrier, AgentSettings } from "./types.ts"

type LayerAgentDefinition = Omit<AgentDefinition, keyof AgentInterceptOutputCarrier> & AgentInterceptOutputCarrier

interface ConfiguredLayer {
  options: Record<string, unknown>
  configure: (options: Record<string, unknown>) => unknown
  // Each child layer's overrides, oldest first. They apply one at a time so `{ extend }` receives the complete parent document.
  overrides: readonly Record<string, unknown>[]
  configKey?: string
}

interface AgentLayerMetadata {
  options: AgentSettings
  configured?: ConfiguredLayer
  defaults?: Partial<AgentSettings>
  parent?: object
}

export const agentLayerMetadata: unique symbol = Symbol("vitehub.agent.layer")
const colocatedSkills = Symbol.for("vitehub.agent.colocatedSkills")

function layerMetadata(value: unknown): AgentLayerMetadata | undefined {
  if (!value || typeof value !== "object") return
  // SAFETY: This private symbol is attached only by this module.
  return (value as { [agentLayerMetadata]?: AgentLayerMetadata })[agentLayerMetadata]
}

function rememberLayerMetadata(value: Record<string, unknown>, metadata: AgentLayerMetadata): void {
  Object.defineProperty(value, agentLayerMetadata, { configurable: true, value: metadata })
}

// Discovery attaches colocated Skills after modules that extend a definition have run.
// Read them from the parent when the child resolves instead of copying them now.
function inheritColocatedSkills(parent: Record<string, unknown>, child: Record<string, unknown>): void {
  if (parent === child) return
  Object.defineProperty(child, colocatedSkills, {
    configurable: true,
    enumerable: true,
    get: () => Reflect.get(parent, colocatedSkills),
  })
}

function nativePrototype(value: unknown, constructor: { readonly prototype: object }): boolean {
  if (value === null || typeof value !== "object") return false
  const prototype = Object.getPrototypeOf(value)
  if (prototype === constructor.prototype) return true
  if (prototype === null || typeof prototype !== "object") return false
  const descriptor = Object.getOwnPropertyDescriptor(prototype, "constructor")
  if (!descriptor || !("value" in descriptor) || typeof descriptor.value !== "function") return false
  return Function.prototype.toString.call(descriptor.value) === Function.prototype.toString.call(constructor)
    && Object.getOwnPropertyDescriptor(descriptor.value, "prototype")?.value === prototype
}

function nativeBuffer(value: unknown): boolean {
  if (globalThis.Buffer === undefined || value === null || typeof value !== "object") return false
  const prototype = Object.getPrototypeOf(value)
  if (!prototype || typeof prototype !== "object") return false
  const descriptor = Object.getOwnPropertyDescriptor(prototype, "constructor")
  if (!descriptor || !("value" in descriptor) || typeof descriptor.value !== "function") return false
  // A subclass inherits Buffer's static helpers, while each native Buffer
  // constructor owns them. This also works when the constructor is foreign.
  return Function.prototype.toString.call(descriptor.value) === Function.prototype.toString.call(Buffer)
    && Object.getOwnPropertyDescriptor(descriptor.value, "from") !== undefined
    && Object.getOwnPropertyDescriptor(descriptor.value, "alloc") !== undefined
    && Object.getOwnPropertyDescriptor(descriptor.value, "isBuffer") !== undefined
    && Object.getOwnPropertyDescriptor(descriptor.value, "prototype")?.value === prototype
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object"
    && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === null || nativePrototype(value, Object))
}

// These maps contain definitions and callbacks, not configuration to merge recursively.
const opaqueOptions = new Set(["data", "messages.meta", "messages.state", "invocations", "runtime", "github", "driver.output", "driver.model", "driver.launch", "driver.gateway"])
const definitionMaps = new Set(["workspace.sources", "workspace.skills"])

type RequirementsExtension = (inherited: readonly string[]) => unknown

function requirementsExtension(value: unknown): RequirementsExtension | undefined {
  // SAFETY: Driver validation checks the list that the function returns.
  return typeof value === "function" ? value as RequirementsExtension : undefined
}

// A function in `driver.requirements` receives the inherited list. An array replaces it.
function inheritRequirements(parent: unknown, child: Record<string, unknown>): Record<string, unknown> {
  const extend = requirementsExtension(child.requirements)
  if (!extend) return child
  const inherited = record(parent) ? parent.requirements : undefined
  const inheritedExtension = requirementsExtension(inherited)
  if (inheritedExtension) {
    return { ...child, requirements: (list: readonly string[]) => extend(asRequirementList(inheritedExtension(list))) }
  }
  // Keep the function until a layer provides a list. resolveDriverExtensions() applies it to [] at the end.
  if (!Array.isArray(inherited)) return child
  return { ...child, requirements: extend([...inherited]) }
}

function asRequirementList(value: unknown): readonly string[] {
  // SAFETY: Driver validation rejects a final value that is not a list of command names.
  return Array.isArray(value) ? value as string[] : []
}

type InstructionsExtension = (inherited: string) => string

function instructionsExtension(value: unknown): InstructionsExtension | undefined {
  if (!record(value) || typeof value.extend !== "function" || "template" in value || "mode" in value) return
  // SAFETY: extendInstructions() checks the document that the function returns.
  return value.extend as InstructionsExtension
}

function extendInstructions(extend: InstructionsExtension, inherited: string): string {
  const document: unknown = extend(inherited)
  if (typeof document !== "string") throw agentDiagnostics.AGENT_INSTRUCTIONS_EXTEND_INVALID()
  return document
}

// `{ extend }` in `driver.instructions` receives the inherited document. Other values replace it or fill its template slot.
function inheritInstructions(parent: unknown, extend: InstructionsExtension): unknown {
  // Keep the function until a layer provides instructions. resolveDriverExtensions() applies it to "" at the end.
  if (parent === undefined) return { extend }
  const parentExtend = instructionsExtension(parent)
  if (parentExtend) return { extend: (inherited: string) => extendInstructions(extend, extendInstructions(parentExtend, inherited)) }
  const parts = [parent].flat()
  if (parts.every(part => typeof part === "string")) return extendInstructions(extend, joinInstructionParts(parts))
  // Callbacks and templates resolve for each Invocation, so the child receives their document then.
  return async (context: AgentAdapterMetadataContext) =>
    // SAFETY: defineAgent() typed the parent layer value as Driver instructions.
    extendInstructions(extend, await resolveAgentInstructions(parent as AgentAdapterInstructions, context))
}

/** Resolve a remaining `driver.requirements` or `driver.instructions` extension without a parent value. */
function resolveDriverExtensions(settings: unknown): unknown {
  if (!record(settings) || !record(settings.driver)) return settings
  const extendRequirements = requirementsExtension(settings.driver.requirements)
  const extend = instructionsExtension(settings.driver.instructions)
  if (!extendRequirements && !extend) return settings
  return {
    ...settings,
    driver: {
      ...settings.driver,
      ...(extendRequirements ? { requirements: extendRequirements([]) } : {}),
      ...(extend ? { instructions: extendInstructions(extend, "") } : {}),
    },
  }
}

interface ExtensibleCapability {
  id: string
  extend?: unknown
}

function extensibleCapability(value: unknown): value is ExtensibleCapability {
  return record(value) && typeof value.id === "string"
}

// A child Capability with `extend()` combines with the parent's Capability of the same `id`.
function extendCapability(inherited: unknown, capability: ExtensibleCapability): unknown {
  if (inherited === undefined || inherited === capability || typeof capability.extend !== "function") return capability
  const extended: unknown = Reflect.apply(capability.extend, capability, [inherited])
  if (!extensibleCapability(extended) || extended.id !== capability.id) {
    throw agentDiagnostics.AGENT_CAPABILITY_EXTEND_ID_CHANGED({ id: capability.id })
  }
  return extended
}

// A hook that both layers define runs the parent's hook first, then the child's.
function composeHooks(parent: Record<string, unknown>, child: Record<string, unknown>): Record<string, unknown> {
  const hooks = { ...parent }
  for (const [name, hook] of Object.entries(child)) {
    if (name === "__proto__" || name === "constructor" || name === "prototype") continue
    const inherited = hooks[name]
    hooks[name] = inherited === undefined || inherited === hook ? hook : composeHook(name, inherited, hook)
  }
  return hooks
}

function composeHook(name: string, parent: unknown, child: unknown): unknown {
  if (name === "hook:observe") return [...hookList(parent), ...hookList(child)]
  if (typeof parent !== "function" || typeof child !== "function") return child
  return async (...args: unknown[]) => {
    const inherited: unknown = await Reflect.apply(parent, undefined, args)
    const own: unknown = await Reflect.apply(child, undefined, args)
    // Outcome hooks can return delivery effects. Keep the effects of both hooks.
    return inherited && own ? [inherited, own] : inherited || own
  }
}

function hookList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value === undefined ? [] : [value]
}

function merge(parent: unknown, child: unknown, path: string): unknown {
  if (child === undefined) return parent
  if (path === "driver.instructions") {
    const extend = instructionsExtension(child)
    if (extend) return inheritInstructions(parent, extend)
    if (record(child)) return child
    if (record(parent) && "template" in parent) return { ...parent, content: child }
    return child
  }
  if (path === "driver") {
    if (record(child)) child = inheritRequirements(parent, child)
    if (record(child) && record(parent) && !("kind" in parent) && !("kind" in child)
      && "model" in parent && typeof child.model === "object" && !("run" in child)) {
      return {
        ...parent,
        ...child,
        instructions: merge(parent.instructions, child.instructions, "driver.instructions"),
      }
    }
    if (record(child) && ("run" in child || (record(parent) && "run" in parent && "model" in child))) {
      if (record(parent) && ("run" in parent || "model" in parent) && "model" in child && "instructions" in parent && "instructions" in child) {
        return {
          ...parent,
          ...child,
          instructions: merge(parent.instructions, child.instructions, "driver.instructions"),
        }
      }
      return child
    }
    if (record(child) && typeof child.model === "object") return child
  }
  if (path === "workspace" && parent && child && typeof parent === "object" && typeof child === "object"
    && !Array.isArray(parent) && !Array.isArray(child)) {
    const parentIsReference = Object.hasOwn(parent, "name") && typeof (parent as Record<string, unknown>).name === "string"
    const childIsReference = Object.hasOwn(child, "name") && typeof (child as Record<string, unknown>).name === "string"
    if (parentIsReference !== childIsReference) return child
    parent = { ...parent }
    child = { ...child }
  }
  if (opaqueOptions.has(path)) return child
  if (path === "capabilities") {
    if (!Array.isArray(parent) || !Array.isArray(child)) return child
    const capabilities = new Map<string, unknown>()
    const inherited = new Map<string, unknown>()
    for (const [index, capability] of [...parent, ...child].entries()) {
      if (!extensibleCapability(capability)) {
        throw agentDiagnostics.AGENT_CAPABILITY_ID_MISSING()
      }
      if (index < parent.length) inherited.set(capability.id, capability)
      capabilities.set(capability.id, index < parent.length ? capability : extendCapability(inherited.get(capability.id), capability))
    }
    return [...capabilities.values()]
  }
  if (!record(parent) || !record(child)) return child
  if (path === "hooks") return composeHooks(parent, child)
  if (path === "channels") return mergeAgentChannels(parent, child)
  if (definitionMaps.has(path)) return { ...parent, ...child }
  if (path === "driver" && child.kind !== undefined && child.kind !== parent.kind) {
    return {
      ...child,
      instructions: merge(parent.instructions, child.instructions, "driver.instructions"),
    }
  }
  // A different store provider or runtime is a complete replacement.
  for (const discriminator of ["kind", "provider"]) {
    if (child[discriminator] !== undefined && child[discriminator] !== parent[discriminator]) return { ...child }
  }
  return mergeRecord(parent, child, path)
}

function mergeRecord(parent: Record<string, unknown>, child: Record<string, unknown>, path: string): Record<string, unknown> {
  const merged = { ...parent }
  for (const [key, value] of Object.entries(child)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue
    merged[key] = merge(parent[key], value, path ? `${path}.${key}` : key)
  }
  return merged
}

function channelDriverKind(driver: Record<string, unknown>): unknown {
  return driver.kind ?? (driver.run !== undefined ? "run" : driver.ask !== undefined ? "ask" : "model")
}

export function mergeAgentChannelDriver(agentDriver: unknown, channelDriver: unknown): unknown {
  if (!record(channelDriver)) return channelDriver
  const kind = channelDriverKind(channelDriver)
  const parent = record(agentDriver) ? agentDriver : undefined
  const driver = parent && kind === channelDriverKind(parent)
    ? mergeRecord(parent, inheritRequirements(parent, channelDriver), "driver")
    : kind === "run" || kind === "ask"
      ? channelDriver
      : { ...channelDriver, instructions: merge(parent?.instructions, channelDriver.instructions, "driver.instructions") }
  const resolved = resolveDriverExtensions({
    driver: kind !== "ask" && parent?.output !== undefined && driver.output === undefined
      ? { ...driver, output: parent.output }
      : driver,
  })
  invariant(record(resolved), "Driver extensions resolve to settings")
  return resolved.driver
}

/** Rebuild a definition from configuration. Never copy a parent's bound runtime or invocation state. */
export function resolveAgentLayerOptions(input: unknown, ownsWorkspace: (settings: AgentSettings) => boolean, resolvePreset: (name: string) => unknown): unknown {
  input = resolveAgentPresetExtension(input, resolvePreset, mergePresetOptions)
  if (!record(input)) return input
  if (!("extends" in input)) {
    if ("options" in input) throw agentDiagnostics.AGENT_PRESET_OPTIONS_WITHOUT_CONFIGURE()
    return resolveDriverExtensions(input)
  }
  const { extends: parent, options: presetOptions, ...overrides } = input
  if (!parent || typeof parent !== "object" || !layerMetadata(parent)) {
    throw agentDiagnostics.AGENT_EXTENDS_INVALID()
  }
  const inherited = layerMetadata(parent)!
  const configured = inherited.configured
  if (!configured && "options" in input) {
    throw agentDiagnostics.AGENT_PRESET_OPTIONS_WITHOUT_CONFIGURE()
  }
  if (configured) {
    if (presetOptions !== undefined && !record(presetOptions)) {
      throw agentDiagnostics.AGENT_PRESET_OPTIONS_INVALID({ name: "preset" })
    }
    const options = mergePresetOptions(configured.options, presetOptions)
    const definition = configured.configure(mergePresetOptions({}, options))
    assertLayerDefinition(definition)
    const inheritedOverrides = [...configured.overrides, overrides]
    const { name: _parentName, ...defaults } = layerMetadata(definition)!.options
    const settings = inheritedOverrides.reduce<unknown>((document, layer, index) => {
      // Only the newest layer keeps its name.
      const { name: _inheritedName, ...rest } = layer
      return merge(document, index === inheritedOverrides.length - 1 ? layer : rest, "")
    }, defaults)
    invariant(record(settings), "merge() of record defaults and record layers returns a record")
    const { workspace: discoveredWorkspace, ...discoveryDefaults } = inherited.defaults ?? {}
    // Inspect final settings before discovery defaults can create Workspace access.
    // SAFETY: These settings combine a registered definition with its overrides.
    const applicableDefaults = ownsWorkspace(settings as AgentSettings)
      ? { ...discoveryDefaults, workspace: discoveredWorkspace }
      : discoveryDefaults
    const resolved = resolveDriverExtensions(merge(applicableDefaults, settings, ""))
    invariant(record(resolved), "merge() of record defaults and record overrides returns a record")
    // SAFETY: Resolved settings merge a registered definition with its overrides.
    rememberLayerMetadata(resolved, { options: resolved as AgentSettings, configured: { ...configured, options, overrides: inheritedOverrides }, defaults: inherited.defaults, parent })
    // Preserve application-owned decorations from the configure result on every reconfiguration.
    // SAFETY: resolved is the freshly merged Agent definition settings object.
    copyDefinitionDecorations(asMetadataTarget(definition), asMetadataTarget(resolved))
    const skills = Object.getOwnPropertyDescriptor(definition, colocatedSkills)
    const inheritedSkills = Object.getOwnPropertyDescriptor(parent, colocatedSkills)
    // A data property on the callback definition is discovered Skills, while a
    // manual composition uses a getter. Preserve the preset's live discovery
    // layer for the former; re-evaluate manual Skills with the new options.
    if (skills && inheritedSkills && "value" in skills) inheritColocatedSkills(asMetadataTarget(parent), asMetadataTarget(resolved))
    else if (skills) Object.defineProperty(resolved, colocatedSkills, skills)
    else inheritColocatedSkills(asMetadataTarget(parent), asMetadataTarget(resolved))
    return resolved
  }
  const { name: _parentName, ...defaults } = layerMetadata(parent)!.options
  const resolved = resolveDriverExtensions(merge(defaults, overrides, ""))
  invariant(record(resolved), "merge() of record defaults and record overrides returns a record")
  inheritColocatedSkills(asMetadataTarget(parent), asMetadataTarget(resolved))
  // SAFETY: Resolved settings merge a registered definition with its overrides.
  rememberLayerMetadata(resolved, { options: resolved as AgentSettings, defaults: inherited.defaults, parent })
  return resolved
}

export type DefinitionDecorationCarrier = Record<PropertyKey, unknown>

export function copyDefinitionDecorations(source: DefinitionDecorationCarrier, target: DefinitionDecorationCarrier): void {
  const frameworkProperties = new Set<PropertyKey>([
    discoveredAgentName, discoveredAgentWorkspace, agentDefinitionSourceSymbol, declaredAgentWorkspace, registeredWorkspaceAgentNames, "options", "configKey", "__vitehubAgentSettings", "__vitehubWorkspaceAgent", "__vitehubWorkspaceAgentOptions", agentLayerMetadata,
    "resolve", "run", "health", "status", "sandbox", "github", "capabilities", "channels", "chat", "cli", "description",
    "driver", "hooks", "invoker", "invocations", "messages", "name", "runtime", "runEvents", "uiMessageStream", "version", "workspace",
    "bindings", "commit", "loaders", "plugins", "rootDir", "rules", "sourceRootDir", "sources", "store", "mode",
    Symbol.for("vitehub.baseAgentResolve"), Symbol.for("vitehub.baseAgentDefinitionResolve"),
    Symbol.for("vitehub.baseAgentCapabilitiesResolver"), Symbol.for("vitehub.baseAgentModel"),
    Symbol.for("vitehub.baseAgentDriverKind"), Symbol.for("vitehub.baseAgentDriver"),
    Symbol.for("vitehub.baseAgentOutput"), Symbol.for("vitehub.baseAgentData"), Symbol.for("vitehub.baseAgentIntercept"),
    Symbol.for("vitehub.syntheticWorkspaceRun"),
  ])
  for (const key of Reflect.ownKeys(source)) {
    // Rebuild framework fields from layer settings instead of copying derived runtime state.
    if (frameworkProperties.has(key)) continue
    // Resolved settings and explicit overrides take precedence over callback decorations.
    if (Object.prototype.hasOwnProperty.call(target, key)) continue
    const descriptor = Object.getOwnPropertyDescriptor(source, key)
    if (descriptor) Object.defineProperty(target, key, descriptor)
  }
}

export function rememberAgentLayerOptions<T extends LayerAgentDefinition>(definition: T, options: AgentSettings, source: AgentSettings = options): T {
  const inherited = layerMetadata(source)
  // SAFETY: Agent definitions are mutable metadata carriers owned by this package.
  const metadataTarget = asMetadataTarget(definition)
  rememberLayerMetadata(metadataTarget, { options: { ...options }, configured: inherited?.configured, defaults: inherited?.defaults, parent: inherited?.parent })
  copyDefinitionDecorations(asMetadataTarget(source), metadataTarget)
  if (inherited?.parent && !Object.prototype.hasOwnProperty.call(definition, colocatedSkills)) {
    inheritColocatedSkills(asMetadataTarget(inherited.parent), asMetadataTarget(definition))
  }
  // SAFETY: Metadata stores the private configured layer shape created by this module.
  if (inherited?.configured) rememberConfiguredLayer(definition, inherited.configured as ConfiguredLayer)
  return definition
}

function assertLayerDefinition(value: unknown): asserts value is LayerAgentDefinition {
  if (!value || typeof value !== "object" || !layerMetadata(value)) {
    throw agentDiagnostics.AGENT_CONFIGURE_RESULT_INVALID()
  }
}

// Options contain application data, so driver and capability merge rules do not apply.
function mergePresetOptions(parent: Record<string, unknown>, child?: Record<string, unknown>): Record<string, unknown> {
  return mergePresetOptionsWithMemo(parent, child, new WeakMap(), new WeakMap(), new WeakMap(), new WeakMap())
}

function mergePresetOptionsWithMemo(parent: Record<string, unknown>, child: Record<string, unknown> | undefined, memo: WeakMap<object, unknown>, pairMemo: WeakMap<object, WeakMap<object, Record<string, unknown>>>, active: WeakMap<object, unknown>, childMemo: WeakMap<object, unknown>): Record<string, unknown> {
  // Cloning an unchanged graph preserves aliases without reusing an overridden occurrence.
  if (!child || Reflect.ownKeys(parent).length === 0) {
    // SAFETY: The source is a record and cloning preserves its shape.
    return clonePresetOption(child ?? parent, child ? childMemo : memo, active) as Record<string, unknown>
  }
  const existing = pairMemo.get(parent)?.get(child)
  if (existing) return existing
  // SAFETY: Object.create result is immediately populated as a property-key record.
  const result: Record<string | symbol, unknown> = Object.create(Object.getPrototypeOf(parent)) as Record<string | symbol, unknown>
  let byChild = pairMemo.get(parent)
  if (!byChild) { byChild = new WeakMap(); pairMemo.set(parent, byChild) }
  byChild.set(child, result)
  const previousParent = active.get(parent)
  const previousChild = active.get(child)
  active.set(parent, result)
  active.set(child, result)
  // Clones within one override may point back to its result. Keep those clones
  // separate from the same defaults inherited by an unmodified sibling.
  const localMemo = new WeakMap<object, unknown>()
  for (const key of new Set([...Reflect.ownKeys(parent), ...Reflect.ownKeys(child)])) {
    const parentDescriptor = Object.getOwnPropertyDescriptor(parent, key)
    const childDescriptor = Object.getOwnPropertyDescriptor(child, key)
    const overridden = childDescriptor !== undefined && (!("value" in childDescriptor) || childDescriptor.value !== undefined)
    const descriptor = overridden ? childDescriptor : parentDescriptor
    if (!descriptor) continue
    if ("value" in descriptor) {
      // SAFETY: Data descriptors contain arbitrary option values.
      const value: unknown = descriptor.value
      // SAFETY: Only data descriptors participate in recursive option merging.
      const parentValue: unknown = parentDescriptor?.value
      descriptor.value = overridden && record(value) && record(parentValue)
        ? mergePresetOptionsWithMemo(parentValue, value, localMemo, pairMemo, active, childMemo)
        : clonePresetOption(value, overridden ? childMemo : localMemo, active)
    }
    Object.defineProperty(result, key, descriptor)
  }
  if (previousParent === undefined) active.delete(parent)
  else active.set(parent, previousParent)
  if (previousChild === undefined) active.delete(child)
  else active.set(child, previousChild)
  return result
}

function clonePresetDescriptors(source: object, target: object, memo: WeakMap<object, unknown>, active: WeakMap<object, unknown>): void {
  for (const key of Reflect.ownKeys(source)) {
    const descriptor = Object.getOwnPropertyDescriptor(source, key)
    if (!descriptor) continue
    if ("value" in descriptor) {
      // SAFETY: Data descriptors contain arbitrary option values.
      descriptor.value = clonePresetOption(descriptor.value as unknown, memo, active)
    }
    Object.defineProperty(target, key, descriptor)
  }
}

function variablePresetBacking(value: ArrayBufferLike, shared: boolean): boolean {
  const prototype = shared ? SharedArrayBuffer.prototype : ArrayBuffer.prototype
  const property = shared ? "growable" : "resizable"
  return Object.getOwnPropertyDescriptor(prototype, property)?.get?.call(value) === true
}

function detachedPresetBacking(value: ArrayBufferLike, shared: boolean): boolean {
  if (shared) return false
  try {
    new Uint8Array(value)
    return false
  }
  catch {
    return true
  }
}

function clonePresetBacking(value: ArrayBufferLike, shared: boolean): ArrayBufferLike {
  const prototype = shared ? SharedArrayBuffer.prototype : ArrayBuffer.prototype
  // SAFETY: The intrinsic accessor returns the backing store size without invoking application properties.
  const byteLength = Object.getOwnPropertyDescriptor(prototype, "byteLength")!.get!.call(value) as number
  const clone = shared ? new SharedArrayBuffer(byteLength) : new ArrayBuffer(byteLength)
  new Uint8Array(clone).set(new Uint8Array(value))
  return clone
}

function presetBackingKind(value: unknown): "array" | "shared" | undefined {
  if (value === null || typeof value !== "object") return
  try {
    Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength")!.get!.call(value)
    return "array"
  }
  catch {
    if (globalThis.SharedArrayBuffer === undefined) return
    try {
      Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, "byteLength")!.get!.call(value)
      return "shared"
    }
    catch {
      return
    }
  }
}

function clonePresetOption(value: unknown, memo = new WeakMap<object, unknown>(), active = new WeakMap<object, unknown>()): unknown {
  if (value === null || typeof value !== "object") return value
  if (active.has(value)) return active.get(value)
  if (memo.has(value)) return memo.get(value)
  const finish = (clone: object) => {
    memo.set(value, clone)
    clonePresetDescriptors(value, clone, memo, active)
    return clone
  }
  if (Array.isArray(value)) {
    if (!nativePrototype(value, Array)) return value
    const clone: unknown[] = []
    clone.length = value.length
    return finish(clone)
  }
  if (nativePrototype(value, Date)) {
    return finish(new Date(Date.prototype.getTime.call(value)))
  }
  if (nativePrototype(value, Map)) {
    const clone = new Map<unknown, unknown>()
    memo.set(value, clone)
    for (const [key, entry] of Map.prototype.entries.call(value)) clone.set(clonePresetOption(key, memo, active), clonePresetOption(entry, memo, active))
    return finish(clone)
  }
  if (nativePrototype(value, Set)) {
    const clone = new Set<unknown>()
    memo.set(value, clone)
    for (const entry of Set.prototype.values.call(value)) clone.add(clonePresetOption(entry, memo, active))
    return finish(clone)
  }
  if (nativePrototype(value, RegExp)) {
    // SAFETY: Intrinsic accessors read RegExp slots without invoking own properties.
    const source = Object.getOwnPropertyDescriptor(RegExp.prototype, "source")!.get!.call(value) as string
    const flags = [
      ["hasIndices", "d"], ["global", "g"], ["ignoreCase", "i"], ["multiline", "m"],
      ["dotAll", "s"], ["unicode", "u"], ["unicodeSets", "v"], ["sticky", "y"],
    ].filter(([property]) => Object.getOwnPropertyDescriptor(RegExp.prototype, property)?.get?.call(value)).map(([, flag]) => flag).join("")
    return finish(new RegExp(source, flags))
  }
  if (nativePrototype(value, URL)) {
    // SAFETY: The intrinsic accessor reads URL state without invoking an own href property.
    const href = Object.getOwnPropertyDescriptor(URL.prototype, "href")!.get!.call(value) as string
    return finish(new URL(href))
  }
  if (nativePrototype(value, URLSearchParams)) {
    return finish(new URLSearchParams(URLSearchParams.prototype.toString.call(value)))
  }
  if (nativePrototype(value, ArrayBuffer)) {
    // SAFETY: ArrayBuffer's intrinsic accessors accept only genuine ArrayBuffers;
    // the nativePrototype check excludes application-defined subclasses.
    if (variablePresetBacking(value as ArrayBuffer, false) || detachedPresetBacking(value as ArrayBuffer, false)) return value
    // SAFETY: nativePrototype and the guarded backing checks establish an ArrayBuffer internal slot.
    return finish(clonePresetBacking(value as ArrayBuffer, false))
  }
  if (globalThis.SharedArrayBuffer && nativePrototype(value, SharedArrayBuffer)) {
    if (variablePresetBacking(value as SharedArrayBuffer, true) || detachedPresetBacking(value as SharedArrayBuffer, true)) return value
    return finish(clonePresetBacking(value as SharedArrayBuffer, true))
  }
  if (ArrayBuffer.isView(value)) {
    const typedArrayPrototype: object = Object.getPrototypeOf(Uint8Array.prototype)
    const constructors: {
      new (buffer: ArrayBufferLike, byteOffset?: number, length?: number): ArrayBufferView
      readonly prototype: object
      readonly BYTES_PER_ELEMENT: number
    }[] = [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array]
    const TypedArray = constructors.find(ctor => nativePrototype(value, ctor))
    const isBuffer = nativeBuffer(value)
    const isDataView = nativePrototype(value, DataView)
    if (!TypedArray && !isBuffer && !isDataView) return value
    const prototype = isDataView ? DataView.prototype : typedArrayPrototype
    // SAFETY: Intrinsic view accessors return the backing buffer and numeric range without invoking application properties.
    const buffer = Object.getOwnPropertyDescriptor(prototype, "buffer")!.get!.call(value) as ArrayBufferLike
    // The platform cannot report whether a view tracks buffer length. Preserve these
    // views atomically, including out-of-bounds views whose range accessors throw.
    const backingKind = presetBackingKind(buffer)
    if (!backingKind) return value
    const sharedBuffer = backingKind === "shared"
    if (variablePresetBacking(buffer, sharedBuffer) || detachedPresetBacking(buffer, sharedBuffer)) return value
    // SAFETY: The intrinsic byteOffset accessor returns a number.
    const byteOffset = Object.getOwnPropertyDescriptor(prototype, "byteOffset")!.get!.call(value) as number
    // SAFETY: The intrinsic byteLength accessor returns a number.
    const byteLength = Object.getOwnPropertyDescriptor(prototype, "byteLength")!.get!.call(value) as number
    // Every recognized view has an ArrayBuffer or SharedArrayBuffer backing
    // store. Clone it even when its realm's intrinsic prototype is foreign.
    const standardBuffer = true
    const populateBacking = standardBuffer && !memo.has(buffer) && !active.has(buffer)
    // Allocate the backing store before traversing its properties. It may point back to this view.
    // SAFETY: Buffer clones and existing memo entries retain the backing store type.
    const clonedBuffer = (populateBacking ? clonePresetBacking(buffer, sharedBuffer) : active.get(buffer) ?? memo.get(buffer) ?? buffer) as ArrayBufferLike
    if (populateBacking) memo.set(buffer, clonedBuffer)
    const clone = isBuffer ? Buffer.from(clonedBuffer, byteOffset, byteLength)
      : isDataView ? new DataView(clonedBuffer, byteOffset, byteLength)
      : new TypedArray!(clonedBuffer, byteOffset, byteLength / TypedArray!.BYTES_PER_ELEMENT)
    memo.set(value, clone)
    if (populateBacking) clonePresetDescriptors(buffer, clonedBuffer, memo, active)
    return finish(clone)
  }
  if (record(value)) {
    // SAFETY: The prototype is restricted to plain objects or null above.
    const clone: object = Object.create(Object.getPrototypeOf(value)) as object
    return finish(clone)
  }
  // Preserve callbacks, internal slots, and identity for other branded option values.
  return value
}

export function createConfiguredAgentDefinition(input: unknown, create: (options: AgentSettings) => LayerAgentDefinition): LayerAgentDefinition | undefined {
  if (!record(input) || !("configure" in input)) return undefined
  if (!record(input.options) || typeof input.configure !== "function"
    || Object.keys(input).some(key => key !== "options" && key !== "configure" && key !== "configKey")) {
    throw agentDiagnostics.AGENT_CONFIGURED_OPTIONS_INVALID()
  }
  if (input.configKey !== undefined && (typeof input.configKey !== "string" || !/^[a-z][a-zA-Z0-9]*$/.test(input.configKey)
    || ["extends", "preset", "presets", "options", "configure", "driver", "workspace", "channels", "capabilities", "name", "description", "hooks", "data", "intercept", "github", "runtime", "invoker", "invocations", "messages", "sandbox", "version", "resolve", "run", "health", "status", "chat", "cli", "configKey", "constructor", "prototype"].includes(input.configKey))) {
    throw agentDiagnostics.AGENT_CONFIG_KEY_INVALID()
  }
  const configKey = typeof input.configKey === "string" ? input.configKey : undefined
  const callback = input.configure
  const configure = (options: Record<string, unknown>): unknown => callback(options)
  const options = mergePresetOptions({}, input.options)
  const definition = configure(mergePresetOptions({}, options))
  assertLayerDefinition(definition)
  // A callback may return a shared definition. Keep its configuration and runtime private.
  const configured = create(layerMetadata(definition)!.options)
  copyDefinitionDecorations(asMetadataTarget(definition), asMetadataTarget(configured))
  inheritColocatedSkills(asMetadataTarget(definition), asMetadataTarget(configured))
  inheritAgentLayerOptions(asMetadataTarget(definition), asMetadataTarget(configured))
  rememberConfiguredLayer(configured, { options, configure, overrides: [], configKey })
  return configured
}

export function asMetadataTarget(value: unknown): Record<string, unknown> {
  // SAFETY: Agent definitions are mutable metadata carriers owned by this package.
  return value as Record<string, unknown>
}

function rememberConfiguredLayer(definition: LayerAgentDefinition, configured: ConfiguredLayer): void {
  // SAFETY: Agent definitions are mutable metadata carriers owned by this package.
  const metadataTarget = asMetadataTarget(definition)
  rememberLayerMetadata(metadataTarget, { ...layerMetadata(definition)!, configured })
  if (configured.configKey) Object.defineProperty(definition, "configKey", { value: configured.configKey, enumerable: true, configurable: true })
  Object.defineProperty(definition, "options", {
    value: Object.freeze(mergePresetOptions({}, configured.options)),
    enumerable: true,
    configurable: true,
  })
}

/** Read resolved settings for package-owned workflows without depending on runtime markers. */
export function getAgentLayerOptions(definition: LayerAgentDefinition): AgentSettings | undefined {
  const options = layerMetadata(definition)?.options
  return options ? { ...options } : undefined
}

/** The definitions that `defineAgent({ extends })` layered under a definition, nearest first. */
export function agentLayerParents(definition: unknown): object[] {
  const parents: object[] = []
  let current = layerMetadata(definition)?.parent
  while (current && !parents.includes(current)) {
    parents.push(current)
    current = layerMetadata(current)?.parent
  }
  return parents
}

/** Keep discovery defaults available without pinning configured values on future extensions. */
export function inheritAgentLayerOptions(parent: unknown, child: unknown, defaults?: Partial<AgentSettings>): void {
  const metadata = layerMetadata(parent)
  if (!metadata || !child || typeof child !== "object") return
  // SAFETY: Discovery supplies typed defaults for settings of a registered definition.
  rememberLayerMetadata(child as Record<string, unknown>, {
    // SAFETY: merge preserves the AgentSettings shape from typed metadata and defaults.
    options: merge(defaults, metadata.options, "") as AgentSettings,
    configured: metadata.configured,
    // SAFETY: merge preserves the optional partial settings shape.
    defaults: merge(metadata.defaults, defaults, "") as Partial<AgentSettings> | undefined,
    parent: metadata.parent,
  })
}
