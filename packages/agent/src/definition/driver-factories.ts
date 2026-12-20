/**
 * The provider Driver factories, such as `codexDriver()` and `claudeCodeDriver()`.
 * Each factory loads the provider runtime only when an Invocation uses it, so an app that calls no factory does not
 * bundle the provider runtime. All loads share one promise. A failed load lets the next Invocation try again.
 */
import { type FallbackDriverOptions, type ProviderAgentRuntimeLoader, providerAgentRuntime, providerDriverFallbacks } from "../internal/provider-driver-runtime.ts"
import type {
  BuiltInAgentDriver,
  CodexDriverOptions,
  CodexDriver,
  ClaudeCodeDriverOptions,
  ClaudeCodeDriver,
  GeminiDriverOptions,
  GeminiDriver,
  AntigravityDriverOptions,
  AntigravityDriver,
  OpenCodeDriverOptions,
  OpenCodeDriver,
  CursorDriverOptions,
  CursorDriver,
  PiDriverOptions,
  PiDriver,
  KimiDriverOptions,
  KimiDriver,
  KiroDriverOptions,
  KiroDriver,
  FxDriverOptions,
  FxDriver,
  MuseDriverOptions,
  MuseDriver,
  AcpDriverOptions,
  AcpDriver,
} from "../types.ts"

let providerAgentRuntimeModule: ReturnType<ProviderAgentRuntimeLoader> | undefined
const loadProviderAgentRuntime: ProviderAgentRuntimeLoader = () => providerAgentRuntimeModule ??= import("#vitehub/agent/provider-agent").catch((error: unknown) => {
  providerAgentRuntimeModule = undefined
  throw error
})

/** Run the Agent with Codex. Codex starts as a local process, so the Agent needs a Node.js host. */
export function codexDriver<TOutput = unknown>(
  options: CodexDriverOptions<TOutput> = {},
): CodexDriver<unknown, TOutput> {
  return { ...options, kind: "codex", [providerAgentRuntime]: loadProviderAgentRuntime }
}

/** Run the Agent with Claude Code. Claude Code starts as a local process, so the Agent needs a Node.js host. */
export function claudeCodeDriver<TOutput = unknown>(
  options: ClaudeCodeDriverOptions<TOutput> = {},
): ClaudeCodeDriver<unknown, TOutput> {
  return { ...options, kind: "claude-code", [providerAgentRuntime]: loadProviderAgentRuntime }
}

/**
 * Run the Agent with Gemini CLI over ACP. ViteHub installs the CLI from the ACP registry unless `providerSettings.binaryPath` names an installed copy.
 * With a gateway, set `model` to a model the gateway serves. Needs a Node.js host.
 */
export function geminiDriver<TOutput = unknown>(options: GeminiDriverOptions<TOutput> = {}): GeminiDriver<unknown, TOutput> {
  return { ...options, kind: "gemini", [providerAgentRuntime]: loadProviderAgentRuntime }
}

/** Run the Agent with Antigravity (`agy`). Signs in with Google on the host, or uses a gateway with a `gemini` route such as `google()`. Needs a Node.js host. */
export function antigravityDriver<TOutput = unknown>(options: AntigravityDriverOptions<TOutput> = {}): AntigravityDriver<unknown, TOutput> {
  return { ...options, kind: "antigravity", [providerAgentRuntime]: loadProviderAgentRuntime }
}

/** Run the Agent with OpenCode. With a gateway, set `model` to a model the gateway serves. Needs a Node.js host. */
export function opencodeDriver<TOutput = unknown>(options: OpenCodeDriverOptions<TOutput> = {}): OpenCodeDriver<unknown, TOutput> {
  return { ...options, kind: "opencode", [providerAgentRuntime]: loadProviderAgentRuntime }
}

/** Run the Agent with Cursor, which signs in with `CURSOR_API_KEY`. Needs a Node.js host. */
export function cursorDriver<TOutput = unknown>(options: CursorDriverOptions<TOutput> = {}): CursorDriver<unknown, TOutput> {
  return { ...options, kind: "cursor", [providerAgentRuntime]: loadProviderAgentRuntime }
}

/** Run the Agent with Pi. With a gateway, set `model` to a model the gateway serves. Needs a Node.js host. */
export function piDriver<TOutput = unknown>(options: PiDriverOptions<TOutput> = {}): PiDriver<unknown, TOutput> {
  return { ...options, kind: "pi", [providerAgentRuntime]: loadProviderAgentRuntime }
}

/** Run the Agent with Kimi Code over ACP. With a gateway, set `model` to a model the gateway serves. Needs a Node.js host. */
export function kimiDriver<TOutput = unknown>(options: KimiDriverOptions<TOutput> = {}): KimiDriver<unknown, TOutput> {
  return { ...options, kind: "kimi", [providerAgentRuntime]: loadProviderAgentRuntime }
}

/** Run the Agent with Kiro, which signs in to its own service. Needs a Node.js host. */
export function kiroDriver<TOutput = unknown>(options: KiroDriverOptions<TOutput> = {}): KiroDriver<unknown, TOutput> {
  return { ...options, kind: "kiro", [providerAgentRuntime]: loadProviderAgentRuntime }
}

/** Run the Agent with FX, which signs in to its own service. Needs a Node.js host. */
export function fxDriver<TOutput = unknown>(options: FxDriverOptions<TOutput> = {}): FxDriver<unknown, TOutput> {
  return { ...options, kind: "fx", [providerAgentRuntime]: loadProviderAgentRuntime }
}

/** Run the Agent with Muse, which signs in to its own service. Needs a Node.js host. */
export function museDriver<TOutput = unknown>(options: MuseDriverOptions<TOutput> = {}): MuseDriver<unknown, TOutput> {
  return { ...options, kind: "muse", [providerAgentRuntime]: loadProviderAgentRuntime }
}

/** Run the Agent with any agent in the ACP registry, such as `acpDriver({ agentId: "cline" })`. The agent signs in to its own service. Needs a Node.js host. */
export function acpDriver<TOutput = unknown>(options: AcpDriverOptions<TOutput>): AcpDriver<unknown, TOutput> {
  return { ...options, kind: "acp", [providerAgentRuntime]: loadProviderAgentRuntime }
}

/**
 * Run the Agent with the first Driver and, when that Driver fails before it produced any output or tool call, with
 * the next one. The error of the last Driver surfaces. An Invocation that the caller aborted does not run again.
 * The Drivers can use different providers and gateways. Each one starts its own provider session. A Driver that sets
 * no `instructions` uses the instructions of the first Driver.
 *
 * @example
 * import { claudeCodeDriver, codexDriver, fallbackDriver } from 'vite-hub/agent'
 *
 * const driver = fallbackDriver([codexDriver({ model: 'gpt-6.3' }), claudeCodeDriver({ model: 'claude-opus-5-5' })])
 */
export function fallbackDriver<TDriver extends BuiltInAgentDriver>(
  drivers: readonly [TDriver, ...BuiltInAgentDriver[]],
  options: FallbackDriverOptions = {},
): TDriver {
  const [first, ...rest] = drivers
  const own = (driver: BuiltInAgentDriver) => driver[providerDriverFallbacks]?.drivers ?? []
  return { ...first, [providerDriverFallbacks]: { ...options, drivers: [...own(first), ...rest.flatMap(driver => [driver, ...own(driver)])] } }
}
