/**
 * `defineBaseAgent()`: turns Agent options into a base Agent Definition. It normalizes Channels and Capabilities,
 * checks the Sandbox and Workspace options, selects the model or Driver, and stores the resolved parts under the keys
 * in `base-agent-keys.ts`.
 * Invalid options throw when the Agent is defined, not when it runs.
 * This module does not run an Invocation.
 */
import { isChatGPTGateway } from "@vite-hub/gateways/internal"
import { mergeAgentChannelDriver } from "../agent-layers.ts"
import { isRuntimeRecord, isRuntimeObject } from "../internal/runtime-type.ts"
import { configureAgentCapacity } from "../internal/agent-capacity.ts"
import { normalizeAgentDriver, assertProviderExecutionOptions, normalizeAgentDriverCapacity } from "../internal/agent-driver.ts"
import { createAgentHealthHandler } from "../health.ts"
import { getChatCapabilityOptions, defineChatCapability } from "../chat-trigger.ts"
import { budget as budgetCapability } from "../capabilities/budget.ts"
import { namedAgentChannels } from "../internal/named-channels.ts"
import { resolveAgentChannelChatOptions } from "../internal/channels.ts"
import { normalizeAgentChannelInput } from "../internal/normalize-channel.ts"
import { createAgentInvocationContextStore } from "../invocation-context.ts"
import { normalizeAgentInvokerOptions } from "../invoker.ts"
import {
  normalizeCapabilities,
  validateAgentCapabilityComposition,
  baseAgentCapabilitiesResolver,
  resolveStaticCapabilityTools,
} from "../capability-runtime.ts"
import { agentDiagnostics } from "../runtime-diagnostics.ts"
import { prepareAgentTools } from "../tool-runtime.ts"
import { withAgentToolJsonSchema } from "../tool-schema.ts"
import type {
  AgentDefinition,
  AgentRuntimeConfig,
  AgentChannelInputs,
  AgentChannels,
  AgentChannelDefinition,
  AgentInvoker,
  AgentSettings,
  AgentInvocationContextValues,
  AgentCapabilitiesInput,
  AgentCapabilitiesResolver,
  AgentInvokerOptions,
  AgentCapabilityDefinition,
  AgentModelResolver,
  AgentAdapter,
  AgentAdapterFactory,
} from "../types.ts"
import type { WorkspaceName } from "@vite-hub/workspace"
import {
  baseAgentData,
  baseAgentDefinitionHealth,
  baseAgentDefinitionResolve,
  baseAgentDefinitionStatus,
  baseAgentDriver,
  baseAgentDriverKind,
  baseAgentIntercept,
  baseAgentModel,
  baseAgentOutput,
  baseAgentResolve,
} from "./base-agent-keys.ts"
import type { AgentDefinitionWithBaseResolve, BaseAgentResolver } from "./define-agent-types.ts"
import { createAgentCallbackContext, createResolvedRuntimeContext } from "../invocation/runtime-context.ts"
import { defaultAgentWorkflowRuntime, withAgentIdentityOwner } from "../invocation/workflow-binding.ts"

export function resolveCapabilityCliRunSurface(definition: Pick<AgentDefinition, "cli"> | undefined): boolean {
  if (definition?.cli?.capabilities !== undefined) return definition.cli.capabilities !== false
  return true
}

export function normalizeAgentChannels<TRuntimeConfig extends AgentRuntimeConfig>(
  inputs: AgentChannelInputs<TRuntimeConfig> | readonly string[] | undefined,
): AgentChannels<TRuntimeConfig> | undefined {
  if (!inputs) return undefined
  if (Array.isArray(inputs)) {
    return namedAgentChannels<TRuntimeConfig>(inputs, (value, name) => {
      const channel = normalizeAgentChannelInput<TRuntimeConfig>(value)
      if (!isAgentChannelDefinition<TRuntimeConfig>(channel)) {
        throw agentDiagnostics.AGENT_R0425({ message: `[vitehub] server/channels/${name} must default-export defineChannel() from vite-hub/channels.` })
      }
      if (capabilitiesContributeWorkspace(channel.capabilities)) {
        throw agentDiagnostics.AGENT_R0425({ message: `[vitehub] The Channel "${name}" adds an Agent Workspace, which ViteHub must see in the Agent file. List it inline: channels: { ${name}: channel }.` })
      }
      return channel
    })
  }
  let channels: AgentChannels<TRuntimeConfig> | undefined
  for (const [id, input] of Object.entries(inputs)) {
    const channel: unknown = normalizeAgentChannelInput<TRuntimeConfig>(typeof input === "function" ? input() : input)
    if (channel === input && isAgentChannelDefinition(input)) continue
    if (!isAgentChannelDefinition<TRuntimeConfig>(channel)) {
      throw agentDiagnostics.AGENT_R0425({ message: typeof input === "function"
        ? `[vitehub] Channel factory "${id}" must return an Agent Channel definition.`
        : `[vitehub] Channel "${id}" must be a Channel from defineChannel() in vite-hub/channels, or an adapter such as webChat() from vite-hub/agent/channels or telegram({ ... }) from vite-hub/channels/adapters.` })
    }
    // SAFETY: Factories are replaced by the definitions they return below.
    channels ||= { ...inputs } as AgentChannels<TRuntimeConfig>
    channels[id] = channel
  }
  // SAFETY: Every entry is an Agent Channel definition when no factory needed a call.
  return channels || (inputs as AgentChannels<TRuntimeConfig>)
}

// doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- The Agent that owns the Channel record supplies the runtime config type; the guard checks only the Channel shape.
function isAgentChannelDefinition<TRuntimeConfig extends AgentRuntimeConfig>(value: unknown): value is AgentChannelDefinition<TRuntimeConfig> {
  return isRuntimeRecord(value) && typeof value.kind === "string"
}

function capabilitiesContributeWorkspace(capabilities: unknown): boolean {
  return Array.isArray(capabilities)
    && normalizeCapabilities(capabilities).some(capability => Boolean(capability.workspace))
}

function capabilitiesRequireWritableWorkspace(capabilities: unknown): boolean {
  return Array.isArray(capabilities)
    && normalizeCapabilities(capabilities).some(capability =>
      capability.requires?.some(requirement => requirement.workspace?.mode === "write"),
    )
}

export function agentContributesWorkspace(options: {
  capabilities?: unknown
  channels?: AgentChannels
}): boolean {
  if (capabilitiesContributeWorkspace(options.capabilities)) return true
  return Object.values(options.channels || {})
    .some(channel => capabilitiesContributeWorkspace(channel.capabilities))
}

export function agentRequiresWritableWorkspace(options: {
  capabilities?: unknown
  channels?: AgentChannels
}): boolean {
  if (capabilitiesRequireWritableWorkspace(options.capabilities)) return true
  return Object.values(options.channels || {})
    .some(channel => capabilitiesRequireWritableWorkspace(channel.capabilities))
}

function validateAgentSandbox(
  sandbox: unknown,
  driver: { readonly credentialProfile?: unknown, readonly credentials?: unknown, readonly kind: string, readonly gateway?: unknown, readonly launch?: unknown, readonly toolchain?: unknown },
  options: { hasWorkspace: boolean },
) {
  if (isChatGPTGateway(driver.gateway)) throw agentDiagnostics.AGENT_R1015()
  if (typeof sandbox !== "object" || sandbox === null || !("runtime" in sandbox) || sandbox.runtime === undefined) {
    throw agentDiagnostics.AGENT_R0954({ message: "[vitehub] defineAgent({ sandbox }) requires a Sandbox definition with a runtime." })
  }
  if (driver.kind !== "provider") {
    throw agentDiagnostics.AGENT_R0955({ message: "[vitehub] defineAgent({ sandbox }) requires a built-in provider Driver such as { kind: \"codex\" } or { kind: \"claude-code\" }." })
  }
  if (driver.launch !== undefined) {
    throw agentDiagnostics.AGENT_R0956({ message: "[vitehub] defineAgent({ sandbox }) cannot be combined with driver.launch. The Sandbox starts the provider." })
  }
  if (driver.credentials !== undefined || driver.credentialProfile !== undefined) {
    throw agentDiagnostics.AGENT_R0957({ message: "[vitehub] defineAgent({ sandbox }) cannot be combined with driver.credentials or driver.credentialProfile. Write provider credentials with sandbox.home.files or sandbox.env." })
  }
  if (driver.toolchain !== undefined) {
    throw agentDiagnostics.AGENT_R0972({ message: "[vitehub] defineAgent({ sandbox }) cannot be combined with driver.toolchain. Declare sandbox.toolchain so the Sandbox provisions it." })
  }
  if (options.hasWorkspace) {
    throw agentDiagnostics.AGENT_R0958({ message: "[vitehub] defineAgent({ sandbox }) cannot be combined with an Agent Workspace. Use sandbox.checkout or sandbox.cwd for the provider working tree." })
  }
  const navigator: unknown = Reflect.get(globalThis, "navigator")
  const userAgent = isRuntimeObject(navigator) ? Reflect.get(navigator, "userAgent") : undefined
  if (Reflect.get(globalThis, "Deno") !== undefined || userAgent === "Cloudflare-Workers") {
    throw agentDiagnostics.AGENT_R0959({ message: "[vitehub] defineAgent({ sandbox }) requires a Node.js host. Workers and Deno hosts cannot start provider Drivers." })
  }
}

export function defineBaseAgent<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TInvokerProfile extends AgentInvoker = AgentInvoker,
  TOutput = unknown,
>(
  options: AgentSettings<TRuntimeConfig, CALL_OPTIONS, TInvokerProfile, AgentInvocationContextValues, AgentCapabilitiesInput<TRuntimeConfig, WorkspaceName, CALL_OPTIONS> | undefined, TOutput>,
  validatedChannels?: AgentChannels<TRuntimeConfig>,
): AgentDefinition<TRuntimeConfig, CALL_OPTIONS, TInvokerProfile, AgentInvocationContextValues, TOutput> {
  const driver = normalizeAgentDriver(options)
  const { sandbox, capabilities, cli, description, hooks, invocations, messages, name, runEvents, uiMessageStream, version, workspace } = options
  if (driver.kind === "external" && options.runtime) throw agentDiagnostics.AGENT_EXTERNAL_DRIVER_RUNTIME()
  const runtime = options.runtime ?? (driver.kind === "external" ? false : defaultAgentWorkflowRuntime())
  const channels = validatedChannels ?? normalizeAgentChannels(options.channels)
  if (!validatedChannels) {
    for (const [channelId, channel] of Object.entries(channels ?? {})) {
      if (!channel.driver) continue
      const channelDriver = normalizeAgentDriver({ driver: mergeAgentChannelDriver(options.driver, channel.driver) } as never)
      if (channelDriver.kind === "external") throw agentDiagnostics.AGENT_CHANNEL_DRIVER_EXTERNAL({ channel: channelId })
      if (driver.kind === "ask" || (driver.output && channelDriver.output?.schema !== driver.output.schema)) {
        throw agentDiagnostics.AGENT_CHANNEL_DRIVER_OUTPUT({ channel: channelId })
      }
      if (channelDriver.kind === "provider") assertProviderExecutionOptions(channelDriver.provider, { ...channelDriver, sandbox })
    }
  }
  const run = driver.kind === "run" || driver.kind === "ask" ? driver.run : undefined
  const capabilitiesResolver = typeof capabilities === "function"
    // SAFETY: Narrowing the function branch yields the Agent capabilities resolver signature.
    ? capabilities as AgentCapabilitiesResolver<TRuntimeConfig, WorkspaceName, CALL_OPTIONS>
    : undefined
  const baseCapabilities = normalizeCapabilities(Array.isArray(capabilities) ? capabilities : undefined)
  // SAFETY: Normalized invoker options preserve the Agent runtime config and call options generics.
  const invoker = normalizeAgentInvokerOptions(options.invoker) as AgentInvokerOptions<TRuntimeConfig, CALL_OPTIONS> | undefined
  const channelChat = resolveAgentChannelChatOptions<TRuntimeConfig>(channels, messages)
  const chatCapability = getChatCapabilityOptions(baseCapabilities)
  if (chatCapability && channelChat) {
    throw agentDiagnostics.AGENT_R0426({ message: "[vitehub] defineAgent({ channels }) cannot be combined with the chat() capability. Move chat options to defineAgent({ messages, channels })." })
  }
  const chat = chatCapability || channelChat
  const configuredBudget = options.budget && (options.budget.tokens !== undefined || options.budget.usd !== undefined
    ? (() => {
        const { capacity: _capacity, ...budgetOptions } = options.budget
        return budgetCapability(budgetOptions)
      })()
    : options.budget.capacity === undefined
      ? budgetCapability(options.budget)
      : undefined)
  const normalizedCapabilities = channelChat
    // SAFETY: The chat capability carries the same TRuntimeConfig generic as channelChat.
    ? [...baseCapabilities, defineChatCapability(channelChat) as AgentCapabilityDefinition<TRuntimeConfig>, ...(configuredBudget ? [configuredBudget] : [])]
    : [...baseCapabilities, ...(configuredBudget ? [configuredBudget] : [])]
  if (!workspace) validateAgentCapabilityComposition(normalizedCapabilities, {
    driverKind: driver.kind,
    hasWorkspace: false,
  })
  if (driver.kind === "provider") {
    for (const each of [driver, ...driver.fallbacks ?? []]) assertProviderExecutionOptions(each.provider, { ...each, sandbox })
  }
  if (sandbox !== undefined) {
    for (const each of [driver, ...driver.kind === "provider" ? driver.fallbacks ?? [] : []]) validateAgentSandbox(sandbox, each, { hasWorkspace: Boolean(workspace) })
  }
  const modelGateway = driver.kind === "model" ? driver.gateway : undefined
  const inheritedModel: AgentModelResolver<TRuntimeConfig> | undefined = driver.kind === "model"
    ? modelGateway
      ? async context => (await import("../internal/chatgpt-model.ts")).chatgptLanguageModel(modelGateway, String(driver.model), context)
      : driver.model
    : undefined
  let modelAdapter: Promise<AgentAdapter<CALL_OPTIONS>> | undefined
  let providerAdapter: Promise<AgentAdapter<CALL_OPTIONS>> | undefined
  const resolveBaseAgent: BaseAgentResolver<TRuntimeConfig, CALL_OPTIONS> = async (context) => {
    const resolvedAdapter = driver.kind === "model"
      ? await (modelAdapter ??= import("../ai-sdk.ts").then(({ createAiSdkAdapter }) => {
          // SAFETY: Model driver fields satisfy AiSdkAdapterOptions when creating the AI SDK adapter.
          const adapterOptions = {
            execution: driver.execution,
            gateway: driver.gateway,
            instructions: driver.instructions,
            model: driver.model,
          } as Parameters<typeof createAiSdkAdapter>[0]
          // SAFETY: createAiSdkAdapter returns the model-backed AgentAdapter for CALL_OPTIONS.
          return createAiSdkAdapter(adapterOptions) as AgentAdapter<CALL_OPTIONS>
        }).catch((error: unknown) => {
          modelAdapter = undefined
          throw error
        }))
      : driver.kind === "provider"
          ? await (providerAdapter ??= driver.runtime().then(module => module.createProviderAgentAdapter<CALL_OPTIONS, TRuntimeConfig>({
            sandbox,
            agentId: driver.agentId,
            credentialProfile: driver.credentialProfile,
            credentials: driver.credentials,
            cwd: driver.cwd,
            env: driver.env,
            execution: driver.execution,
            fallbacks: driver.fallbacks,
            gateway: driver.gateway,
            instructions: driver.instructions,
            isolated: driver.isolated,
            plugins: driver.plugins,
            onFallback: driver.onFallback,
            launch: driver.launch,
            model: driver.model,
            permissions: driver.permissions,
            provider: driver.provider,
            providerSettings: driver.providerSettings,
            reasoningEffort: driver.reasoningEffort,
            reasoningSummary: driver.reasoningSummary,
            requirements: driver.requirements,
            sessionLog: driver.sessionLog,
            sessionStorePath: driver.sessionStorePath,
            toolchain: driver.toolchain,
            workspaceWrite: driver.workspaceWrite,
          })).catch((error: unknown) => {
            providerAdapter = undefined
            throw error
          }))
        : undefined
    if (!resolvedAdapter) {
      throw agentDiagnostics.AGENT_R0427({ message: "[vitehub] Agent Driver is required unless the agent uses driver.run." })
    }
    const resolvedContext = createResolvedRuntimeContext(context)
    return typeof resolvedAdapter === "function"
      // SAFETY: A function adapter is an AgentAdapterFactory parameterized by the Agent generics.
      ? await (resolvedAdapter as AgentAdapterFactory<TRuntimeConfig, CALL_OPTIONS>)(resolvedContext)
      : resolvedAdapter
  }

  // SAFETY: The constructed object populates every symbol and public field of AgentDefinitionWithBaseResolve.
  const definition = {
    [baseAgentDriver]: driver,
    ...(driver.kind === "model" ? { [baseAgentModel]: inheritedModel } : {}),
    [baseAgentDriverKind]: driver.kind,
    ...(driver.output ? { [baseAgentOutput]: driver.output } : {}),
    ...(options.data ? { [baseAgentData]: options.data } : {}),
    ...(options.intercept ? { [baseAgentIntercept]: options.intercept } : {}),
    ...(capabilitiesResolver ? { [baseAgentCapabilitiesResolver]: capabilitiesResolver } : {}),
    [baseAgentResolve]: resolveBaseAgent,
    health: options.health || { handler: (request: Request, healthOptions?: Record<string, unknown>) => createAgentHealthHandler(definition)(request, healthOptions) },
    sandbox,
    ...(options.budget ? { budget: options.budget } : {}),
    channels,
    chat,
    cli,
    description,
    hooks,
    invoker,
    invocations,
    messages,
    name,
    runtime,
    runEvents,
    run,
    uiMessageStream,
    version,
    workspace,
    ...(normalizedCapabilities.length ? { capabilities: normalizedCapabilities } : {}),
    async status(context, statusOptions) {
      const checkedAt = new Date().toISOString()
      const agentName = name ?? context.agentIdentity?.name ?? "agent"
      if (driver.kind !== "provider") return { agent: agentName, checkedAt, stale: false, readiness: "unsupported" }
      if (sandbox) return { agent: agentName, checkedAt, stale: false, readiness: "unsupported", reason: "Provider inspection inside an Agent Sandbox is not supported." }
      const { inspectAgentProvider } = await driver.runtime()
      return inspectAgentProvider(driver, {
        ...createAgentCallbackContext(withAgentIdentityOwner(definition, context)),
        agentIdentity: { name: agentName },
        context: createAgentInvocationContextStore(),
        purpose: "inspection",
        abortSignal: statusOptions?.abortSignal,
      }, { checkRequirements: statusOptions?.checkRequirements })
    },
    async resolve(context) {
      context = withAgentIdentityOwner(definition, context)
      const adapterInstance = await resolveBaseAgent(context)
      const resolvedContext = createResolvedRuntimeContext(context)
      const resolvedTools = driver.kind === "model" && normalizedCapabilities.length && !workspace
        ? await resolveStaticCapabilityTools({ capabilities: normalizedCapabilities }, resolvedContext)
        : undefined
      const capabilityTools = resolvedTools && Object.keys(resolvedTools).length
        ? prepareAgentTools(resolvedTools, { normalizeSchema: withAgentToolJsonSchema, reportToolStep: context.toolStepReporter })
        : undefined
      return capabilityTools
        ? { ...adapterInstance, tools: capabilityTools }
        : adapterInstance
    },
  } as AgentDefinitionWithBaseResolve<TRuntimeConfig, CALL_OPTIONS, TOutput>
  Object.defineProperties(definition, {
    [baseAgentDefinitionHealth]: { value: options.health ? undefined : definition.health },
    [baseAgentDefinitionStatus]: { value: definition.status },
  })
  configureAgentCapacity(definition, options.budget?.capacity === undefined
    ? driver.capacity
    : normalizeAgentDriverCapacity(options.budget.capacity))
  Object.defineProperty(definition, "__vitehubAgentSettings", {
    value: channels === options.channels ? options : { ...options, channels },
  })
  Object.defineProperty(definition, baseAgentDefinitionResolve, {
    value: definition.resolve,
  })
  return definition
}
