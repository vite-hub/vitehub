/**
 * Agent module options: state providers, routes, models, eval, channels, and runtime hooks.
 * Every type here is type-only. This module does not import `../types.ts`, and it adds no runtime code.
 */
import type { EnvVariableDeclaration } from "@vite-hub/env"
import type { MaybePromise } from "@vite-hub/runtime"
import type { Duration } from "@vite-hub/runtime/duration"
import type { AgentAdapter } from "./adapter.ts"
import type { AgentExecution, AgentRuntime, AgentRuntimeContext } from "./runtime.ts"

/** Agent State in libSQL. `auto` also selects Cloudflare state on Cloudflare when no `url` is set. */
export interface AgentSqlStateProviderOptions {
  /**
   * The libSQL auth token. Declare where it comes from, so the token stays out of the server bundle:
   * `env({ secret: true, source: env.source("TURSO_AUTH_TOKEN") })`. `VITEHUB_AGENT_STATE_AUTH_TOKEN` wins when it is set.
   */
  authToken?: EnvVariableDeclaration
  driver?: "auto" | "libsql" | "sqlite"
  /** Persistent file databases default to WAL. Select delete for network-backed volumes. */
  journalMode?: "wal" | "delete"
  tablePrefix?: string
  url?: string
}

/** Agent State in a Cloudflare Durable Object. */
export interface AgentCloudflareStateProviderOptions {
  driver: "cloudflare"
}

/** Agent State in process memory. It does not survive a restart. */
export interface AgentMemoryStateProviderOptions {
  driver: "memory"
}

export type AgentStateProviderOptions =
  | AgentSqlStateProviderOptions
  | AgentCloudflareStateProviderOptions
  | AgentMemoryStateProviderOptions

export type ResolvedAgentStateProviderOptions =
  | (Omit<AgentSqlStateProviderOptions, "driver"> & { driver: NonNullable<AgentSqlStateProviderOptions["driver"]> })
  | AgentCloudflareStateProviderOptions
  | AgentMemoryStateProviderOptions

export interface AgentProvidersOptions {
  state?: AgentStateProviderOptions
}

export interface AgentEvalOptions {
  cache?: boolean
  forceRerunTriggers?: string[]
  hideTable?: boolean
  maxConcurrency?: number
  scoreThreshold?: number
  server?: {
    port?: number
  }
  setupFiles?: string[]
  testTimeout?: number
  trialCount?: number
}

export type AgentCliOptions = Record<never, never>

export type AgentRouteOption = boolean | string

export interface AgentWebhookAlias {
  agent: string
  webhook: string
}

export interface AgentRoutesOptions {
  /** Additional public paths handled by an existing Agent webhook, without an HTTP proxy. */
  aliases?: Record<string, AgentWebhookAlias>
  discordGateway?: AgentRouteOption
  inspection?: AgentRouteOption
}

export interface ResolvedAgentRoutesOptions {
  aliases?: Record<string, AgentWebhookAlias>
  discordGateway: false | string
  inspection: false | string
  webhooks: string
}

export interface AgentPreparationOptions {
  workspace: string
  requireNonEmpty?: boolean
  retryDelay?: Duration
  /** Readiness probe path. Defaults to /_vitehub/ready. */
  route?: string
}

export interface AgentShutdownOptions {
  /**
   * Default for `VITEHUB_SHUTDOWN_DRAIN_MS`, the shared budget of every ViteHub shutdown drain,
   * such as inline Chat invocations and active webhook queue deliveries. The variable wins when
   * it is set. Defaults to 0, which interrupts the work at once.
   */
  drainMs?: number
}

export interface AgentChannelsOptions {
  /**
   * In `vite dev`, run the Slack, Discord, Teams, and Telegram Channels on a simulated chat with no provider
   * credentials. Each Channel's webhook route then accepts AI SDK chat requests and streams the reply.
   * The plugin sets `VITEHUB_CHANNELS=simulate` in `vite dev` only; the runtime ignores it when `NODE_ENV` is `production`.
   */
  simulate?: boolean
}

/**
 * The `ai` seed of the AI emulator. The emulator validates it when `vite dev` starts, and a seed that it rejects fails
 * with `AGENT_EMULATOR_RULES_INVALID`. This type does not import the optional `@emulators/ai` package, so the config
 * types work without it. `EmulatedModelSeed` from `@vite-hub/agent/test/emulate-models` is the full upstream type.
 */
export interface AgentModelsEmulateSeed {
  /** Scripted rules. Each rule needs an `id`, a `match`, and one of `reply`, `variants`, or `error`. */
  rules?: readonly object[]
  /** When `true`, a request that no rule matches fails with the missing rule. */
  strict?: boolean
  timing?: object
  random?: { seed?: number }
  models?: readonly string[]
}

export interface AgentModelsOptions {
  /**
   * AI SDK providers to keep when Vite bundles Gateways. Omit to keep all providers for dynamic selection.
   * This does not affect dev, direct SDK imports, or the ChatGPT model through Connections.
   */
  providers?: readonly ("openai" | "anthropic" | "openai-compatible")[]
  /**
   * In `vite dev`, start the AI emulator (`@emulators/ai`) on a free loopback port and run every model Driver Agent on
   * it with no AI key. `true` uses the default answers; a seed object sets the rules.
   * The plugin sets `VITEHUB_MODELS=emulate` and `VITEHUB_EMULATE_URL` in `vite dev` only. A build does not start the
   * emulator. It needs the optional packages `@emulators/core` and `@emulators/ai`.
   */
  emulate?: boolean | AgentModelsEmulateSeed
}

export interface AgentOptions {
  /** Prepare startup Workspace sources on a persistent Nitro host. */
  preparation?: AgentPreparationOptions
  channels?: AgentChannelsOptions
  models?: AgentModelsOptions
  cli?: false | AgentCliOptions
  execution?: AgentExecution
  eval?: AgentEvalOptions
  imports?: boolean
  providers?: AgentProvidersOptions
  routes?: AgentRoutesOptions
  runtime?: AgentRuntime
  /**
   * Drain inline Chat invocations when a persistent server stops. ViteHub shutdown runs the
   * drain on SIGTERM and SIGINT. Set `false` to interrupt them without a drain.
   */
  shutdown?: false | AgentShutdownOptions
}

export interface ResolvedAgentModuleOptions {
  preparation?: AgentPreparationOptions
  execution: AgentExecution
  shutdown: false | AgentShutdownOptions
  imports: boolean
  providers: {
    state: ResolvedAgentStateProviderOptions
  }
  routes: ResolvedAgentRoutesOptions
  runtime: AgentRuntime
}

export interface AgentRegistryHandlerOptions<TRuntimeContext extends AgentRuntimeContext = AgentRuntimeContext> {
  agentParam?: string
  lifecycleHooks?: AgentRuntimeHooks<TRuntimeContext>
}

export interface AgentRuntimeHooks<TContext extends AgentRuntimeContext<any> = AgentRuntimeContext> {
  error?: (error: unknown, context: TContext) => MaybePromise<void>
  request?: (context: TContext) => MaybePromise<void>
  resolved?: (context: TContext & { agent: AgentAdapter }) => MaybePromise<void>
}

export interface DiscoveredAgentDefinition {
  exportName?: string
  handler: string
  name: string
  /** The machine that runs this Agent. Absent for an Agent that runs in this build. */
  runner?: string
  source?: "server-agent" | "server-agent-workspace" | "server-agents" | "vite-suffix"
  /** Root for local Workspace Sources. Flat application files in `server/agents/` use the project root. */
  sourceRootDir?: string
  workspace?: string
}

export interface AgentToolStepItem {
  id?: string
  input?: unknown
  name?: string
  output?: unknown
  toolCallId?: string
  toolName?: string
}

export interface AgentToolStep {
  text?: string
  toolCalls?: AgentToolStepItem[]
  toolErrors?: AgentToolStepItem[]
  toolResults?: AgentToolStepItem[]
}
