import { createExecutionContext, formatRuntimeDiagnosticError } from "@vite-hub/runtime"
import { join } from "node:path"

import { createGitHubWorkspaceStore } from "@vite-hub/workspace/internal/stores/github"
import { resolveViteHubProjectRoot, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { assertViteHubDevRequestGrant } from "@vite-hub/internal/dev-endpoint"
import { redactInspectionText } from "@vite-hub/internal/inspect"
import { isRecord } from "@vite-hub/internal/object"
import { installHostedWorkspaceRuntime } from "@vite-hub/workspace/internal/runtime/hosted"
import { installHostedVercelBlobWorkspaceRuntime } from "@vite-hub/workspace/internal/runtime/hosted-vercel-blob"
import { getWorkspaceHostedStoreLoader, setWorkspaceHostedStoreLoader, setWorkspaceRuntimeRegistry } from "@vite-hub/workspace/runtime"
import { ensureWorkspaceDevToken, runWorkspaceDevCommand } from "@vite-hub/workspace/server"

import { agentDevLoopTokenScopeHeader, agentInvocationStreamRoute, createAgentInvocationStreamResponse } from "../invocation-stream.ts"
import { isAgentDevLoopDiscoveryRequest } from "./invocation-stream-route.ts"
import { streamAgentOutputToEvents } from "../agent-output.ts"
import { uiMessagesToAgentMessages } from "../chat-message-input.ts"
import { discoverAgentDefinitions } from "../discovery.ts"
import { resolveAgentTriggerInvocation } from "../index.ts"
import { devModelFallbackUrl, modelEmulatorUrl } from "../internal/agent-emulation.ts"
import { runAgentInline, streamAgentInline } from "../internal/agent-run.ts"
import { inheritMessageChannelInstructions } from "../internal/channels.ts"
import { handleChannelReplayRequest } from "../channel-replay.ts"
import { channelDeliveryHandlers } from "../internal/channel-delivery-handlers.ts"
import { markDiscoveredWorkspaceAgentDefinitionRegistered, resolveAgentInspectionMetadata, workspaceAgentOwnsWorkspaceDefinition, workspaceModeFromOptions, workspaceNameFromOptions } from "../workspace-agent.ts"
import {
  createViteAgentDiscoveryContext,
  createViteAgentRuntimeContext,
  createViteWorkspaceAgentLoader,
  importViteDevModule,
  loadViteAgent,
  writeViteResponse as writeResponse,
} from "./runtime-adapter.ts"

import type { IncomingMessage, ServerResponse } from "node:http"
import type { ViteDevServer } from "vite"
import type { ViteHubDevRequestGrant } from "@vite-hub/internal/dev-endpoint"
import type { AgentChatMessageTriggerInput } from "../chat-trigger.ts"
import type { AgentDevLoopDiscoveryResponse, AgentInvocationStreamEvent } from "../invocation-stream.ts"
import type {
  AgentChannelDeliveryEffectContext,
  AgentChannelMessageContext,
  AgentCapabilityCliExecutionInput,
  AgentCapabilityCliExecutionResult,
  AgentHostIdentity,
  AgentInput,
  AgentRunInput,
  AgentRunMetadata,
  AgentRuntimeConfig,
  DiscoveredAgentDefinition,
  ResolvedAgentTriggerDefinition,
} from "../index.ts"
import type { WorkspaceDevTokenOptions } from "@vite-hub/workspace/server"
import type { ViteAgentRuntimeContext } from "./runtime-adapter.ts"
import type { AgentDevRuntimeCapability, AgentDevRuntimeOptions } from "./invocation-stream-route.ts"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import { isResolvedAgentTriggerHandledInvocation, isTriggerInputSchema, resolveAgentTriggers } from "../trigger-runtime.ts"

const capabilityCliRunSurface = Symbol.for("vitehub.capabilityCliRunSurface")
const workspaceRegistryId = "#vitehub-workspace-registry"

interface AgentInvocationStreamBody {
  agent?: string
  cli?: {
    argv?: string[]
    input?: unknown
    json?: boolean
    name?: string
  }
  invokerProfileId?: string
  messages?: AgentChatMessageTriggerInput["messages"]
  meta?: Record<string, unknown>
  payload?: unknown
  /** A `vitehub channels replay` request for the selected Agent. */
  replay?: unknown
  run?: AgentRunMetadata
  text?: string
  timeout?: number
  trigger?: string
  workspaceCommand?: {
    args?: unknown
    command?: unknown
    timeout?: unknown
  }
}

interface AgentInvocationStreamEntry {
  agent: AgentInput<ViteAgentRuntimeContext>
  aliases?: string[]
  identity: AgentHostIdentity
  name: string
  triggers: Record<string, ResolvedAgentTriggerDefinition<ViteAgentRuntimeContext>>
}

function payloadFromBody(body: AgentInvocationStreamBody): Record<string, unknown> | undefined {
  if (body.payload === undefined) return undefined
  if (!isRecord(body.payload)) {
    throw new Response("Agent Dev Loop payload must be a JSON object.", { status: 400 })
  }
  return body.payload
}

function withDevLoopAbortSignal<TInput extends object>(
  input: TInput,
  signal: AbortSignal,
): TInput & { abortSignal: AbortSignal } {
  return {
    ...input,
    abortSignal: signal,
  }
}

function withPayloadDefaults(payload: Record<string, unknown>, defaults: Record<string, unknown>): Record<string, unknown> {
  const input = { ...payload }
  for (const [key, value] of Object.entries(defaults)) {
    if (value !== undefined && input[key] === undefined) input[key] = value
  }
  return input
}

function createAbortSignalFromClose(target: Pick<IncomingMessage | ServerResponse, "off" | "once">, message: string): { dispose: () => void, signal: AbortSignal } {
  const controller = new AbortController()
  const abort = () => controller.abort(agentDiagnostics.AGENT_R0872({ message: message }))
  target.once("close", abort)
  return {
    dispose: () => target.off("close", abort),
    signal: controller.signal,
  }
}

function linkAbortSignal(controller: AbortController, parent?: AbortSignal): () => void {
  if (!parent) return () => {}
  const abort = () => controller.abort(parent.reason)
  parent.addEventListener("abort", abort, { once: true })
  if (parent.aborted) abort()
  return () => parent.removeEventListener("abort", abort)
}

function createWorkspaceCommandAbortSignal(req: IncomingMessage, parent?: AbortSignal): { dispose: () => void, signal: AbortSignal } {
  const controller = new AbortController()
  const close = () => controller.abort(agentDiagnostics.AGENT_R0873({ message: "[vitehub] Agent Dev Loop command request closed." }))
  req.once("close", close)
  const unlink = linkAbortSignal(controller, parent)
  return {
    dispose() {
      req.off("close", close)
      unlink()
    },
    signal: controller.signal,
  }
}

function withDeliveryPreviewChannels(
  agent: AgentInput<ViteAgentRuntimeContext>,
  preview: (event: Extract<AgentInvocationStreamEvent, { type: "delivery-preview" }>) => void,
): AgentInput<ViteAgentRuntimeContext> {
  if (!isRecord(agent) || !isRecord(agent.channels)) return agent
  const channels = Object.fromEntries(Object.entries(agent.channels).map(([channelId, channel]) => {
    if (!isRecord(channel)) return [channelId, channel]
    const handlers = channel[channelDeliveryHandlers]
    const message = isRecord(channel.message) ? channel.message : undefined
    const methods = message && isRecord(message.methods) ? message.methods : undefined
    if (!isRecord(handlers) && !methods) return [channelId, channel]
    const previewHandlers = isRecord(handlers)
      ? Object.fromEntries(Object.keys(handlers).map(kind => [kind, (context: AgentChannelDeliveryEffectContext<AgentRuntimeConfig>) => {
          preview({
            channelId: context.trigger?.channelId || context.run?.channelId || channelId,
            effect: context.effect,
            ...(context.run ? { run: context.run } : {}),
            type: "delivery-preview",
          })
        }]))
      : undefined
    // Read methods still run; write methods show the call they would make.
    const previewMethods = methods
      ? Object.fromEntries(Object.entries(methods).map(([name, method]) => [name, isRecord(method) && method.read === true
          ? method
          : (context: AgentChannelMessageContext<AgentRuntimeConfig>, ...args: unknown[]) => {
              preview({
                channelId: context.trigger?.channelId || context.run?.channelId || channelId,
                effect: { kind: name, ...(args.length ? { payload: args.length === 1 ? args[0] : args } : {}) },
                ...(context.run ? { run: context.run } : {}),
                type: "delivery-preview",
              })
            }]))
      : undefined
    return [channelId, inheritMessageChannelInstructions({
      ...channel,
      ...(previewHandlers ? { [channelDeliveryHandlers]: previewHandlers } : {}),
      ...(previewMethods ? { message: { ...message, methods: previewMethods } } : {}),
    }, channel)]
  }))
  const clone = Object.create(Object.getPrototypeOf(agent)) as AgentInput<ViteAgentRuntimeContext>
  Object.defineProperties(clone, Object.getOwnPropertyDescriptors(agent))
  Object.defineProperty(clone, "channels", {
    configurable: true,
    enumerable: true,
    value: channels,
    writable: true,
  })
  return clone
}

function formatCliDeliveryPreview(event: Extract<AgentInvocationStreamEvent, { type: "delivery-preview" }>): string {
  const details = {
    ...(event.effect.intent !== undefined ? { intent: event.effect.intent } : {}),
    ...(event.effect.payload !== undefined ? { payload: event.effect.payload } : {}),
    ...(event.effect.metadata !== undefined ? { metadata: event.effect.metadata } : {}),
  }
  const extra = Object.keys(details).length ? `\n${JSON.stringify(details, null, 2)}` : ""
  return `\n[delivery preview] would ${event.effect.kind}${event.channelId ? ` on ${event.channelId}` : ""}${extra}\n`
}

function withCliDeliveryPreviews(
  result: AgentCapabilityCliExecutionResult,
  previews: Array<Extract<AgentInvocationStreamEvent, { type: "delivery-preview" }>>,
): AgentCapabilityCliExecutionResult {
  if (!previews.length) return result
  return {
    ...result,
    stderr: `${result.stderr || ""}${previews.map(formatCliDeliveryPreview).join("")}`,
  }
}

function declaredAgentName(agent: AgentInput<ViteAgentRuntimeContext> | undefined): string | undefined {
  if (typeof agent?.name === "string" && agent.name) return agent.name
  const options = isRecord(agent) && isRecord(agent.__vitehubWorkspaceAgentOptions) ? agent.__vitehubWorkspaceAgentOptions : undefined
  return typeof options?.name === "string" && options.name ? options.name : undefined
}

function agentAliases(definition: DiscoveredAgentDefinition, agent: AgentInput<ViteAgentRuntimeContext>): string[] | undefined {
  const declaredName = declaredAgentName(agent)
  return declaredName && declaredName !== definition.name ? [declaredName] : undefined
}

type WorkspaceRegistry = Parameters<typeof setWorkspaceRuntimeRegistry>[0]

function isWorkspaceRegistry(value: unknown): value is WorkspaceRegistry {
  return isRecord(value) && Object.values(value).every(item => typeof item === "function")
}

function hasHostedWorkspaceStore(agent: AgentInput<ViteAgentRuntimeContext>): boolean {
  const options = isRecord(agent) && isRecord(agent.__vitehubWorkspaceAgentOptions) ? agent.__vitehubWorkspaceAgentOptions : undefined
  const workspace = typeof options?.workspace === "string" || isRecord(options?.workspace) ? options.workspace : undefined
  const store = isRecord(workspace) && isRecord(workspace.store) ? workspace.store : undefined
  if (!workspace) return false
  return store?.driver === "cloudflare" || store?.driver === "github"
}

function hasHostedVercelBlobWorkspaceStore(agent: AgentInput<ViteAgentRuntimeContext>): boolean {
  const options = isRecord(agent) && isRecord(agent.__vitehubWorkspaceAgentOptions) ? agent.__vitehubWorkspaceAgentOptions : undefined
  const workspace = typeof options?.workspace === "string" || isRecord(options?.workspace) ? options.workspace : undefined
  const store = isRecord(workspace) && isRecord(workspace.store) ? workspace.store : undefined
  if (!workspace) return false
  // Same env names as `hasVercelWorkspaceBlobEnv` in @vite-hub/workspace storage/provider.ts.
  if (!store && typeof process === "object" && (process?.env?.BLOB_STORE_ID || process?.env?.BLOB_READ_WRITE_TOKEN)) return true
  return store?.driver === "vercel"
}

async function loadViteWorkspaceRegistry(server: ViteDevServer): Promise<WorkspaceRegistry> {
  if (!server.config.plugins?.some(plugin => plugin.name === "@vite-hub/workspace/vite")) return {}
  const mod = await importViteDevModule(server, workspaceRegistryId) as { default?: unknown }
  return isWorkspaceRegistry(mod.default) ? mod.default : {}
}

async function installServerAgentWorkspaceRegistry(
  server: ViteDevServer,
  entries: Array<{ agent: AgentInput<ViteAgentRuntimeContext>, aliases?: string[], definition: DiscoveredAgentDefinition }>,
): Promise<WorkspaceRegistry> {
  const registry = {
    ...await loadViteWorkspaceRegistry(server),
    ...Object.fromEntries(entries
    .filter(entry => entry.definition.workspace && workspaceAgentOwnsWorkspaceDefinition(entry.agent))
    .flatMap(({ aliases, definition }) => [definition.workspace!, ...(aliases || [])].map(name => [
      name,
      createViteWorkspaceAgentLoader(server, definition),
    ]))),
  } satisfies WorkspaceRegistry
  if (entries.some(({ agent }) => hasHostedWorkspaceStore(agent))) installHostedWorkspaceRuntime()
  if (entries.some(({ agent }) => hasHostedVercelBlobWorkspaceStore(agent))) installHostedVercelBlobWorkspaceRuntime()
  const existingWorkspaceHostedStoreLoader = getWorkspaceHostedStoreLoader()
  setWorkspaceHostedStoreLoader((storeOptions, workspaceName) => {
    if (storeOptions.driver === "github") return createGitHubWorkspaceStore(storeOptions, workspaceName)
    if (existingWorkspaceHostedStoreLoader) return existingWorkspaceHostedStoreLoader(storeOptions, workspaceName)
    throw agentDiagnostics.AGENT_R0874({ message: `[vitehub] Hosted workspace store "${storeOptions.driver}" is not available in this runtime.` })
  })
  setWorkspaceRuntimeRegistry(registry)
  for (const { agent, definition } of entries) {
    markDiscoveredWorkspaceAgentDefinitionRegistered(agent, {
      name: definition.name,
      workspace: definition.workspace,
    })
  }
  return registry
}

async function discoverStreamAgents(server: ViteDevServer): Promise<AgentInvocationStreamEntry[]> {
  const serverDirs = (server.config as typeof server.config & {
    [VITEHUB_SERVER_DIRS]?: string[]
  })[VITEHUB_SERVER_DIRS] ?? [join(server.config.root, "server")]
  const projectRoot: unknown = Reflect.get(server.config, VITEHUB_PROJECT_ROOT)
  const definitions = discoverAgentDefinitions({
    mode: "server-agents",
    rootDir: resolveViteHubProjectRoot(server.config.root, { projectRoot: typeof projectRoot === "string" ? projectRoot : undefined }),
    scanDirs: serverDirs,
  })
  const loaded = []
  for (const definition of definitions) {
    const entry = await loadViteAgent(server, definition)
    if (entry) loaded.push({ ...entry, aliases: agentAliases(definition, entry.agent) })
  }
  await installServerAgentWorkspaceRegistry(server, loaded)
  const entries: AgentInvocationStreamEntry[] = []
  for (const { agent, aliases, definition, identity } of loaded) {
    const context = createViteAgentDiscoveryContext(identity)
    const triggers = await resolveAgentTriggers(agent as never, createExecutionContext(context) as never)
    entries.push({ agent, ...(aliases ? { aliases } : {}), identity, name: definition.name, triggers })
  }
  return entries
}

function agentWorkspaceName(entry: AgentInvocationStreamEntry): string | undefined {
  const agent = entry.agent as Partial<{
    __vitehubWorkspaceAgentOptions: Parameters<typeof workspaceNameFromOptions>[0]
  }>
  return agent.__vitehubWorkspaceAgentOptions
    ? workspaceNameFromOptions(agent.__vitehubWorkspaceAgentOptions, {}, entry.identity)
    : undefined
}

function agentWorkspaceOptions(entry: AgentInvocationStreamEntry) {
  const agent = entry.agent as Partial<{
    __vitehubWorkspaceAgentOptions: Parameters<typeof workspaceNameFromOptions>[0]
  }>
  return agent.__vitehubWorkspaceAgentOptions
    ? { options: agent.__vitehubWorkspaceAgentOptions }
    : undefined
}

function agentWorkspaceMode(entry: AgentInvocationStreamEntry): "read" | "write" {
  const workspace = agentWorkspaceOptions(entry)
  return workspace ? workspaceModeFromOptions(workspace.options as never) : "read"
}

function selectedEntry(entries: AgentInvocationStreamEntry[], name: string | undefined): AgentInvocationStreamEntry {
  if (name) {
    const entry = entries.find(item => item.name === name)
      ?? entries.find(item => item.aliases?.includes(name))
    if (!entry) throw new Response(`Unknown Agent Dev Loop Target: ${name}`, { status: 404 })
    return entry
  }
  if (entries.length === 1) return entries[0]!
  if (entries.length === 0) throw new Response("No Agents discovered.", { status: 404 })
  throw new Response(`Multiple Agents discovered. Pass --agent ${entries.map(item => item.name).join("|")}.`, { status: 400 })
}

function messageFromText(text: string): AgentChatMessageTriggerInput["messages"][number] {
  return {
    id: `dev-${Date.now()}`,
    parts: [{ text, type: "text" }],
    role: "user",
  }
}

function messagesFromBody(body: AgentInvocationStreamBody): AgentChatMessageTriggerInput["messages"] {
  if (Array.isArray(body.messages) && body.messages.length) return body.messages
  const text = typeof body.text === "string" ? body.text.trim() : ""
  if (text) return [messageFromText(text)]
  throw new Response("Missing Agent Dev Loop message text.", { status: 400 })
}

function textFromUiMessage(message: AgentChatMessageTriggerInput["messages"][number]): string {
  return (Array.isArray(message.parts) ? message.parts : [])
    .filter((part): part is { text: string } => isRecord(part) && part.type === "text" && typeof part.text === "string")
    .map(part => part.text)
    .join("")
}

function promptFromBody(body: AgentInvocationStreamBody): string | undefined {
  if (typeof body.text === "string" && body.text.trim()) return body.text
  const messages = Array.isArray(body.messages) ? body.messages : []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!
    if (message.role !== "user") continue
    const text = textFromUiMessage(message)
    if (text.trim()) return text
  }
  const text = messages.length ? textFromUiMessage(messages.at(-1)!) : undefined
  return text?.trim() ? text : undefined
}

function selectedTrigger(entry: AgentInvocationStreamEntry, body: AgentInvocationStreamBody): ResolvedAgentTriggerDefinition | undefined {
  if (typeof body.trigger === "string" && body.trigger.trim()) {
    if (!Object.hasOwn(entry.triggers, body.trigger)) {
      throw new Response(`Unknown Agent Trigger: ${body.trigger}`, { status: 404 })
    }
    const trigger = entry.triggers[body.trigger]!
    return trigger
  }
  return entry.triggers["chat.message"]
}

function triggerInput(trigger: ResolvedAgentTriggerDefinition, body: AgentInvocationStreamBody, signal: AbortSignal, run: AgentRunMetadata): unknown {
  const payload = payloadFromBody(body)
  if (isTriggerInputSchema(trigger.input)) {
    const prompt = promptFromBody(body)
    if (payload) return withPayloadDefaults(payload, { prompt })
    if (!prompt) throw new Response("Missing Agent Trigger payload. Pass --input or a prompt.", { status: 400 })
    return { prompt }
  }
  if (trigger.id !== "chat.message") {
    const prompt = promptFromBody(body)
    if (payload) {
      return withDevLoopAbortSignal(withPayloadDefaults(payload, {
        ...(prompt ? { prompt } : {}),
        ...(typeof body.invokerProfileId === "string" ? { invokerProfileId: body.invokerProfileId } : {}),
        ...(isRecord(body.meta) ? { meta: body.meta } : {}),
        run,
      }) as AgentRunInput<unknown>, signal)
    }
    if (!prompt) throw new Response("Missing Agent Trigger payload. Pass --input or a prompt.", { status: 400 })
    return {
      abortSignal: signal,
      prompt,
      run,
      ...(typeof body.invokerProfileId === "string" ? { invokerProfileId: body.invokerProfileId } : {}),
      ...(isRecord(body.meta) ? { meta: body.meta } : {}),
    }
  }
  const messages = Array.isArray(body.messages) && body.messages.length
    ? messagesFromBody(body)
    : payload && Array.isArray(payload.messages) && payload.messages.length
      ? undefined
      : messagesFromBody(body)
  const input = withPayloadDefaults(payload || {}, {
    ...(typeof body.invokerProfileId === "string" ? { invokerProfileId: body.invokerProfileId } : {}),
    ...(isRecord(body.meta) ? { meta: body.meta } : {}),
    run,
    user: {
      id: "dev",
      name: "ViteHub Dev Loop",
    },
  })
  return withDevLoopAbortSignal({
    ...input,
    ...(messages ? { messages } : {}),
  } as unknown as AgentChatMessageTriggerInput, signal)
}

function parseBody(rawBody: string): AgentInvocationStreamBody {
  if (!rawBody.trim()) return {}
  try {
    const body = JSON.parse(rawBody)
    return isRecord(body) ? body : {}
  }
  catch {
    throw new Response("Malformed Agent Invocation Stream payload.", { status: 400 })
  }
}

async function readRequestBody(req: IncomingMessage): Promise<string> {
  let body = ""
  req.setEncoding("utf8")
  for await (const chunk of req) body += chunk
  return body
}

function devRun(agent: string): AgentRunMetadata {
  return {
    origin: "dev",
    runId: `dev:${globalThis.crypto.randomUUID()}`,
    threadId: `dev:${agent}`,
  }
}

async function streamAgentWithWorkspaceProgress(
  entry: AgentInvocationStreamEntry,
  emit: (event: AgentInvocationStreamEvent) => void,
  signal: AbortSignal,
  run: () => ReturnType<typeof streamAgentInline>,
): ReturnType<typeof streamAgentInline> {
  const workspace = agentWorkspaceName(entry)
  if (!workspace) return await run()

  const startedAt = Date.now()
  const id = `workspace.prepare:${workspace}`
  const label = "Preparing workspace"
  if (!signal.aborted) emit({ data: { workspace }, id, label, phase: "workspace.prepare", status: "started", type: "progress" })
  try {
    const output = await run()
    if (!signal.aborted) emit({ data: { workspace }, durationMs: Date.now() - startedAt, id, label, phase: "workspace.prepare", status: "completed", type: "progress" })
    return output
  }
  catch (error) {
    if (!signal.aborted) {
      emit({
        data: {
          error: "Workspace preparation failed.",
          workspace,
        },
        durationMs: Date.now() - startedAt,
        id,
        label,
        phase: "workspace.prepare",
        status: "failed",
        type: "progress",
      })
    }
    throw error
  }
}

function exposesCapabilityCli(agent: AgentInput): boolean {
  const cli = (agent as { cli?: { capabilities?: boolean } }).cli
  return cli?.capabilities !== false
}

function withCapabilityCliRun(agent: AgentInput, cli: string, execution: AgentCapabilityCliExecutionInput): AgentInput {
  const clone = Object.create(Object.getPrototypeOf(agent)) as AgentInput
  Object.defineProperties(clone, Object.getOwnPropertyDescriptors(agent))
  if (exposesCapabilityCli(agent)) Object.defineProperty(clone, capabilityCliRunSurface, { value: true })
  clone.run = async (context) => {
    const tool = context.tools?.[cli]
    if (!tool || tool.metadata?.vitehubCapabilityCli !== true || typeof tool.execute !== "function") {
      throw agentDiagnostics.AGENT_R0875({ message: `[vitehub] Agent Capability CLI "${cli}" is not defined by this agent.` })
    }
    return await tool.execute(execution) as AgentCapabilityCliExecutionResult
  }
  return clone
}

function withWorkspaceCommandRun(agent: AgentInput, command: { abortSignal?: AbortSignal, args?: string[], command: string, timeout?: number }): AgentInput {
  const clone = Object.create(Object.getPrototypeOf(agent)) as AgentInput
  Object.defineProperties(clone, Object.getOwnPropertyDescriptors(agent))
  // The command does not start the Driver, so an Agent with `driver: "external"` can run it too.
  Object.defineProperty(clone, Symbol.for("vitehub.agentWorkspaceCommandRun"), { value: true })
  clone.run = async (context) => {
    if (!context.workspace) throw agentDiagnostics.AGENT_R0876({ message: "[vitehub] Agent Dev Loop command requires an Agent with a Workspace." })
    const { resolveSandbox } = await import("@vite-hub/" + "sandbox") as typeof import("@vite-hub/sandbox")
    const host = await (await resolveSandbox({ runtime: "trusted-host" }, {})).open({ signal: command.abortSignal })
    try {
      return await runWorkspaceDevCommand({
        abortSignal: command.abortSignal,
        ...(command.args ? { args: command.args } : {}),
        command: command.command,
        host,
        timeout: command.timeout,
        workspace: context.workspace as never,
      })
    }
    finally {
      await host.close()
    }
  }
  return clone
}

async function runCapabilityCliWithTimeout(
  agent: AgentInput,
  cli: string,
  execution: AgentCapabilityCliExecutionInput,
  context: ViteAgentRuntimeContext,
  input: AgentRunInput<unknown>,
  timeout: number,
  abortSignal?: AbortSignal,
): Promise<Response | AgentCapabilityCliExecutionResult> {
  const controller = new AbortController()
  const unlink = linkAbortSignal(controller, abortSignal)
  // A positive timeout belongs to the timer below. Passing it to the run too would start a second, racing execution-budget
  // deadline whose TimeoutError cannot be told apart from a nested operation's. A non-positive one has no timer, so the run's
  // budget keeps applying it.
  const run = runAgentInline(withCapabilityCliRun(agent, cli, execution) as never, context as never, {
    ...input,
    abortSignal: controller.signal,
    ...(timeout <= 0 ? { timeout } : {}),
  }, { output: "raw" }) as Promise<Response | AgentCapabilityCliExecutionResult>

  let timeoutId: ReturnType<typeof setTimeout> | undefined
  try {
    if (timeout <= 0) return await run
    const timedOut = new Promise<Response>((resolve) => {
      timeoutId = setTimeout(() => {
        const error = agentDiagnostics.AGENT_R0877({ message: `Agent Invocation Stream timed out after ${timeout}ms.` })
        controller.abort(error)
        resolve(new Response(error.message, { status: 504 }))
      }, timeout)
    })
    return await Promise.race([run, timedOut])
  }
  finally {
    if (timeoutId) clearTimeout(timeoutId)
    unlink()
  }
}

export async function resolveDevRuntimeCapabilities(
  server: ViteDevServer,
  definitions: AgentDevRuntimeCapability[],
): Promise<Record<string, unknown>> {
  const capabilities: Record<string, unknown> = {}
  // Generated capability modules are independent package imports. Resolve them together so one slow module does not block the others.
  const resolved = await Promise.all(definitions.map(async definition => ({
    name: definition.name,
    value: definition.packageName === false
      ? false
      : (await importViteDevModule(server, definition.packageName))[definition.importName],
  })))
  for (const { name, value } of resolved) capabilities[name] = value
  return capabilities
}

/**
 * The discovery `GET` returns the Agent names, the server root, and the token server ID. Clients need it to find the
 * private token, so it is the only Dev Loop request that does not need the token.
 */
async function handleAgentInvocationStreamRequest(server: ViteDevServer, req: IncomingMessage, grant: ViteHubDevRequestGrant, tokenOptions: WorkspaceDevTokenOptions, abortSignal: AbortSignal | undefined, runtimeOptions: AgentDevRuntimeOptions): Promise<Response> {
  assertViteHubDevRequestGrant(grant, req)
  const capabilities = await resolveDevRuntimeCapabilities(server, runtimeOptions.runtimeCapabilities ?? [])
  const entries = await discoverStreamAgents(server)
  if (req.method === "GET") {
    await ensureWorkspaceDevToken(server.config.root, tokenOptions)
    const url = new URL(req.url || "/", "http://localhost")
    const entry = isAgentDevLoopDiscoveryRequest(req) ? undefined : selectedEntry(entries, url.searchParams.get("agent") || undefined)
    const run = entry ? devRun(entry.name) : undefined
    const inspection = entry && run
      ? await resolveAgentInspectionMetadata(entry.agent as never, {
          input: {
            context: { invoker: { id: "inspection", kind: "inspection" } },
            messages: [],
          },
          runtime: createViteAgentRuntimeContext(server, req, entry.identity, { capabilities, fallbackRoute: agentInvocationStreamRoute, run }),
        })
      : undefined
    const emulatorUrl = modelEmulatorUrl() ?? devModelFallbackUrl()
    const response = {
      agents: entries.map(entry => ({
        ...(entry.aliases?.length ? { aliases: entry.aliases } : {}),
        name: entry.name,
        triggers: Object.keys(entry.triggers),
      })),
      ...(emulatorUrl ? { emulator: { url: emulatorUrl } } : {}),
      ...(inspection && entry ? { inspection: { ...inspection, name: entry.name } } : {}),
      root: server.config.root,
      workspaceDevTokenServerId: tokenOptions.serverId,
    } satisfies AgentDevLoopDiscoveryResponse
    return Response.json(response)
  }

  const body = parseBody(await readRequestBody(req))
  const entry = selectedEntry(entries, body.agent)
  const run = body.run || devRun(entry.name)
  const context = createViteAgentRuntimeContext(server, req, entry.identity, { capabilities, fallbackRoute: agentInvocationStreamRoute, run })
  const payload = payloadFromBody(body)
  const timeout = typeof body.timeout === "number" && Number.isFinite(body.timeout) ? body.timeout : 90_000

  if (body.replay !== undefined) {
    return await handleChannelReplayRequest(entry.agent, body.replay, { maxLimit: 100, runtime: context, ...(abortSignal ? { signal: abortSignal } : {}) })
  }

  if (body.cli) {
    if (typeof body.cli.name !== "string" || !body.cli.name.trim()) {
      return new Response("Missing Agent Capability CLI name.", { status: 400 })
    }
    const previews: Array<Extract<AgentInvocationStreamEvent, { type: "delivery-preview" }>> = []
    const previewAgent = withDeliveryPreviewChannels(entry.agent, event => previews.push(event))
    const result = await runCapabilityCliWithTimeout(previewAgent as never, body.cli.name, {
      argv: Array.isArray(body.cli.argv) ? body.cli.argv : [],
      ...(body.cli.input !== undefined ? { input: body.cli.input } : {}),
      ...(body.cli.json !== undefined ? { json: body.cli.json } : {}),
    }, context, {
      context: withPayloadDefaults(payload || {}, {
        ...(typeof body.invokerProfileId === "string" ? { invokerProfileId: body.invokerProfileId } : {}),
        ...(isRecord(body.meta) ? { meta: body.meta } : {}),
      }),
    }, timeout, abortSignal)
    if (result instanceof Response) return result
    return Response.json(withCliDeliveryPreviews(result, previews))
  }

  if (body.workspaceCommand) {
    const workspace = agentWorkspaceName(entry)
    if (!workspace) return new Response("Agent Dev Loop command requires an Agent with a Workspace.", { status: 400 })
    if (agentWorkspaceMode(entry) !== "write") {
      return new Response("Agent Dev Loop command requires workspace.mode: \"write\".", { status: 403 })
    }
    if (typeof body.workspaceCommand.command !== "string") {
      return new Response("Missing Agent Dev Loop command.", { status: 400 })
    }
    if (body.workspaceCommand.args !== undefined && (!Array.isArray(body.workspaceCommand.args) || body.workspaceCommand.args.some(arg => typeof arg !== "string"))) {
      return new Response("Agent Dev Loop command args must be strings.", { status: 400 })
    }
    const args = body.workspaceCommand.args as string[] | undefined
    const commandTimeout = typeof body.workspaceCommand.timeout === "number" && Number.isFinite(body.workspaceCommand.timeout)
      ? body.workspaceCommand.timeout
      : timeout
    const commandAbort = createWorkspaceCommandAbortSignal(req, abortSignal)
    try {
      const result = await runAgentInline(withWorkspaceCommandRun(entry.agent, {
        abortSignal: commandAbort.signal,
        ...(args ? { args } : {}),
        command: body.workspaceCommand.command,
        timeout: commandTimeout,
      }) as never, context as never, {
        abortSignal: commandAbort.signal,
        context: withPayloadDefaults(payload || {}, {
          ...(typeof body.invokerProfileId === "string" ? { invokerProfileId: body.invokerProfileId } : {}),
          ...(isRecord(body.meta) ? { meta: body.meta } : {}),
        }),
      }, { output: "raw" })
      if (result instanceof Response) return result
      return Response.json(result)
    }
    finally {
      commandAbort.dispose()
    }
  }

  return createAgentInvocationStreamResponse(async (emit, signal) => {
    let output: Awaited<ReturnType<typeof streamAgentInline>>
    const trigger = selectedTrigger(entry, body)
    if (trigger) {
      const triggerContext = { ...context, request: undefined }
      const invocation = await resolveAgentTriggerInvocation(entry.agent as never, triggerContext as never, trigger.id, triggerInput(trigger, body, signal, run))
      if (isResolvedAgentTriggerHandledInvocation(invocation)) {
        output = invocation.response
      }
      else {
        if (!signal.aborted) emit({ agent: entry.name, ...(invocation.metadata ? { metadata: invocation.metadata } : {}), run: invocation.run, trigger: invocation.trigger.id, type: "start" })
        const previewAgent = withDeliveryPreviewChannels(entry.agent, event => {
          if (!signal.aborted) emit(event)
        })
        const input = isTriggerInputSchema(trigger.input)
          ? {
              ...invocation.input,
              context: {
                ...withPayloadDefaults(invocation.input.context || {}, {
                  invokerProfileId: typeof body.invokerProfileId === "string" ? body.invokerProfileId : undefined,
                }),
                ...(isRecord(body.meta) ? {
                  channel: withPayloadDefaults(isRecord(invocation.input.context?.channel) ? invocation.input.context.channel : {}, { meta: body.meta }),
                } : {}),
              },
            }
          : invocation.input
        // SAFETY: The resolved trigger and preview Agent share the discovered Agent contract; only Dev Loop context defaults and cancellation are added.
        output = await streamAgentWithWorkspaceProgress(entry, emit, signal, async () => await streamAgentInline(previewAgent as never, { ...context, ...(invocation.run ? { run: invocation.run } : {}) } as never, withDevLoopAbortSignal(input, signal) as never, {
          output: "events",
        }))
      }
    }
    else {
      const messages = messagesFromBody(body)
      if (!signal.aborted) emit({ agent: entry.name, run, type: "start" })
      const previewAgent = withDeliveryPreviewChannels(entry.agent, event => {
        if (!signal.aborted) emit(event)
      })
      output = await streamAgentWithWorkspaceProgress(entry, emit, signal, async () => await streamAgentInline(previewAgent as never, context as never, {
        ...payload,
        abortSignal: signal,
        ...(typeof body.invokerProfileId === "string" && payload?.invokerProfileId === undefined
          ? { context: { ...(isRecord(payload?.context) ? payload.context : {}), invokerProfileId: body.invokerProfileId } }
          : {}),
        messages: uiMessagesToAgentMessages(messages),
      }, { output: "events" }))
    }
    for await (const event of streamAgentOutputToEvents(output)) {
      if (signal.aborted) return
      emit(event)
    }
  }, { timeout })
}

export { writeResponse }

function errorResponse(error: unknown, authorized: boolean, tokenScope: Pick<AgentDevLoopDiscoveryResponse, "root" | "workspaceDevTokenServerId">): Response {
  if (authorized && error instanceof Response) return error
  return new Response(authorized ? redactInspectionText(formatRuntimeDiagnosticError(error)) : "Agent Invocation Stream endpoint failed.", {
    headers: {
      "Cache-Control": "no-store",
      ...(!authorized ? { [agentDevLoopTokenScopeHeader]: encodeURIComponent(JSON.stringify(tokenScope)) } : {}),
    },
    status: 500,
  })
}

/** Answers one Dev Loop request. The endpoint module loads this module on the first request. */
export function handleAgentInvocationStreamEndpoint(server: ViteDevServer, req: IncomingMessage, res: ServerResponse, grant: ViteHubDevRequestGrant, tokenOptions: WorkspaceDevTokenOptions, runtimeOptions: AgentDevRuntimeOptions, authorized: boolean): void {
  const abort = createAbortSignalFromClose(res, "[vitehub] Agent Invocation Stream response closed.")
  void handleAgentInvocationStreamRequest(server, req, grant, tokenOptions, abort.signal, runtimeOptions)
    .catch((error: unknown) => errorResponse(error, authorized, { root: server.config.root, workspaceDevTokenServerId: tokenOptions.serverId }))
    .then(response => writeResponse(res, response))
    .finally(abort.dispose)
}
