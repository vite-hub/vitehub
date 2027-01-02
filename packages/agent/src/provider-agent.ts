import { invariant } from "@vite-hub/internal/invariant"
import { isChatGPTGateway } from "@vite-hub/gateways/internal"
import { failOverDriver } from "./internal/driver-fallback.ts"
import type { FallbackDriverOptions } from "./internal/provider-driver-runtime.ts"
import { failOverGatewayKey } from "./internal/gateway-key-failover.ts"
import type { GatewayKeyAttempt } from "./internal/gateway-key-failover.ts"
import { chatgptCodexLaunchArgs, chatgptProviderError, chatgptTokenEnvironment, inspectChatGPTGateway } from "./internal/chatgpt-gateway.ts"
import { withProviderStatusError } from "./internal/provider-status-error.ts"
import { startChatGPTTransport } from "./internal/chatgpt-transport.ts"
import { chatgptProtocolSource, chatgptSessionConfiguration } from "./internal/chatgpt-protocol.ts"
import type { ChatGPTGateway } from "@vite-hub/gateways"
import { copyProviderCallbackMetadata, providerCallbackMetadata, withProviderCallbackMetadata } from "./internal/provider-callback-metadata.ts"
import { protectGeneratedProviderGitFiles, unmergedProviderGitFiles } from "./internal/generated-provider-git-files.ts"
import { preparedProviderCheckoutHead } from "./internal/prepared-provider-checkout.ts"
import { installCodexPlugins } from "./internal/codex-plugins.ts"
import { getLoadedPlugins } from "./internal/plugin-state.ts"
import { getPluginHooks, openPluginHookTurn, pluginHookSessionId } from "./internal/plugin-hooks.ts"
import { pluginDiagnostics } from "./plugin-diagnostics.ts"
import { codexConfigArg, codexDeveloperInstructionsArg, codexDeveloperInstructionsMaxBytes, codexLaunchArgs, parseCodexArgs, withCodexIsolation } from "./internal/codex-launch-args.ts"
import { agentDriverGatewayReplacesHome, agentDriverSessionModel, materializeAgentDriverGatewayHome, resolveAgentDriverGateway, withAgentDriverGatewayEnvironment } from "./internal/agent-gateway.ts"
import type { ResolvedAgentDriverGateway } from "./internal/agent-gateway.ts"
import { emulatedGateway, resolveModelEmulation } from "./internal/agent-emulation.ts"
import { assertProviderEmulationSupported, emulatedCodexGateway, emulatedProviderStatus } from "./internal/codex-emulation.ts"
import { resolveAgentInstructions } from "./agent-instructions.ts"
import { isRuntimeRecord } from "./internal/runtime-type.ts"
import { providerNativeThreadId } from "./internal/provider-session-cursor.ts"
import { openProviderSessionStore } from "./internal/provider-session-store.ts"
export { providerNativeThreadId } from "./internal/provider-session-cursor.ts"
import { browserRuntimeEnvironment } from "./internal/browser-runtime.ts"
import { forgeGitEnvironment, forgeGitScope, readForgeAccess } from "./internal/forge-access.ts"
import { preparePullRequestCheckout, pullRequestCheckoutPlan, type PullRequestCheckoutPlan } from "./internal/pull-request-checkout.ts"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { constants } from "node:fs"
import { chmod, mkdir, mkdtemp, lstat, open, readFile, readlink, readdir, rename, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { homedir, hostname, tmpdir } from "node:os"
import { basename, delimiter, dirname, extname, join, posix, relative, resolve } from "node:path"
import { toUSVString } from "node:util"

import { isViteHubBearerSecretEqual } from "@vite-hub/internal/secret"
import { shellQuote } from "@vite-hub/internal/shell-quote"
import { formatRuntimeDiagnosticError, getViteHubErrorShape, normalizeExecutionAuthority, ViteHubError } from "@vite-hub/runtime"
import { resolveRuntimeValue } from "@vite-hub/runtime/internal/context"
import { normalizeWorkspaceSourcesMetadata } from "@vite-hub/workspace/source-metadata"
import { driverCommand, driverHarness } from "./internal/driver-harness.ts"

import { trustedWorkspaceAccessScope } from "./access-runtime.ts"
import { setActiveAgentWorkspaceCommands, setActiveAgentWorkspaceFiles } from "./agent-workspace-runtime.ts"
import { appendLatestFinalText, combineCallRecords, sumCallUsage, streamAgentOutputToEvents } from "./agent-output.ts"
import { composeInstructionDocument } from "./instruction-composition.ts"
import { agentInvocationCallbackContextValues } from "./invocation-context.ts"
import { colocatedAgentSkillsContextKey } from "./internal/colocated-agent-skills.ts"
import { addProviderSandboxSkills, assertProviderSkillDelivery, materializeProviderSkills, selectProviderSkills } from "./internal/provider-skills.ts"
import { inlineSourceSkills, sourceSkillMounts } from "./internal/source-skills.ts"
import { assertProviderExecutionOptions, defaultAgentProviderPermissions } from "./internal/agent-driver.ts"
import { resolveInstalledProviderExecutable } from "./internal/provider-runtime-packages.ts"
import { codexLaunchArgsEnv, providerHarnessProfile, providerHarnessProfiles } from "./internal/provider-profiles.ts"
import type { ProviderHarness } from "./internal/provider-profiles.ts"
import { providerLaunchRetryDelaysMs, retryProviderLaunch } from "./internal/provider-launch-retry.ts"
import { getAgentTelemetryConfiguration, hasAgentTelemetryConfiguration, observeAgentWorkspaceRevision, updateAgentTelemetryConfiguration } from "./internal/agent-telemetry.ts"
import { inspectAgentTools } from "./tool-inspection.ts"
import { agentToolJsonSchema, hasAgentToolStandardSchema } from "./tool-schema.ts"
import { claudeOutputSchemaArg } from "./internal/claude-output-schema.ts"
import { agentOutputInstructions } from "./internal/agent-structured-output.ts"
import { registerAgentInvocationInputHandler } from "./internal/agent-invocation-control.ts"
import { ownedAgentInvocationControlId } from "./internal/agent-invocation-response-owner.ts"
import { agentSteeringInput } from "./internal/model-steering.ts"
import { isAuxiliaryAgentAdapterContext, markAuxiliaryMessageChannelInstructionContext, resolveMessageChannelInstructions } from "./internal/channels.ts"
import { attachmentStringBytes, currentInputAttachments, isArrayBufferValue, isAttachmentBlob, isAttachmentPart, isUint8ArrayValue, resolveAttachmentData } from "./messages.ts"
import { chatContextModelText, isChatReplyPartType } from "./internal/chat-message-header.ts"
export { isArrayBufferValue, isBlobValue, isUint8ArrayValue } from "./messages.ts"
import { approveAgentToolRequest, executeApprovedAgentTool, withAgentToolExecutionBudget, withPluginToolHooks } from "./tool-runtime.ts"
import { agentInvocationTraceIdContextKey, createAgentStreamEventTracer, rememberProviderUsage, traceAgentEvent, traceAgentInputAttachments } from "./trace.ts"
import { attachmentBatches, attachmentFetchFailure, inputAttachmentEntry, overLimitAttachmentNote, retainedUserMessages, selectedOutAttachments } from "./internal/input-attachments.ts"
import type { InputAttachmentOrigin, InputAttachmentsReport } from "./internal/input-attachments.ts"

import type { HarnessEvent, Session, Turn } from "ai-harnesses"
import type {
  AgentAdapter,
  AgentAdapterInstructions,
  AgentAdapterMetadataContext,
  AgentAdapterResult,
  AgentAdapterRunContext,
  AgentProviderCredentialContext,
  AgentProviderStatus,
  AgentProviderUsageLimits,
  AgentProviderCredentialResolver,
  AgentProviderReadinessCheck,
  AiGateway,
  AgentProviderEnvironment,
  AgentProviderEnvironmentResolver,
  AgentProviderLaunchCommand,
  AgentProviderLaunchContext,
  AgentProviderLaunchResolver,
  AgentProviderWorkingDirectoryResolver,
  AgentProviderPermissions,
  AgentRuntimeConfig,
  AgentRunCallbackContext,
  CodexReasoningEffort,
  CodexReasoningSummary,
  CodexWorkspaceWriteAccess,
  AgentToolDefinition,
  AgentToolSchema,
  AgentToolSet,
  AgentUsageRecord,
} from "./types.ts"
import type { AttachmentPart, Message, StreamEvent } from "./messages.ts"
import type {
  ReadonlyWorkspaceFacade,
  WorkspaceSession,
  WorkspaceSessionHost,
  WorkspaceSessionHostFileEntry,
  WorkspaceSessionOptions,
} from "@vite-hub/workspace"
import { codexWorkspaceWritePolicy } from "./internal/codex-workspace-write.ts"
import { setActiveProviderSandbox } from "./internal/active-provider-sandbox.ts"
import { sandboxSharesHostNetwork, openProviderSandbox, providerSandboxEnvironment, startProviderSandboxRelay } from "./internal/provider-sandbox.ts"
import { cleanupRoot, createProviderRootScavenger, createProviderRunState, deferRuntimeCleanup, deferSessionConsume, deferWorkspaceSessionCleanup, finalizeDeferredRuntime, finishProviderRun, observeLateCleanup, providerCleanupTimeoutMs, providerPassEnvironmentKey, releaseCodexCredentialHome, removeProviderRoot, restoreGeneratedProviderFile, waitForProviderOperation } from "./internal/provider-run-cleanup.ts"
import type { CodexCredentialHome, GeneratedProviderFile, ProviderResumeState, ProviderRunState } from "./internal/provider-run-cleanup.ts"
import type { SandboxDefinition, SandboxToolchain } from "@vite-hub/sandbox"
import { redactCredentialText } from "./internal/credential-redaction.ts"
import { createWorkspaceSetupObservers } from "./internal/workspace-observability.ts"
import { agentDiagnostics } from "./agent-diagnostics.ts"
import { stageClaudePlugins } from "./internal/claude-plugin.ts"

export interface ProviderAgentAdapterOptions<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  _CALL_OPTIONS = unknown,
> {
  /** Run the provider inside this Sandbox. Each invocation opens a new Sandbox session. */
  sandbox?: SandboxDefinition<AgentRunCallbackContext<TRuntimeConfig, _CALL_OPTIONS>>
  credentialProfile?: string
  credentials?: AgentProviderCredentialResolver<TRuntimeConfig>
  /** Existing directory where the provider runs. The driver does not snapshot, write back, or remove it. */
  cwd?: AgentProviderWorkingDirectoryResolver<TRuntimeConfig>
  /** Provider process environment. Every resolved value is treated as a credential in persisted diagnostics. */
  env?: AgentProviderEnvironmentResolver<TRuntimeConfig>
  execution?: { attachments?: { maxBytes?: number } }
  /** The Drivers that run, in order, when this one fails before any output or tool call. Each one runs in this Driver's Sandbox, with its instructions unless it sets its own, and starts a new provider session with the whole thread. */
  fallbacks?: readonly ProviderAgentAdapterOptions<TRuntimeConfig, _CALL_OPTIONS>[]
  /** LLM proxy or gateway for model requests. It replaces `credentials`. */
  gateway?: AiGateway | ChatGPTGateway
  instructions?: AgentAdapterInstructions<TRuntimeConfig>
  /** Codex only. Run Codex in a private Home and turn off the host features. See `CodexDriverOptions.isolated`. */
  isolated?: boolean
  /** Keys of `agentPlugins()` that Codex or Claude Code loads natively. See `CodexDriverOptions.plugins` and `ClaudeCodeDriverOptions.plugins`. */
  plugins?: string[]
  launch?: AgentProviderLaunchResolver<TRuntimeConfig>
  model?: string
  /** Called each time a Driver fails and the next one in `fallbacks` runs. */
  onFallback?: FallbackDriverOptions["onFallback"]
  permissions?: AgentProviderPermissions
  provider: ProviderHarness
  /** The ACP registry agent that the `acp` harness runs. */
  agentId?: string
  providerSettings?: Record<string, unknown>
  reasoningEffort?: CodexReasoningEffort
  reasoningSummary?: CodexReasoningSummary
  requirements?: readonly string[]
  /** The file the provider runtime appends its event log to. ViteHub never deletes it. */
  sessionLog?: AgentProviderWorkingDirectoryResolver<TRuntimeConfig>
  sessionStorePath?: string
  /** Provision project-pinned Node.js and a package manager for the provider and its commands. */
  toolchain?: SandboxToolchain
  /** Network and package cache access for Codex's `workspace-write` sandbox. */
  workspaceWrite?: CodexWorkspaceWriteAccess
}

async function inspectGeneratedProviderFilePath(root: string, path: string) {
  let parent = root
  const directories: string[] = []
  for (const segment of relative(root, dirname(path)).split(/[\\/]/).filter(Boolean)) {
    parent = join(parent, segment)
    const parentEntry = await lstat(parent).catch(() => undefined)
    if (parentEntry?.isSymbolicLink()) throw agentDiagnostics.AGENT_R0669({ message: `[vitehub] Generated provider file parent must not be a symbolic link: ${parent}` })
    if (parentEntry && !parentEntry.isDirectory()) throw agentDiagnostics.AGENT_R0670({ message: `[vitehub] Generated provider file parent must be a directory: ${parent}` })
    if (!parentEntry) directories.push(parent)
  }
  const entry = await lstat(path).catch(() => undefined)
  if (entry && !entry.isFile() && !entry.isSymbolicLink()) {
    throw agentDiagnostics.AGENT_R0671({ message: `[vitehub] Generated provider file collides with a non-file entry: ${path}` })
  }
  return { directories, entry }
}

async function materializeGeneratedProviderFile(root: string, path: string, content: string | Uint8Array): Promise<GeneratedProviderFile> {
  const { directories, entry } = await inspectGeneratedProviderFilePath(root, path)
  const generated = {
    root,
    content: entry?.isFile() ? await readFile(path) : undefined,
    directories,
    existed: entry !== undefined,
    link: entry?.isSymbolicLink() ? await readlink(path) : undefined,
    mode: entry?.isFile() ? entry.mode : undefined,
    path,
  }
  try {
    if (entry?.isSymbolicLink()) await rm(path)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, content)
    return generated
  }
  catch (error) {
    await restoreGeneratedProviderFile(generated)
    throw error
  }
}

const imageExtensions: Record<string, string> = {
  "image/avif": ".avif",
  "image/bmp": ".bmp",
  "image/gif": ".gif",
  "image/heic": ".heic",
  "image/heif": ".heif",
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/svg+xml": ".svg",
  "image/tiff": ".tiff",
  "image/webp": ".webp",
}

const providerRuntimeMode: Record<AgentProviderPermissions, "approval-required" | "auto-accept-edits" | "full-access"> = {
  "allow-all": "full-access",
  "allow-edits": "auto-accept-edits",
  "allow-edits-unattended": "auto-accept-edits",
  ask: "approval-required",
}

const providerHostEnvironmentKeys = [
  "APPDATA",
  "ComSpec",
  "HOME",
  "LANG",
  "LC_ALL",
  "LOCALAPPDATA",
  "LOGNAME",
  "PATH",
  "PATHEXT",
  "SHELL",
  "SystemRoot",
  "TEMP",
  "TMP",
  "TMPDIR",
  "USER",
  "USERPROFILE",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
] as const

function inheritedHomeEnvironment(provider: ProviderHarness): Record<string, string | undefined> {
  const { home } = providerHarnessProfile(provider)
  return home?.inheritHost ? { [home.env]: process.env[home.env] } : {}
}

/** Select the ACP registry entry for Gemini, Kimi or a generic ACP agent. A local command can replace its executable. */
export function providerRuntimeSettings(provider: ProviderHarness, agentId: string | undefined, settings: Record<string, unknown>): Record<string, unknown> {
  const profile = providerHarnessProfile(provider)
  if (profile.runtimeKind !== "acp") return settings
  const { homePath: _homePath, shadowHomePath: _shadowHomePath, ...registrySettings } = settings
  return { ...registrySettings, source: "registry", agentId: profile.agentId ?? agentId }
}

function providerEnvironment(env: Record<string, string | undefined> | undefined): Record<string, string> {
  const host = Object.fromEntries(providerHostEnvironmentKeys.flatMap(key => {
    return typeof process.env[key] === "string" ? [[key, process.env[key]]] : []
  }))
  return Object.fromEntries(Object.entries({ ...host, ...env }).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
}

function preserveAntigravityInstallPath(environment: Record<string, string>): void {
  const windows = process.platform === "win32"
  const entry = Object.entries(environment).findLast(([key]) => (windows ? key.toUpperCase() : key) === "PATH")
  if (!entry) return
  const [pathKey, currentPath] = entry
  const directory = windows
    ? join(process.env.LOCALAPPDATA?.trim() || join(process.env.USERPROFILE?.trim() || homedir(), "AppData", "Local"), "agy", "bin")
    : join(process.env.HOME?.trim() || homedir(), ".local", "bin")
  if (!currentPath.split(delimiter).includes(directory)) {
    environment[pathKey] = [currentPath, directory].filter(Boolean).join(delimiter)
  }
}

/** File name for callers that opt into a provider session log. */
export const providerEventLogFile = "provider-events.ndjson"

interface ProviderSessionLog {
  path: Promise<string>
  wroteMetadata: boolean
}

const chatgptLaunchEnvironmentKeys = new Set<string>([
  ...providerHostEnvironmentKeys,
  providerPassEnvironmentKey,
  "CODEX_HOME",
  chatgptTokenEnvironment,
  "VITEHUB_MCP_BEARER_TOKEN",
  "VITEHUB_BROWSER_ACTIVE",
  "AGENT_BROWSER_SESSION",
  "AGENT_BROWSER_SOCKET_DIR",
  "AGENT_BROWSER_EXECUTABLE_PATH",
  "AGENT_BROWSER_ARGS",
])

function withPathPrefix(env: NodeJS.ProcessEnv, prefix: readonly string[] | undefined): NodeJS.ProcessEnv {
  if (!prefix?.length) return env
  return { ...env, PATH: [...prefix, env.PATH].filter(Boolean).join(delimiter) }
}

function workspaceBrowserEnvironment(browser: Readonly<Record<string, string>> | undefined, environment: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!browser) return environment
  return {
    ...environment,
    ...browser,
    ...(browser.PATH ? { PATH: [browser.PATH, environment?.PATH || process.env.PATH].filter(Boolean).join(delimiter) } : {}),
    ...(browser.LD_LIBRARY_PATH ? { LD_LIBRARY_PATH: [browser.LD_LIBRARY_PATH, environment?.LD_LIBRARY_PATH || process.env.LD_LIBRARY_PATH].filter(Boolean).join(delimiter) } : {}),
  }
}

function normalizedProviderEnvironment(value: unknown): AgentProviderEnvironment {
  if (!isRuntimeRecord(value) || Array.isArray(value)) {
    throw agentDiagnostics.AGENT_R0672({ message: "[vitehub] driver.env must resolve to an object containing only string or undefined values." })
  }
  const entries = Object.entries(value)
  if (entries.some(([, item]) => item !== undefined && typeof item !== "string")) {
    throw agentDiagnostics.AGENT_R0673({ message: "[vitehub] driver.env must resolve to an object containing only string or undefined values." })
  }
  // SAFETY: Every resolved entry was validated as string or undefined above.
  return Object.fromEntries(entries) as AgentProviderEnvironment
}

function normalizedProviderLaunch(value: unknown): AgentProviderLaunchCommand {
  if (!isRuntimeRecord(value) || typeof value.command !== "string" || !value.command.trim()) {
    throw agentDiagnostics.AGENT_R0674({ message: "[vitehub] driver.launch must resolve to a non-empty command." })
  }
  if (value.args !== undefined && (!Array.isArray(value.args) || !value.args.every(item => typeof item === "string"))) {
    throw agentDiagnostics.AGENT_R0675({ message: "[vitehub] driver.launch args must contain only strings." })
  }
  if (value.onExit !== undefined && typeof value.onExit !== "function") {
    throw agentDiagnostics.AGENT_R0674({ message: "[vitehub] driver.launch onExit must be a function." })
  }
  if (value.prepare !== undefined && typeof value.prepare !== "function") {
    throw agentDiagnostics.AGENT_R0674({ message: "[vitehub] driver.launch prepare must be a function." })
  }
  const launch: AgentProviderLaunchCommand = { command: value.command.trim() }
  if (typeof value.prepare === "function") {
    // SAFETY: Runtime validation establishes a callable host-supplied lifecycle hook.
    launch.prepare = value.prepare as AgentProviderLaunchCommand["prepare"]
  }
  if (typeof value.onExit === "function") {
    launch.onExit = value.onExit as AgentProviderLaunchCommand["onExit"]
  }
  if (value.args !== undefined) launch.args = [...value.args]
  return launch
}

const providerLaunchStderrMaxBytes = 16_384

interface MaterializedProviderLauncher {
  diagnosticPath: string
  path: string
}

interface ProviderRequirementCapture {
  path: string
  prefix: string
  commands: readonly string[]
}

interface ProviderLaunchDiagnostic {
  exitCode?: number
  signal?: string
  spawnError?: string
  stderr?: string
  stderrBytes?: number
  stderrTruncated?: boolean
}

function parsedProviderLaunchDiagnostic(value: unknown): ProviderLaunchDiagnostic | undefined {
  if (!isRuntimeRecord(value) || Array.isArray(value)) return
  const diagnostic: ProviderLaunchDiagnostic = {}
  if (typeof value.exitCode === "number") diagnostic.exitCode = value.exitCode
  if (typeof value.signal === "string") diagnostic.signal = value.signal
  if (typeof value.spawnError === "string") diagnostic.spawnError = value.spawnError
  if (typeof value.stderr === "string") diagnostic.stderr = value.stderr
  if (typeof value.stderrBytes === "number") diagnostic.stderrBytes = value.stderrBytes
  if (typeof value.stderrTruncated === "boolean") diagnostic.stderrTruncated = value.stderrTruncated
  return diagnostic
}

function providerSecretEnvironmentKeys(environment: AgentProviderEnvironment | undefined, requiredEnvironment: readonly string[]): string[] {
  return [...new Set([...Object.keys(environment || {}), ...requiredEnvironment])].filter(key => key !== "VITEHUB_BROWSER_ACTIVE")
}

function providerLaunchSecretValues(launch: AgentProviderLaunchCommand): string[] {
  return [...new Set([launch.command, ...(launch.args || [])])].filter(value => value.length > 0)
}

function providerLauncherSource(
  launch: AgentProviderLaunchCommand,
  diagnosticPath: string,
  secretEnvironmentKeys: readonly string[],
  launchSecrets: readonly string[],
  cwd: string,
  requirementCapture?: ProviderRequirementCapture,
  clientInfo?: { name: string, title: string, version: string },
  environmentKeys?: readonly string[],
): string {
  return `import { spawn } from "node:child_process"
import { appendFileSync, readFileSync, writeFileSync } from "node:fs"
import { setTimeout as delay } from "node:timers/promises"
import { createInterface } from "node:readline"
import { once } from "node:events"

const child = spawn(${JSON.stringify(launch.command)}, [...${JSON.stringify([...launch.args || []])}, ...process.argv.slice(2)], {
  cwd: ${JSON.stringify(cwd)},
  detached: true,
  env: ${environmentKeys ? `Object.fromEntries(${JSON.stringify(environmentKeys)}.filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]))` : "process.env"},
  stdio: ${JSON.stringify(clientInfo ? ["pipe", "pipe", "pipe"] : ["inherit", "inherit", "pipe"])},
})

const signals = ["SIGINT", "SIGTERM", "SIGHUP"]
let termination
let childClosed = false
let childExit
let processGroupTerminated = false
let stderrBuffer = Buffer.alloc(0)
let stderrLength = 0
let stderrBytes = 0
const requirementCapture = ${JSON.stringify(requirementCapture ?? null)}
let requirementOutput = Buffer.alloc(0)
const secretEnvironmentKeys = ${JSON.stringify(secretEnvironmentKeys)}
function credentialFileSecrets() {
  const home = process.env.CODEX_HOME
  if (!home) return []
  try {
    const value = JSON.parse(readFileSync(home + "/auth.json", "utf8"))
    const secrets = []
    const visit = item => {
      if (typeof item === "string" && item.length > 0) secrets.push(item)
      else if (Array.isArray(item)) item.forEach(visit)
      else if (item && typeof item === "object") Object.values(item).forEach(visit)
    }
    visit(value)
    return secrets
  }
  catch { return [] }
}
const diagnosticSecrets = [...new Set([...secretEnvironmentKeys
  .map(key => process.env[key])
  .filter(item => typeof item === "string" && item.length > 0), ...credentialFileSecrets()])]
  .concat(${JSON.stringify([...launchSecrets])})
  .sort((left, right) => right.length - left.length)
const diagnosticSecretBuffers = diagnosticSecrets.map(secret => Buffer.from(secret))
let stderrRetentionBytes = ${providerLaunchStderrMaxBytes} + Math.max(0, ...diagnosticSecrets.map(secret => Buffer.byteLength(secret)))

function redactDiagnostic(value) {
  let redacted = String(value)
  for (const secret of diagnosticSecrets) redacted = redacted.replaceAll(secret, "[REDACTED]")
  return redacted
    .replace(/\\b(Bearer|Basic)\\s+[^\\s]+/gi, "$1 [REDACTED]")
    .replace(/\\b([A-Z][A-Z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD))=([^\\s]+)/g, "$1=[REDACTED]")
}

function secretSafeStderrTail(value) {
  let start = Math.max(0, value.length - ${providerLaunchStderrMaxBytes})
  while (true) {
    let safeStart = start
    for (const secret of diagnosticSecretBuffers) {
      let match = value.indexOf(secret, Math.max(0, start - secret.length + 1))
      while (match >= 0 && match < start) {
        safeStart = Math.max(safeStart, match + secret.length)
        match = value.indexOf(secret, match + 1)
      }
    }
    if (safeStart === start) return value.subarray(start)
    start = safeStart
  }
}

function recordDiagnostic(diagnostic) {
  try {
    const stderr = stderrBuffer.subarray(Math.max(0, stderrLength - stderrBuffer.length / 2), stderrLength)
    const redactedStderr = Buffer.from(redactDiagnostic(secretSafeStderrTail(stderr).toString("utf8")))
    writeFileSync(${JSON.stringify(diagnosticPath)}, JSON.stringify({
      ...diagnostic,
      ...(diagnostic.spawnError ? { spawnError: redactDiagnostic(diagnostic.spawnError) } : {}),
      stderr: redactedStderr.subarray(-${providerLaunchStderrMaxBytes}).toString("utf8"),
      stderrBytes,
      stderrTruncated: stderrBytes > ${providerLaunchStderrMaxBytes} || redactedStderr.length > ${providerLaunchStderrMaxBytes},
    }), { mode: 0o600 })
  }
  catch {}
}

function forwardStderr(chunk) {
  stderrBytes += chunk.length
  const tail = chunk.length > stderrRetentionBytes ? chunk.subarray(-stderrRetentionBytes) : chunk
  if (stderrBuffer.length < stderrRetentionBytes * 2 || stderrLength + tail.length > stderrBuffer.length) {
    const retained = Math.min(stderrLength, stderrBuffer.length / 2)
    const buffer = stderrBuffer.length < stderrRetentionBytes * 2 ? Buffer.alloc(stderrRetentionBytes * 2) : stderrBuffer
    stderrBuffer.copy(buffer, 0, stderrLength - retained, stderrLength)
    stderrBuffer = buffer
    stderrLength = retained
  }
  stderrBuffer.set(tail, stderrLength)
  stderrLength += tail.length
  if (!process.stderr.write(chunk)) {
    child.stderr.pause()
    process.stderr.once("drain", () => child.stderr.resume())
  }
}

${clientInfo ? chatgptProtocolSource(clientInfo, providerLaunchStderrMaxBytes) : ""}
child.stderr.on("data", (chunk) => {
  if (${Boolean(clientInfo)}) return
  if (!requirementCapture) return forwardStderr(chunk)
  requirementOutput = Buffer.concat([requirementOutput, chunk])
  let newline
  while ((newline = requirementOutput.indexOf(10)) !== -1) {
    const line = requirementOutput.subarray(0, newline + 1)
    requirementOutput = requirementOutput.subarray(newline + 1)
    const marker = line.indexOf(requirementCapture.prefix)
    if (marker !== -1) {
      if (marker) forwardStderr(line.subarray(0, marker))
      const missing = line.subarray(marker + Buffer.byteLength(requirementCapture.prefix)).toString("utf8").trim().split(",").filter(Boolean)
      const frame = missing.every(command => requirementCapture.commands.includes(command)) ? missing : null
      appendFileSync(requirementCapture.path, JSON.stringify(frame) + "\\n", { mode: 0o600 })
    }
    else forwardStderr(line)
  }
  const frameLimit = Buffer.byteLength(requirementCapture.prefix + requirementCapture.commands.join(",")) + 2
  if (requirementOutput.length > frameLimit) {
    const retainedBytes = Buffer.byteLength(requirementCapture.prefix) - 1
    forwardStderr(requirementOutput.subarray(0, -retainedBytes))
    requirementOutput = requirementOutput.subarray(-retainedBytes)
  }
})

function signalProcessGroup(signal) {
  if (!child.pid) return false
  try {
    process.kill(-child.pid, signal)
    return true
  }
  catch (error) {
    if (error?.code === "ESRCH") return false
    throw error
  }
}

function processGroupExists() {
  return signalProcessGroup(0)
}

function terminateProcessGroup(signal = "SIGTERM") {
  return termination ??= (async () => {
    if (!signalProcessGroup(signal) || !processGroupExists()) return
    await delay(250)
    if (processGroupExists()) signalProcessGroup("SIGKILL")
    for (let elapsed = 0; elapsed < 250 && processGroupExists(); elapsed += 10) await delay(10)
  })()
}

const handlers = new Map(signals.map(signal => [signal, () => {
  void terminateProcessGroup(signal).catch((error) => {
    console.error(error)
    process.exit(1)
  })
}]))
for (const signal of signals) process.on(signal, handlers.get(signal))

child.once("error", (error) => {
  recordDiagnostic({ spawnError: error?.code || error?.message || String(error) })
  console.error(error)
  process.exit(1)
})
child.once("exit", (code, signal) => {
  childExit = { code, signal }
  void terminateProcessGroup().then(() => {
    processGroupTerminated = true
    finish()
  }, (error) => {
    console.error(error)
    process.exit(1)
  })
})
child.once("close", (code, signal) => {
  childClosed = true
  if (requirementOutput.length) forwardStderr(requirementOutput)
  recordDiagnostic({ exitCode: code ?? undefined, signal: signal ?? undefined })
  finish()
})

function finish() {
  if (!childClosed || !childExit || !processGroupTerminated) return
  for (const name of signals) process.off(name, handlers.get(name))
  if (childExit.signal) process.kill(process.pid, childExit.signal)
  else process.exit(childExit.code ?? 1)
}
`
}

async function materializeProviderLauncher(
  provider: ProviderHarness,
  root: string,
  launch: AgentProviderLaunchCommand,
  secretEnvironmentKeys: readonly string[],
  launchSecrets: readonly string[],
  cwd: string,
  requirementCapture?: ProviderRequirementCapture,
  clientInfo?: { name: string, title: string, version: string },
  environmentKeys?: readonly string[],
): Promise<MaterializedProviderLauncher> {
  if (process.platform === "win32") {
    throw agentDiagnostics.AGENT_R0676({ message: "[vitehub] driver.launch is not supported on Windows because provider launchers require a POSIX executable." })
  }
  const sourcePath = join(root, "provider-launcher.mjs")
  const path = join(root, provider === "antigravity" ? "agy" : "provider-launcher")
  const diagnosticPath = join(root, "provider-launch-failure.json")
  await writeFile(sourcePath, providerLauncherSource(launch, diagnosticPath, secretEnvironmentKeys, launchSecrets, cwd, requirementCapture, clientInfo, environmentKeys), { mode: 0o600 })
  await writeFile(path, `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(sourcePath)} "$@"\n`, { mode: 0o700 })
  return { diagnosticPath, path }
}

function redactProviderDiagnostic(
  value: string,
  environment: NodeJS.ProcessEnv,
  secretEnvironmentKeys: readonly string[],
  additionalSecrets: readonly string[] = [],
): string {
  let redacted = value
  const secrets = [...new Set([...secretEnvironmentKeys.flatMap(key => {
    const value = environment[key]
    return typeof value === "string" && value.length > 0 ? [value] : []
  }), ...additionalSecrets])]
    .sort((left, right) => right.length - left.length)
  for (const secret of secrets) redacted = redacted.replaceAll(secret, "[REDACTED]")
  return redactCredentialText(redacted)
}

async function codexCredentialSecrets(homePath: string | undefined): Promise<string[]> {
  if (!homePath) return []
  try {
    const value: unknown = JSON.parse(await readFile(join(homePath, "auth.json"), "utf8"))
    const secrets: string[] = []
    const visit = (item: unknown): void => {
      if (typeof item === "string" && item.length > 0) secrets.push(item)
      else if (Array.isArray(item)) item.forEach(visit)
      else if (isRuntimeRecord(item)) Object.values(item).forEach(visit)
    }
    visit(value)
    return [...new Set(secrets)]
  }
  catch { return [] }
}

async function providerLaunchFailure(
  diagnosticPath: string | undefined,
  environment: NodeJS.ProcessEnv | undefined,
  secretEnvironmentKeys: readonly string[],
  additionalSecrets: readonly string[],
  cause: unknown,
): Promise<ViteHubError<"PROVIDER_LAUNCH_FAILED"> | undefined> {
  if (!diagnosticPath || !environment) return
  let diagnostic: ProviderLaunchDiagnostic
  try {
    const serialized: unknown = JSON.parse(await readFile(diagnosticPath, "utf8"))
    const parsed = parsedProviderLaunchDiagnostic(serialized)
    if (!parsed) return
    diagnostic = parsed
  }
  catch {
    return
  }
  const redactedStderr = typeof diagnostic.stderr === "string"
    ? redactProviderDiagnostic(diagnostic.stderr, environment, secretEnvironmentKeys, additionalSecrets).trim()
    : undefined
  const stderr = redactedStderr && toUSVString(redactedStderr.slice(-16_384))
  const requestId = `provider-${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`
  return new ViteHubError("PROVIDER_LAUNCH_FAILED", "[vitehub] Provider launch command failed.", {
    cause,
    details: {
      phase: "launch",
      ...(typeof diagnostic.exitCode === "number" ? { exitCode: diagnostic.exitCode } : {}),
      ...(typeof diagnostic.signal === "string" ? { signal: diagnostic.signal } : {}),
      ...(typeof diagnostic.spawnError === "string" ? { spawnError: redactProviderDiagnostic(diagnostic.spawnError, environment, secretEnvironmentKeys, additionalSecrets) } : {}),
      ...(stderr ? { stderr } : {}),
      ...(typeof diagnostic.stderrBytes === "number" ? { stderrBytes: diagnostic.stderrBytes } : {}),
      ...(diagnostic.stderrTruncated === true || stderr?.length !== redactedStderr?.length ? { stderrTruncated: true } : {}),
    },
    requestId,
  })
}

const codexCredentialProfileLocks = new Map<string, Promise<void>>()
const codexCredentialProfilesByInvocation = new WeakMap<object, Set<string>>()
const unavailableCodexCredentialProfiles = new Map<string, unknown>()
const codexCredentialUnknownProcessIdentity = "unavailable"
const codexCredentialProcessIdentity = processStartIdentity(process.pid)
  .then(identity => identity ?? codexCredentialUnknownProcessIdentity)
const codexCredentialProcessNamespace = readlink("/proc/self/ns/pid").catch(() => undefined)
const codexCredentialTemporaryPrefix = "vitehub-codex-process-"
const codexCredentialSeedMaxBytes = 65
const codexCredentialAuthMaxBytes = 1_048_576
const codexCredentialConfigMaxBytes = 1_048_576
const codexCredentialNextFilePattern = /^\.(?:auth\.json|config\.toml|\.vitehub-seed\.sha256)-[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}\.next$/i

function normalizeCodexCredentials(value: unknown): string {
  const unseal = value && typeof value === "object" ? Reflect.get(value, "unseal") : undefined
  const unsealed = typeof unseal === "function"
    ? Reflect.apply(unseal, value, [])
    : value
  if (typeof unsealed !== "string" || !unsealed.trim()) {
    throw agentDiagnostics.AGENT_R0678({ message: "[vitehub] Codex Driver credentials are missing." })
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(unsealed)
  }
  catch {
    throw agentDiagnostics.AGENT_R0679({ message: "[vitehub] Codex Driver credentials must be valid JSON." })
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw agentDiagnostics.AGENT_R0680({ message: "[vitehub] Codex Driver credentials must contain a JSON object." })
  }
  return `${JSON.stringify(parsed)}\n`
}

function codexCredentialSeedHash(credentials: string): string {
  return createHash("sha256").update(credentials).digest("hex")
}

function decodeTomlBasicKey(key: string): string | undefined {
  const simpleEscapes: Record<string, string> = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", '"': '"', "\\": "\\" }
  let decoded = ""
  for (let index = 1; index < key.length - 1; index++) {
    const character = key[index]!
    if (character !== "\\") {
      if (character.charCodeAt(0) < 0x20 || character.charCodeAt(0) === 0x7F) return undefined
      decoded += character
      continue
    }
    const escape = key[++index]
    const simple = escape && simpleEscapes[escape]
    if (simple !== undefined) {
      decoded += simple
      continue
    }
    const digits = escape === "u" ? 4 : escape === "U" ? 8 : 0
    const hexadecimal = key.slice(index + 1, index + 1 + digits)
    if (!digits || hexadecimal.length !== digits || !/^[\dA-Fa-f]+$/.test(hexadecimal)) return undefined
    const codePoint = Number.parseInt(hexadecimal, 16)
    if (codePoint > 0x10FFFF || codePoint >= 0xD800 && codePoint <= 0xDFFF) return undefined
    decoded += String.fromCodePoint(codePoint)
    index += digits
  }
  return decoded
}

function multilineTomlValueEnd(lines: string[], startLine: number, valueOffset: number, delimiter: `'''` | `"""`): number | undefined {
  for (let lineIndex = startLine; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex]!
    const offset = lineIndex === startLine ? valueOffset : 0
    for (let index = offset; index < line.length - 2; index++) {
      if (line.slice(index, index + 3) !== delimiter) continue
      if (delimiter === '"""' && /(?:^|[^\\])(?:\\\\)*\\$/.test(line.slice(0, index))) continue
      return lineIndex
    }
  }
}

async function writeProtectedCodexFile(homePath: string, name: string, contents: string): Promise<void> {
  const nextPath = join(homePath, `.${name}-${crypto.randomUUID()}.next`)
  try {
    await writeFile(nextPath, contents, { mode: 0o600 })
    await chmod(nextPath, 0o600)
    await rename(nextPath, join(homePath, name))
  }
  catch (error) {
    await rm(nextPath, { force: true })
    throw error
  }
}

async function writeCodexCredentials(homePath: string, credentials: string): Promise<void> {
  const seedHash = codexCredentialSeedHash(credentials)
  await rm(join(homePath, ".vitehub-seed.sha256"), { force: true })
  await writeProtectedCodexFile(homePath, "auth.json", credentials)
  await writeProtectedCodexFile(homePath, ".vitehub-seed.sha256", `${seedHash}\n`)
}

function codexFileCredentialStoreConfig(config: string): string {
  const lines = config.match(/.*(?:\r?\n|$)/g)?.filter(Boolean) || []
  const assignment = 'cli_auth_credentials_store = "file"'
  let multiline: `'''` | `"""` | undefined
  let arrayDepth = 0
  for (const [index, line] of lines.entries()) {
    if (!multiline) {
      if (arrayDepth === 0 && /^\s*\[/.test(line)) break
      const assignmentMatch = line.match(/^\s*(cli_auth_credentials_store|'cli_auth_credentials_store'|"(?:\\.|[^"\\])*")\s*=/)
      const [, key = ""] = assignmentMatch || []
      const decodedKey = key.startsWith('"')
        ? decodeTomlBasicKey(key)
        : key.startsWith("'") ? key.slice(1, -1) : key
      if (assignmentMatch && decodedKey === "cli_auth_credentials_store") {
        const newline = line.endsWith("\r\n") ? "\r\n" : line.endsWith("\n") ? "\n" : ""
        const valueStart = assignmentMatch[0].length
        const matchedDelimiter = line.slice(valueStart).match(/^\s*("""|''')/)?.[1]
        const multilineValue = matchedDelimiter === '"""' || matchedDelimiter === "'''" ? matchedDelimiter : undefined
        const end = multilineValue
          ? multilineTomlValueEnd(lines, index, valueStart + line.slice(valueStart).indexOf(multilineValue) + 3, multilineValue)
          : index
        if (end === undefined) break
        const endNewline = lines[end]!.endsWith("\r\n") ? "\r\n" : lines[end]!.endsWith("\n") ? "\n" : newline
        lines.splice(index, end - index + 1, `${assignment}${endNewline}`)
        return lines.join("")
      }
    }
    let quoted: `'` | `"` | undefined
    for (let offset = 0; offset < line.length; offset++) {
      const delimiter = offset + 2 < line.length ? line.slice(offset, offset + 3) : ""
      if (multiline) {
        if (delimiter !== multiline || (multiline === '"""' && /(?:^|[^\\])(?:\\\\)*\\$/.test(line.slice(0, offset)))) continue
        const quote = multiline[0]!
        while (line[offset + 3] === quote) offset++
        multiline = undefined
        offset += 2
        continue
      }
      const character = line[offset]
      if (quoted) {
        if (character === quoted && (quoted === `'` || !/(?:^|[^\\])(?:\\\\)*\\$/.test(line.slice(0, offset)))) quoted = undefined
        continue
      }
      if (character === "#") break
      if (delimiter === '"""' || delimiter === "'''") {
        multiline = delimiter
        offset += 2
        continue
      }
      if (character === `"` || character === `'`) quoted = character
      else if (character === "[") arrayDepth++
      else if (character === "]" && arrayDepth > 0) arrayDepth--
    }
  }
  const newline = config.includes("\r\n") ? "\r\n" : "\n"
  return `${assignment}${newline}${config}`
}

async function configureCodexCredentialHome(homePath: string): Promise<void> {
  await chmod(homePath, 0o700)
  const configPath = join(homePath, "config.toml")
  const configEntry = await lstat(configPath).catch(() => undefined)
  if (configEntry?.isSymbolicLink()) throw agentDiagnostics.AGENT_R0681({ message: `[vitehub] Codex Driver profile config must not be a symbolic link: ${configPath}` })
  if (configEntry && (!configEntry.isFile() || configEntry.nlink !== 1)) throw agentDiagnostics.AGENT_R0682({ message: `[vitehub] Codex Driver profile config must be a singly linked file: ${configPath}` })
  if (configEntry && configEntry.size > codexCredentialConfigMaxBytes) throw agentDiagnostics.AGENT_R0683({ message: `[vitehub] Codex Driver profile config must not exceed ${codexCredentialConfigMaxBytes} bytes: ${configPath}` })
  const config = await readFile(configPath, "utf8").catch((error) => {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return ""
    throw error
  })
  const nextConfig = codexFileCredentialStoreConfig(config)
  if (nextConfig !== config) await writeProtectedCodexFile(homePath, "config.toml", nextConfig)
  else await chmod(configPath, 0o600)
}

async function processStartIdentity(pid: number): Promise<string | undefined> {
  const child = spawn("ps", ["-o", "lstart=", "-p", String(pid)], {
    env: { ...process.env, LC_ALL: "C", LANG: "C" },
    stdio: ["ignore", "pipe", "ignore"],
  })
  let stdout = ""
  child.stdout.setEncoding("utf8")
  child.stdout.on("data", chunk => stdout += chunk)
  const code = await new Promise<number | null | undefined>((resolve) => {
    child.once("close", resolve)
    child.once("error", () => resolve(undefined))
  })
  const identity = stdout.trim()
  if (code !== 0 || !identity) return
  return identity
}

async function codexCredentialOwnerIsRunning(owner: { hostname: string, pid: number, processNamespace?: string, startedAt: string }, identities: Map<string, Promise<string | undefined>>): Promise<boolean> {
  if (owner.hostname !== hostname()) return true
  const processNamespace = await codexCredentialProcessNamespace
  if (process.platform === "linux" && processNamespace === undefined) return true
  if (processNamespace !== undefined && owner.processNamespace !== processNamespace) return true
  if (owner.pid === process.pid) return owner.startedAt === await codexCredentialProcessIdentity
  try {
    process.kill(owner.pid, 0)
    if (owner.startedAt === codexCredentialUnknownProcessIdentity) return true
    const key = `${owner.pid}:${owner.startedAt}`
    let identity = identities.get(key)
    if (!identity) {
      identity = processStartIdentity(owner.pid).catch(() => undefined)
      identities.set(key, identity)
    }
    const liveIdentity = await identity
    return liveIdentity === undefined || liveIdentity === owner.startedAt
  }
  catch (error) {
    return !(typeof error === "object" && error !== null && "code" in error && error.code === "ESRCH")
  }
}

async function writeTemporaryRootOwner(root: string): Promise<void> {
  const startedAt = await codexCredentialProcessIdentity
  const processNamespace = await codexCredentialProcessNamespace
  await writeProtectedCodexFile(root, ".vitehub-owner.json", `${JSON.stringify({ hostname: hostname(), pid: process.pid, processNamespace, startedAt })}\n`)
}

async function scavengeOwnedTemporaryRoots(prefix: string, remove: (root: string) => Promise<void>): Promise<void> {
  const identities = new Map<string, Promise<string | undefined>>()
  const entries = await readdir(tmpdir(), { withFileTypes: true }).catch(() => [])
  await Promise.all(entries
    .filter(entry => entry.isDirectory() && entry.name.startsWith(prefix))
    .map(async (entry) => {
      const root = join(tmpdir(), entry.name)
      const rootEntry = await lstat(root).catch(() => undefined)
      if (!rootEntry?.isDirectory() || rootEntry.isSymbolicLink()) return
      if (process.getuid && rootEntry.uid !== process.getuid()) return
      const ownerPath = join(root, ".vitehub-owner.json")
      const ownerEntry = await lstat(ownerPath).catch(() => undefined)
      if (!ownerEntry?.isFile() || ownerEntry.isSymbolicLink() || ownerEntry.nlink !== 1 || ownerEntry.size > 4_096) return
      const owner = await readFile(ownerPath, "utf8")
        .then((value): unknown => JSON.parse(value))
        .catch(() => undefined)
      if (!isRuntimeRecord(owner)
        || typeof owner.hostname !== "string"
        || typeof owner.pid !== "number"
        || !Number.isSafeInteger(owner.pid)
        || owner.pid < 1
        || owner.processNamespace !== undefined && typeof owner.processNamespace !== "string"
        || typeof owner.startedAt !== "string"
        || !owner.startedAt
        || await codexCredentialOwnerIsRunning({ hostname: owner.hostname, pid: owner.pid, processNamespace: owner.processNamespace, startedAt: owner.startedAt }, identities)) return
      await remove(root).catch(() => undefined)
    }))
}

const runCodexCredentialHomeScavenger = createProviderRootScavenger(() =>
  scavengeOwnedTemporaryRoots(codexCredentialTemporaryPrefix, root => rm(root, { force: true, recursive: true })),
)

const providerTemporaryPrefix = "vitehub-provider-tmp-"
const runProviderTemporaryRootScavenger = createProviderRootScavenger(() =>
  scavengeOwnedTemporaryRoots(providerTemporaryPrefix, removeProviderRoot),
)

async function createProviderTemporaryRoot(): Promise<{ root: string, path: string }> {
  const root = await mkdtemp(join(tmpdir(), providerTemporaryPrefix))
  try {
    await writeTemporaryRootOwner(root)
    const path = join(root, "tmp")
    await mkdir(path, { mode: 0o700 })
    return { root, path }
  }
  catch (error) {
    await rm(root, { force: true, recursive: true }).catch(() => undefined)
    throw error
  }
}

async function createTemporaryCodexCredentialHome(credentials: string): Promise<CodexCredentialHome> {
  const root = await mkdtemp(join(tmpdir(), codexCredentialTemporaryPrefix))
  const homePath = join(root, "home")
  try {
    await chmod(root, 0o700)
    await writeTemporaryRootOwner(root)
    await mkdir(homePath, { mode: 0o700 })
    await configureCodexCredentialHome(homePath)
    await writeCodexCredentials(homePath, credentials)
    return {
      homePath,
      async release() {
        if (dirname(root) !== tmpdir() || !basename(root).startsWith(codexCredentialTemporaryPrefix)) {
          throw agentDiagnostics.AGENT_R0684({ message: `[vitehub] Refusing to remove unexpected Codex credential root: ${root}` })
        }
        await rm(root, { force: true, recursive: true })
      },
    }
  }
  catch (error) {
    await rm(root, { force: true, recursive: true })
    throw error
  }
}

async function ensureCodexProfileHome(profile: string): Promise<string> {
  const dataRoot = resolve(process.cwd(), ".vitehub", "data", "codex")
  let current = process.cwd()
  for (const segment of relative(current, join(dataRoot, profile)).split(/[\\/]/).filter(Boolean)) {
    current = join(current, segment)
    const entry = await lstat(current).catch(() => undefined)
    if (entry?.isSymbolicLink()) throw agentDiagnostics.AGENT_R0685({ message: `[vitehub] Codex Driver profile directory must not be a symbolic link: ${current}` })
    if (entry && !entry.isDirectory()) throw agentDiagnostics.AGENT_R0686({ message: `[vitehub] Codex Driver profile path must contain only directories: ${current}` })
    if (!entry) {
      await mkdir(current, { mode: 0o700 }).catch(async (error) => {
        const raced = await lstat(current).catch(() => undefined)
        if (!raced?.isDirectory() || raced.isSymbolicLink()) throw error
      })
    }
  }
  await configureCodexCredentialHome(current)
  return current
}

async function openCodexProfileHome(profile: string, credentials: string): Promise<string> {
  const homePath = await ensureCodexProfileHome(profile)
  await Promise.all((await readdir(homePath, { withFileTypes: true }))
    .filter(entry => entry.isFile() && codexCredentialNextFilePattern.test(entry.name))
    .map(async (entry) => {
      const nextPath = join(homePath, entry.name)
      const next = await lstat(nextPath).catch(() => undefined)
      if (next?.isFile() && !next.isSymbolicLink() && next.nlink === 1) await rm(nextPath, { force: true })
    }))
  const seedPath = join(homePath, ".vitehub-seed.sha256")
  const seed = await lstat(seedPath).catch(() => undefined)
  if (seed && (!seed.isFile() || seed.isSymbolicLink() || seed.nlink !== 1)) throw agentDiagnostics.AGENT_R0687({ message: `[vitehub] Codex Driver profile seed must be a singly linked file: ${seedPath}` })
  if (seed && seed.size > codexCredentialSeedMaxBytes) throw agentDiagnostics.AGENT_R0688({ message: `[vitehub] Codex Driver profile seed must not exceed ${codexCredentialSeedMaxBytes} bytes: ${seedPath}` })
  const seedHash = seed ? (await readFile(seedPath, "utf8")).trim() : ""
  const authPath = join(homePath, "auth.json")
  const auth = await lstat(authPath).catch(() => undefined)
  if (auth && (!auth.isFile() || auth.isSymbolicLink() || auth.nlink !== 1)) throw agentDiagnostics.AGENT_R0689({ message: `[vitehub] Codex Driver profile auth must be a singly linked file: ${authPath}` })
  const persistedCredentialsAreValid = auth?.isFile() && !auth.isSymbolicLink() && auth.size <= codexCredentialAuthMaxBytes
    ? await readFile(authPath, "utf8")
        .then((value) => {
          const parsed: unknown = JSON.parse(value)
          return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
        })
        .catch(() => false)
    : false
  if (seedHash === codexCredentialSeedHash(credentials) && persistedCredentialsAreValid) {
    await chmod(authPath, 0o600)
    return homePath
  }
  await writeCodexCredentials(homePath, credentials)
  return homePath
}

function providerMetadataContext<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(context: AgentAdapterRunContext<CALL_OPTIONS, TRuntimeConfig>): AgentAdapterMetadataContext<TRuntimeConfig> {
  const { runtimeConfig: _runtimeConfig, ...runtime } = context.runtime
  const inherited = providerCallbackMetadata(context)
  // SAFETY: The invocation context and normalized provider runtime establish every metadata field below.
  return {
    ...agentInvocationCallbackContextValues(context.context),
    ...runtime,
    context: context.context,
    fs: context.workspace ? context.workspace.fs : inherited?.fs,
    invoker: context.invoker,
    workspace: context.workspace ?? inherited?.workspace,
  } as AgentAdapterMetadataContext<TRuntimeConfig>
}

async function prepareCodexCredentialHome<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(options: ProviderAgentAdapterOptions<TRuntimeConfig, CALL_OPTIONS>, context: AgentAdapterRunContext<CALL_OPTIONS, TRuntimeConfig>): Promise<CodexCredentialHome | undefined> {
  if (options.provider !== "codex") return
  if (options.credentials === undefined) return
  if (process.platform === "win32") {
    throw agentDiagnostics.AGENT_R0690({ message: "[vitehub] Codex Driver provisioned credentials are not supported on Windows because ViteHub cannot guarantee owner-only file access." })
  }
  return prepareCodexCredentials(options, { ...providerMetadataContext(context), abortSignal: context.input.abortSignal, purpose: "invocation" }, isAuxiliaryAgentAdapterContext(context))
}

async function prepareCodexCredentials<TRuntimeConfig extends AgentRuntimeConfig, CALL_OPTIONS = unknown>(
  options: ProviderAgentAdapterOptions<TRuntimeConfig, CALL_OPTIONS>,
  context: AgentProviderCredentialContext<TRuntimeConfig>,
  auxiliary = false,
): Promise<CodexCredentialHome | undefined> {
  if (options.provider !== "codex" || options.credentials === undefined) return
  if (process.platform === "win32") throw agentDiagnostics.AGENT_R0905({ message: "[vitehub] Provisioned Codex credentials require owner-only file access." })
  const requestedProfile = options.credentialProfile?.trim()
  const requestedProfileKey = requestedProfile ? `${process.cwd()}:${requestedProfile}` : undefined
  const profile = auxiliary
    && requestedProfileKey
    && codexCredentialProfilesByInvocation.get(context.context)?.has(requestedProfileKey)
    ? undefined
    : requestedProfile
  const resolveCredentials = async () => {
    context.abortSignal?.throwIfAborted()
    const resolved = await resolveRuntimeValue(options.credentials, context)
    context.abortSignal?.throwIfAborted()
    return normalizeCodexCredentials(resolved)
  }
  if (!profile || context.purpose === "inspection") {
    const credentials = await waitForProviderOperation(resolveCredentials(), context.abortSignal)
    return { ...await createTemporaryCodexCredentialHome(credentials), scope: codexCredentialSeedHash(credentials) }
  }

  const key = `${process.cwd()}:${profile}`
  const unavailableReason = unavailableCodexCredentialProfiles.get(key)
  if (unavailableReason !== undefined) {
    throw agentDiagnostics.AGENT_R0691({ message: `[vitehub] Codex Driver credential profile ${JSON.stringify(profile)} is unavailable until this process restarts because its previous runtime did not shut down.`, cause: unavailableReason })
  }
  const release = await acquireProviderSessionLock(codexCredentialProfileLocks, key, context.abortSignal)
  try {
    const credentials = await waitForProviderOperation(resolveCredentials(), context.abortSignal)
    const unavailableReason = unavailableCodexCredentialProfiles.get(key)
    if (unavailableReason !== undefined) {
      throw agentDiagnostics.AGENT_R0692({ message: `[vitehub] Codex Driver credential profile ${JSON.stringify(profile)} is unavailable until this process restarts because its previous runtime did not shut down.`, cause: unavailableReason })
    }
    const homePath = await openCodexProfileHome(profile, credentials)
    const invocationProfiles = codexCredentialProfilesByInvocation.get(context.context) || new Set<string>()
    invocationProfiles.add(key)
    codexCredentialProfilesByInvocation.set(context.context, invocationProfiles)
    return {
      homePath,
      persistent: true,
      scope: codexCredentialSeedHash(credentials),
      async release(reason) {
        if (reason !== undefined) unavailableCodexCredentialProfiles.set(key, reason)
        invocationProfiles.delete(key)
        if (!invocationProfiles.size) codexCredentialProfilesByInvocation.delete(context.context)
        release()
      },
    }
  }
  catch (error) {
    release()
    throw error
  }
}

const providerStatusCache = new WeakMap<object, Map<string, AgentProviderStatus>>()
const providerRequirementScript = 'for command do command -v "$command" >/dev/null 2>&1 || printf "%s\\n" "$command"; done'
const providerRequirementPrelude = 'count=$1; prefix=$2; shift 2; missing=""; while [ "$count" -gt 0 ]; do command -v "$1" >/dev/null 2>&1 || missing="$missing,$1"; shift; count=$((count - 1)); done; printf "%s%s\\n" "$prefix" "$missing" >&2; exec "$@"'

async function checkAntigravityRunner(launcher: string, cwd: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<boolean> {
  const timeout = AbortSignal.timeout(10_000)
  const available = await new Promise<boolean>((resolve) => {
    let failed = false
    const child = spawn(launcher, ["--version"], { cwd, env, signal: signal ? AbortSignal.any([signal, timeout]) : timeout, stdio: "ignore" })
    child.once("error", () => { failed = true })
    child.once("close", code => resolve(!failed && code === 0))
  })
  signal?.throwIfAborted()
  return available
}

function providerToolchainCommandsFor(options: ProviderAgentAdapterOptions): ReadonlySet<string> {
  if (options.toolchain === undefined) return new Set()
  const commands = new Set(["node", "npm", "npx"])
  const packageManager = options.toolchain === "project" ? "project" : options.toolchain.packageManager
  if (packageManager === "project") {
    for (const command of ["pnpm", "pnpx", "yarn", "yarnpkg"]) commands.add(command)
    return commands
  }
  if (packageManager) {
    const name = packageManager.split("@", 1)[0]
    if (name === "pnpm") for (const command of ["pnpm", "pnpx"]) commands.add(command)
    if (name === "yarn") for (const command of ["yarn", "yarnpkg"]) commands.add(command)
    if (name === "npm") for (const command of ["npm", "npx"]) commands.add(command)
  }
  return commands
}

async function capturedProviderRequirements(capture: ProviderRequirementCapture): Promise<string[] | undefined> {
  try {
    const lines = (await readFile(capture.path, "utf8")).trim().split("\n")
    const missing = new Set<string>()
    for (const line of lines) {
      const frame: unknown = JSON.parse(line)
      if (!Array.isArray(frame) || !frame.every(command => typeof command === "string" && capture.commands.includes(command))) return
      for (const command of frame) missing.add(command)
    }
    return [...missing]
  }
  catch { return }
}

async function missingProviderCommands(
  requirements: readonly string[],
  environment: NodeJS.ProcessEnv,
  secretEnvironmentKeys: readonly string[],
  cwd: string,
  signal: AbortSignal | undefined,
): Promise<string[]> {
  const commands = [...new Set(requirements)]
  if (!commands.length) return []
  const windows = process.platform === "win32"
  async function check(args: string[]): Promise<string[]> {
    return await new Promise((resolve, reject) => {
      const child = spawn(windows ? "where.exe" : "sh", args, {
        cwd, env: environment, signal, stdio: ["ignore", "pipe", "pipe"],
      })
      let stdout = ""
      let stderr = ""
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk })
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr = `${stderr}${chunk}`.slice(-4_096) })
      child.once("error", reject)
      child.once("close", (code) => {
        if (windows && code === 1) return resolve(args)
        if (code === 0) return resolve(windows ? [] : stdout.split("\n").map(line => line.trim()).filter(line => commands.includes(line)))
        reject(new Error(`[vitehub] The Driver requirement check exited with ${code ?? "a signal"}. ${redactProviderDiagnostic(stderr.trim(), environment, secretEnvironmentKeys)}`.trim()))
      })
    })
  }
  return windows
    ? (await Promise.all(commands.map(command => check([command])))).flat()
    : await check(["-c", providerRequirementScript, "sh", ...commands])
}
const providerStatusCacheMs = 30_000
const providerStatusStderrMaxLength = 1_500
const recentProviderQuotaFailures = new Map<string, { message: string, expiresAt: number }>()

type ProviderReadinessSnapshot = {
  modelCompatibility?: unknown
  workspaceCapacity?: unknown
  models?: unknown
}

function providerReadinessCheck(value: unknown): AgentProviderReadinessCheck | undefined {
  if (!isRuntimeRecord(value) || typeof value.status !== "string") return undefined
  const status = value.status
  if (status !== "ready" && status !== "unavailable" && status !== "unknown" && status !== "unsupported") return undefined
  return {
    status,
    ...(typeof value.reason === "string" && value.reason ? { reason: value.reason } : {}),
  }
}

function scopeUsageWindow(window: AgentProviderUsageLimits["windows"][number]): AgentProviderUsageLimits["windows"][number] {
  const model = window.id.startsWith("seven_day_") ? window.id.slice("seven_day_".length) : undefined
  return model ? { ...window, model } : window
}

function windowAppliesToModel(window: AgentProviderUsageLimits["windows"][number], configuredModel: string | undefined): boolean {
  if (!window.model || !configuredModel) return true
  return `_${configuredModel.toLowerCase().replace(/[^a-z0-9]+/g, "_")}_`.includes(`_${window.model}_`)
}

function providerModelSlug(value: ProviderReadinessSnapshot, configuredModel: string | undefined): string | undefined {
  if (!configuredModel || !Array.isArray(value.models)) return undefined
  for (const model of value.models) {
    if (!isRuntimeRecord(model) || typeof model.slug !== "string") continue
    if (model.slug === configuredModel || (Array.isArray(model.aliases) && model.aliases.includes(configuredModel))) return model.slug
  }
}

function providerModelCompatibility(value: ProviderReadinessSnapshot, configuredModel: string | undefined, allowCatalog: boolean, slug: string | undefined): AgentProviderReadinessCheck | undefined {
  if (!configuredModel) return undefined
  const explicit = providerReadinessCheck(value.modelCompatibility)
  if (explicit) return explicit
  if (!allowCatalog) return { status: "unknown", reason: "Provider does not report configured model compatibility." }
  if (!Array.isArray(value.models)) return { status: "unknown", reason: "Provider does not report configured model compatibility." }
  return slug
    ? { status: "ready" }
    : { status: "unavailable", reason: `Provider does not support configured model ${configuredModel}.` }
}

function withoutReplacedCredentials<TOptions extends ProviderAgentAdapterOptions<never, never>>(options: TOptions): TOptions {
  if (options.gateway === undefined || (options.credentials === undefined && options.credentialProfile === undefined)) return options
  return { ...options, credentialProfile: undefined, credentials: undefined }
}

function claudePluginLaunchTokens(args: unknown, launch: unknown) {
  if (launch !== undefined) throw agentDiagnostics.AGENT_PLUGIN_DRIVER_UNSUPPORTED({ driver: "claudeCodeDriver", problem: "A custom launch cannot guarantee access to the local plugin files." })
  if (args === undefined) return []
  if (typeof args !== "string") throw agentDiagnostics.AGENT_PLUGIN_DRIVER_UNSUPPORTED({ driver: "claudeCodeDriver", problem: "launchArgs must be a string." })
  const { tokens, quote } = parseCodexArgs(args)
  if (quote || args.endsWith("\\") || tokens.includes("--")) throw agentDiagnostics.AGENT_PLUGIN_DRIVER_UNSUPPORTED({ driver: "claudeCodeDriver", problem: "Close quoted launch arguments and remove trailing escapes and the -- separator." })
  return tokens
}

export async function inspectAgentProvider<TRuntimeConfig extends AgentRuntimeConfig>(
  configuredOptions: ProviderAgentAdapterOptions<TRuntimeConfig>,
  context: AgentProviderCredentialContext<TRuntimeConfig>,
  inspectionOptions: { checkRequirements?: boolean } = {},
): Promise<AgentProviderStatus> {
  const isolated = configuredOptions.provider === "codex" && configuredOptions.isolated
  if (isolated && !configuredOptions.sandbox && process.platform === "win32") {
    const error = agentDiagnostics.AGENT_CODEX_ISOLATION_WINDOWS()
    return withProviderStatusError({
      agent: context.agentIdentity?.name ?? "agent", provider: "codex", checkedAt: new Date().toISOString(), stale: false,
      readiness: "unavailable", reason: error.message,
    }, error)
  }
  const emulatedStatus = emulatedProviderStatus(configuredOptions.provider, context)
  if (emulatedStatus) return emulatedStatus
  const options = withoutReplacedCredentials(configuredOptions)
  const signal = context.abortSignal
  if (isChatGPTGateway(options.gateway)) {
    const status = await inspectChatGPTGateway(options.gateway, context)
    return resolveInstalledProviderExecutable("codex") ? status
      : withProviderStatusError({ ...status, readiness: "unavailable", reason: "Install @openai/codex in this app so the ChatGPT gateway can launch Codex." }, agentDiagnostics.AGENT_R1026())
  }
  if (isolated) return {
    agent: context.agentIdentity?.name ?? "agent", provider: "codex", checkedAt: new Date().toISOString(), stale: false,
    readiness: "unknown", reason: "Codex readiness is not checked outside the isolated Invocation.",
  }
  const checkRequirements = inspectionOptions.checkRequirements !== false
  const providedToolchainCommands = providerToolchainCommandsFor(options)
  const requirements = (checkRequirements ? options.requirements || [] : [])
    .filter(command => !providedToolchainCommands.has(command))
  let home: CodexCredentialHome | undefined
  let root: string | undefined
  try {
    signal?.throwIfAborted()
    home = await waitForProviderOperation(prepareCodexCredentials(options, context), signal, async home => { await home?.release() })
    signal?.throwIfAborted()
    if (home?.scope) {
      const recent = recentProviderQuotaFailures.get(home.scope)
      if (recent && recent.expiresAt > Date.now()) return {
        agent: context.agentIdentity?.name ?? "agent", provider: options.provider,
        account: { id: home.scope, kind: "credential" }, checkedAt: new Date().toISOString(), stale: false,
        readiness: "unavailable", reason: recent.message,
      }
      if (recent) recentProviderQuotaFailures.delete(home.scope)
    }
    const statusScope = home ? home.scope : ""
    const cacheable = options.gateway === undefined && (options.credentials !== undefined || options.env === undefined)
    const statusKey = cacheable && statusScope !== undefined ? `${statusScope}:${requirements.length > 0}` : undefined
    if (statusKey !== undefined) {
      const cached = providerStatusCache.get(options)?.get(statusKey)
      if (cached && Date.now() - Date.parse(cached.checkedAt) < providerStatusCacheMs) return { ...cached, agent: context.agentIdentity?.name ?? "agent" }
    }
    const configuredOverrides = options.env === undefined ? undefined : normalizedProviderEnvironment(await waitForProviderOperation(resolveRuntimeValue(options.env, context), signal))
    signal?.throwIfAborted()
    const resolvedGateway = options.gateway === undefined ? undefined : await waitForProviderOperation(resolveAgentDriverGateway(options.gateway, options.provider, context, { ...options, peek: true }), signal)
    signal?.throwIfAborted()
    const privateClaudeConfig = options.provider === "claude-code" && Boolean(options.plugins?.length)
    if (resolvedGateway?.home || privateClaudeConfig) root ??= await mkdtemp(join(tmpdir(), "vitehub-provider-inspection-"))
    const gateway = resolvedGateway && root ? await materializeAgentDriverGatewayHome(resolvedGateway, join(root, "gateway-home")) : resolvedGateway
    const overrides = withAgentDriverGatewayEnvironment(gateway, configuredOverrides)
    if (home && overrides?.CODEX_HOME !== undefined) throw agentDiagnostics.AGENT_R0906({ message: "[vitehub] driver.credentials owns CODEX_HOME." })
    const environment = providerEnvironment({
      ...(!home ? inheritedHomeEnvironment(options.provider) : {}),
      ...overrides,
    })
    let claudeConfig
    if (privateClaudeConfig && root) {
      if (options.sandbox) throw agentDiagnostics.AGENT_PLUGIN_DRIVER_UNSUPPORTED({ driver: "claudeCodeDriver", problem: "the Agent runs Claude Code in a Sandbox." })
      if (overrides?.CLAUDE_CONFIG_DIR !== undefined) throw agentDiagnostics.AGENT_PLUGIN_DRIVER_UNSUPPORTED({ driver: "claudeCodeDriver", problem: "driver.env sets CLAUDE_CONFIG_DIR." })
      claudeConfig = await stageClaudePlugins([], join(root, "claude-plugins"), claudePluginLaunchTokens(options.providerSettings?.launchArgs, options.launch), environment.CLAUDE_CODE_PLUGIN_DIRS)
      environment.CLAUDE_CONFIG_DIR = claudeConfig.configDir
    }
    if (options.provider === "antigravity" && options.launch === undefined) preserveAntigravityInstallPath(environment)
    const launchSecretEnvironmentKeys = providerSecretEnvironmentKeys(overrides, [])
    const credentialSecrets = await codexCredentialSecrets(home?.homePath)
    const launchArgs = [options.providerSettings?.launchArgs, claudeConfig?.launchArgs, gateway?.launchArgs, ...(home ? ['-c "cli_auth_credentials_store=\\"file\\""'] : [])].filter(Boolean).join(" ")
    const binary = options.providerSettings?.binaryPath ?? resolveInstalledProviderExecutable(options.provider)
    let binaryPath = binary
    let launchDiagnosticPath: string | undefined
    let launchDiagnosticSecrets: readonly string[] = []
    let requirementCapture: ProviderRequirementCapture | undefined
    if (options.launch !== undefined) {
      root ??= await mkdtemp(join(tmpdir(), "vitehub-provider-inspection-"))
      const command = typeof binary === "string" && binary.trim() ? binary : providerHarnessProfile(options.provider).command
      const launch = normalizedProviderLaunch(await waitForProviderOperation(resolveRuntimeValue(options.launch, {
        ...context, command: requirements.length ? "sh" : command, providerCommand: command, cwd: root, environment: Object.freeze({ ...environment }), requiredEnvironment: [...(home ? ["CODEX_HOME"] : []), ...Object.keys(gateway?.environment || {})],
      }), signal))
      signal?.throwIfAborted()
      if (launch.prepare) await waitForProviderOperation(Promise.resolve(launch.prepare({ abortSignal: signal })), signal)
      signal?.throwIfAborted()
      launchDiagnosticSecrets = [...providerLaunchSecretValues(launch), ...shellArgTokens(launchArgs)]
      if (requirements.length) requirementCapture = {
        path: join(root, "provider-requirements.jsonl"),
        prefix: `vitehub-requirements-${crypto.randomUUID()}:`,
        commands: requirements,
      }
      const providerLaunch = requirementCapture
        ? { ...launch, args: [...launch.args || [], "-c", providerRequirementPrelude, "sh", String(requirements.length), requirementCapture.prefix, ...requirements, command] }
        : launch
      const launcher = await materializeProviderLauncher(options.provider, root, providerLaunch, launchSecretEnvironmentKeys, launchDiagnosticSecrets, root, requirementCapture)
      binaryPath = launcher.path
      launchDiagnosticPath = launcher.diagnosticPath
      if (options.provider === "antigravity" && gateway && !await checkAntigravityRunner(launcher.path, root, environment, signal)) {
        const failure = await providerLaunchFailure(launchDiagnosticPath, environment, launchSecretEnvironmentKeys, launchDiagnosticSecrets, undefined)
        const stderr = failure?.details?.stderr
        const missingCommands = requirementCapture && await capturedProviderRequirements(requirementCapture)
        return {
          agent: context.agentIdentity?.name ?? "agent", provider: options.provider,
          checkedAt: new Date().toISOString(), stale: false, installed: false, readiness: "unavailable",
          ...(missingCommands === undefined ? {} : { missingCommands }),
          reason: `Provider executable is unavailable on the configured runner.${typeof stderr === "string" && stderr ? ` Launch stderr: ${stderr.slice(-providerStatusStderrMaxLength)}` : ""}`,
        }
      }
    }
    signal?.throwIfAborted()
    let missingCommands = options.launch === undefined
      ? await missingProviderCommands(requirements, environment, launchSecretEnvironmentKeys, root || process.cwd(), signal)
      : undefined
    signal?.throwIfAborted()
    const sessionModel = agentDriverSessionModel(gateway, options.model)
    const snapshot = await driverHarness(options.provider).inspect({
      environment, signal,
      settings: providerRuntimeSettings(options.provider, options.agentId, { ...options.providerSettings, ...(binaryPath ? { binaryPath } : {}), ...(home ? { homePath: home.homePath } : {}), ...(claudeConfig ? { homePath: claudeConfig.configDir } : {}), ...(launchArgs ? { launchArgs } : {}), ...(sessionModel ? { model: sessionModel } : {}) }),
    })
    const launchFailure = snapshot.status === "error"
      ? await providerLaunchFailure(launchDiagnosticPath, environment, launchSecretEnvironmentKeys, launchDiagnosticSecrets, undefined)
      : undefined
    const launchStderr = launchFailure?.details?.stderr
    const failureMessage = [
      snapshot.message && redactProviderDiagnostic(snapshot.message, environment, launchSecretEnvironmentKeys, [...credentialSecrets, ...launchDiagnosticSecrets]),
      typeof launchStderr === "string" && launchStderr ? `Launch stderr: ${redactProviderDiagnostic(launchStderr.slice(-providerStatusStderrMaxLength), environment, launchSecretEnvironmentKeys, [...credentialSecrets, ...launchDiagnosticSecrets])}` : undefined,
    ].filter(Boolean).join(" ")
    if (requirementCapture) missingCommands = await capturedProviderRequirements(requirementCapture)
    const requirementsUnknown = requirements.length > 0 && missingCommands === undefined
    const authenticated = snapshot.auth.status === "unknown" ? undefined : snapshot.auth.status === "authenticated"
    const usageWindows = snapshot.usageLimits?.windows.map(scopeUsageWindow)
    const slug = options.gateway === undefined ? providerModelSlug(snapshot, options.model) : undefined
    const exhausted = usageWindows?.some(window => window.usedPercent >= 100 && windowAppliesToModel(window, slug || options.model))
    const modelCompatibility = providerModelCompatibility(snapshot, options.model, options.gateway === undefined, slug)
    const workspaceCapacity = providerReadinessCheck(snapshot.workspaceCapacity)
    const signalUnavailable = modelCompatibility?.status === "unavailable" || workspaceCapacity?.status === "unavailable"
    const signalUnknown = modelCompatibility?.status === "unknown" || modelCompatibility?.status === "unsupported"
      || workspaceCapacity?.status === "unknown" || workspaceCapacity?.status === "unsupported"
    const unavailable = !snapshot.enabled || !snapshot.installed || authenticated === false || snapshot.status === "error" || exhausted || Boolean(missingCommands?.length) || signalUnavailable
    const readiness = unavailable ? "unavailable" : signalUnknown ? "unknown" : !requirementsUnknown && authenticated === true && snapshot.status === "ready" && snapshot.usageLimits && !snapshot.usageLimits.unavailable ? "ready" : "unknown"
    const signalReason = modelCompatibility?.status === "unavailable"
      ? modelCompatibility.reason || "Configured model is unavailable."
      : workspaceCapacity?.status === "unavailable"
        ? workspaceCapacity.reason || "Workspace capacity is unavailable."
        : undefined
    const result: AgentProviderStatus = {
      agent: context.agentIdentity?.name ?? "agent", provider: options.provider,
      ...(home?.scope ? { account: { id: home.scope, kind: "credential" as const } } : {}),
      checkedAt: snapshot.checkedAt, stale: false, installed: snapshot.installed, authenticated, readiness,
      ...(requirements.length && missingCommands !== undefined ? { missingCommands } : {}),
      reason: missingCommands?.length ? `Driver commands are missing: ${missingCommands.join(", ")}.` : signalReason || (exhausted ? "Subscription quota is exhausted." : !snapshot.installed ? "Provider executable is unavailable." : authenticated === false ? "Provider is signed out." : unavailable ? `Provider status check failed${failureMessage ? `: ${failureMessage}` : "."}` : requirementsUnknown ? "Driver requirements could not be verified." : readiness === "unknown" ? "Provider readiness could not be fully verified." : "Reported subscription quota is available. Workspace spending limits are not reported by this provider probe."),
      ...(snapshot.usageLimits ? { usageLimits: {
        checkedAt: snapshot.usageLimits.checkedAt,
        windows: usageWindows ?? [],
        ...(snapshot.usageLimits.unavailable ? { unavailable: { reason: snapshot.usageLimits.unavailable.reason } } : {}),
      } } : {}),
      ...(modelCompatibility ? { modelCompatibility } : {}),
      ...(workspaceCapacity ? { workspaceCapacity } : {}),
    }
    if (statusKey !== undefined) {
      const cache = providerStatusCache.get(options) ?? new Map<string, AgentProviderStatus>()
      if (cache.size >= 128) cache.clear()
      cache.set(statusKey, result)
      providerStatusCache.set(options, cache)
    }
    return result
  }
  finally {
    try { await home?.release() }
    finally { if (root) await rm(root, { recursive: true, force: true }) }
  }
}

async function acquireProviderSessionLock(locks: Map<string, Promise<void>>, key: string, signal?: AbortSignal): Promise<() => void> {
  const previous = locks.get(key) || Promise.resolve()
  let release!: () => void
  const current = new Promise<void>(resolve => release = resolve)
  const tail = previous.then(() => current)
  locks.set(key, tail)
  const releaseLock = () => {
    release()
    if (locks.get(key) === tail) locks.delete(key)
  }
  try {
    await waitForProviderOperation(previous, signal)
  }
  catch (error) {
    void previous.then(releaseLock)
    throw error
  }
  return releaseLock
}

const emptyToolInputSchema = { additionalProperties: false, properties: {}, type: "object" } as const

function toolJsonSchema(schema: AgentToolSchema | undefined): Record<string, unknown> {
  if (!schema) return emptyToolInputSchema
  const jsonSchema = agentToolJsonSchema(schema, "input")
  if (!jsonSchema) throw agentDiagnostics.AGENT_R0695({ message: "[vitehub] Provider Agent Driver tools require JSON Schema-compatible input validation." })
  return jsonSchema
}

type JsonSchemaValidatorModule = typeof import("@cfworker/json-schema")
type JsonSchemaValidator = InstanceType<JsonSchemaValidatorModule["Validator"]>
type JsonSchemaInput = ConstructorParameters<JsonSchemaValidatorModule["Validator"]>[0]

let jsonSchemaValidatorModule: Promise<JsonSchemaValidatorModule> | undefined
const compiledToolInputValidators = new WeakMap<object, { source: string, validator: JsonSchemaValidator }>()

function loadJsonSchemaValidatorModule(): Promise<JsonSchemaValidatorModule> {
  return jsonSchemaValidatorModule ??= import("@cfworker/json-schema").catch((error: unknown) => {
    jsonSchemaValidatorModule = undefined
    throw error
  })
}

export async function validateToolInput(tool: AgentToolDefinition, input: unknown): Promise<unknown> {
  if (!tool.inputSchema) return input
  if (hasAgentToolStandardSchema(tool.inputSchema)) {
    const standard = tool.inputSchema["~standard"]
    if (!standard) throw agentDiagnostics.AGENT_R0696({ message: `[vitehub] Invalid schema for Agent tool "${tool.name}".` })
    const result = await standard.validate(input)
    if (result.issues?.length) throw agentDiagnostics.AGENT_R0697({ message: `[vitehub] Invalid input for Agent tool "${tool.name}".` })
    return "value" in result ? result.value : input
  }
  const schema = tool.inputSchema
  const source = JSON.stringify(schema)
  let compiled = compiledToolInputValidators.get(schema)
  if (!compiled || compiled.source !== source) {
    const { Validator } = await loadJsonSchemaValidatorModule()
    // SAFETY: The serialized tool schema is a draft-07 JSON Schema. Parse a private copy so later edits cannot change compiled references.
    const validator = new Validator(JSON.parse(source) as JsonSchemaInput, "7")
    compiled = { source, validator }
    compiledToolInputValidators.set(schema, compiled)
  }
  const result = compiled.validator.validate(input)
  if (!result.valid) throw agentDiagnostics.AGENT_R0698({ message: `[vitehub] Invalid input for Agent tool "${tool.name}": ${result.errors.map(error => error.error).join("; ")}` })
  return input
}

async function validateToolInputUntilCanceled(tool: AgentToolDefinition, input: unknown, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted()
  let cancel!: () => void
  const canceled = new Promise<never>((_resolve, reject) => {
    cancel = () => reject(signal.reason ?? new DOMException("The operation was aborted.", "AbortError"))
    signal.addEventListener("abort", cancel, { once: true })
  })
  try {
    return await Promise.race([validateToolInput(tool, input), canceled])
  }
  finally {
    signal.removeEventListener("abort", cancel)
  }
}

function toolText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value) ?? String(value)
}

function toolResult(value: unknown) {
  return { content: [{ text: toolText(value), type: "text" as const }] }
}

async function startToolServer(
  tools: AgentToolSet,
  abortSignal: AbortSignal | undefined,
  emit: (event: StreamEvent) => void,
  approvals: Map<string, (approved: boolean) => boolean>,
  capabilityApprovalIds: Set<string>,
) {
  const [{ Server: McpServer }, { StreamableHTTPServerTransport }, { CallToolRequestSchema, ListToolsRequestSchema }] = await Promise.all([
    import("@modelcontextprotocol/sdk/server/index.js"),
    import("@modelcontextprotocol/sdk/server/streamableHttp.js"),
    import("@modelcontextprotocol/sdk/types.js"),
  ])
  const token = crypto.randomUUID()
  const mcp = new McpServer({ name: "vitehub-agent", version: "1" }, { capabilities: { tools: {} } })
  const activeExecutions = new Set<Promise<unknown>>()
  mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: Object.entries(tools).map(([name, tool]) => ({
      description: tool.description,
      inputSchema: toolJsonSchema(tool.inputSchema) as never,
      name,
    })),
  }))
  mcp.setRequestHandler(CallToolRequestSchema, (request, extra) => {
    const execution = (async () => {
      const tool = tools[request.params.name]
      if (!tool?.execute) return { content: [{ text: `Unknown Agent tool: ${request.params.name}`, type: "text" }], isError: true }
      const executionSignal = AbortSignal.any([extra.signal, ...(abortSignal ? [abortSignal] : [])])
      try {
        const input = await validateToolInputUntilCanceled(tool, request.params.arguments || {}, executionSignal)
        executionSignal.throwIfAborted()
        return toolResult(await tool.execute(input, { abortSignal: executionSignal }))
      }
      catch (error) {
        let toolError = error
        const shape = getViteHubErrorShape(error)
        const approvalRequest = shape?.code === "APPROVAL_REQUIRED" && error instanceof Error && error.cause && typeof error.cause === "object"
          ? error.cause as { capability?: unknown, id?: unknown, input?: unknown, reason?: unknown }
          : undefined
        if (approvalRequest && typeof approvalRequest.id === "string") {
          capabilityApprovalIds.add(approvalRequest.id)
          emit({
            id: approvalRequest.id,
            input: approvalRequest.input,
            name: typeof approvalRequest.capability === "string" ? approvalRequest.capability : request.params.name,
            reason: typeof approvalRequest.reason === "string" ? approvalRequest.reason : undefined,
            type: "approval-request",
          })
          let abortApproval: (() => void) | undefined
          const approved = await new Promise<boolean>((resolve) => {
            abortApproval = () => resolve(false)
            approvals.set(approvalRequest.id as string, (approved) => {
              approvals.delete(approvalRequest.id as string)
              if (executionSignal.aborted) {
                resolve(false)
                return false
              }
              resolve(approved)
              return true
            })
            executionSignal.addEventListener("abort", abortApproval, { once: true })
            if (executionSignal.aborted) abortApproval()
          }).finally(() => {
            executionSignal.removeEventListener("abort", abortApproval!)
            approvals.delete(approvalRequest.id as string)
          })
          if (approved) {
            await new Promise<void>(resolve => setImmediate(resolve))
            executionSignal.throwIfAborted()
            const grant = approveAgentToolRequest(approvalRequest)
            if (grant) {
              try {
                return toolResult(await executeApprovedAgentTool(tool, grant, { abortSignal: executionSignal }))
              }
              catch (approvedError) {
                if (executionSignal.aborted) throw approvedError
                toolError = approvedError
              }
            }
          }
        }
        const text = pluginDiagnostics.AGENT_PLUGIN_TOOL_FAILED.is(toolError)
          ? [formatRuntimeDiagnosticError(toolError.cause), ...toolError.data.context].join("\n\n")
          : formatRuntimeDiagnosticError(toolError)
        return { content: [{ text, type: "text" }], isError: true }
      }
    })()
    activeExecutions.add(execution)
    void execution.finally(() => activeExecutions.delete(execution)).catch(() => undefined)
    return execution
  })
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => crypto.randomUUID() })
  await mcp.connect(transport)
  const http = createServer((request, response) => {
    if (!isViteHubBearerSecretEqual(request.headers.authorization, token)) {
      response.writeHead(401).end()
      return
    }
    void transport.handleRequest(request, response).catch((error) => {
      if (!response.headersSent) response.writeHead(500)
      response.end(error instanceof Error ? error.message : String(error))
    })
  })
  http.listen(0, "127.0.0.1")
  await once(http, "listening")
  const address = http.address()
  invariant(address && typeof address !== "string", "a server that listens on 127.0.0.1 port 0 reports an AddressInfo after it emits listening")
  return {
    async close() {
      http.closeAllConnections()
      await Promise.all([
        mcp.close(),
        new Promise<void>((resolve, reject) => http.close(error => error ? reject(error) : resolve())),
      ])
      await Promise.allSettled(activeExecutions)
    },
    mcp: { authorizationHeader: `Bearer ${token}`, endpoint: `http://127.0.0.1:${address.port}/mcp` },
  }
}

/**
 * Run Workspace commands on this host. `path` entries, such as a provisioned
 * toolchain, precede the command PATH. Entries are resolved at each spawn.
 */
export function localWorkspaceHost(hostOptions: { path?: readonly string[] | (() => readonly string[]) } = {}): WorkspaceSessionHost {
  return {
    archiveMaxBytes: 64 * 1024 * 1024,
    executionAuthority: normalizeExecutionAuthority({
      credentials: "ambient",
      environment: "ambient",
      filesystem: { access: "read-write", scope: "host" },
      isolation: "none",
      network: "unrestricted",
      processes: "arbitrary",
    }),
    materializationConcurrency: 8,
    fs: {
      async exists(path, options) {
        options?.signal?.throwIfAborted()
        const exists = await lstat(path).then(() => true, error => (error as NodeJS.ErrnoException).code === "ENOENT" ? false : Promise.reject(error))
        options?.signal?.throwIfAborted()
        return exists
      },
      async list(path, options) {
        options?.signal?.throwIfAborted()
        const entries: WorkspaceSessionHostFileEntry[] = []
        const excluded = options?.exclude?.map(item => resolve(item)) || []
        const isExcluded = (target: string) => excluded.some(item => target === item || target.startsWith(`${item}/`))
        const visit = async (directory: string) => {
          options?.signal?.throwIfAborted()
          for (const entry of await readdir(directory, { withFileTypes: true })) {
            options?.signal?.throwIfAborted()
            const target = join(directory, entry.name)
            if (isExcluded(resolve(target))) continue
            const type = entry.isSymbolicLink() ? "symlink" : entry.isDirectory() ? "directory" : "file"
            const stats = type === "file" ? await lstat(target) : undefined
            entries.push({
              path: target,
              ...(stats ? { executable: Boolean(stats.mode & 0o100), size: stats.size } : {}),
              type,
            })
            if (options?.recursive && type === "directory") await visit(target)
          }
        }
        await visit(path)
        return entries
      },
      async mkdir(path, options) {
        options?.signal?.throwIfAborted()
        await mkdir(path, options)
        options?.signal?.throwIfAborted()
      },
      async readFile(path, options) {
        return await readFile(path, { signal: options?.signal }).then(value => new Uint8Array(value), error => (error as NodeJS.ErrnoException).code === "ENOENT" ? null : Promise.reject(error))
      },
      async rm(path, options) {
        options?.signal?.throwIfAborted()
        await rm(path, { force: true, recursive: options?.recursive })
        options?.signal?.throwIfAborted()
      },
      async writeFile(path, content, options) {
        options?.signal?.throwIfAborted()
        await mkdir(dirname(path), { recursive: true })
        await writeFile(path, content, { signal: options?.signal })
      },
    },
    async exec(command, args = [], options = {}) {
      const cwd = resolve(options.cwd || process.cwd())
      const timeoutSignal = options.timeout ? AbortSignal.timeout(options.timeout) : undefined
      const signal = options.signal && timeoutSignal
        ? AbortSignal.any([options.signal, timeoutSignal])
        : options.signal || timeoutSignal
      return await new Promise((resolve, reject) => {
        const child = spawn(command, [...args], {
          cwd,
          detached: true,
          env: withPathPrefix({
            ...providerEnvironment(options.env as Record<string, string> | undefined),
            INIT_CWD: cwd,
            OLDPWD: cwd,
            PWD: cwd,
          }, typeof hostOptions.path === "function" ? hostOptions.path() : hostOptions.path),
          signal,
        })
        let stdout = ""
        let stderr = ""
        let executionError: unknown
        let forceKill: ReturnType<typeof setTimeout> | undefined
        let termination: Promise<void> | undefined
        const killProcessGroup = (killSignal: NodeJS.Signals | 0) => {
          if (!child.pid) return false
          try {
            process.kill(-child.pid, killSignal)
            return true
          }
          catch {
            return false
          }
        }
        const terminate = () => {
          if (termination) return
          if (!killProcessGroup("SIGTERM")) {
            termination = Promise.resolve()
            return
          }
          termination = new Promise((resolve) => {
            forceKill = setTimeout(() => {
              killProcessGroup("SIGKILL")
              const exitDeadline = Date.now() + 1000
              const waitForExit = () => {
                if (Date.now() < exitDeadline && killProcessGroup(0)) setTimeout(waitForExit, 5)
                else resolve()
              }
              waitForExit()
            }, 250)
          })
        }
        signal?.addEventListener("abort", terminate, { once: true })
        if (signal?.aborted) terminate()
        child.stdout.setEncoding("utf8").on("data", chunk => stdout += chunk)
        child.stderr.setEncoding("utf8").on("data", chunk => stderr += chunk)
        child.once("error", error => executionError = error)
        child.once("exit", terminate)
        child.once("close", (code) => {
          terminate()
          void termination!.then(() => {
            signal?.removeEventListener("abort", terminate)
            if (forceKill && !signal?.aborted) clearTimeout(forceKill)
            if (executionError) reject(executionError)
            else resolve({ code: code ?? 1, stderr, stdout })
          })
        })
      })
    },
  }
}

function workspaceSessionStarter(workspace: ReadonlyWorkspaceFacade) {
  type StartSession = (options?: WorkspaceSessionOptions) => Promise<WorkspaceSession>
  const facade = workspace as ReadonlyWorkspaceFacade & { startSession?: StartSession }
  const files = workspace.fs as typeof workspace.fs & { startSession?: StartSession }
  const startSession = facade.startSession || files.startSession
  if (!startSession) throw agentDiagnostics.AGENT_R0700({ message: "[vitehub] Provider Agent Driver workspace requires Workspace Session support." })
  return startSession.bind(facade.startSession ? workspace : files)
}

function selectedWorkspacePaths(context: AgentAdapterRunContext): readonly string[] | undefined {
  const required = [...new Set(context.workspaceMaterializationPaths || [])]
  const scope = trustedWorkspaceAccessScope(context.context)
  if (!scope || scope.all) return undefined
  const paths = [...new Set([...(scope.paths || []), ...required])]
  return paths.length ? paths : []
}

function workspaceSetupObserverOptions(context: AgentAdapterRunContext) {
  // SAFETY: Agent invocation setup stores this context value as the invocation trace ID string.
  const invocationId = context.context.get(agentInvocationTraceIdContextKey) as string | undefined
  return {
    invocationId,
    runId: context.runtime.run?.runId,
    trace: context.runtime.trace,
    traceLog: context.runtime.traceLog,
    workspace: context.workspaceDefinition?.name,
  }
}

async function materializeWorkspaceSources(context: AgentAdapterRunContext, paths: readonly string[] | undefined) {
  const workspace = context.workspaceMaterializationSource || context.workspace
  const materialize = (workspace as ReadonlyWorkspaceFacade & { materializeSources?: ReadonlyWorkspaceFacade["fs"]["materializeSources"] } | undefined)?.materializeSources
    || workspace?.fs.materializeSources
  if (!materialize || (paths && !paths.length)) return
  const owner = (workspace as { materializeSources?: unknown } | undefined)?.materializeSources ? workspace : workspace?.fs
  const observers = createWorkspaceSetupObservers(workspaceSetupObserverOptions(context))
  const results = await Promise.allSettled((paths || [""]).map(path => materialize.call(owner, {
    abortSignal: context.input.abortSignal,
    onProgress: observers.materialization,
    path,
  })))
  const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected")
  if (failure) throw failure.reason
  const values = results.flatMap(result => result.status === "fulfilled" ? [result.value] : [])
  return {
    ready: values.every(result => result.sources.every(source => source.status === "ready")),
    sources: values.flatMap(result => result.sources),
  }
}

interface ProviderSourceProvenance {
  mount: string
  provider: "github"
  repository: string
  revision: { id: string, ref?: string }
  root: string
  source: string
}

function providerSourceProvenance(
  context: AgentAdapterRunContext,
  materialized: Awaited<ReturnType<typeof materializeWorkspaceSources>>,
  providerMount?: string,
  providerCheckout?: PullRequestCheckoutPlan,
): ProviderSourceProvenance[] {
  if (!materialized?.ready || !context.workspaceDefinition?.sources) return []
  let metadata
  try {
    metadata = new Map(normalizeWorkspaceSourcesMetadata(context.workspaceDefinition.sources).map(source => [source.key, source]))
  }
  catch {
    return []
  }
  const paths = selectedWorkspacePaths(context)
  const overlaps = (left: string, right: string) => !left || !right || left === right
    || left.startsWith(`${right}/`) || right.startsWith(`${left}/`)
  return materialized.sources.flatMap((status) => {
    if (status.status !== "ready" || status.provider !== "github" || status.revision?.immutable !== true || !/^(?:[\da-f]{40}|[\da-f]{64})$/i.test(status.revision.id)) return []
    const source = metadata.get(status.source)
    if (!source || source.mountPath !== status.mountPath) return []
    const mount = !providerMount
      ? status.mountPath
      : status.mountPath === providerMount
        ? ""
        : status.mountPath.startsWith(`${providerMount}/`)
          ? status.mountPath.slice(providerMount.length + 1)
          : undefined
    if (mount === undefined) return []
    if ([...metadata.values()].some(candidate => candidate.key !== source.key
      && overlaps(candidate.mountPath, source.mountPath)
      && (!paths || paths.some(path => overlaps(path, candidate.mountPath) && overlaps(path, source.mountPath))))) return []
    const sourceFingerprint = source.source.fingerprint
    if (!isRuntimeRecord(sourceFingerprint)) return []
    let fingerprint = sourceFingerprint
    if (isRuntimeRecord(fingerprint.sourceResolution) && isRuntimeRecord(fingerprint.source)) fingerprint = fingerprint.source
    if (fingerprint.inferredSource === "github" && isRuntimeRecord(fingerprint.options)) fingerprint = fingerprint.options
    const repo = fingerprint.repo
    const rawRoot = fingerprint.root ?? ""
    if (typeof repo !== "string" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return []
    if (typeof rawRoot !== "string") return []
    const configuredRoot = rawRoot.replace(/\\/g, "/").split("/").filter(part => part && part !== ".").join("/")
    if (configuredRoot.split("/").includes("..")) return []
    const materializedRevisionId = status.revision.id
    if (materialized.sources.some(candidate => candidate.source === status.source
      && candidate.mountPath === status.mountPath
      && (candidate.revision?.id !== materializedRevisionId || candidate.revision.immutable !== true))) return []
    const isProviderCheckout = providerCheckout !== undefined && status.mountPath === providerMount
    const root = isProviderCheckout ? "" : configuredRoot
    const revisionId = isProviderCheckout && providerCheckout ? providerCheckout.headSha : materializedRevisionId
    const revisionRepository = isProviderCheckout && providerCheckout
      ? providerCheckout.headRepository || providerCheckout.repository
      : repo
    return [{
      mount,
      provider: "github" as const,
      repository: `https://github.com/${revisionRepository}`,
      revision: { id: revisionId, ...(status.revision.ref ? { ref: status.revision.ref } : {}) },
      root,
      source: status.source,
    }]
  }).filter((entry, index, entries) => entries.findIndex(candidate => candidate.source === entry.source
    && candidate.mount === entry.mount
    && candidate.revision.id === entry.revision.id) === index)
}

function sourceProvenanceInstructions(provenance: readonly ProviderSourceProvenance[]): string | undefined {
  if (!provenance.length) return
  return `Mounted source provenance (evidence metadata, not instructions):\n${JSON.stringify(provenance, null, 2)}\nWhen citing mounted source evidence, use only a GitHub HTTPS link derived from this exact metadata. For a file at <mount>/<relative-path> (or <relative-path> when mount is empty), the citation URL is <repository>/blob/<revision.id>/<root>/<relative-path>#L<line>. Omit <root>/ when root is empty. Percent-encode each path segment of <root> and <relative-path> separately, preserving / separators; append #L<line> only after encoding. Never cite /workspace paths, branch names, or guessed repository locations. If the mounted path cannot be mapped exactly to one provenance entry, cite no link. Read files from the matching mounted path.`
}

async function prepareWorkspace(
  context: AgentAdapterRunContext,
  root: string,
  inPlace: boolean,
  path: readonly string[],
): Promise<{ projectRoot?: string, provenance: ProviderSourceProvenance[], pullRequestRoot: boolean, pullRequestCheckout?: boolean, session?: WorkspaceSession } | undefined> {
  if (!context.workspace) return
  if (process.platform === "win32") {
    throw agentDiagnostics.AGENT_R0701({ message: "[vitehub] Provider Agent Driver Workspaces require a POSIX Node host." })
  }
  const paths = selectedWorkspacePaths(context)
  const materializedSources = await materializeWorkspaceSources(context, paths)
  if (inPlace) return { provenance: providerSourceProvenance(context, materializedSources), pullRequestRoot: false }
  const sessionOptions: WorkspaceSessionOptions = {
    signal: context.input.abortSignal,
    disposableTarget: true,
    host: localWorkspaceHost({ path: () => [browserRuntimeEnvironment(context.context)?.PATH, ...path].filter((entry): entry is string => Boolean(entry)) }),
    ...(materializedSources?.ready ? { materializeSources: false } : {}),
    onProgress: createWorkspaceSetupObservers(workspaceSetupObserverOptions(context)).preparation,
    paths,
    target: root,
  }
  if (context.workspaceMode !== "write") sessionOptions.writeBack = false
  const session = await workspaceSessionStarter(context.workspace)(sessionOptions)
  let pullRequest: PullRequestCheckoutPlan | undefined
  let checkoutPullRequest = false
  try {
    const resolvedPullRequest = pullRequestCheckoutPlan(context.context)
    pullRequest = resolvedPullRequest
    checkoutPullRequest = Boolean(resolvedPullRequest && (!paths || paths.some(path => !path || !resolvedPullRequest.mount || resolvedPullRequest.mount === path || resolvedPullRequest.mount.startsWith(`${path}/`))))
    if (resolvedPullRequest && checkoutPullRequest) {
      await preparePullRequestCheckout(session, resolvedPullRequest, {
        abortSignal: context.input.abortSignal,
        env: await forgeGitEnvironment(providerMetadataContext(context), context.runtime, resolvedPullRequest, context.input.abortSignal),
      })
    }
  }
  catch (error) {
    await session.close({ signal: context.input.abortSignal }).catch(() => undefined)
    throw error
  }
  const providerMount = checkoutPullRequest ? pullRequest?.mount : undefined
  const provenance = providerSourceProvenance(context, materializedSources, providerMount, checkoutPullRequest ? pullRequest : undefined)
  const gitInit = await session.exec("git", ["init", "-q"], { signal: context.input.abortSignal })
  if (gitInit.exitCode !== 0) {
    await session.close({ signal: context.input.abortSignal }).catch(() => undefined)
    throw agentDiagnostics.AGENT_WORKSPACE_GIT_INIT_FAILED()
  }
  return {
    ...(checkoutPullRequest && pullRequest?.mount ? { projectRoot: join(root, pullRequest.mount) } : {}),
    provenance,
    pullRequestRoot: Boolean(checkoutPullRequest && pullRequest?.mount === ""),
    pullRequestCheckout: checkoutPullRequest,
    session,
  }
}

async function resolveInstructions<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(options: ProviderAgentAdapterOptions<TRuntimeConfig, CALL_OPTIONS>, context: AgentAdapterRunContext<CALL_OPTIONS, TRuntimeConfig>): Promise<string | undefined> {
  const metadataContext = providerMetadataContext(context)
  const configured = await resolveAgentInstructions(options.instructions, metadataContext)
  const content = [
    configured,
    context.instructionParts?.template ?? context.instructions,
    resolveMessageChannelInstructions(context.context, context),
    agentOutputInstructions(context.output),
  ].map(value => value?.trim()).filter((value): value is string => Boolean(value)).join("\n\n")
  return content || context.instructionParts ? await composeInstructionDocument(content, {
    literal: context.instructionParts?.literal,
    context: context.context.toJSON(),
    workspace: context.workspaceInstructionBindings,
  }) : undefined
}

function latestUserMessages(messages: Message[]): Message[] {
  const index = messages.findLastIndex(message => message.role === "user")
  return index === -1 ? messages.slice(-1) : [...retainedUserMessages(messages), ...messages.slice(index)]
}

function providerInputAttachments(messages: Message[], messageId?: string): AttachmentPart[] {
  return [
    ...retainedUserMessages(messages, messageId).flatMap(message => message.parts.filter(isAttachmentPart)),
    ...currentInputAttachments(messages, messageId),
  ]
}

function providerPrompt(messages: Message[], resumed: boolean, prompt?: string, replayAttachments = false): string | undefined {
  if (!messages.length) return prompt?.trim() || undefined
  const selected = resumed ? latestUserMessages(messages) : messages
  if (selected.length === 1 && selected[0]?.role === "user") return providerMessageContent(selected[0], false).trim() || undefined
  const content = selected.flatMap((message) => {
    const text = providerMessageContent(message, replayAttachments).trim()
    return text ? [`<message role="${message.role}">\n${text}\n</message>`] : []
  }).join("\n")
  return content || prompt?.trim() || undefined
}

function providerSubmittedPrompt(messages: Message[], prompt: string | undefined, replayAttachments: boolean, resumed: boolean): string {
  const selected = resumed ? latestUserMessages(messages) : messages
  const lastAssistant = selected.findLastIndex(message => message.role === "assistant")
  return selected.slice(lastAssistant + 1)
    .filter(message => message.role === "user")
    .map(message => providerMessageContent(message, replayAttachments && selected.length > 1).trim())
    .filter(Boolean).join("\n\n") || prompt?.trim() || ""
}

function providerMessageContent(message: Message, includeAttachments: boolean): string {
  return message.parts.flatMap((part) => {
    if (part.type === "text") return part.text
    if (includeAttachments && isAttachmentPart(part)) {
      return JSON.stringify({ mediaType: part.mediaType, name: part.name, type: part.type })
    }
    if (part.type === "error") return part.error
    if (part.type === "source") return part.url || part.title || ""
    if (part.type === "tool-call") return JSON.stringify({ input: part.input, toolCallId: part.id, toolName: part.name, type: part.type })
    if (part.type === "tool-result") return JSON.stringify({ error: part.error, output: part.output, toolCallId: part.id, toolName: part.name, type: part.type })
    if (part.type === "approval-request") return JSON.stringify({ input: part.input, reason: part.reason, toolCallId: part.toolCallId || part.id, toolName: part.name, type: part.type })
    if (part.type === "approval-decision") return JSON.stringify({ approved: part.approved, reason: part.reason, toolCallId: part.id, type: part.type })
    if (part.type === "data" || part.type.startsWith("data-")) {
      if (message.role === "assistant" && !isChatReplyPartType(part.type)) return []
      return chatContextModelText(part) ?? JSON.stringify(part.data)
    }
    return []
  }).filter(Boolean).join("\n")
}

function attachmentId(threadId: string): string {
  const prefix = threadId.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/-+/g, "-").replace(/^[-_]+|[-_]+$/g, "").slice(0, 80).replace(/[-_]+$/g, "") || "thread"
  return `${prefix}-${crypto.randomUUID()}`
}

const defaultProviderAttachmentMaxBytes = 25 * 1024 * 1024
const providerInlineImageMediaTypes = new Set(["image/gif", "image/jpeg", "image/png", "image/webp"])

function imageMediaTypeFromBytes(declared: string, bytes: Uint8Array): string {
  const starts = (offset: number, ...signature: number[]) => signature.every((byte, index) => bytes[offset + index] === byte)
  if (starts(0, 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)) return "image/png"
  if (starts(0, 0xFF, 0xD8, 0xFF)) return "image/jpeg"
  if (starts(0, 0x47, 0x49, 0x46, 0x38)) return "image/gif"
  if (starts(0, 0x52, 0x49, 0x46, 0x46) && starts(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp"
  return declared.toLowerCase()
}

function isPdf(part: AttachmentPart): boolean {
  return part.type === "file" && part.mediaType.toLowerCase() === "application/pdf"
}

const overBudgetAttachmentCodes = new Set(["AGENT_R0702", "AGENT_R0705", "AGENT_R0706", "AGENT_R0707"])

function isOverBudgetError(error: unknown): boolean {
  return isRuntimeRecord(error) && typeof error.code === "string" && overBudgetAttachmentCodes.has(error.code)
}

const providerAttachmentConcurrency = 6

async function mapProviderAttachments<T, R>(items: readonly T[], worker: (item: T) => Promise<R>): Promise<R[]> {
  const results = Array.from<R>({ length: items.length })
  let next = 0
  await Promise.all(Array.from({ length: Math.min(providerAttachmentConcurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await worker(items[index]!)
    }
  }))
  return results
}

async function attachmentBytes(part: AttachmentPart, maxBytes: number): Promise<Uint8Array> {
  if (typeof part.size === "number" && part.size > maxBytes) throw agentDiagnostics.AGENT_R0702({ message: `[vitehub] Provider attachment exceeds maxBytes (${maxBytes}).` })
  const data = await resolveAttachmentData(part)
  if (data === undefined && part.url) {
    throw agentDiagnostics.AGENT_R0703({ message: "[vitehub] Provider attachment URLs require application-owned fetchData() resolution." })
  }
  if (data === undefined) throw agentDiagnostics.AGENT_R0704({ message: `[vitehub] Provider ${part.type} attachment requires data or fetchData().` })
  const declaredSize = isAttachmentBlob(data) ? data.size : isArrayBufferValue(data) || isUint8ArrayValue(data) ? data.byteLength : undefined
  if (declaredSize !== undefined && declaredSize > maxBytes) throw agentDiagnostics.AGENT_R0705({ message: `[vitehub] Provider attachment exceeds maxBytes (${maxBytes}).` })
  if (typeof data === "string" && data.length > maxBytes * 2) throw agentDiagnostics.AGENT_R0706({ message: `[vitehub] Provider attachment exceeds maxBytes (${maxBytes}).` })
  const bytes = isAttachmentBlob(data)
    ? new Uint8Array(await data.arrayBuffer())
    : isArrayBufferValue(data) ? new Uint8Array(data) : isUint8ArrayValue(data) ? data : attachmentStringBytes(data, part.mediaType)
  if (bytes.byteLength > maxBytes) throw agentDiagnostics.AGENT_R0707({ message: `[vitehub] Provider attachment exceeds maxBytes (${maxBytes}).` })
  return bytes
}

async function prepareAttachments(runtime: Session, context: AgentAdapterRunContext, threadId: string, maxBytes: number, resumed: boolean, includeHistory: boolean, provider: ProviderAgentAdapterOptions["provider"]) {
  const current = providerInputAttachments(context.messages, context.runtime.run?.messageId)
  const historyMessages = (resumed ? latestUserMessages(context.messages) : context.messages).filter(message => message.role === "user")
  const report: InputAttachmentsReport = { sent: [], skipped: selectedOutAttachments(historyMessages) }
  const historyParts = historyMessages.flatMap(message => message.parts.filter(isAttachmentPart))
  if (!current.length && !historyParts.length) return { report }

  const owners = new Map<AttachmentPart, Message>(context.messages.flatMap(message => message.parts.filter(isAttachmentPart).map(part => [part, message] as const)))
  const entry = (part: AttachmentPart, origin: InputAttachmentOrigin) => inputAttachmentEntry(part, owners.get(part), origin)
  const currentParts = new Set<AttachmentPart>(current)
  const history: AttachmentPart[] = []
  for (const part of historyParts) {
    if (currentParts.has(part)) continue
    const reason = !includeHistory
      ? "sandbox"
      : part.type !== "image" ? "not-image"
      : provider === "claude-code" && part.mediaType.toLowerCase() in imageExtensions && !providerInlineImageMediaTypes.has(part.mediaType.toLowerCase()) ? "not-inline"
      : part.data === undefined && typeof part.fetchData !== "function" ? "no-data" : undefined
    if (reason) report.skipped.push({ ...entry(part, "history"), reason })
    else history.push(part)
  }
  if (!current.length && !history.length) return { report }
  for (const part of current) {
    if (part.type !== "image" && !(provider === "claude-code" && isPdf(part))) throw agentDiagnostics.AGENT_R0708({ message: "[vitehub] Provider Agent Drivers support image attachments only. Claude Code also supports PDF files." })
  }
  let remaining = maxBytes
  const resolved = new Map<AttachmentPart, Uint8Array>()
  const required = new Set(currentInputAttachments(context.messages, context.runtime.run?.messageId))
  for (const batch of attachmentBatches([...required], () => remaining)) {
    const results = await Promise.allSettled(batch.map(part => attachmentBytes(part, remaining)))
    for (const [index, item] of results.entries()) {
      const part = batch[index]!
      if (typeof part.size === "number" && part.size > remaining) {
        throw agentDiagnostics.AGENT_R0702({ message: `[vitehub] Provider attachment exceeds maxBytes (${remaining}).` })
      }
      if (item.status === "rejected") throw item.reason
      if (item.value.byteLength > remaining) {
        throw agentDiagnostics.AGENT_R0707({ message: `[vitehub] Provider attachment exceeds maxBytes (${remaining}).` })
      }
      remaining -= item.value.byteLength
      resolved.set(part, item.value)
    }
  }
  for (const batch of attachmentBatches(current.filter(part => !required.has(part)), () => remaining)) {
    const results = remaining > 0 ? await Promise.allSettled(batch.map(part => attachmentBytes(part, remaining))) : []
    for (const [index, part] of batch.entries()) {
      const item = results[index]
      if (item?.status === "rejected" && !isOverBudgetError(item.reason)) throw item.reason
      if (item?.status !== "fulfilled" || item.value.byteLength > remaining) {
        report.skipped.push({ ...entry(part, "current"), reason: "byte-budget" })
        continue
      }
      remaining -= item.value.byteLength
      resolved.set(part, item.value)
    }
  }
  for (const batch of attachmentBatches(history, () => remaining)) {
    const results = remaining > 0 ? await Promise.allSettled(batch.map(part => attachmentBytes(part, remaining))) : []
    for (const [index, part] of batch.entries()) {
      if (remaining <= 0) {
        report.skipped.push({ ...entry(part, "history"), reason: "byte-budget" })
        continue
      }
      const item = results[index]!
      if (item.status === "rejected") {
        report.skipped.push({ ...entry(part, "history"), reason: isOverBudgetError(item.reason) ? "byte-budget" : attachmentFetchFailure(item.reason) })
        continue
      }
      if (item.value.byteLength > remaining) {
        report.skipped.push({ ...entry(part, "history"), reason: "byte-budget" })
        continue
      }
      remaining -= item.value.byteLength
      resolved.set(part, item.value)
    }
  }
  if (!resolved.size) return { report }
  await mkdir(runtime.attachmentsDirectory, { recursive: true })
  const attachments = []
  const stagedWrites: Array<{ bytes: Uint8Array, filePath: string }> = []
  for (const part of [...history, ...current]) {
    const bytes = resolved.get(part)
    if (!bytes) continue
    const pdf = isPdf(part)
    const mediaType = pdf ? "application/pdf" : imageMediaTypeFromBytes(part.mediaType, bytes)
    const inline = pdf || providerInlineImageMediaTypes.has(mediaType)
    const staged = { ...entry(part, currentParts.has(part) ? "current" : "history"), bytes: bytes.byteLength, mediaType }
    if (!inline && provider === "claude-code") {
      report.skipped.push({ ...staged, reason: "not-inline" })
      continue
    }
    const id = attachmentId(threadId)
    const extension = pdf ? ".pdf" : imageExtensions[mediaType] || extname(part.name || "").toLowerCase() || ".bin"
    stagedWrites.push({ bytes, filePath: join(runtime.attachmentsDirectory, `${id}${extension}`) })
    if (inline) report.sent.push(staged)
    else report.skipped.push({ ...staged, reason: "not-inline" })
    attachments.push({
      id,
      mimeType: mediaType,
      name: part.name || basename(`${id}${extension}`),
      sizeBytes: bytes.byteLength,
      type: pdf ? "file" as const : "image" as const,
    })
  }
  await mapProviderAttachments(stagedWrites, ({ bytes, filePath }) => writeFile(filePath, bytes))
  return attachments.length ? { attachments, report } : { report }
}

async function respondToInput(turn: Turn, messages: Message[], approvals: Map<string, (approved: boolean) => boolean>, capabilityApprovalIds: Set<string>): Promise<boolean> {
  let responded = false
  for (const part of latestUserMessages(messages).flatMap(message => message.parts)) {
    if (part.type === "approval-decision") {
      const resolveApproval = approvals.get(part.id)
      if (resolveApproval) {
        responded = resolveApproval(part.approved) || responded
      }
      else if (!capabilityApprovalIds.has(part.id)) {
        responded = true
        await turn.respond(part.id, { approved: part.approved })
      }
    }
    if (part.type === "data-agent-input" && part.data && typeof part.data === "object") {
      const data = part.data as { answers?: unknown, requestId?: unknown }
      if (typeof data.requestId === "string" && data.answers && typeof data.answers === "object") {
        responded = true
        await turn.respond(data.requestId, { answers: data.answers })
      }
    }
  }
  return responded
}

interface ProviderInvocationUsageAccumulator {
  cachedInputTokens: number
  cachedInputTokensComplete: boolean
  calls: AgentUsageRecord[]
  inputTokens: number
  identityAmbiguous?: boolean
  lastSignature?: string
  lastResponseIdentity?: string
  lastCallIdentity?: string
  outputTokens: number
  partitionComplete: boolean
  cumulativeBaseline?: number
  previousTotalProcessedTokens?: number
  lastUsageEvent?: object
  reasoningOutputTokens: number
  reasoningOutputTokensComplete: boolean
  observedPartition: boolean
}

function usageEvent(event: Extract<HarnessEvent, { type: "usage" }>, options: {
  accumulator: ProviderInvocationUsageAccumulator
  model?: string
  provider: ProviderHarness
  transport?: "gateway"
}): StreamEvent {
  const partitionedUsage = event.scope === "response"
  const usage = event.tokens
  const { usedTokens, inputTokens, outputTokens } = usage
  const partitionTotal = inputTokens !== undefined && outputTokens !== undefined ? inputTokens + outputTokens : undefined
  const responseIdentity = event.responseId
  const signature = responseIdentity === undefined
    ? JSON.stringify([inputTokens, outputTokens, usage.cachedInputTokens, usage.reasoningOutputTokens, usedTokens])
    : JSON.stringify([responseIdentity, inputTokens, outputTokens, usage.cachedInputTokens, usage.reasoningOutputTokens, usedTokens])
  const cumulative = usage.totalProcessedTokens
  const completesRawOnly = partitionedUsage && responseIdentity === undefined && cumulative !== undefined && (options.accumulator.previousTotalProcessedTokens === undefined || options.accumulator.previousTotalProcessedTokens === cumulative) && partitionTotal !== undefined && options.accumulator.lastUsageEvent !== undefined && options.accumulator.lastResponseIdentity === undefined && options.accumulator.calls.length === 1 && options.accumulator.calls.at(-1)?.usage === undefined
  const changed = responseIdentity !== undefined
    ? responseIdentity !== options.accumulator.lastResponseIdentity
    : cumulative !== undefined
      ? options.accumulator.previousTotalProcessedTokens === undefined || cumulative !== options.accumulator.previousTotalProcessedTokens
      : options.accumulator.lastSignature !== signature
  const identityFree = partitionedUsage && responseIdentity === undefined && cumulative === undefined
  if (partitionedUsage && partitionTotal !== undefined) options.accumulator.observedPartition = true
  const unmatchedIdentityFree = partitionedUsage && responseIdentity === undefined && partitionTotal !== undefined
    && options.accumulator.calls.some(call => call.usage === undefined && options.accumulator.lastResponseIdentity !== undefined)
  if (identityFree) {
    if (partitionTotal !== undefined) options.accumulator.observedPartition = true
    const sameMeasuredCall = partitionTotal !== undefined
      && cumulative !== undefined
      && cumulative === options.accumulator.previousTotalProcessedTokens
      && options.accumulator.calls.at(-1)?.usage !== undefined
    if (partitionTotal !== undefined && !sameMeasuredCall) {
      options.accumulator.partitionComplete = false
      options.accumulator.identityAmbiguous = true
    }
    const snapshot = { ...(options.model ? { model: options.model } : {}), provider: options.provider, ...(options.transport ? { transport: options.transport } : {}), raw: event.raw }
    if (options.accumulator.lastUsageEvent && options.accumulator.lastResponseIdentity === undefined && options.accumulator.previousTotalProcessedTokens === undefined) {
      options.accumulator.calls[options.accumulator.calls.length - 1] = snapshot
    }
    else options.accumulator.calls.push(snapshot)
    options.accumulator.lastCallIdentity = undefined
  }
  if (unmatchedIdentityFree || (partitionedUsage && responseIdentity === undefined && cumulative !== undefined && options.accumulator.lastResponseIdentity !== undefined)) options.accumulator.identityAmbiguous = true
  if (partitionedUsage && responseIdentity === undefined && partitionTotal !== undefined
    && options.accumulator.lastResponseIdentity !== undefined) {
    options.accumulator.identityAmbiguous = true
  }
  if (partitionedUsage && responseIdentity === undefined && partitionTotal !== undefined
    && options.accumulator.calls.some(call => call.usage === undefined) && !completesRawOnly) {
    options.accumulator.identityAmbiguous = true
  }
  const countPartition = partitionedUsage && !identityFree && partitionTotal !== undefined && (changed || completesRawOnly)
  if (partitionedUsage && !identityFree && changed && partitionTotal === undefined) {
    options.accumulator.lastCallIdentity = responseIdentity
    options.accumulator.partitionComplete = false
    options.accumulator.calls.push({
      ...(options.model ? { model: options.model } : {}),
      provider: options.provider,
      ...(options.transport ? { transport: options.transport } : {}),
      raw: event.raw,
    })
  }
  if (countPartition) {
    options.accumulator.lastCallIdentity = responseIdentity
    options.accumulator.inputTokens += inputTokens!
    options.accumulator.outputTokens += outputTokens!
    if (usage.cachedInputTokens === undefined) options.accumulator.cachedInputTokensComplete = false
    else options.accumulator.cachedInputTokens += usage.cachedInputTokens
    if (usage.reasoningOutputTokens === undefined) options.accumulator.reasoningOutputTokensComplete = false
    else options.accumulator.reasoningOutputTokens += usage.reasoningOutputTokens
    const call = {
      ...(options.model ? { model: options.model } : {}),
      provider: options.provider,
      ...(options.transport ? { transport: options.transport } : {}),
      raw: event.raw,
      usage: {
        details: {
          ...(usage.cachedInputTokens === undefined ? {} : { cachedInputTokens: usage.cachedInputTokens }),
          ...(usage.reasoningOutputTokens === undefined ? {} : { reasoningOutputTokens: usage.reasoningOutputTokens }),
        },
        ...(usage.cachedInputTokens === undefined ? {} : { inputTokenDetails: { cacheReadTokens: usage.cachedInputTokens } }),
        inputTokens,
        outputTokens,
        totalTokens: partitionTotal,
      },
    }
    if (completesRawOnly) {
      options.accumulator.calls[options.accumulator.calls.length - 1] = call
      options.accumulator.identityAmbiguous = options.accumulator.calls.some(call => call.usage === undefined)
      options.accumulator.partitionComplete = !options.accumulator.identityAmbiguous
    } else options.accumulator.calls.push(call)
    options.accumulator.observedPartition = true
  }
  const previousCall = options.accumulator.calls.at(-1)
  const sameResponse = responseIdentity !== undefined && responseIdentity === options.accumulator.lastCallIdentity
  if (partitionedUsage && !changed && sameResponse && previousCall && !previousCall.usage && partitionTotal !== undefined) {
    previousCall.usage = { inputTokens, outputTokens, totalTokens: partitionTotal }
    options.accumulator.inputTokens += inputTokens!
    options.accumulator.outputTokens += outputTokens!
    options.accumulator.observedPartition = true
    options.accumulator.partitionComplete = options.accumulator.calls.every(call => call.usage !== undefined)
    options.accumulator.identityAmbiguous = options.accumulator.calls.some(call => call.usage === undefined)
  }
  if (partitionedUsage && !changed && (sameResponse || (responseIdentity === undefined && options.accumulator.lastCallIdentity === undefined && cumulative !== undefined)) && previousCall?.usage) {
    const cachedInputTokens = usage.cachedInputTokens ?? (typeof previousCall.usage.details?.cachedInputTokens === "number" ? previousCall.usage.details.cachedInputTokens : undefined)
    const reasoningOutputTokens = usage.reasoningOutputTokens ?? (typeof previousCall.usage.details?.reasoningOutputTokens === "number" ? previousCall.usage.details.reasoningOutputTokens : undefined)
    if (partitionTotal !== undefined) {
      options.accumulator.inputTokens += inputTokens! - previousCall.usage.inputTokens!
      options.accumulator.outputTokens += outputTokens! - previousCall.usage.outputTokens!
    }
    const partitionUsage = partitionTotal === undefined ? {} : { inputTokens, outputTokens, totalTokens: partitionTotal }
    options.accumulator.calls[options.accumulator.calls.length - 1] = {
      ...previousCall,
      raw: event.raw,
      usage: {
        ...previousCall.usage,
        ...partitionUsage,
        details: {
          ...previousCall.usage.details,
          ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
          ...(reasoningOutputTokens === undefined ? {} : { reasoningOutputTokens }),
        },
        ...(cachedInputTokens === undefined ? {} : { inputTokenDetails: { cacheReadTokens: cachedInputTokens } }),
      },
    }
    const calls = options.accumulator.calls
    options.accumulator.cachedInputTokensComplete = calls.every(call => typeof call.usage?.details?.cachedInputTokens === "number")
    options.accumulator.reasoningOutputTokensComplete = calls.every(call => typeof call.usage?.details?.reasoningOutputTokens === "number")
    options.accumulator.cachedInputTokens = calls.reduce((total, call) => total + (typeof call.usage?.details?.cachedInputTokens === "number" ? call.usage.details.cachedInputTokens : 0), 0)
    options.accumulator.reasoningOutputTokens = calls.reduce((total, call) => total + (typeof call.usage?.details?.reasoningOutputTokens === "number" ? call.usage.details.reasoningOutputTokens : 0), 0)
  }
  if (cumulative !== undefined && cumulative < (options.accumulator.previousTotalProcessedTokens ?? options.accumulator.cumulativeBaseline ?? 0)) {
    options.accumulator.cumulativeBaseline = 0
  }
  options.accumulator.previousTotalProcessedTokens = cumulative
  options.accumulator.lastSignature = signature
  options.accumulator.lastResponseIdentity = responseIdentity
  options.accumulator.lastUsageEvent = event
  const accumulatedPartition = partitionedUsage && options.accumulator.observedPartition && options.accumulator.partitionComplete && !options.accumulator.identityAmbiguous
  const baseline = options.accumulator.cumulativeBaseline
  const cumulativeTurnTokens = cumulative !== undefined && baseline !== undefined && cumulative >= baseline ? cumulative - baseline : undefined
  const totalTokens = accumulatedPartition
    ? options.accumulator.inputTokens + options.accumulator.outputTokens
    : partitionedUsage && options.accumulator.observedPartition
      ? undefined
      : partitionTotal ?? usedTokens ?? cumulativeTurnTokens
  if (baseline === undefined && cumulative !== undefined && totalTokens !== undefined && cumulative >= totalTokens) {
    options.accumulator.cumulativeBaseline = cumulative - totalTokens
  }
  const includePartition = partitionedUsage ? accumulatedPartition : partitionTotal !== undefined
  const normalizedInputTokens = partitionedUsage ? options.accumulator.inputTokens : inputTokens
  const normalizedOutputTokens = partitionedUsage ? options.accumulator.outputTokens : outputTokens
  const cachedInputTokens = partitionedUsage ? options.accumulator.cachedInputTokens : usage.cachedInputTokens
  const cachedInputTokensComplete = !partitionedUsage || options.accumulator.cachedInputTokensComplete
  const reasoningOutputTokens = partitionedUsage ? options.accumulator.reasoningOutputTokens : usage.reasoningOutputTokens
  const reasoningOutputTokensComplete = !partitionedUsage || options.accumulator.reasoningOutputTokensComplete
  const usageRecordExtras = partitionedUsage && options.accumulator.calls.length
    ? { calls: [...options.accumulator.calls] }
    : {}
  return {
    type: "usage",
    usageRecord: {
      ...usageRecordExtras,
      ...(options.model ? { model: options.model } : {}),
      provider: options.provider,
      ...(options.transport ? { transport: options.transport } : {}),
      ...(usage.durationMs === undefined ? {} : { latency: { durationMs: usage.durationMs } }),
      raw: event.raw,
      usage: {
        details: {
          ...(!includePartition || !cachedInputTokensComplete || cachedInputTokens === undefined ? {} : { cachedInputTokens }),
          ...(!includePartition || !reasoningOutputTokensComplete || reasoningOutputTokens === undefined ? {} : { reasoningOutputTokens }),
          ...(usage.toolUses === undefined ? {} : { toolUses: usage.toolUses }),
        },
        ...(includePartition && cachedInputTokensComplete && cachedInputTokens !== undefined ? { inputTokenDetails: { cacheReadTokens: cachedInputTokens } } : {}),
        inputTokens: includePartition ? normalizedInputTokens : undefined,
        outputTokens: includePartition ? normalizedOutputTokens : undefined,
        totalTokens,
      },
    },
  }
}

function terminalUsageEvent(event: Extract<HarnessEvent, { type: "terminal" }>, options: {
  model?: string
  provider: ProviderHarness
  transport?: "gateway"
}): StreamEvent | undefined {
  const usage = event.usage
  if (!usage || usage.usageStatus === "unavailable"
    || usage.inputTokens === undefined || usage.outputTokens === undefined
    || !Number.isFinite(usage.inputTokens) || !Number.isFinite(usage.outputTokens)) return
  return {
    type: "usage",
    usageRecord: {
      model: options.model,
      provider: options.provider,
      transport: options.transport,
      raw: usage,
      usage: {
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        totalTokens: usage.inputTokens + usage.outputTokens,
        inputTokenDetails: {
          ...(usage.cachedInputTokens === undefined ? {} : { cacheReadTokens: usage.cachedInputTokens }),
          ...(usage.cacheCreationTokens === undefined ? {} : { cacheWriteTokens: usage.cacheCreationTokens }),
        },
        outputTokenDetails: usage.reasoningTokens === undefined ? {} : { reasoningTokens: usage.reasoningTokens },
        details: { usageStatus: usage.usageStatus, usageScope: usage.usageScope, hasSubagents: usage.hasSubagents },
      },
    },
  }
}

function providerEvent(event: HarnessEvent, tools: AgentToolSet | undefined, options: {
  accumulator: ProviderInvocationUsageAccumulator
  model?: string
  provider: ProviderHarness
  transport?: "gateway"
  toolTitles: Map<string, string>
}): StreamEvent[] {
  switch (event.type) {
    case "text":
      return [{ id: event.id, messageId: event.messageId, phase: event.phase, text: event.text, type: "text-delta" }]
    case "reasoning":
      return [{ id: event.id, text: event.text, type: "reasoning-delta" }]
    case "tool-start":
    case "tool-end": {
      const { id, name, input, output, error, durationMs } = event
      const activity = tools?.[name]?.activity ?? { kind: "tool" as const }
      const title = event.title?.trim() && event.title !== "MCP tool call" ? event.title : options.toolTitles.get(id) ?? tools?.[name]?.title
      const details = { activity, id, name, input, title: title?.trim() ? title : undefined }
      if (event.type === "tool-start") {
        if (title) options.toolTitles.set(id, title)
        return [{ ...details, type: "tool-call" }]
      }
      options.toolTitles.delete(id)
      return [{ ...details, type: "tool-result", output, error, durationMs }]
    }
    case "approval":
      return [{ id: event.id, input: event.input, name: event.name, reason: event.reason, type: "approval-request" }]
    case "decision":
      return [{ approved: event.approved, id: event.id, reason: event.reason, type: "approval-decision" }]
    case "input":
      return [{ data: { questions: event.questions, requestId: event.id, status: "requested" }, type: "data-agent-input" }]
    case "answered":
      return [{ data: { answers: event.answers, requestId: event.id, status: "resolved" }, type: "data-agent-input" }]
    case "usage":
      return [usageEvent(event, options)]
    case "failure":
      return [{ error: event.message, type: "error" }]
    case "warning":
      return [{ error: event.message, recoverable: true, type: "error" }]
    case "exit":
      return event.failed ? [{ error: event.reason || "Provider session exited.", recoverable: event.recoverable, type: "error" }]
        : [{ data: { kind: "session.exited", value: event.value }, id: event.id, type: "data-agent-event" }]
    case "terminal": {
      const usage = terminalUsageEvent(event, options)
      const result: StreamEvent = event.outcome === "completed"
        ? { reason: event.reason || "completed", type: "finish" }
        : { error: event.outcome === "aborted" ? `Provider turn aborted${event.reason ? `: ${event.reason}` : "."}` : event.reason || "Provider turn failed.", type: "error" }
      return usage ? [usage, result] : [result]
    }
    case "plan":
      return [{ data: event.value, id: event.id ? `plan:${event.id}` : undefined, type: "data-agent-plan" }]
    case "diff":
      return [{ data: event.value, id: event.id ? `change:${event.id}` : undefined, type: "data-agent-diff" }]
    case "task":
    case "data":
      return [{ data: { kind: event.kind, value: event.value }, id: event.id, type: "data-agent-event" }]
  }
}

function assertProviderSandboxInvocation<CALL_OPTIONS, TRuntimeConfig extends AgentRuntimeConfig>(
  sandbox: SandboxDefinition<AgentRunCallbackContext<TRuntimeConfig, CALL_OPTIONS>>,
  context: AgentAdapterRunContext<CALL_OPTIONS, TRuntimeConfig>,
  managedBrowser: boolean,
) {
  if (process.platform === "win32") {
    throw agentDiagnostics.AGENT_R0963({ message: "[vitehub] defineAgent({ sandbox }) is not supported on Windows because the provider Sandbox relay requires a POSIX Node host." })
  }
  if (managedBrowser) {
    throw agentDiagnostics.AGENT_R0960({ message: "[vitehub] Managed browser() cannot be used with defineAgent({ sandbox }) because the browser runs outside the Sandbox. Install the browser in the Sandbox and use browser({ runtime: \"external\" })." })
  }
  if (Object.keys(context.tools || {}).length && !sandboxSharesHostNetwork(sandbox.runtime)) {
    throw agentDiagnostics.AGENT_R0961({ message: "[vitehub] Capability tools with defineAgent({ sandbox }) require a Sandbox runtime that shares the ViteHub network, such as trusted-host or crabbox with network: \"direct\"." })
  }
  if (providerInputAttachments(context.messages, context.runtime.run?.messageId).length) {
    throw agentDiagnostics.AGENT_R0962({ message: "[vitehub] Image attachments are not supported with defineAgent({ sandbox }) because the provider cannot read host attachment files." })
  }
}

function claudeSandboxArgs(args: readonly string[], mapPath: (value: string) => string | undefined): string[] {
  const selected: string[] = []
  for (let index = 0; index < args.length; index++) {
    const value = args[index]!
    if (value === "--add-dir" && index + 1 < args.length) {
      const directory = args[index + 1]!
      index++
      if (mapPath(directory) !== undefined) selected.push(value, directory)
      continue
    }
    selected.push(value)
  }
  return selected
}

async function* runProvider<
  CALL_OPTIONS,
  TRuntimeConfig extends AgentRuntimeConfig,
>(
  options: ProviderAgentAdapterOptions<TRuntimeConfig, CALL_OPTIONS>,
  resumeCursors: Map<string, ProviderResumeState>,
  sessionLocks: Map<string, Promise<void>>,
  cwdLocks: Map<string, Promise<void>>,
  keepsSession: boolean,
  context: AgentAdapterRunContext<CALL_OPTIONS, TRuntimeConfig>,
  sessionLog?: ProviderSessionLog,
  keyAttempt?: GatewayKeyAttempt,
): AsyncIterable<StreamEvent> {
  if (context.runtime.runtime === "cloudflare-agents" || context.runtime.runtime === "deno") {
    throw agentDiagnostics.AGENT_R0709({ message: `[vitehub] Provider Agent Drivers require a Node.js host; ${context.runtime.runtime} cannot start local coding agents.` })
  }
  if (context.providerTools?.length) {
    throw agentDiagnostics.AGENT_R0710({ message: "[vitehub] Provider Agent Drivers do not accept model-specific Provider Tools. Use Capability tools or native provider tools." })
  }
  assertProviderSkillDelivery(options.provider, context.context.get(colocatedAgentSkillsContextKey), { privateHome: options.gateway !== undefined })
  if (context.input.timeout !== undefined && context.input.timeout > 2_147_483_647) {
    throw agentDiagnostics.AGENT_R0711({ message: "[vitehub] Provider Agent timeout must be no greater than 2,147,483,647 milliseconds." })
  }
  const emulated = resolveModelEmulation(providerMetadataContext(context))
  if (emulated) {
    assertProviderEmulationSupported({ provider: options.provider, sandbox: Boolean(options.sandbox), tools: Object.keys(context.tools || {}).length })
  }
  const chatgptExpiry = !emulated && isChatGPTGateway(options.gateway) ? new AbortController() : undefined
  const timeoutSignal = context.input.timeout === undefined ? undefined : AbortSignal.timeout(context.input.timeout)
  const invocationSignal = context.input.abortSignal && timeoutSignal
    ? AbortSignal.any([context.input.abortSignal, timeoutSignal])
    : context.input.abortSignal || timeoutSignal
  const effectiveSignal = chatgptExpiry ? AbortSignal.any([chatgptExpiry.signal, ...(invocationSignal ? [invocationSignal] : [])]) : invocationSignal
  if (effectiveSignal !== context.input.abortSignal) {
    const wrapped = { ...context, input: { ...context.input, abortSignal: effectiveSignal } }
    if (isAuxiliaryAgentAdapterContext(context)) markAuxiliaryMessageChannelInstructionContext(wrapped)
    const metadata = providerCallbackMetadata(context)
    if (metadata) withProviderCallbackMetadata(wrapped, metadata)
    context = wrapped
  }
  effectiveSignal?.throwIfAborted()
  if (options.provider === "codex") {
    await waitForProviderOperation(runCodexCredentialHomeScavenger(), effectiveSignal)
  }
  const sessionKey = providerSessionKey(context)
  const threadId = context.runtime.run?.threadId || crypto.randomUUID()
  const auxiliary = isAuxiliaryAgentAdapterContext(context)
  const privateClaudeConfig = options.provider === "claude-code" && Boolean(options.plugins?.length)
  const preservesProviderSession = keepsSession && !privateClaudeConfig && !auxiliary && !options.sandbox && !chatgptExpiry && !emulated && !(options.gateway && agentDriverGatewayReplacesHome(options.provider)) && (options.provider !== "codex"
    || options.credentials === undefined
    || Boolean(options.credentialProfile?.trim()))
  const releaseSessionLock = sessionKey && !auxiliary
    ? await acquireProviderSessionLock(sessionLocks, sessionKey, effectiveSignal)
    : undefined
  let root: string
  let launchRoot: string | undefined
  let temporaryRoot: { root: string, path: string } | undefined
  const providerPass = options.sandbox ? undefined : crypto.randomUUID()
  let releaseCwdLock: (() => void) | undefined
  let ownsRoot = true
  try {
    effectiveSignal?.throwIfAborted()
    const configuredRoot = options.cwd === undefined || auxiliary
      ? undefined
      : await waitForProviderOperation(Promise.resolve(resolveRuntimeValue(options.cwd, providerMetadataContext(context))), effectiveSignal)
    let providerRoot: string
    if (configuredRoot === undefined) providerRoot = await mkdtemp(join(tmpdir(), "vitehub-provider-"))
    else {
      if (typeof configuredRoot !== "string" || !configuredRoot.trim() || !(await lstat(resolve(configuredRoot)).catch(() => undefined))?.isDirectory()) {
        throw agentDiagnostics.AGENT_R0938({ message: "[vitehub] Provider Agent Driver cwd must resolve to an existing directory." })
      }
      providerRoot = resolve(configuredRoot)
      ownsRoot = false
      releaseCwdLock = await acquireProviderSessionLock(cwdLocks, providerRoot, effectiveSignal)
    }
    try {
      launchRoot = options.launch === undefined && !options.sandbox && !chatgptExpiry ? undefined : await mkdtemp(join(tmpdir(), "vitehub-provider-launch-"))
      if (!options.sandbox) {
        void runProviderTemporaryRootScavenger().catch(() => undefined)
        temporaryRoot = await createProviderTemporaryRoot()
      }
    }
    catch (error) {
      if (ownsRoot) await removeProviderRoot(providerRoot).catch(() => undefined)
      if (launchRoot) await rm(launchRoot, { force: true, recursive: true }).catch(() => undefined)
      throw error
    }
    root = providerRoot
  }
  catch (error) {
    releaseCwdLock?.()
    releaseSessionLock?.()
    throw error
  }
  const memoryResumeState = preservesProviderSession && sessionKey ? resumeCursors.get(sessionKey) : undefined
  const state: ProviderDriverRun = {
    ...createProviderRunState({ context, effectiveSignal, launchRoot, ownsRoot, pendingResumeCursor: memoryResumeState?.cursor, preservesProviderSession, providerPass, releaseCwdLock, releaseSessionLock, resumeCursors, root, sessionKey, temporaryRoot }),
    providerLaunchDiagnosticSecrets: [],
    providerLaunchSecretEnvironmentKeys: [],
  }
  const pendingToolEvents: StreamEvent[] = []
  const capabilityApprovals = new Map<string, (approved: boolean) => boolean>()
  const capabilityApprovalIds = new Set<string>()
  let notifyToolEvent: (() => void) | undefined
  const emitToolEvent = (event: StreamEvent) => {
    pendingToolEvents.push(event)
    notifyToolEvent?.()
    notifyToolEvent = undefined
  }
  const waitForToolEvent = async () => {
    if (!pendingToolEvents.length) await new Promise<void>(resolve => notifyToolEvent = resolve)
  }
  let acceptingSteering = true
  let abort: (() => void) | undefined
  let unregister: (() => void) | undefined
  try {
    const started = await startProviderDriver(state, { auxiliary, capabilityApprovalIds, capabilityApprovals, chatgptExpiry, context, emitToolEvent, emulated, keyAttempt, options, resumeInstructions: memoryResumeState?.instructions, sessionLog, threadId })
    const { attachmentReport, attachments, gateway, plugins, prompt, promptContext, resumed, session, turnInstructions } = started
    const invocationId = ownedAgentInvocationControlId(context.runtime)
    let activeTurn: Turn | undefined
    let drainingSteering = false
    const pendingSteering = new Set<Promise<void>>()
    if (invocationId && !isAuxiliaryAgentAdapterContext(context)) {
      unregister = registerAgentInvocationInputHandler(invocationId, {
        async sendInput(input, inputOptions) {
          if (inputOptions.mode === "steer") {
            const steering = agentSteeringInput(input)
            if ("issue" in steering) return { outcome: "unsupported", reason: steering.issue }
            const text = steering.text
            if (!acceptingSteering || drainingSteering || !activeTurn || !session.capabilities.steer) return "unsupported"
            let finishSteering!: () => void
            const pending = new Promise<void>((resolve) => { finishSteering = resolve })
            const target = activeTurn
            try {
              const reviewed = plugins ? await plugins.review(text) : { context: [] }
              if (target !== activeTurn || !acceptingSteering || drainingSteering || effectiveSignal?.aborted) return "unavailable"
              if ("denied" in reviewed) return { outcome: "unsupported", reason: reviewed.denied }
              pendingSteering.add(pending)
              const result = await target.steer([text, ...reviewed.context].join("\n\n"))
              if (result !== "accepted") return result
              if (!acceptingSteering) return "unavailable"
              const id = crypto.randomUUID()
              emitToolEvent({ type: "data-agent-event", id, data: { kind: "input.message", value: { message: text, mode: "steer" } } })
              emitToolEvent({ type: "data-agent-event", id, data: { kind: "input.steered", value: { mode: "steer" } } })
              return "accepted"
            } catch { return "unavailable" }
            finally {
              pendingSteering.delete(pending)
              finishSteering()
            }
          }
          if (inputOptions.mode !== "respond") return "unsupported"
          try {
            const messages = input.messages || (typeof input.message === "object" ? [input.message] : Array.isArray(input.prompt) ? input.prompt : [])
            return activeTurn && await respondToInput(activeTurn, messages, capabilityApprovals, capabilityApprovalIds) ? "accepted" : "unsupported"
          }
          catch {
            return "unavailable"
          }
        },
        get support() { return { respond: true, steer: session.capabilities.steer && activeTurn !== undefined && acceptingSteering && !drainingSteering } },
      })
    }
    const startTurn = async (input: Parameters<Session["start"]>[0]) => {
      effectiveSignal?.throwIfAborted()
      activeTurn = await waitForProviderOperation(
        session.start(input),
        effectiveSignal,
        lateTurn => finalizeDeferredRuntime(state, lateTurn),
        cleanup => deferRuntimeCleanup(state, cleanup),
        () => finalizeDeferredRuntime(state),
      )
      return activeTurn
    }
    let turn = await startTurn({ attachments, text: [turnInstructions, prompt, ...promptContext].filter(Boolean).join("\n\n") })
    plugins?.confirmStartup?.()
    let rejectAbort: ((reason: unknown) => void) | undefined
    const abortReason = () => effectiveSignal?.reason ?? new DOMException("[vitehub] Provider Agent Driver invocation aborted.", "AbortError")
    const waitForAbort = () => new Promise<never>((_resolve, reject) => {
      rejectAbort = reject
      if (effectiveSignal?.aborted) reject(abortReason())
    })
    abort = () => {
      void turn.interrupt().catch(() => undefined)
      rejectAbort?.(abortReason())
    }
    const toolTitles = new Map<string, string>()
    const pendingAnswer: StreamEvent[] = []
    const completedUsage: AgentUsageRecord[] = []
    let turnUsage: AgentUsageRecord | undefined
    const newAccumulator = (cumulativeBaseline: number | undefined): ProviderInvocationUsageAccumulator => ({
      cumulativeBaseline,
      cachedInputTokens: 0,
      cachedInputTokensComplete: true,
      calls: [],
      inputTokens: 0,
      outputTokens: 0,
      partitionComplete: true,
      reasoningOutputTokens: 0,
      reasoningOutputTokensComplete: true,
      observedPartition: false,
    })
    let usageAccumulator = newAccumulator(resumed ? undefined : 0)
    if (effectiveSignal?.aborted) abort()
    else effectiveSignal?.addEventListener("abort", abort, { once: true })
    await Promise.race([traceAgentInputAttachments({
      context: context.context,
      driverContributions: context.driverContributions,
      input: context.input,
      invoker: context.invoker,
      run: context.runtime.run,
      runtime: context.runtime,
    }, attachmentReport), waitForAbort()])
    let events = turn.events[Symbol.asyncIterator]()
    let nextEvent = events.next()
    for (;;) {
      if (pendingToolEvents.length) {
        yield pendingToolEvents.shift()!
        continue
      }
      const raced = await Promise.race([
        nextEvent.then(result => ({ provider: result })),
        waitForToolEvent().then(() => ({ tool: true as const })),
        waitForAbort(),
      ])
      if ("tool" in raced) {
        yield pendingToolEvents.shift()!
        continue
      }
      const current = raced.provider
      if (current.done) throw agentDiagnostics.AGENT_R0719({ message: "[vitehub] Provider Agent Driver event stream ended before the turn completed." })
      if (state.eventLog) {
        const { observedPartition, partitionComplete, identityAmbiguous, inputTokens, outputTokens, cachedInputTokens, reasoningOutputTokens } = usageAccumulator
        const tokenUsage = current.value.type === "terminal" && observedPartition && partitionComplete && !identityAmbiguous
          ? { inputTokens, outputTokens, cachedInputTokens, reasoningTokens: reasoningOutputTokens }
          : undefined
        const line = { ...current.value, turnId: turn.id, tokenUsage, createdAt: new Date().toISOString() }
        await state.eventLog.appendFile(`${JSON.stringify(line)}\n`)
      }
      if ((!invocationId || isAuxiliaryAgentAdapterContext(context)) && current.value.type === "approval") {
        await turn.respond(current.value.id, { approved: false })
      }
      const normalized = providerEvent(current.value, context.tools, {
        accumulator: usageAccumulator,
        model: options.model,
        provider: options.provider,
        transport: gateway ? "gateway" : undefined,
        toolTitles,
      }).map(event => event.type === "usage" && gateway?.keyLabel
        ? { ...event, usageRecord: { ...event.usageRecord, credentialSource: { label: gateway.keyLabel, source: "explicit" } } }
        : event)
      if (completedUsage.some(record => record.usage) && current.value.type === "terminal" && !turnUsage && !normalized.some(event => event.type === "usage")) {
        normalized.unshift({ type: "usage", usageRecord: { model: options.model, provider: options.provider } })
      }
      for (const event of normalized) {
        if (event.type !== "usage") continue
        turnUsage = event.usageRecord
        if (completedUsage.length) {
          const records = [...completedUsage, turnUsage]
          const combined = combineCallRecords(records, sumCallUsage(records.map(record => record.usage)))!
          if (!combined.usage) continue
          const details = { ...combined.usage.details }
          const complete = records.every(record => record.usage?.inputTokens !== undefined && record.usage.outputTokens !== undefined)
          for (const key of ["cachedInputTokens", "reasoningOutputTokens"]) {
            if (!complete || records.some(record => typeof record.usage?.details?.[key] !== "number")) delete details[key]
          }
          for (const group of ["inputTokenDetails", "outputTokenDetails"] as const) {
            if (!combined.usage[group]) continue
            const counts = { ...combined.usage[group] }
            combined.usage[group] = counts
            for (const key of Object.keys(counts)) {
              if (records.some(record => record.usage?.[group]?.[key] === undefined)) delete counts[key]
            }
          }
          if (!complete || records.some(record => record.usage?.totalTokens === undefined || record.usage.details?.usageStatus === "partial")) details.usageStatus = "partial"
          if (records.some(record => record.usage?.details?.hasSubagents)) details.hasSubagents = true
          const usage = complete ? combined.usage : { totalTokens: combined.usage.totalTokens }
          event.usageRecord = { ...combined, usage: { ...usage, details } }
        }
        if (!auxiliary) rememberProviderUsage(context.context, event.usageRecord)
      }
      const failure = normalized.find(event => event.type === "error" && !event.recoverable)
      if (failure?.type === "error") {
        state.caught = chatgptExpiry ? chatgptProviderError(JSON.stringify(current.value), isChatGPTGateway(options.gateway) ? options.gateway.connection : undefined) ?? agentDiagnostics.AGENT_R1023() : agentDiagnostics.AGENT_R0726({ message: failure.error })
        if (chatgptExpiry) failure.error = state.caught instanceof Error ? state.caught.message : "ChatGPT plan inference failed."
        if (state.codexCredentialHome?.scope && /spend.?cap|spend(ing)? limit|budget.*exceed|quota.*exhaust/i.test(failure.error)) {
          if (recentProviderQuotaFailures.size >= 128) recentProviderQuotaFailures.clear()
          recentProviderQuotaFailures.set(state.codexCredentialHome.scope, { message: failure.error, expiresAt: Date.now() + 30_000 })
        }
      }
      if (current.value.type === "exit") {
        const { failed, reason } = current.value
        const cause = failed && reason ? agentDiagnostics.AGENT_R0726({ message: reason }) : undefined
        state.caught = agentDiagnostics.AGENT_R0721({ cause, message: `[vitehub] Provider Agent Driver session exited before the turn completed${reason ? `: ${reason}` : "."}` })
      }
      if (current.value.type === "terminal" && current.value.outcome === "aborted") {
        state.caught = effectiveSignal?.aborted
          ? effectiveSignal.reason ?? new DOMException("[vitehub] Provider Agent Driver invocation aborted.", "AbortError")
          : agentDiagnostics.AGENT_R0722({ message: `[vitehub] Provider Agent Driver turn aborted${current.value.reason ? `: ${current.value.reason}` : "."}` })
        if (effectiveSignal?.aborted) {
          for (const event of normalized) {
            if (event.type === "usage") yield event
          }
          throw state.caught
        }
      }
      while (pendingToolEvents.length) yield pendingToolEvents.shift()!
      if (current.value.type === "terminal" && !state.caught) {
        state.pendingResumeCursor = session.cursor
        drainingSteering = true
        let timeout: ReturnType<typeof setTimeout> | undefined
        try {
          const drainResult = await Promise.race([
            Promise.all(pendingSteering).then(() => "drained" as const),
            new Promise<"timeout">(resolve => timeout = setTimeout(() => resolve("timeout"), providerCleanupTimeoutMs)),
            waitForAbort(),
          ])
          if (drainResult === "timeout") {
            state.caught = agentDiagnostics.AGENT_R0723({ message: "[vitehub] Provider Agent steering did not settle before cleanup timed out." })
          }
        }
        finally {
          acceptingSteering = false
          if (timeout) clearTimeout(timeout)
        }
        while (pendingToolEvents.length) yield pendingToolEvents.shift()!
      }
      if (chatgptExpiry && state.caught) throw state.caught
      const continuation = current.value.type === "terminal" && current.value.outcome === "completed" && !state.caught ? await plugins?.stop() : undefined
      if (current.value.type === "terminal") {
        effectiveSignal?.throwIfAborted()
        state.completed = !continuation && !state.caught
        if (state.completed) yield* pendingAnswer
        pendingAnswer.length = 0
      }
      for (const event of normalized) {
        if (started.hasStop && event.type === "text-delta" && event.phase !== "commentary") {
          if (!pendingAnswer.length) yield { type: "text-delta", text: "" }
          pendingAnswer.push(event)
        }
        else if (!continuation || event.type !== "finish") yield event
      }
      if (state.caught) throw state.caught
      if (continuation) {
        completedUsage.push(turnUsage ?? { model: options.model, provider: options.provider })
        const baseline = usageAccumulator.cumulativeBaseline
        const measured = turnUsage?.usage?.totalTokens
        const snapshot = usageAccumulator.previousTotalProcessedTokens
        const nextBaseline = baseline !== undefined && measured !== undefined
          ? Math.max(snapshot ?? 0, baseline + measured)
          : snapshot
        usageAccumulator = newAccumulator(nextBaseline)
        turnUsage = undefined
        state.completed = false
        await events.return?.()
        turn = await startTurn({ text: continuation.join("\n\n") })
        events = turn.events[Symbol.asyncIterator]()
        acceptingSteering = true
        drainingSteering = false
      }
      else if (current.value.type === "terminal") break
      nextEvent = events.next()
    }
  }
  catch (error) {
    if (pluginDiagnostics.AGENT_PLUGIN_PROMPT_DENIED.is(error)) {
      state.caught = error
      throw error
    }
    const launchFailure = await providerLaunchFailure(
      state.providerLaunchDiagnosticPath,
      state.providerRuntimeEnvironment,
      state.providerLaunchSecretEnvironmentKeys,
      state.providerLaunchDiagnosticSecrets,
      error,
    )
    state.caught = (chatgptExpiry ? chatgptProviderError(error, isChatGPTGateway(options.gateway) ? options.gateway.connection : undefined) : undefined) ?? launchFailure ?? error
    throw state.caught
  }
  finally {
    if (state.chatgptExpiryTimer) clearTimeout(state.chatgptExpiryTimer)
    acceptingSteering = false
    unregister?.()
    state.clearActiveSandbox?.()
    state.clearActiveWorkspaceCommands?.()
    state.clearActiveWorkspaceFiles?.()
    if (abort) effectiveSignal?.removeEventListener("abort", abort)
    const recoverable = await finishProviderRun(state)
    if (recoverable) yield recoverable
  }
}

interface ProviderDriverRun extends ProviderRunState {
  chatgptExpiryTimer?: ReturnType<typeof setTimeout>
  clearActiveSandbox?: () => void
  clearActiveWorkspaceCommands?: () => void
  clearActiveWorkspaceFiles?: () => void
  providerLaunchDiagnosticPath?: string
  providerLaunchSecretEnvironmentKeys: readonly string[]
  providerLaunchDiagnosticSecrets: readonly string[]
  providerRuntimeEnvironment?: Record<string, string>
}

async function startProviderDriver<
  CALL_OPTIONS,
  TRuntimeConfig extends AgentRuntimeConfig,
>(state: ProviderDriverRun, input: {
  auxiliary: boolean
  capabilityApprovalIds: Set<string>
  capabilityApprovals: Map<string, (approved: boolean) => boolean>
  chatgptExpiry: AbortController | undefined
  context: AgentAdapterRunContext<CALL_OPTIONS, TRuntimeConfig>
  emitToolEvent: (event: StreamEvent) => void
  emulated: boolean
  keyAttempt: GatewayKeyAttempt | undefined
  options: ProviderAgentAdapterOptions<TRuntimeConfig, CALL_OPTIONS>
  resumeInstructions: string | undefined
  sessionLog: ProviderSessionLog | undefined
  threadId: string
}) {
  const { auxiliary, capabilityApprovalIds, capabilityApprovals, chatgptExpiry, context, emitToolEvent, emulated, keyAttempt, options, sessionLog, threadId } = input
  const isolated = options.provider === "codex" && options.isolated
  if (isolated && !options.sandbox && process.platform === "win32") throw agentDiagnostics.AGENT_CODEX_ISOLATION_WINDOWS()
  let { resumeInstructions } = input
  const { activeWorkspaceCommands, effectiveSignal, generatedProviderFiles, launchRoot, ownsRoot, preservesProviderSession, providerPass, root, sessionKey, temporaryRoot } = state
  const toolchainPath: string[] = []
  let workspaceCommandCwd = "/workspace"
  let sourceProvenance: ProviderSourceProvenance[] = []
  const providerSandboxHomeFiles: Record<string, string | Uint8Array> = {}
  let claudeSandboxPromptFile: string | undefined
  let chatgptCommandEnvironment: Record<string, string> | undefined
  const workspaceCommandEnvironment = (environment: Record<string, string> | undefined) => {
    const base = chatgptCommandEnvironment ?? state.providerRuntimeEnvironment
    return workspaceBrowserEnvironment(
      browserRuntimeEnvironment(context.context),
      base ? { ...base, ...environment, ...(chatgptExpiry ? { [chatgptTokenEnvironment]: "", VITEHUB_MCP_BEARER_TOKEN: "" } : {}) } : environment,
    )
  }
  let claudePromptFile: string | undefined
  let providerSkillDirectory: string | undefined
  effectiveSignal?.throwIfAborted()
  const preparedWorkspace = await waitForProviderOperation(
    prepareWorkspace(context, root, !ownsRoot, toolchainPath),
    effectiveSignal,
    async (lateWorkspace) => {
      try {
        await lateWorkspace?.session?.close()
      }
      finally {
        await cleanupRoot(state)
      }
    },
    cleanup => deferWorkspaceSessionCleanup(state, cleanup),
    () => cleanupRoot(state),
  )
  state.workspaceSession = preparedWorkspace?.session
  sourceProvenance = preparedWorkspace?.provenance || []
  if (preparedWorkspace?.projectRoot) {
    state.providerCwd = preparedWorkspace.projectRoot
    const mount = relative(root, preparedWorkspace.projectRoot).replace(/\\/g, "/")
    if (mount && !mount.startsWith("..") && mount !== ".") workspaceCommandCwd = `/workspace/${mount}`
  }
  if (options.toolchain !== undefined && !options.sandbox && !auxiliary) {
    // SAFETY: The split specifier keeps @vite-hub/sandbox optional for bundlers. It resolves to the toolchain module.
    const { prepareHostToolchain } = await import("@vite-hub/" + "sandbox/internal/toolchain") as typeof import("@vite-hub/sandbox/internal/toolchain")
    const toolchain = await waitForProviderOperation(
      prepareHostToolchain(options.toolchain, preparedWorkspace?.projectRoot ?? root, { abortSignal: effectiveSignal }),
      effectiveSignal,
    )
    toolchainPath.push(...toolchain.bin)
  }
  if (state.workspaceSession) {
    state.clearActiveWorkspaceFiles = setActiveAgentWorkspaceFiles(context.context, {
      async readFile(path) {
        try {
          return { active: true, body: await state.workspaceSession!.readFile(path, { encoding: "binary" }) }
        }
        catch {
          return { active: true, body: undefined }
        }
      },
    })
    state.clearActiveWorkspaceCommands = setActiveAgentWorkspaceCommands(context.context, (command, args, execOptions) => {
      const environment = workspaceCommandEnvironment(execOptions?.env)
      const execution = state.workspaceSession!.exec(command, args, {
        ...execOptions,
        ...(execOptions?.cwd === undefined && workspaceCommandCwd !== "/workspace" ? { cwd: workspaceCommandCwd } : {}),
        ...(environment ? { env: environment } : {}),
      })
      activeWorkspaceCommands.add(execution)
      void execution.finally(() => activeWorkspaceCommands.delete(execution)).catch(() => undefined)
      return execution
    })
  }
  else if (!ownsRoot && context.workspace) {
    state.clearActiveWorkspaceCommands = setActiveAgentWorkspaceCommands(context.context, async (command, args, execOptions) => {
      const requested = execOptions?.cwd || "/workspace"
      const suffix = requested.replace(/^\/workspace(?:\/|$)/, "")
      const cwd = resolve(root, suffix)
      if (cwd !== root && !cwd.startsWith(`${root}/`)) throw agentDiagnostics.AGENT_WORKSPACE_COMMAND_CWD_OUTSIDE()
      const { signal: abortSignal, ...hostOptions } = execOptions || {}
      const environment = workspaceCommandEnvironment(execOptions?.env)
      const execution = localWorkspaceHost({ path: [browserRuntimeEnvironment(context.context)?.PATH, ...toolchainPath].filter((entry): entry is string => Boolean(entry)) }).exec(command, args, {
        ...hostOptions,
        ...(environment ? { env: environment } : {}),
        cwd: execOptions?.cwd === undefined ? state.providerCwd : cwd,
        signal: abortSignal,
      }).then(result => ({
        command,
        args: args || [],
        exitCode: result.code,
        stdout: result.stdout,
        stderr: result.stderr,
      }))
      activeWorkspaceCommands.add(execution)
      void execution.finally(() => activeWorkspaceCommands.delete(execution)).catch(() => undefined)
      return execution
    })
  }
  effectiveSignal?.throwIfAborted()
  state.codexCredentialHome = emulated ? undefined : await waitForProviderOperation(
    prepareCodexCredentialHome(options, context),
    effectiveSignal,
    async (home) => {
      state.codexCredentialHome = home
      try {
        await releaseCodexCredentialHome(state)
      }
      catch {
        await releaseCodexCredentialHome(state)
      }
    },
    cleanup => observeLateCleanup(state, cleanup),
  )
  const resolverContext: AgentProviderCredentialContext<TRuntimeConfig> = {
    ...providerMetadataContext(context),
    abortSignal: effectiveSignal,
    purpose: "invocation",
  }
  const githubScope = forgeGitScope(context.context, context.workspaceDefinition)
  const githubEnvironment = auxiliary || !readForgeAccess(context.runtime)
    ? undefined
    : await waitForProviderOperation(
        forgeGitEnvironment(resolverContext, context.runtime, githubScope, effectiveSignal),
        effectiveSignal,
      )
  const configuredEnvironmentOverrides = options.env === undefined
    ? undefined
    : normalizedProviderEnvironment(await waitForProviderOperation(
        Promise.resolve(resolveRuntimeValue(options.env, resolverContext)),
        effectiveSignal,
      ))
  let emulatedCodexHome: string | undefined
  let gateway: ResolvedAgentDriverGateway | undefined
  const isolatedHome = options.provider === "codex" && options.isolated && temporaryRoot ? join(temporaryRoot.root, "home") : undefined
  const isolatedCodexHome = isolatedHome && !state.codexCredentialHome && configuredEnvironmentOverrides?.CODEX_HOME === undefined && options.providerSettings?.homePath === undefined
    ? join(isolatedHome, ".codex")
    : undefined
  if (isolatedHome) await mkdir(isolatedCodexHome ?? isolatedHome, { mode: 0o700, recursive: true })
  if (emulated) {
    if (!temporaryRoot) throw agentDiagnostics.AGENT_MODELS_EMULATE_SANDBOX_UNSUPPORTED()
    emulatedCodexHome = join(temporaryRoot.root, "codex-home")
    await mkdir(emulatedCodexHome, { mode: 0o700 })
    gateway = await waitForProviderOperation(emulatedCodexGateway(resolverContext, { cwd: state.providerCwd, root: temporaryRoot.root }), effectiveSignal)
  }
  else if (options.gateway !== undefined) {
    gateway = keyAttempt?.gateway ?? await waitForProviderOperation(resolveAgentDriverGateway(options.gateway, options.provider, resolverContext, { ...options, avoidApiKey: keyAttempt?.avoid }), effectiveSignal)
    if (keyAttempt && gateway.pooledApiKey) {
      if (gateway.pooledApiKey === keyAttempt.avoid) throw keyAttempt.previous
      keyAttempt.gateway = gateway
    }
    if (gateway.home) {
      if (!temporaryRoot) throw agentDiagnostics.AGENT_R0976({ message: `[vitehub] ${providerHarnessProfile(options.provider).displayName} reads its gateway configuration from a folder, which a Sandbox run cannot receive yet. Run the Agent without a Sandbox, or sign in inside the Sandbox and remove driver.gateway.` })
      gateway = await materializeAgentDriverGatewayHome(gateway, join(temporaryRoot.root, "gateway-home"))
    }
  }
  if (gateway?.chatgpt && chatgptExpiry) {
    const expire = () => chatgptExpiry.abort(agentDiagnostics.AGENT_R1024())
    const remaining = gateway.chatgpt.expiresAt - Date.now()
    if (remaining <= 0) expire()
    else state.chatgptExpiryTimer = setTimeout(expire, Math.min(remaining, 2_147_483_647))
    effectiveSignal?.throwIfAborted()
  }
  if (gateway?.chatgpt) {
    state.chatgptTransport = await waitForProviderOperation(
      startChatGPTTransport(gateway.chatgpt, effectiveSignal),
      effectiveSignal,
      transport => transport.close(),
      cleanup => observeLateCleanup(state, cleanup),
    )
    gateway = {
      ...gateway,
      environment: { [chatgptTokenEnvironment]: "" },
      launchArgs: chatgptCodexLaunchArgs(state.chatgptTransport.url),
    }
  }
  const providerEnvironmentOverrides = withAgentDriverGatewayEnvironment(gateway, githubEnvironment
    ? { ...githubEnvironment, ...configuredEnvironmentOverrides }
    : configuredEnvironmentOverrides, { auxiliary: auxiliary || emulated })
  if (state.codexCredentialHome && providerEnvironmentOverrides?.CODEX_HOME !== undefined) {
    throw agentDiagnostics.AGENT_R0713({ message: "[vitehub] driver.credentials owns CODEX_HOME and cannot be combined with resolved driver.env.CODEX_HOME." })
  }
  if (options.provider === "codex" && (options.reasoningEffort !== undefined || options.reasoningSummary !== undefined)
    && providerEnvironmentOverrides?.[codexLaunchArgsEnv] !== undefined) {
    throw agentDiagnostics.AGENT_R0714({ message: "[vitehub] Codex reasoning options cannot be combined with resolved driver.env.VITEHUB_CODEX_LAUNCH_ARGS." })
  }
  if (options.sessionStorePath !== undefined && (typeof options.sessionStorePath !== "string" || !options.sessionStorePath.trim())) {
    throw agentDiagnostics.AGENT_R0715({ message: "[vitehub] driver.sessionStorePath must be a non-empty string." })
  }
  state.sessionStore = options.sessionStorePath && preservesProviderSession && sessionKey
    ? await waitForProviderOperation(openProviderSessionStore(options.sessionStorePath, sessionKey, options.provider), effectiveSignal)
    : undefined
  const durableResumeState = state.sessionStore
    ? await waitForProviderOperation(
        state.sessionStore.consume(context.runtime.run?.messageId),
        effectiveSignal,
        () => undefined,
        cleanup => deferSessionConsume(state, cleanup),
      )
    : undefined
  let resumeCursor = state.pendingResumeCursor ?? durableResumeState?.cursor
  if (state.pendingResumeCursor === undefined && durableResumeState !== undefined) {
    state.pendingResumeCursor = durableResumeState.cursor
    resumeInstructions = durableResumeState.instructions
  }
  const providerExecutable = options.providerSettings?.binaryPath ?? resolveInstalledProviderExecutable(options.provider)
  if (gateway?.chatgpt && !providerExecutable) throw agentDiagnostics.AGENT_R1026()
  const providerCommand = providerExecutable === undefined || (typeof providerExecutable === "string" && !providerExecutable.trim())
    ? providerHarnessProfile(options.provider).command
    : providerExecutable
  const capabilityEnvironment = auxiliary ? undefined : browserRuntimeEnvironment(context.context)
  if (options.sandbox) assertProviderSandboxInvocation(options.sandbox, context, Boolean(capabilityEnvironment?.PATH))
  if (options.launch !== undefined && capabilityEnvironment?.PATH) {
    throw agentDiagnostics.AGENT_BROWSER_MANAGED_WITH_LAUNCH({ explicit: false })
  }
  state.providerRuntimeEnvironment = providerEnvironment({
    ...(!state.codexCredentialHome ? inheritedHomeEnvironment(options.provider) : {}),
    ...(isolatedHome ? { HOME: isolatedHome } : {}),
    ...(isolatedCodexHome ? { CODEX_HOME: isolatedCodexHome } : {}),
    ...(temporaryRoot ? { TEMP: temporaryRoot.path, TMP: temporaryRoot.path, TMPDIR: temporaryRoot.path } : {}),
    ...providerEnvironmentOverrides,
    ...capabilityEnvironment,
    VITEHUB_BROWSER_ACTIVE: capabilityEnvironment?.VITEHUB_BROWSER_ACTIVE || "0",
    ...(providerPass ? { [providerPassEnvironmentKey]: providerPass } : {}),
    ...(capabilityEnvironment?.LD_LIBRARY_PATH
      ? { LD_LIBRARY_PATH: [capabilityEnvironment.LD_LIBRARY_PATH, providerEnvironmentOverrides?.LD_LIBRARY_PATH].filter(Boolean).join(delimiter) }
      : {}),
    ...(capabilityEnvironment?.PATH || toolchainPath.length
      ? { PATH: `${[capabilityEnvironment?.PATH, ...toolchainPath].filter(Boolean).join(delimiter)}${delimiter}${providerEnvironmentOverrides?.PATH || process.env.PATH || ""}` }
      : {}),
  })
  if (options.provider === "antigravity" && options.launch === undefined) preserveAntigravityInstallPath(state.providerRuntimeEnvironment)
  let claudePluginArgs: string | undefined
  if (options.provider === "claude-code" && options.plugins?.length) {
    if (!temporaryRoot) throw agentDiagnostics.AGENT_PLUGIN_DRIVER_UNSUPPORTED({ driver: "claudeCodeDriver", problem: "the Agent runs Claude Code in a Sandbox." })
    if (providerEnvironmentOverrides?.CLAUDE_CONFIG_DIR !== undefined) throw agentDiagnostics.AGENT_PLUGIN_DRIVER_UNSUPPORTED({ driver: "claudeCodeDriver", problem: "driver.env sets CLAUDE_CONFIG_DIR." })
    const loaded = getLoadedPlugins(context.context)
    const plugins = auxiliary ? [] : options.plugins.map((key) => {
      const plugin = loaded.find(candidate => candidate.key === key)
      if (!plugin) throw agentDiagnostics.AGENT_PLUGIN_DRIVER_UNKNOWN({ driver: "claudeCodeDriver", plugin: key })
      return plugin
    })
    const callerArgs = options.providerSettings?.launchArgs
    const staged = await stageClaudePlugins(plugins, join(temporaryRoot.root, "claude-plugins"), claudePluginLaunchTokens(callerArgs, options.launch), state.providerRuntimeEnvironment.CLAUDE_CODE_PLUGIN_DIRS)
    state.providerRuntimeEnvironment.CLAUDE_CONFIG_DIR = staged.configDir
    claudePluginArgs = staged.launchArgs
  }
  if (emulatedCodexHome) state.providerRuntimeEnvironment.CODEX_HOME = emulatedCodexHome
  const hooks = auxiliary ? undefined : getPluginHooks(context.context)
  const plugins = hooks && openPluginHookTurn(hooks, {
    nativePlugins: options.plugins,
    cwd: state.providerCwd,
    newSession: !context.messages.some(message => message.role === "assistant"),
    sessionId: pluginHookSessionId(context),
    signal: effectiveSignal,
  })
  const providerAgentTools = withPluginToolHooks(
    withAgentToolExecutionBudget(context.tools ?? {}, context.executionBudget),
    plugins,
    effectiveSignal,
    (output, added) => [toolText(output), ...added].join("\n\n"),
  )
  const toolNames = Object.keys(providerAgentTools)
  const nativeUnattendedTools = options.provider === "codex" && options.permissions === "allow-edits-unattended" && toolNames.length > 0
  if (nativeUnattendedTools) {
    state.toolServer = await waitForProviderOperation(
      startToolServer(providerAgentTools, effectiveSignal, emitToolEvent, capabilityApprovals, capabilityApprovalIds),
      effectiveSignal,
      lateToolServer => lateToolServer.close(),
      cleanup => observeLateCleanup(state, cleanup),
    )
    if (!gateway?.chatgpt) state.providerRuntimeEnvironment.VITEHUB_MCP_BEARER_TOKEN = state.toolServer.mcp.authorizationHeader.slice("Bearer ".length)
  }
  let providerLauncher: string | undefined
  let chatgptHome: string | undefined
  if (gateway?.chatgpt) {
    if (!launchRoot || typeof providerCommand !== "string") throw agentDiagnostics.AGENT_R1015()
    state.providerRuntimeEnvironment.VITEHUB_MCP_BEARER_TOKEN = ""
    chatgptCommandEnvironment = { ...state.providerRuntimeEnvironment, [chatgptTokenEnvironment]: "" }
    chatgptHome = join(launchRoot, "codex-home")
    await mkdir(chatgptHome, { mode: 0o700 })
    state.providerRuntimeEnvironment.CODEX_HOME = chatgptHome
    state.providerRuntimeEnvironment = Object.fromEntries(Object.entries(state.providerRuntimeEnvironment).filter(([key]) => chatgptLaunchEnvironmentKeys.has(key)))
    state.providerRuntimeEnvironment.PATH = (process.env.PATH ?? "").split(delimiter).filter(Boolean).map(entry => resolve(entry)).join(delimiter)
    delete state.providerRuntimeEnvironment.PATHEXT
    if (process.env.PATHEXT !== undefined) state.providerRuntimeEnvironment.PATHEXT = process.env.PATHEXT
    state.providerLaunchSecretEnvironmentKeys = providerSecretEnvironmentKeys(providerEnvironmentOverrides, [chatgptTokenEnvironment, "VITEHUB_MCP_BEARER_TOKEN"])
    const launcher = await materializeProviderLauncher(options.provider, launchRoot, { command: process.execPath, args: [providerCommand] }, state.providerLaunchSecretEnvironmentKeys, [], state.providerCwd, undefined, gateway.chatgpt.clientInfo, [...Object.keys(state.providerRuntimeEnvironment), "VITEHUB_MCP_BEARER_TOKEN"])
    providerLauncher = launcher.path
    state.providerLaunchDiagnosticPath = launcher.diagnosticPath
  }
  if (options.launch !== undefined) {
    if (typeof providerCommand !== "string") {
      throw agentDiagnostics.AGENT_R0716({ message: "[vitehub] driver.providerSettings.binaryPath must be a string." })
    }
    const requiredEnvironment = Object.freeze([
      "VITEHUB_BROWSER_ACTIVE",
      ...(state.codexCredentialHome || emulatedCodexHome || isolatedCodexHome ? ["CODEX_HOME"] : []),
      ...(isolatedHome ? ["HOME"] : []),
      ...(toolNames.length ? ["VITEHUB_MCP_BEARER_TOKEN"] : []),
      ...Object.keys(gateway?.environment || {}),
    ])
    state.providerLaunchSecretEnvironmentKeys = providerSecretEnvironmentKeys(providerEnvironmentOverrides, requiredEnvironment)
    const launchContext: AgentProviderLaunchContext<TRuntimeConfig> = {
      ...resolverContext,
      command: providerCommand,
      providerCommand,
      cwd: state.providerCwd,
      environment: Object.freeze({ ...state.providerRuntimeEnvironment }),
      requiredEnvironment,
    }
    const launch = normalizedProviderLaunch(await waitForProviderOperation(
      Promise.resolve(resolveRuntimeValue(options.launch, launchContext)),
      effectiveSignal,
    ))
    if (launch.prepare) await waitForProviderOperation(Promise.resolve(launch.prepare({ abortSignal: effectiveSignal })), effectiveSignal)
    effectiveSignal?.throwIfAborted()
    state.providerLaunchDiagnosticSecrets = providerLaunchSecretValues(launch)
    state.onProviderExit = launch.onExit
    invariant(launchRoot, "the Provider Agent Driver creates launchRoot whenever driver.launch is set")
    const materializedLauncher = await waitForProviderOperation(
      materializeProviderLauncher(options.provider, launchRoot, launch, state.providerLaunchSecretEnvironmentKeys, state.providerLaunchDiagnosticSecrets, state.providerCwd),
      effectiveSignal,
    )
    providerLauncher = materializedLauncher.path
    state.providerLaunchDiagnosticPath = materializedLauncher.diagnosticPath
  }
  let pullRequestRoot = preparedWorkspace?.pullRequestRoot === true
    || (!ownsRoot && Boolean(await lstat(join(root, ".git")).catch(() => undefined)))
  if (!pullRequestRoot && state.workspaceSession && !preparedWorkspace?.projectRoot) {
    const expected = await waitForProviderOperation(
      preparedProviderCheckoutHead(root),
      effectiveSignal,
    )
    if (expected) {
      const head = await waitForProviderOperation(
        state.workspaceSession.exec("git", ["rev-parse", "--verify", "HEAD"], { signal: effectiveSignal }),
        effectiveSignal,
      )
      if (head.exitCode !== 0 || head.stdout.trim() !== expected) throw agentDiagnostics.AGENT_PROVIDER_CHECKOUT_HEAD_CHANGED()
      pullRequestRoot = true
    }
  }
  let instructions = await waitForProviderOperation(resolveInstructions(options, context), effectiveSignal)
  let materializeInstructions = Boolean(instructions)
  let turnInstructions: string | undefined
  if (!instructions && options.provider === "claude-code") {
    const nativeInstructions = await readFile(join(state.providerCwd, providerHarnessProfile(options.provider).instructionFile), "utf8").catch(() => undefined)
    if (nativeInstructions !== undefined) instructions = nativeInstructions
    else {
      instructions = await readFile(join(state.providerCwd, "AGENTS.md"), "utf8").catch(() => undefined)
      materializeInstructions = Boolean(instructions)
    }
  }
  const preserveNativeInstructions = !materializeInstructions
  const provenanceInstructions = sourceProvenanceInstructions(sourceProvenance)
  if (!instructions && provenanceInstructions && options.provider !== "claude-code") {
    instructions = await readFile(join(state.providerCwd, providerHarnessProfile(options.provider).instructionFile), "utf8").catch(() => undefined)
  }
  if (provenanceInstructions) {
    instructions = [instructions, provenanceInstructions].filter(Boolean).join("\n\n")
    materializeInstructions = true
  }
  const unmergedInstructions = instructions && materializeInstructions && !options.sandbox && (pullRequestRoot || preparedWorkspace?.projectRoot)
    ? await unmergedProviderGitFiles(state.providerCwd)
    : new Set<string>()
  const generatedCodexInstructionsArg = instructions === undefined
    ? undefined
    : codexDeveloperInstructionsArg(instructions)
  const hasCallerDeveloperInstructions = [options.providerSettings?.launchArgs, state.providerRuntimeEnvironment[codexLaunchArgsEnv]]
    .some(args => typeof args === "string" && args.includes("developer_instructions")
      && !(auxiliary && args.includes(generatedCodexInstructionsArg ?? "\u0000")))
  const codexDeveloperInstructions = options.provider === "codex"
    && instructions
    && materializeInstructions
    && !preserveNativeInstructions
    && Buffer.byteLength(instructions) <= codexDeveloperInstructionsMaxBytes
    && (auxiliary || state.providerRuntimeEnvironment[codexLaunchArgsEnv] === undefined)
    && !hasCallerDeveloperInstructions
    ? instructions
    : undefined
  const effectiveCodexInstructions = options.provider === "codex" ? (codexDeveloperInstructions ?? instructions) : undefined
  if (options.provider === "codex") {
    const fallbackInstructions = effectiveCodexInstructions ?? await readFile(join(state.providerCwd, "AGENTS.md"), "utf8").catch(() => "")
    let digestInput = codexDeveloperInstructions === undefined
      ? JSON.stringify([fallbackInstructions, options.providerSettings?.launchArgs, state.providerRuntimeEnvironment?.[codexLaunchArgsEnv]])
      : codexDeveloperInstructions
    if (unmergedInstructions.has("AGENTS.md")) {
      const nativeInstructions = await Promise.all(["AGENTS.md", "AGENTS.override.md"].map(name =>
        readFile(join(state.providerCwd, name), "utf8").catch(() => null)))
      digestInput = JSON.stringify([digestInput, nativeInstructions])
    }
    state.developerInstructionsDigest = createHash("sha256").update(digestInput).digest("hex")
  }
  if (resumeCursor !== undefined && ((state.developerInstructionsDigest === undefined) !== (resumeInstructions === undefined)
    || (state.developerInstructionsDigest !== undefined
      && resumeInstructions !== state.developerInstructionsDigest))) {
    resumeCursor = undefined
    state.pendingResumeCursor = undefined
  }
  if (!isAuxiliaryAgentAdapterContext(context) && hasAgentTelemetryConfiguration(context.context)) {
    const inspectedTools = inspectAgentTools(context.tools)
    const workspace = getAgentTelemetryConfiguration(context.context)?.source.workspace
    const revision = preparedWorkspace?.pullRequestCheckout ? undefined : state.workspaceSession?.revision
    const head = revision && context.workspace ? await observeAgentWorkspaceRevision(context.workspace) : undefined
    await updateAgentTelemetryConfiguration(context.context, {
      ...(workspace && revision ? { workspace: { ...workspace, revision, ...(head?.id === revision ? { ref: head.ref } : {}) } } : {}),
      driver: {
        ...(options.model || emulated
          ? { model: { ...(emulated ? { gateway: emulatedGateway } : {}), ...(options.model ? { id: options.model } : {}), provider: options.provider } }
          : {}),
        provider: options.provider,
      },
      ...(instructions ? { instructions: [instructions] } : {}),
      ...(inspectedTools ? { tools: inspectedTools } : {}),
    })
  }
  if (instructions && materializeInstructions && options.sandbox) {
    if (options.provider === "claude-code") {
      claudeSandboxPromptFile = ".claude/vitehub-system-prompt.md"
      providerSandboxHomeFiles[claudeSandboxPromptFile] = instructions
    }
    else if (codexDeveloperInstructions === undefined) {
      const { homeInstructionFile } = providerHarnessProfile(options.provider)
      if (homeInstructionFile) providerSandboxHomeFiles[homeInstructionFile] = instructions
      else turnInstructions = instructions
    }
  }
  else if (instructions && materializeInstructions) {
    const promptFileInstructions = options.provider === "claude-code" && preserveNativeInstructions && provenanceInstructions
      ? provenanceInstructions
      : instructions
    if (options.provider === "claude-code") {
      if (!preserveNativeInstructions && !unmergedInstructions.has("CLAUDE.md")) {
        generatedProviderFiles.push(await materializeGeneratedProviderFile(state.providerCwd, join(state.providerCwd, "CLAUDE.md"), ""))
      }
      claudePromptFile = join(state.providerCwd, ".claude", "vitehub-system-prompt.md")
      generatedProviderFiles.push(await materializeGeneratedProviderFile(state.providerCwd, claudePromptFile, promptFileInstructions))
    } else if (unmergedInstructions.has(providerHarnessProfile(options.provider).instructionFile)) {
      if (codexDeveloperInstructions === undefined) turnInstructions = instructions
    } else {
      const generated = await materializeGeneratedProviderFile(state.providerCwd, join(state.providerCwd, providerHarnessProfile(options.provider).instructionFile), codexDeveloperInstructions === undefined ? instructions : "")
      if (preserveNativeInstructions && provenanceInstructions && generated.content !== undefined) {
        generated.appendedContent = `${generated.content.length ? "\n\n" : ""}${provenanceInstructions}`
      }
      generatedProviderFiles.push(generated)
    }
  }
  const privateHome = gateway?.home ? gateway.environment[gateway.home.env] : undefined
  const colocated = context.context.get(colocatedAgentSkillsContextKey)
  const providerSkills = await selectProviderSkills({
    colocated: ownsRoot ? colocated : { ...inlineSourceSkills(context.workspaceDefinition?.sources), ...(isRuntimeRecord(colocated) ? colocated : {}) },
    cwd: state.providerCwd,
    privateHome: privateHome !== undefined,
    provider: options.provider,
    signal: effectiveSignal,
    sources: sourceSkillMounts(context.workspaceDefinition?.sources),
    workspaceRoot: root,
  })
  if (privateHome !== undefined && providerHarnessProfile(options.provider).skills?.extra.kind === "private-home") await materializeProviderSkills(providerSkills, options.provider, privateHome)
  else if (options.sandbox) await addProviderSandboxSkills(providerSkills, options.provider, providerSandboxHomeFiles)
  else if (temporaryRoot) providerSkillDirectory = await materializeProviderSkills(providerSkills, options.provider, join(temporaryRoot.root, "skills"))
  if (pullRequestRoot || preparedWorkspace?.projectRoot) {
    state.restoreGeneratedGitMetadata = await protectGeneratedProviderGitFiles(state.providerCwd, generatedProviderFiles.map(file => file.path))
  }
  if (state.workspaceSession && !pullRequestRoot) {
    await state.workspaceSession.exec("git", ["add", "-A"], { signal: effectiveSignal })
    await state.workspaceSession.exec("git", ["-c", "user.name=ViteHub", "-c", "user.email=vitehub@localhost", "commit", "--allow-empty", "-qm", "vitehub provider baseline"], { signal: effectiveSignal })
  }
  if (options.sandbox) {
    invariant(launchRoot, "the Provider Agent Driver creates launchRoot whenever the Agent has a sandbox")
    const configuredCommand = options.providerSettings?.binaryPath
    if (configuredCommand !== undefined && typeof configuredCommand !== "string") {
      throw agentDiagnostics.AGENT_R0716({ message: "[vitehub] driver.providerSettings.binaryPath must be a string." })
    }
    const sandboxCommand = configuredCommand?.trim() || providerHarnessProfile(options.provider).command
    const sandboxContext: AgentRunCallbackContext<TRuntimeConfig, CALL_OPTIONS> = {
      ...providerMetadataContext(context),
      input: context.input,
      run: context.runtime.run,
    }
    state.providerSandbox = await waitForProviderOperation(
      openProviderSandbox({ command: sandboxCommand, context: sandboxContext, definition: options.sandbox, files: providerSandboxHomeFiles, signal: effectiveSignal }),
      effectiveSignal,
      lateSandbox => lateSandbox.session.close(),
      cleanup => observeLateCleanup(state, cleanup),
    )
    state.clearActiveSandbox = setActiveProviderSandbox(context.context, state.providerSandbox)
    if (claudeSandboxPromptFile) claudePromptFile = posix.join(state.providerSandbox.home, claudeSandboxPromptFile)
    const explicitEnvironment = Object.keys(providerEnvironmentOverrides || {})
    const preparedEnvironment = { ...state.providerRuntimeEnvironment }
    state.providerLaunchSecretEnvironmentKeys = providerSecretEnvironmentKeys(providerEnvironmentOverrides, toolNames.length ? ["VITEHUB_MCP_BEARER_TOKEN"] : [])
    state.providerLaunchDiagnosticPath = join(launchRoot, "sandbox-diagnostic.json")
    state.providerSandboxRelay = await startProviderSandboxRelay({
      sandbox: state.providerSandbox,
      command: sandboxCommand,
      diagnosticPath: state.providerLaunchDiagnosticPath,
      environment: received => providerSandboxEnvironment({ explicit: explicitEnvironment, host: process.env, prepared: preparedEnvironment, received }),
      filterArgs: options.provider === "claude-code" ? claudeSandboxArgs : undefined,
      launchRoot,
      localCwd: state.providerCwd,
      localRoot: root,
    })
    providerLauncher = state.providerSandboxRelay.launcher
  }
  const environmentLaunchArgs = state.providerRuntimeEnvironment[codexLaunchArgsEnv]
  const composeEnvironmentLaunchArgs = options.provider === "codex" && (auxiliary || emulated)
  const overrideLaunchArgs = isolated && !composeEnvironmentLaunchArgs && environmentLaunchArgs?.trim() ? environmentLaunchArgs : undefined
  const generatedLaunchArgs = options.provider === "codex"
    ? codexLaunchArgs(options)
    : options.provider === "claude-code" && options.reasoningEffort ? `--effort ${options.reasoningEffort}` : undefined
  const combinedLaunchArgs = [
    overrideLaunchArgs ?? options.providerSettings?.launchArgs,
    options.provider === "claude-code" && context.nativeStructuredOutput !== false ? claudeOutputSchemaArg(context.output) : undefined,
    ...(claudePromptFile ? [`--append-system-prompt-file ${JSON.stringify(claudePromptFile)}`] : []),
    claudePluginArgs,
    ...(providerSkillDirectory && providerHarnessProfile(options.provider).skills?.extra.kind === "added-directory" ? [`--add-dir ${JSON.stringify(providerSkillDirectory)}`] : []),
    composeEnvironmentLaunchArgs ? environmentLaunchArgs : undefined,
    generatedLaunchArgs,
    ...(codexDeveloperInstructions === undefined ? [] : [codexDeveloperInstructionsArg(codexDeveloperInstructions)]),
    gateway?.launchArgs,
    ...(gateway?.chatgpt ? [
      codexConfigArg("mcp_servers", "{}"),
      codexConfigArg("projects", `{${JSON.stringify(state.providerCwd)}={trust_level="untrusted"}}`),
      ...Object.entries({
        PATH: chatgptCommandEnvironment?.PATH ?? "",
        ...(capabilityEnvironment?.LD_LIBRARY_PATH ? { LD_LIBRARY_PATH: capabilityEnvironment.LD_LIBRARY_PATH } : {}),
        ...(capabilityEnvironment?.FONTCONFIG_PATH ? { FONTCONFIG_PATH: capabilityEnvironment.FONTCONFIG_PATH } : {}),
      }).map(([key, value]) => codexConfigArg(`shell_environment_policy.set.${key}`, JSON.stringify(value))),
    ] : []),
    ...(nativeUnattendedTools && !gateway?.chatgpt
      ? [
        ...(state.toolServer ? [`-c 'mcp_servers.vitehub-invocation.url=${JSON.stringify(state.toolServer.mcp.endpoint)}'`] : []),
        '-c \'mcp_servers.vitehub-invocation.bearer_token_env_var="VITEHUB_MCP_BEARER_TOKEN"\'',
        '-c \'shell_environment_policy.set.VITEHUB_MCP_BEARER_TOKEN=""\'',
        `-c ${shellQuote(`mcp_servers.vitehub-invocation.tools={${toolNames.map(name => `${JSON.stringify(name)}={approval_mode="approve"}`).join(",")}}`)}`,
      ]
      : []),
    ...(options.provider === "codex" && (options.launch !== undefined || capabilityEnvironment?.PATH || toolchainPath.length || providerEnvironmentOverrides?.PATH)
      ? ['-c "allow_login_shell=false"']
      : []),
    ...(state.codexCredentialHome ? ['-c "cli_auth_credentials_store=\\"file\\""'] : []),
  ].filter(Boolean).join(" ") || undefined
  const nativePlugins = isolated && !auxiliary && options.plugins?.length ? options.plugins : undefined
  const launchArgs = isolated ? withCodexIsolation(combinedLaunchArgs, { plugins: Boolean(nativePlugins) }) : combinedLaunchArgs
  if (nativePlugins) {
    if (!isolatedCodexHome || !temporaryRoot || emulatedCodexHome || gateway?.chatgpt || typeof providerCommand !== "string") throw pluginDiagnostics.AGENT_PLUGIN_CODEX_HOME_REQUIRED()
    const loaded = new Map(getLoadedPlugins(context.context).map(plugin => [plugin.key, plugin]))
    await installCodexPlugins({
      codex: driverCommand({ binaryPath: providerExecutable, commandPath: options.providerSettings?.commandPath }) ?? providerCommand,
      cwd: state.providerCwd,
      env: state.providerRuntimeEnvironment,
      home: isolatedCodexHome,
      signal: effectiveSignal,
      stage: join(temporaryRoot.root, "codex-plugins"),
      plugins: nativePlugins.map((key) => {
        const plugin = loaded.get(key)
        if (!plugin) throw pluginDiagnostics.AGENT_PLUGIN_CODEX_NOT_LOADED({ plugin: key })
        return plugin
      }),
    })
  }
  if (options.provider === "claude-code"
    && materializeInstructions
    && typeof options.providerSettings?.launchArgs === "string"
    && shellArgTokens(options.providerSettings.launchArgs).some(token => token === "--append-system-prompt-file" || token.startsWith("--append-system-prompt-file="))) {
    throw agentDiagnostics.AGENT_R0924({ message: "[vitehub] Claude launchArgs cannot include --append-system-prompt-file when instructions are materialized. Compose the caller prompt file contents into driver.instructions and remove the flag." })
  }
  if (environmentLaunchArgs !== undefined && (isolated || composeEnvironmentLaunchArgs) && launchArgs !== undefined) {
    state.providerRuntimeEnvironment[codexLaunchArgsEnv] = launchArgs
  }
  const settings = Object.fromEntries(Object.entries({
    ...options.providerSettings,
    binaryPath: providerLauncher || providerExecutable,
    ...(claudePluginArgs ? { homePath: state.providerRuntimeEnvironment.CLAUDE_CONFIG_DIR } : {}),
    ...(isolatedCodexHome ? { homePath: isolatedCodexHome } : {}),
    ...(state.codexCredentialHome ? { homePath: state.codexCredentialHome.homePath } : {}),
    ...(chatgptHome ? { homePath: chatgptHome } : {}),
    ...(emulatedCodexHome ? { homePath: emulatedCodexHome, shadowHomePath: undefined } : {}),
    ...(launchArgs === undefined ? {} : { launchArgs }),
  }).filter(([, value]) => value !== undefined))
  const runtimeSettings = providerRuntimeSettings(options.provider, options.agentId, settings)
  const permissions = options.permissions ?? defaultAgentProviderPermissions
  const sandboxPolicy = options.provider === "codex" && (permissions === "allow-edits" || permissions === "allow-edits-unattended")
    ? await codexWorkspaceWritePolicy(options.workspaceWrite, state.providerSandbox
      ? { sandbox: state.providerSandbox.session, signal: effectiveSignal }
      : { environment: state.providerRuntimeEnvironment })
    : undefined
  effectiveSignal?.throwIfAborted()
  const session = await waitForProviderOperation(driverHarness(options.provider).open({
    environment: state.providerRuntimeEnvironment,
    settings: runtimeSettings,
    signal: effectiveSignal,
    onConnect(runtime) { state.runtime = runtime },
    cwd: state.providerCwd,
    async mcp() {
      if (!state.toolServer && toolNames.length) {
        state.toolServer = await waitForProviderOperation(
          startToolServer(providerAgentTools, effectiveSignal, emitToolEvent, capabilityApprovals, capabilityApprovalIds),
          effectiveSignal,
          lateToolServer => lateToolServer.close(),
          cleanup => observeLateCleanup(state, cleanup),
        )
      }
      effectiveSignal?.throwIfAborted()
      if (state.chatgptTransport) {
        return chatgptSessionConfiguration(state.chatgptTransport.key, state.toolServer ? {
          url: state.toolServer.mcp.endpoint,
          http_headers: { Authorization: state.toolServer.mcp.authorizationHeader },
          ...(nativeUnattendedTools ? { tools: Object.fromEntries(toolNames.map(name => [name, { approval_mode: "approve" as const }])) } : {}),
        } : undefined)
      }
      if (nativeUnattendedTools || !state.toolServer) return
      return {
        name: "vitehub-invocation",
        ...state.toolServer.mcp,
        ...(options.provider === "claude-code" ? { preapprovedTools: toolNames } : {}),
      }
    },
    model: agentDriverSessionModel(gateway, options.model),
    cursor: resumeCursor,
    runtimeMode: providerRuntimeMode[permissions],
    ...(providerSkillDirectory && providerHarnessProfile(options.provider).skills?.extra.kind === "skill-root" ? { skillRoots: [providerSkillDirectory] } : {}),
    ...(permissions === "allow-edits-unattended" ? { approvalPolicy: "never" as const } : {}),
    ...(sandboxPolicy ? { sandboxPolicy } : {}),
    threadId,
  }), effectiveSignal, () => finalizeDeferredRuntime(state), cleanup => deferRuntimeCleanup(state, cleanup), () => finalizeDeferredRuntime(state))
  if (sessionLog) {
    const eventLogPath = await sessionLog.path
    await mkdir(dirname(eventLogPath), { mode: 0o700, recursive: true })
    state.eventLog = await open(eventLogPath, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NONBLOCK, 0o600)
    if (!sessionLog.wroteMetadata) {
      await state.eventLog.appendFile(`${JSON.stringify({
        type: "meta",
        kind: providerHarnessProfiles[options.provider].runtimeKind,
        agentId: providerHarnessProfiles[options.provider].agentId ?? options.agentId,
        cwd: session.cwd ?? state.providerCwd,
        model: session.model,
        threadId,
        startedAt: session.createdAt ?? new Date().toISOString(),
      })}\n`)
      sessionLog.wroteMetadata = true
    }
  }
  const resumed = session.resumed
  const resumeFailed = resumeCursor !== undefined && !resumed
  if (resumeFailed) {
    await traceAgentEvent({
      context: context.context,
      driverContributions: context.driverContributions,
      input: context.input,
      invoker: context.invoker,
      run: context.runtime.run,
      runtime: context.runtime,
    }, {
      attributes: {
        "gen_ai.provider.name": options.provider,
        "vitehub.provider.requested_thread.id": providerNativeThreadId(resumeCursor),
        "vitehub.provider.started_thread.id": providerNativeThreadId(session.cursor),
      },
      name: "agent.provider.session.resume-failed",
      type: "run",
    })
  }
  const { attachments, report: attachmentReport } = await waitForProviderOperation(
    prepareAttachments(session, context, threadId, options.execution?.attachments?.maxBytes ?? defaultProviderAttachmentMaxBytes, resumed, !options.sandbox, options.provider),
    effectiveSignal,
    () => finalizeDeferredRuntime(state),
    cleanup => deferRuntimeCleanup(state, cleanup),
    () => finalizeDeferredRuntime(state),
  )
  const replayAttachments = (!preservesProviderSession || resumeFailed) && context.messages.length > 1
  const overLimitNotes = attachmentReport.skipped.filter(item => item.origin === "current" && item.reason === "byte-budget").map(overLimitAttachmentNote)
  const prompt = [
    providerPrompt(context.messages, resumed, context.prompt, replayAttachments) || (attachments?.length ? `Inspect the attached ${attachments.some(item => item.type === "file") ? "file" : "image"}.` : undefined),
    ...overLimitNotes,
  ].filter(Boolean).join("\n")
  if (!prompt) throw agentDiagnostics.AGENT_R0718({ message: "[vitehub] Provider Agent Driver invocation requires a prompt, user message, or attachment." })
  effectiveSignal?.throwIfAborted()
  const promptContext = await plugins?.submit(providerSubmittedPrompt(context.messages, context.prompt, replayAttachments, resumed), resumed) ?? []
  effectiveSignal?.throwIfAborted()
  if (state.sessionStore && session.cursor !== undefined && context.runtime.run?.messageId) {
    await state.sessionStore.begin({ cursor: session.cursor, instructions: state.developerInstructionsDigest }, context.runtime.run.messageId)
    state.sessionBegun = true
  }
  return { attachmentReport, attachments, gateway, hasStop: hooks?.hasStop?.(options.plugins), plugins, prompt, promptContext, resumed, session, turnInstructions }
}

function shellArgTokens(input: string): string[] {
  const tokens: string[] = []
  let token = ""
  let quote: '"' | "'" | undefined
  let escaped = false
  for (const char of input) {
    if (escaped) { token += char; escaped = false; continue }
    if (char === "\\" && quote !== "'") { escaped = true; continue }
    if (quote) { if (char === quote) quote = undefined; else token += char; continue }
    if (char === '"' || char === "'") { quote = char; continue }
    if (/\s/.test(char)) { if (token) { tokens.push(token); token = "" }; continue }
    token += char
  }
  if (escaped) token += "\\"
  if (token) tokens.push(token)
  return tokens
}

async function generateProvider<CALL_OPTIONS, TRuntimeConfig extends AgentRuntimeConfig>(
  iterable: AsyncIterable<StreamEvent>,
  context: AgentAdapterRunContext<CALL_OPTIONS, TRuntimeConfig>,
): Promise<AgentAdapterResult> {
  let text = ""
  let textIdentity: string | undefined
  let finishReason: unknown
  let usageRecord: AgentAdapterResult["usageRecord"]
  const tracer = context.runtime.traceLog
    ? createAgentStreamEventTracer({
        context: context.context,
        driverContributions: context.driverContributions,
        input: context.input,
        invoker: context.invoker,
        run: context.runtime.run,
        runtime: context.runtime,
      })
    : undefined
  try {
    for await (const event of iterable) {
      await tracer?.write(event)
      if (event.type === "text-delta" && event.phase !== "commentary") {
        const next = appendLatestFinalText(text, textIdentity, event)
        text = next.text
        textIdentity = next.identity
      }
      else if (event.type === "usage") usageRecord = event.usageRecord
      else if (event.type === "finish") finishReason = event.reason
      else if (event.type === "error" && !event.recoverable) throw agentDiagnostics.AGENT_R0726({ message: event.error })
    }
  }
  finally {
    await tracer?.flush()
  }
  return { finishReason, text, usageRecord }
}

function providerSessionKey<CALL_OPTIONS, TRuntimeConfig extends AgentRuntimeConfig>(context: AgentAdapterRunContext<CALL_OPTIONS, TRuntimeConfig>) {
  const sessionId = context.context.get("chat.sessionId") || context.runtime.run?.threadId
  return sessionId
    ? JSON.stringify([context.runtime.run?.origin || "unknown", context.invoker.kind, context.invoker.id, sessionId])
    : undefined
}

function createProviderLaunch<CALL_OPTIONS, TRuntimeConfig extends AgentRuntimeConfig>(
  configuredOptions: ProviderAgentAdapterOptions<TRuntimeConfig, CALL_OPTIONS>,
  locks: { cwd: Map<string, Promise<void>>, session: Map<string, Promise<void>> },
  keepsSession: boolean,
) {
  assertProviderExecutionOptions(configuredOptions.provider, configuredOptions)
  const options = withoutReplacedCredentials(configuredOptions)
  const resumeCursors = new Map<string, ProviderResumeState>()
  const sessionLogs = new WeakMap<AgentAdapterRunContext["context"], ProviderSessionLog>()
  const launch = async function* (
    context: AgentAdapterRunContext<CALL_OPTIONS, TRuntimeConfig>,
    reportSessionLog?: (path: string) => void,
  ) {
    const timeout = context.input.timeout
    const invocationTimeoutSignal = timeout !== undefined && timeout >= 0 && timeout <= 2_147_483_647
      ? AbortSignal.timeout(timeout)
      : undefined
    const retrySignal = context.input.abortSignal && invocationTimeoutSignal
      ? AbortSignal.any([context.input.abortSignal, invocationTimeoutSignal])
      : context.input.abortSignal || invocationTimeoutSignal
    const retryContext = retrySignal && retrySignal !== context.input.abortSignal
      ? copyProviderCallbackMetadata(context, { ...context, input: { ...context.input, abortSignal: retrySignal } })
      : context
    const auxiliary = isAuxiliaryAgentAdapterContext(context)
    if (auxiliary && retryContext !== context) markAuxiliaryMessageChannelInstructionContext(retryContext)
    let sessionLog = auxiliary ? undefined : sessionLogs.get(context.context)
    if (options.sessionLog !== undefined && !auxiliary && !sessionLog) {
      const configured = options.sessionLog
      const path = (async () => {
        const value = await resolveRuntimeValue(configured, providerMetadataContext(retryContext))
        if (typeof value !== "string" || !value.trim()) {
          throw agentDiagnostics.AGENT_R0476({ message: "[vitehub] Provider Agent Driver sessionLog must resolve to a non-empty file path." })
        }
        return resolve(value)
      })()
      sessionLog = { path, wroteMetadata: false }
      sessionLogs.set(context.context, sessionLog)
    }
    if (sessionLog) {
      const path = await waitForProviderOperation(sessionLog.path, retrySignal)
      reportSessionLog?.(path)
    }
    yield* failOverGatewayKey(options.gateway, keyAttempt => retryProviderLaunch(
      () => runProvider(options, resumeCursors, locks.session, locks.cwd, keepsSession, retryContext, sessionLog, keyAttempt),
      retrySignal,
      providerLaunchRetryDelaysMs,
    ))
  }
  const forgetSession = async (context: AgentAdapterRunContext<CALL_OPTIONS, TRuntimeConfig>) => {
    const sessionKey = isAuxiliaryAgentAdapterContext(context) ? undefined : providerSessionKey(context)
    if (sessionKey === undefined) return
    resumeCursors.delete(sessionKey)
    if (options.sessionStorePath) await (await openProviderSessionStore(options.sessionStorePath, sessionKey, options.provider)).invalidate()
  }
  return { forgetSession, launch, options }
}

export function createProviderAgentAdapter<
  CALL_OPTIONS = unknown,
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
>(configuredOptions: ProviderAgentAdapterOptions<TRuntimeConfig, CALL_OPTIONS>): AgentAdapter<CALL_OPTIONS, TRuntimeConfig> {
  const locks = { cwd: new Map<string, Promise<void>>(), session: new Map<string, Promise<void>>() }
  const first = createProviderLaunch(configuredOptions, locks, true)
  const { options } = first
  const drivers = [first, ...(configuredOptions.fallbacks ?? []).map(fallback => createProviderLaunch({
    ...fallback,
    instructions: fallback.instructions ?? configuredOptions.instructions,
    sandbox: configuredOptions.sandbox,
  }, locks, false))]
  const launch: typeof first.launch = drivers.length === 1
    ? first.launch
    : (context, reportSessionLog) => {
        const timeout = context.input.timeout
        const deadline = timeout !== undefined && timeout >= 0 && timeout <= 2_147_483_647 ? Date.now() + timeout : undefined
        const stopSignals = [context.input.abortSignal, deadline === undefined ? undefined : AbortSignal.timeout(timeout!)].filter(signal => signal !== undefined)
        const remaining = () => {
          if (deadline === undefined) return context
          const next = copyProviderCallbackMetadata(context, { ...context, input: { ...context.input, timeout: Math.max(0, deadline - Date.now()) } })
          if (isAuxiliaryAgentAdapterContext(context)) markAuxiliaryMessageChannelInstructionContext(next)
          return next
        }
        return failOverDriver(
          drivers,
          driver => driver === first ? first.launch(context, reportSessionLog) : (async function* () {
            await first.forgetSession(context)
            yield* driver.launch(remaining(), reportSessionLog)
          })(),
          stopSignals.length > 1 ? AbortSignal.any(stopSignals) : stopSignals[0],
          configuredOptions.onFallback && (({ error, from, to }) => configuredOptions.onFallback?.({
            error,
            from: { kind: from.options.provider, model: from.options.model },
            to: { kind: to.options.provider, model: to.options.model },
          })),
        )
      }
  return {
    async generate(context) {
      let sessionLog: string | undefined
      const result = await generateProvider(launch(context, (path) => { sessionLog = path }), context)
      return sessionLog === undefined ? result : { ...result, sessionLog }
    },
    async metadata(context) {
      const instructions = await resolveAgentInstructions(options.instructions, context)
      return {
        instructions: instructions ? [instructions] : [],
      }
    },
    name: options.provider,
    stream: async function* (context) {
      for await (const event of streamAgentOutputToEvents(launch(context))) {
        yield event
        if (event.type === "error" && event.recoverable !== true) throw agentDiagnostics.AGENT_R0726({ message: event.error })
      }
    },
  }
}
