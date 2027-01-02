/**
 * Built-in driver option types, driver types, ask driver types, and the custom driver types.
 * Every type here is type-only. This module does not import `../types.ts`, and it adds no runtime code.
 */
import type { providerAgentRuntime, ProviderAgentRuntimeLoader, providerDriverFallbacks, ProviderDriverFallbacks } from "../internal/provider-driver-runtime.ts"
import type { ProviderHarness } from "../internal/provider-profiles.ts"
import type { AgentInvocationsSetting } from "../invocations/app.ts"
import type { AiGateway, ChatGPTGateway, AskQuestion, AskAnswerType } from "@vite-hub/gateways"
import type { MaybePromise } from "@vite-hub/runtime"
import type { WorkspaceName } from "@vite-hub/workspace"
import type { AgentOutputDefinition } from "./definition.ts"
import type { AgentRunContext, AgentRunHandler } from "./hooks.ts"
import type { AgentAdapterInstructions, AgentDriverCapacityOptions, AgentModelExecutionOptions, AgentModelResolver, AgentProviderCredentialResolver, AgentProviderDriverOptions, SingleAttemptAgentOutputDefinition } from "./models.ts"
import type { AgentInvocationContextValues, AgentRuntimeConfig } from "./runtime.ts"
import type { WorkspaceAgentWorkspaceConfig } from "./tools.ts"

export type { AiGateway } from "@vite-hub/gateways"

type KnownCodexReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra"
/** A non-empty reasoning effort advertised by the selected Codex model. */
export type CodexReasoningEffort = KnownCodexReasoningEffort | (string & Record<never, never>)
/** An effort level of the Claude Code `--effort` flag. */
export type ClaudeCodeReasoningEffort = "low" | "medium" | "high" | "xhigh" | "max"
export type CodexReasoningSummary = "auto" | "concise" | "detailed" | "none"

/**
 * Access that Codex's `workspace-write` sandbox adds for `permissions: "allow-edits"` and `"allow-edits-unattended"`.
 * Without it, sandboxed commands have no network and can write only inside the working directory.
 */
export interface CodexWorkspaceWriteAccess {
  /** Let sandboxed commands use the network, for example to download packages. Defaults to `false`. */
  network?: boolean
  /**
   * Let sandboxed commands write the package manager store and caches where the provider runs:
   * `npm_config_store_dir`, `npm_config_cache_dir`, `~/.local/share/pnpm`, `~/.cache/pnpm`,
   * `~/.cache/node/corepack`, and `~/.npm`. ViteHub creates missing directories. Defaults to `false`.
   */
  packageCaches?: boolean
}

export interface CodexDriverOptions<TOutput = unknown> extends AgentProviderDriverOptions<AgentRuntimeConfig, TOutput> {
  credentialProfile?: string
  credentials?: AgentProviderCredentialResolver
  /** A gateway with a `codex` URL, such as `cliproxy()` or `openrouter()`, or `chatgpt()`. */
  gateway?: AiGateway<{ routes: "codex" }> | ChatGPTGateway
  /**
   * Run Codex in a private Home for each Invocation, so evals do not depend on the host user's Codex settings.
   * By default this excludes the host user's `~/.codex` and `~/.agents/skills`. System and project settings still apply.
   * It also turns off plugins, remote plugins, apps, browser use, computer use, image generation, and the bundled
   * Skills. Sign in with `credentials` or `gateway`. `driver.env.HOME`, `driver.env.CODEX_HOME`, and
   * `providerSettings.homePath` still apply. Local isolated runs are not supported on Windows. A Sandbox run already
   * has its own Home, so there isolation only turns off the features. Defaults to `false`.
   */
  isolated?: boolean
  /**
   * Keys of `agentPlugins({ plugins })` that Codex loads as native plugins. ViteHub installs each one in the private
   * Home of an `isolated` run without a custom `launch` and keeps every other Codex plugin off. Codex runs the hooks of these plugins. Their Skills
   * and MCP servers stay with `agentPlugins()`.
   */
  plugins?: string[]
  /** Advanced Codex runtime settings passed to the provider runtime. */
  providerSettings?: Record<string, unknown>
  reasoningEffort?: CodexReasoningEffort
  reasoningSummary?: CodexReasoningSummary
  /** Network and package cache access for Codex's `workspace-write` sandbox. Other permissions ignore it. */
  workspaceWrite?: CodexWorkspaceWriteAccess
}
export interface ClaudeCodeDriverOptions<TOutput = unknown> extends Omit<AgentProviderDriverOptions<AgentRuntimeConfig, TOutput>, "gateway"> {
  /** A gateway with a `claude-code` URL, such as `cliproxy()` or `anthropic()`. */
  gateway?: AiGateway<{ routes: "claude-code" }>
  /**
   * Keys of `agentPlugins({ plugins })` that Claude Code loads natively, through `--plugin-dir`. ViteHub then installs
   * no Skills and connects no MCP server of these plugins itself. Claude Code runs in a private config directory with
   * its built-in plugins off, so it loads only these plugins and none of the host user's. Sign in with `gateway` or
   * `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` in `env`, since the host sign-in is not read. Not supported with
   * a Sandbox, a custom launch, or a plugin that uses an MCP Connection.
   */
  plugins?: readonly string[]
  /** How much Claude thinks before it answers. Without it, Claude Code uses its own setting or the default of the model. */
  reasoningEffort?: ClaudeCodeReasoningEffort
}

/** Options of a Driver whose harness takes no gateway, because it signs in to its own service. */
export interface SignInAgentDriverOptions<TOutput = unknown> extends Omit<AgentProviderDriverOptions<AgentRuntimeConfig, TOutput>, "gateway"> {
  gateway?: never
}

export interface GeminiDriverOptions<TOutput = unknown> extends Omit<AgentProviderDriverOptions<AgentRuntimeConfig, TOutput>, "gateway"> {
  /** A gateway with a `gemini` URL, such as `cliproxy()` or `google()`. Gemini CLI then runs in a ViteHub Home and never reads its own sign-in. */
  gateway?: AiGateway<{ routes: "gemini" }>
}

/** Options of a Driver whose harness reaches a gateway through its `openai-compatible` URL. `model` is required with a gateway. */
export interface OpenAICompatibleAgentDriverOptions<TOutput = unknown> extends Omit<AgentProviderDriverOptions<AgentRuntimeConfig, TOutput>, "gateway"> {
  /** A gateway with an `openai-compatible` URL, such as `cliproxy()` or `openrouter()`. */
  gateway?: AiGateway<{ routes: "openai-compatible" }>
}

export type OpenCodeDriverOptions<TOutput = unknown> = OpenAICompatibleAgentDriverOptions<TOutput>
export type PiDriverOptions<TOutput = unknown> = OpenAICompatibleAgentDriverOptions<TOutput>
export type KimiDriverOptions<TOutput = unknown> = OpenAICompatibleAgentDriverOptions<TOutput>
export interface AntigravityDriverOptions<TOutput = unknown> extends Omit<AgentProviderDriverOptions<AgentRuntimeConfig, TOutput>, "gateway"> {
  /** A gateway with a `gemini` URL, such as `google()` or `cliproxy()`. Antigravity then authenticates with the gateway's Gemini API key. */
  gateway?: AiGateway<{ routes: "gemini" }>
}
export type CursorDriverOptions<TOutput = unknown> = SignInAgentDriverOptions<TOutput>
export type KiroDriverOptions<TOutput = unknown> = SignInAgentDriverOptions<TOutput>
export type FxDriverOptions<TOutput = unknown> = SignInAgentDriverOptions<TOutput>
export type MuseDriverOptions<TOutput = unknown> = SignInAgentDriverOptions<TOutput>

export interface AcpDriverOptions<TOutput = unknown> extends SignInAgentDriverOptions<TOutput> {
  /** The agent's id in the ACP registry, such as `"cline"`. ViteHub installs it unless `providerSettings.binaryPath` names an installed copy. */
  agentId: string
}

export type BuiltInAgentDriverName = ProviderHarness

declare const agentDriverCallOptions: unique symbol

type AgentDriverCallOptions<CALL_OPTIONS> = {
  readonly [agentDriverCallOptions]?: (options: CALL_OPTIONS) => CALL_OPTIONS
}

type ProviderAgentRuntimeCarrier = {
  readonly [providerAgentRuntime]: ProviderAgentRuntimeLoader
  readonly [providerDriverFallbacks]?: ProviderDriverFallbacks
}

/** A Codex Driver. Create it with `codexDriver()`. */
export type CodexDriver<CALL_OPTIONS = unknown, TOutput = unknown> =
  AgentDriverCallOptions<CALL_OPTIONS> & ProviderAgentRuntimeCarrier & { kind: "codex" } & CodexDriverOptions<TOutput>

/** A Claude Code Driver. Create it with `claudeCodeDriver()`. */
export type ClaudeCodeDriver<CALL_OPTIONS = unknown, TOutput = unknown> =
  AgentDriverCallOptions<CALL_OPTIONS> & ProviderAgentRuntimeCarrier & { kind: "claude-code" } & ClaudeCodeDriverOptions<TOutput>

type HarnessDriver<KIND extends ProviderHarness, OPTIONS, CALL_OPTIONS> =
  AgentDriverCallOptions<CALL_OPTIONS> & ProviderAgentRuntimeCarrier & { kind: KIND } & OPTIONS

/** A Gemini CLI Driver over ACP. Create it with `geminiDriver()`. */
export type GeminiDriver<CALL_OPTIONS = unknown, TOutput = unknown> = HarnessDriver<"gemini", GeminiDriverOptions<TOutput>, CALL_OPTIONS>
/** An Antigravity Driver. Create it with `antigravityDriver()`. */
export type AntigravityDriver<CALL_OPTIONS = unknown, TOutput = unknown> = HarnessDriver<"antigravity", AntigravityDriverOptions<TOutput>, CALL_OPTIONS>
/** An OpenCode Driver. Create it with `opencodeDriver()`. */
export type OpenCodeDriver<CALL_OPTIONS = unknown, TOutput = unknown> = HarnessDriver<"opencode", OpenCodeDriverOptions<TOutput>, CALL_OPTIONS>
/** A Cursor Driver. Create it with `cursorDriver()`. */
export type CursorDriver<CALL_OPTIONS = unknown, TOutput = unknown> = HarnessDriver<"cursor", CursorDriverOptions<TOutput>, CALL_OPTIONS>
/** A Pi Driver. Create it with `piDriver()`. */
export type PiDriver<CALL_OPTIONS = unknown, TOutput = unknown> = HarnessDriver<"pi", PiDriverOptions<TOutput>, CALL_OPTIONS>
/** A Kimi Code Driver over ACP. Create it with `kimiDriver()`. */
export type KimiDriver<CALL_OPTIONS = unknown, TOutput = unknown> = HarnessDriver<"kimi", KimiDriverOptions<TOutput>, CALL_OPTIONS>
/** A Kiro Driver. Create it with `kiroDriver()`. */
export type KiroDriver<CALL_OPTIONS = unknown, TOutput = unknown> = HarnessDriver<"kiro", KiroDriverOptions<TOutput>, CALL_OPTIONS>
/** An FX Driver. Create it with `fxDriver()`. */
export type FxDriver<CALL_OPTIONS = unknown, TOutput = unknown> = HarnessDriver<"fx", FxDriverOptions<TOutput>, CALL_OPTIONS>
/** A Muse Driver. Create it with `museDriver()`. */
export type MuseDriver<CALL_OPTIONS = unknown, TOutput = unknown> = HarnessDriver<"muse", MuseDriverOptions<TOutput>, CALL_OPTIONS>
/** A Driver for any agent in the ACP registry. Create it with `acpDriver({ agentId })`. */
export type AcpDriver<CALL_OPTIONS = unknown, TOutput = unknown> = HarnessDriver<"acp", AcpDriverOptions<TOutput>, CALL_OPTIONS>

/** A provider Driver from `codexDriver()`, `claudeCodeDriver()`, or another harness factory. The factory carries the provider runtime. */
export type BuiltInAgentDriver<CALL_OPTIONS = unknown, TOutput = unknown> =
  | CodexDriver<CALL_OPTIONS, TOutput>
  | ClaudeCodeDriver<CALL_OPTIONS, TOutput>
  | GeminiDriver<CALL_OPTIONS, TOutput>
  | AntigravityDriver<CALL_OPTIONS, TOutput>
  | OpenCodeDriver<CALL_OPTIONS, TOutput>
  | CursorDriver<CALL_OPTIONS, TOutput>
  | PiDriver<CALL_OPTIONS, TOutput>
  | KimiDriver<CALL_OPTIONS, TOutput>
  | KiroDriver<CALL_OPTIONS, TOutput>
  | FxDriver<CALL_OPTIONS, TOutput>
  | MuseDriver<CALL_OPTIONS, TOutput>
  | AcpDriver<CALL_OPTIONS, TOutput>

export interface AgentModelDriver<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TOutput = unknown,
> {
  ask?: never
  capacity?: AgentDriverCapacityOptions
  credentials?: never
  cwd?: never
  execution?: AgentModelExecutionOptions<TRuntimeConfig, CALL_OPTIONS>
  instructions?: AgentAdapterInstructions<TRuntimeConfig>
  kind?: never
  /**
   * Run the model on the ChatGPT plan of a Connection: `gateway: chatgpt()` from `vite-hub/gateways`. `model` is then
   * a model ID from `vitehub connections models chatgpt`. It calls the Responses API over HTTP, so it runs on every
   * host, including Cloudflare Workers. For another gateway, set `model: languageModel(gateway, id)`.
   */
  gateway?: ChatGPTGateway
  isolated?: never
  launch?: never
  maxRetries?: number
  model: AgentModelResolver<TRuntimeConfig>
  output?: AgentOutputDefinition<TOutput>
  permissionMode?: never
  permissions?: never
  providerSettings?: never
  reasoningEffort?: never
  reasoningSummary?: never
  sessionLog?: never
  sessionStorePath?: never
  toolchain?: never
  workspaceWrite?: never
  run?: never
  sandbox?: never
  sessionKey?: never
  workDir?: never
}

export interface AgentRunDriver<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
  TOutput = unknown,
> {
  ask?: never
  capacity?: AgentDriverCapacityOptions
  credentials?: never
  cwd?: never
  execution?: never
  instructions?: never
  kind?: never
  gateway?: never
  isolated?: never
  launch?: never
  model?: never
  output?: SingleAttemptAgentOutputDefinition<TOutput>
  permissionMode?: never
  permissions?: never
  providerSettings?: never
  reasoningEffort?: never
  reasoningSummary?: never
  sessionLog?: never
  sessionStorePath?: never
  toolchain?: never
  workspaceWrite?: never
  run: AgentRunHandler<TRuntimeConfig, CALL_OPTIONS, TContextValues>
  sandbox?: never
  sessionKey?: never
  workDir?: never
}

/** Jev questions whose answers form `TOutput`. Build each question with `ask.choice()`, `ask.score()`, and the other `ask` builders. */
export type AgentAskQuestions<TOutput = Record<string, unknown>> = {
  readonly [K in keyof TOutput]: AskQuestion & AskAnswerType<TOutput[K]>
}

export type AgentAskQuestionsResolver<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
  TOutput = Record<string, unknown>,
> =
  | AgentAskQuestions<TOutput>
  | ((context: AgentRunContext<TRuntimeConfig, CALL_OPTIONS, WorkspaceName, TContextValues>) => MaybePromise<AgentAskQuestions<TOutput>>)

/**
 * Answers typed questions with TypeSafe Jev in bounded requests. The answers are the Invocation output.
 * Jev reads Invocation `data` when present, else the prompt, else the latest user message.
 * Questions go through `driver.gateway`, an AI gateway from `vite-hub/gateways`. Default: `typesafe()`.
 *
 * Each question is recorded in the Invocation's trace as `agent.tool.start` (`tool.input`: the question sent), then
 * `agent.tool.finish` (`tool.output`: the answer; `ask.answer`: the choice, score, chance or boolean;
 * `ask.probabilities`, `ask.confidence`, `ask.model`, `tool.durationMs`) or `agent.tool.error` (`tool.error`,
 * `error.status`, `error.requestId`). All three carry `tool.id` `ask:<key>`, `ask.key`, `ask.type`,
 * `ask.batch.index`, `ask.batch.count`, `ask.batch.size`, `gen_ai.operation.name: "ask"` and
 * `gen_ai.provider.name`. Each Jev request adds `agent.usage.recorded` with `usage.model`, `usage.inputTokens`,
 * `usage.outputTokens`, `usage.totalTokens` and `ask.durationMs`, and adds one call (`model`, `provider`, `usage`) to the
 * Invocation usage record. `usage.record` on `agent.invocation.finish` and `event.invocation.usage` sum these calls, so
 * usage summaries count ask runs, and `usage({ pricing })` prices them. The shared state is `input.data` (or the prompt) on
 * `agent.invocation.start`, and the answers are `result.output` on `agent.invocation.finish`.
 * No credentials or request headers are recorded.
 */
export interface AgentAskDriver<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
  TOutput = unknown,
> {
  ask: AgentAskQuestionsResolver<TRuntimeConfig, CALL_OPTIONS, TContextValues, TOutput>
  capacity?: AgentDriverCapacityOptions
  credentials?: never
  execution?: never
  /**
   * Where the questions go: `typesafe()`, `vercel()`, or `cloudflare()` from `vite-hub/gateways`.
   * Default: `typesafe()`, which reads `TYPESAFE_API_KEY` from Server Env.
   */
  gateway?: AiGateway<{ ask: true }>
  instructions?: never
  kind?: never
  isolated?: never
  launch?: never
  model?: never
  permissionMode?: never
  permissions?: never
  providerSettings?: never
  reasoningEffort?: never
  reasoningSummary?: never
  sessionLog?: never
  sessionStorePath?: never
  toolchain?: never
  workspaceWrite?: never
  run?: never
  sandbox?: never
  sessionKey?: never
  workDir?: never
}

/**
 * The options of an Agent that a process outside the app runs, such as Codex or Claude Code on a laptop or a CI runner:
 * `defineAgent({ driver: "external" })`. The Agent has a description, a Workspace, and a journal for the sessions that
 * you import with `importAgentSession()`, but ViteHub never runs it: `runAgent()`, `streamAgent()`, and
 * `startAgentInvocation()` fail with `AGENT_EXTERNAL_DRIVER_RUN`.
 */
export interface ExternalAgentOptions {
  description?: string
  driver: "external"
  invocations?: AgentInvocationsSetting
  name?: string
  /** The machine that runs this Agent. The app build sets it on the Agent that stands in for an Agent with `runner`. */
  runner?: string
  /** An external Agent has no runtime. */
  runtime?: false
  version?: string
  workspace?: WorkspaceAgentWorkspaceConfig
}

export type AgentDriver<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
  TOutput = unknown,
> =
  | AgentModelDriver<TRuntimeConfig, CALL_OPTIONS, TOutput>
  | AgentRunDriver<TRuntimeConfig, CALL_OPTIONS, TContextValues, TOutput>
  | AgentAskDriver<TRuntimeConfig, CALL_OPTIONS, TContextValues, TOutput>
  | BuiltInAgentDriver<CALL_OPTIONS, TOutput>

export type CustomAgentDriver<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
  TOutput = unknown,
> =
  | AgentModelDriver<TRuntimeConfig, CALL_OPTIONS, TOutput>
  | AgentRunDriver<TRuntimeConfig, CALL_OPTIONS, TContextValues, TOutput>
  | AgentAskDriver<TRuntimeConfig, CALL_OPTIONS, TContextValues, TOutput>
