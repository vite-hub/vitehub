/**
 * The provider Driver factories, such as `codexDriver()` and `claudeCodeDriver()`.
 * Each factory loads the provider runtime only when an Invocation uses it, so an app that calls no factory does not
 * bundle the provider runtime. All loads share one promise. A failed load lets the next Invocation try again.
 */
import { type ProviderAgentRuntimeLoader, providerAgentRuntime } from "../internal/provider-driver-runtime.ts"
import type {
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
  GrokDriverOptions,
  GrokDriver,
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

// Only the provider Driver factories reference the provider runtime, so apps that never call one do not bundle it.
// One promise for every load, so an Invocation and its concurrent title run share one module instance. A failed load
// lets the next Invocation try again.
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

/** Run the Agent with Antigravity, which signs in to its own service. Needs a Node.js host. */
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

/** Run the Agent with Grok, which signs in to its own service. Needs a Node.js host. */
export function grokDriver<TOutput = unknown>(options: GrokDriverOptions<TOutput> = {}): GrokDriver<unknown, TOutput> {
  return { ...options, kind: "grok", [providerAgentRuntime]: loadProviderAgentRuntime }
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
