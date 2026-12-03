import { invariant } from "@vite-hub/internal/invariant"
import { stopMarkedProcesses } from "@vite-hub/internal/process-sweep"
import { isChatGPTGateway } from "@vite-hub/gateways/internal"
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
import { codexConfigArg, codexDeveloperInstructionsArg, codexDeveloperInstructionsMaxBytes, codexLaunchArgs } from "./internal/codex-launch-args.ts"
import { agentDriverGatewayReplacesHome, agentDriverSessionModel, materializeAgentDriverGatewayHome, resolveAgentDriverGateway, withAgentDriverGatewayEnvironment, withAgentDriverGatewayModel } from "./internal/agent-gateway.ts"
import type { ResolvedAgentDriverGateway } from "./internal/agent-gateway.ts"
import { emulatedGateway, resolveModelEmulation } from "./internal/agent-emulation.ts"
import { assertProviderEmulationSupported, emulatedCodexGateway, emulatedProviderStatus } from "./internal/codex-emulation.ts"
import { resolveAgentInstructions } from "./agent-instructions.ts"
import { isRuntimeRecord } from "./internal/runtime-type.ts"
import { isProviderSessionCursorRecord, providerNativeThreadId, providerSessionCursorRecordKey } from "./internal/provider-session-cursor.ts"
import type { ProviderSessionCursorRecord } from "./internal/provider-session-cursor.ts"
export { providerNativeThreadId } from "./internal/provider-session-cursor.ts"
import { browserRuntimeEnvironment } from "./internal/browser-runtime.ts"
import { forgeGitEnvironment, forgeGitScope, readForgeAccess } from "./internal/forge-access.ts"
import { preparePullRequestCheckout, pullRequestCheckoutPlan, type PullRequestCheckoutPlan } from "./internal/pull-request-checkout.ts"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { constants } from "node:fs"
import { chmod, mkdir, mkdtemp, lstat, open, readFile, readlink, readdir, rename, rm, rmdir, symlink, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { hostname, tmpdir } from "node:os"
import { basename, delimiter, dirname, extname, join, posix, relative, resolve } from "node:path"

import { isViteHubBearerSecretEqual } from "@vite-hub/internal/secret"
import { formatRuntimeDiagnosticError, getViteHubErrorShape, normalizeExecutionAuthority, ViteHubError } from "@vite-hub/runtime"
import { resolveRuntimeValue } from "@vite-hub/runtime/internal/context"
import { resolveWorkspaceAutoCommit } from "@vite-hub/workspace/internal/workspace"
import { normalizeWorkspaceSourcesMetadata } from "@vite-hub/workspace/source-metadata"
import { createProviderRuntime, createSqliteProviderRuntimeSessionStore, inspectProvider } from "@t3tools/provider-runtime"

import { trustedWorkspaceAccessScope } from "./access-runtime.ts"
import { setActiveAgentWorkspaceCommands, setActiveAgentWorkspaceFiles, setAgentWorkspaceDiff } from "./agent-workspace-runtime.ts"
import { appendLatestFinalText, streamAgentOutputToEvents } from "./agent-output.ts"
import { composeInstructionDocument } from "./instruction-composition.ts"
import { agentInvocationCallbackContextValues } from "./invocation-context.ts"
import { colocatedAgentSkillsContextKey } from "./internal/colocated-agent-skills.ts"
import { addProviderSandboxSkills, assertProviderSkillDelivery, hasSafeProviderPath, materializeProviderSkills, selectProviderSkills } from "./internal/provider-skills.ts"
import { sourceSkillMounts } from "./internal/source-skills.ts"
import { assertProviderExecutionOptions, defaultAgentProviderPermissions } from "./internal/agent-driver.ts"
import { resolveInstalledProviderExecutable } from "./internal/provider-runtime-packages.ts"
import { providerHarnessProfile, providerHarnessProfiles } from "./internal/provider-profiles.ts"
import type { ProviderHarness } from "./internal/provider-profiles.ts"
import { providerLaunchRetryDelaysMs, retryProviderLaunch } from "./internal/provider-launch-retry.ts"
import { getAgentTelemetryConfiguration, observeAgentWorkspaceRevision, updateAgentTelemetryConfiguration } from "./internal/agent-telemetry.ts"
import { inspectAgentTools } from "./tool-inspection.ts"
import { agentToolJsonSchema, hasAgentToolStandardSchema } from "./tool-schema.ts"
import { agentOutputInstructions } from "./internal/agent-structured-output.ts"
import { registerAgentInvocationInputHandler } from "./internal/agent-invocation-control.ts"
import { ownedAgentInvocationControlId } from "./internal/agent-invocation-response-owner.ts"
import { agentSteeringInput } from "./internal/model-steering.ts"
import { isAuxiliaryAgentAdapterContext, markAuxiliaryMessageChannelInstructionContext, resolveMessageChannelInstructions } from "./internal/channels.ts"
import { attachmentStringBytes, currentInputAttachments, isArrayBufferValue, isAttachmentBlob, isAttachmentPart, isUint8ArrayValue, resolveAttachmentData } from "./messages.ts"
import { chatContextModelText, isChatReplyPartType } from "./internal/chat-message-header.ts"
export { isArrayBufferValue, isBlobValue, isUint8ArrayValue } from "./messages.ts"
import { workspaceAutoCommitDisabled, workspaceDefinitionWithAutoCommitRules } from "./workspace-agent.ts"
import { approveAgentToolRequest, executeApprovedAgentTool, withAgentToolExecutionBudget } from "./tool-runtime.ts"
import { agentInvocationTraceIdContextKey, createAgentStreamEventTracer, traceAgentEvent, traceAgentInputAttachments } from "./trace.ts"
import { attachmentFetchFailure, inputAttachmentEntry, retainedUserMessages, selectedOutAttachments } from "./internal/input-attachments.ts"
import type { InputAttachmentOrigin, InputAttachmentsReport } from "./internal/input-attachments.ts"

import type {
  ProviderApprovalDecision,
  ProviderRuntime,
  ProviderRuntimeEvent,
  ProviderRuntimeSessionStore,
  ProviderUserInputAnswers,
  RuntimeMode,
  ThreadId,
  TurnId,
} from "@t3tools/provider-runtime"
import type {
  AgentAdapter,
  AgentAdapterInstructions,
  AgentAdapterMetadataContext,
  AgentAdapterResult,
  AgentAdapterRunContext,
  AgentProviderCredentialContext,
  AgentProviderStatus,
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
import { sandboxSharesHostNetwork, setActiveProviderSandbox, openProviderSandbox, providerSandboxEnvironment, startProviderSandboxRelay } from "./internal/provider-box.ts"
import type { ProviderSandboxRelay, ProviderSandboxSession } from "./internal/provider-box.ts"
import type { SandboxDefinition, SandboxToolchain } from "@vite-hub/sandbox"
import { redactCredentialText } from "./internal/credential-redaction.ts"
import { createWorkspaceSetupObservers } from "./internal/workspace-observability.ts"
import { agentDiagnostics } from "./agent-diagnostics.ts"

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
  /** LLM proxy or gateway for model requests. It replaces `credentials`. */
  gateway?: AiGateway | ChatGPTGateway
  instructions?: AgentAdapterInstructions<TRuntimeConfig>
  launch?: AgentProviderLaunchResolver<TRuntimeConfig>
  model?: string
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

interface GeneratedProviderFile {
  root: string
  appendedContent?: string
  content?: Uint8Array
  directories: string[]
  existed: boolean
  link?: string
  mode?: number
  path: string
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

async function restoreGeneratedProviderFile(generated: GeneratedProviderFile): Promise<void> {
  // The provider can replace parents after materialization. Leave redirected paths untouched.
  if (!await hasSafeProviderPath(generated.root, dirname(generated.path))) return
  if (generated.appendedContent !== undefined) {
    const entry = await lstat(generated.path).catch(() => undefined)
    if (entry?.isFile()) {
      const content = await readFile(generated.path, "utf8")
      const expectedOffset = (generated.content?.length ?? 0) + (generated.content?.length ? 2 : 0)
      let offset = -1
      for (let candidate = content.indexOf(generated.appendedContent); candidate !== -1; candidate = content.indexOf(generated.appendedContent, candidate + 1)) {
        if (offset === -1 || Math.abs(candidate - expectedOffset) < Math.abs(offset - expectedOffset)) offset = candidate
      }
      if (offset !== -1) {
        await writeFile(generated.path, content.slice(0, offset) + content.slice(offset + generated.appendedContent.length))
      }
      else {
        // The provider may have edited the injected content; preserve the file.
        return
      }
    }
    return
  }
  await rm(generated.path, { force: true, recursive: true })
  if (generated.link !== undefined) await symlink(generated.link, generated.path)
  else if (generated.existed) {
    await writeFile(generated.path, generated.content!)
    if (generated.mode !== undefined) await chmod(generated.path, generated.mode)
  }
  for (const directory of generated.directories.reverse()) {
    await rmdir(directory).catch((error) => {
      // SAFETY: Provider driver normalization establishes the asserted provider runtime contract.
      const code = (error as NodeJS.ErrnoException).code
      if (code !== "EEXIST" && code !== "ENOENT" && code !== "ENOTEMPTY") throw error
    })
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

const providerRuntimeMode: Record<AgentProviderPermissions, RuntimeMode> = {
  "allow-all": "full-access",
  "allow-edits": "auto-accept-edits",
  "allow-edits-unattended": "auto-accept-edits",
  ask: "approval-required",
}

const providerSessionStores = new Map<string, Promise<ProviderRuntimeSessionStore>>()
const invalidatedProviderSessions = new WeakMap<ProviderRuntimeSessionStore, Set<ThreadId>>()

/** A provider session cursor and the developer instructions its session started with. */
interface ProviderResumeState {
  cursor: unknown
  instructions?: string
}

function providerSessionCursorRecord(state: ProviderResumeState, provider: string): ProviderSessionCursorRecord {
  return { [providerSessionCursorRecordKey]: "ready", provider, ...(state.instructions === undefined ? {} : { instructions: state.instructions }), value: state.cursor }
}


function providerSessionStore(
  path: string,
  create: (path: string) => Promise<ProviderRuntimeSessionStore>,
): Promise<ProviderRuntimeSessionStore> {
  const resolvedPath = resolve(path)
  let store = providerSessionStores.get(resolvedPath)
  if (!store) {
    store = create(resolvedPath).catch((error) => {
      providerSessionStores.delete(resolvedPath)
      throw error
    })
    providerSessionStores.set(resolvedPath, store)
  }
  return store
}

interface PartitionedProviderSessionStore {
  commit: (state: ProviderResumeState) => Promise<void>
  consume: () => Promise<ProviderResumeState | undefined>
  invalidate: () => Promise<void>
  runtime: ProviderRuntimeSessionStore
}

function partitionProviderSessionStore(
  store: ProviderRuntimeSessionStore,
  sessionKey: string,
  provider: string,
): PartitionedProviderSessionStore {
  // SAFETY: The provider runtime treats thread IDs as opaque non-empty storage keys.
  const persistedThreadId = sessionKey as ThreadId
  let invalidatedSessions = invalidatedProviderSessions.get(store)
  if (!invalidatedSessions) {
    invalidatedSessions = new Set()
    invalidatedProviderSessions.set(store, invalidatedSessions)
  }
  const invalidate = async () => {
    invalidatedSessions.add(persistedThreadId)
    await store.set(persistedThreadId, { [providerSessionCursorRecordKey]: "invalidated" })
    await store.delete(persistedThreadId)
    invalidatedSessions.delete(persistedThreadId)
  }
  const consume = async (): Promise<ProviderResumeState | undefined> => {
    if (invalidatedSessions.has(persistedThreadId)) {
      await invalidate()
      return undefined
    }
    const storedCursor = await store.get(persistedThreadId)
    if (isProviderSessionCursorRecord(storedCursor) && storedCursor[providerSessionCursorRecordKey] === "invalidated") {
      await invalidate()
      return undefined
    }
    const resumeCursor = isProviderSessionCursorRecord(storedCursor) ? storedCursor.value : storedCursor
    if (resumeCursor === undefined) return undefined
    await invalidate()
    if (isProviderSessionCursorRecord(storedCursor) && storedCursor.provider !== undefined && storedCursor.provider !== provider) return undefined
    const instructions = isProviderSessionCursorRecord(storedCursor) && typeof storedCursor.instructions === "string" ? storedCursor.instructions : undefined
    return { cursor: resumeCursor, ...(instructions === undefined ? {} : { instructions }) }
  }
  return {
    async commit(state) {
      await store.set(persistedThreadId, providerSessionCursorRecord(state, provider))
      invalidatedSessions.delete(persistedThreadId)
    },
    consume,
    invalidate,
    runtime: {
      async delete() {},
      get: async () => (await consume())?.cursor,
      async set() {},
    },
  }
}

const providerCleanupTimeoutMs = 10_000

// SAFETY: Provider driver normalization establishes the asserted provider runtime contract.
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

/**
 * Settings for the provider runtime. The harnesses beyond Codex and Claude Code are off until enabled. An ACP harness runs
 * its registry agent, and `providerSettings.binaryPath` names an installed copy that keeps the registry arguments.
 */
export function providerRuntimeSettings(provider: ProviderHarness, agentId: string | undefined, settings: Record<string, unknown>): Record<string, unknown> {
  if (provider === "codex" || provider === "claude-code") return settings
  const profile = providerHarnessProfile(provider)
  if (profile.runtimeKind !== "acp") return { enabled: true, ...settings }
  const { binaryPath } = settings
  return {
    enabled: true,
    ...Object.fromEntries(Object.entries(settings).filter(([key]) => !["binaryPath", "homePath", "launchArgs", "shadowHomePath"].includes(key))),
    source: "registry",
    agentId: profile.agentId ?? agentId,
    ...(typeof binaryPath === "string" && binaryPath.trim() ? { commandPath: binaryPath } : {}),
  }
}

function providerEnvironment(env: Record<string, string | undefined> | undefined): Record<string, string> {
  const host = Object.fromEntries(providerHostEnvironmentKeys.flatMap(key => {
    return typeof process.env[key] === "string" ? [[key, process.env[key]]] : []
  }))
  return Object.fromEntries(Object.entries({ ...host, ...env }).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
}

/** The NDJSON file in the invocation's private root where the provider runtime appends a session line and then every event. */
export const providerEventLogFile = "provider-events.ndjson"

interface ProviderSessionLog {
  path: Promise<string>
  wroteMetadata: boolean
}

// Every process of a host pass starts with this variable. Commands that leave the provider's
// process group still have it, so the pass stops them when it ends.
const providerPassEnvironmentKey = "VITEHUB_PROVIDER_PASS"

// Credential-bearing Node and native processes must not accept startup loaders from driver.env.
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
    // SAFETY: Runtime validation establishes a callable host-supplied lifecycle hook.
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
let stderr = Buffer.alloc(0)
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
    const redactedStderr = Buffer.from(redactDiagnostic(secretSafeStderrTail(stderr).toString("utf8")))
      .subarray(-${providerLaunchStderrMaxBytes})
      .toString("utf8")
    writeFileSync(${JSON.stringify(diagnosticPath)}, JSON.stringify({
      ...diagnostic,
      ...(diagnostic.spawnError ? { spawnError: redactDiagnostic(diagnostic.spawnError) } : {}),
      stderr: redactedStderr,
      stderrBytes,
      stderrTruncated: stderrBytes > ${providerLaunchStderrMaxBytes},
    }), { mode: 0o600 })
  }
  catch {}
}

function forwardStderr(chunk) {
  stderrBytes += chunk.length
  stderr = Buffer.concat([stderr, chunk]).subarray(-stderrRetentionBytes)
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
  const path = join(root, "provider-launcher")
  const diagnosticPath = join(root, "provider-launch-failure.json")
  const shellArgument = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`
  await writeFile(sourcePath, providerLauncherSource(launch, diagnosticPath, secretEnvironmentKeys, launchSecrets, cwd, requirementCapture, clientInfo, environmentKeys), { mode: 0o600 })
  await writeFile(path, `#!/bin/sh\nexec ${shellArgument(process.execPath)} ${shellArgument(sourcePath)} "$@"\n`, { mode: 0o700 })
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
  const stderr = typeof diagnostic.stderr === "string"
    ? redactProviderDiagnostic(diagnostic.stderr, environment, secretEnvironmentKeys, additionalSecrets).trim()
    : undefined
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
      ...(diagnostic.stderrTruncated === true ? { stderrTruncated: true } : {}),
    },
    requestId,
  })
}

interface CodexCredentialHome {
  scope?: string
  homePath: string
  /** True for a credential-profile home, which outlives the invocation. */
  persistent?: boolean
  release(reason?: unknown): Promise<void>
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
let codexCredentialScavenging = Promise.resolve()

function codexRuntimeCleanupFailure(reason: unknown): unknown {
  return reason ?? agentDiagnostics.AGENT_R0677({ message: "[vitehub] Codex Driver runtime cleanup rejected without a reason." })
}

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

async function codexCredentialOwnerIsRunning(owner: { hostname: string, pid: number, processNamespace?: string, startedAt: string }): Promise<boolean> {
  if (owner.hostname !== hostname()) return true
  const processNamespace = await codexCredentialProcessNamespace
  if (process.platform === "linux" && processNamespace === undefined) return true
  if (processNamespace !== undefined && owner.processNamespace !== processNamespace) return true
  if (owner.pid === process.pid) return owner.startedAt === await codexCredentialProcessIdentity
  try {
    process.kill(owner.pid, 0)
    if (owner.startedAt === codexCredentialUnknownProcessIdentity) return true
    const liveIdentity = await processStartIdentity(owner.pid).catch(() => undefined)
    return liveIdentity === undefined || liveIdentity === owner.startedAt
  }
  catch (error) {
    return !(typeof error === "object" && error !== null && "code" in error && error.code === "ESRCH")
  }
}

/** Records this process as the owner of a temporary root, so a later process can remove the root after a crash. */
async function writeTemporaryRootOwner(root: string): Promise<void> {
  const startedAt = await codexCredentialProcessIdentity
  const processNamespace = await codexCredentialProcessNamespace
  await writeProtectedCodexFile(root, ".vitehub-owner.json", `${JSON.stringify({ hostname: hostname(), pid: process.pid, processNamespace, startedAt })}\n`)
}

/**
 * Removes `prefix` roots in the temporary directory whose owner process stopped.
 * A root with a missing or unreadable owner record, or an owner that can still run, stays.
 */
async function scavengeOwnedTemporaryRoots(prefix: string, remove: (root: string) => Promise<void>): Promise<void> {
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
        || await codexCredentialOwnerIsRunning({ hostname: owner.hostname, pid: owner.pid, processNamespace: owner.processNamespace, startedAt: owner.startedAt })) return
      await remove(root).catch(() => undefined)
    }))
}

async function scavengeCodexCredentialHomes(): Promise<void> {
  await scavengeOwnedTemporaryRoots(codexCredentialTemporaryPrefix, root => rm(root, { force: true, recursive: true }))
}

async function runCodexCredentialHomeScavenger(): Promise<void> {
  const scavenging = codexCredentialScavenging.then(scavengeCodexCredentialHomes, scavengeCodexCredentialHomes)
  codexCredentialScavenging = scavenging.then(() => undefined, () => undefined)
  await scavenging
}

const providerTemporaryPrefix = "vitehub-provider-tmp-"
let providerTemporaryScavenging = Promise.resolve()

/** Removes provider temporary roots left by a process that stopped before its invocation cleanup ran. */
function runProviderTemporaryRootScavenger(): Promise<void> {
  const scavenging = providerTemporaryScavenging.then(() => scavengeOwnedTemporaryRoots(providerTemporaryPrefix, removeProviderRoot))
  providerTemporaryScavenging = scavenging.catch(() => undefined)
  return scavenging
}

/**
 * Creates the `$TMPDIR` of one local provider invocation. The owner record stays
 * in the root, outside the directory that provider commands write to.
 */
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
  // Auxiliary Drivers run inside their parent invocation. Isolate only a Home
  // that this invocation already owns; unrelated named profiles remain durable.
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

/** Return the required commands that the Driver shell cannot find, checked where the Driver runs. */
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

function providerModelCompatibility(snapshot: unknown, configuredModel: string | undefined, allowCatalog = true): AgentProviderReadinessCheck | undefined {
  if (!configuredModel) return undefined
  // SAFETY: provider-runtime snapshots are structurally extended with optional readiness evidence.
  const value = snapshot as ProviderReadinessSnapshot
  const explicit = providerReadinessCheck(value.modelCompatibility)
  if (explicit) return explicit
  // Gateway endpoints may accept models that are absent from the runtime's
  // built-in catalogue. Only explicit provider evidence can reject them.
  if (!allowCatalog) return { status: "unknown", reason: "Provider does not report configured model compatibility." }
  if (!Array.isArray(value.models)) return { status: "unknown", reason: "Provider does not report configured model compatibility." }
  const model = value.models.find(model => {
    if (!isRuntimeRecord(model) || typeof model.slug !== "string") return false
    if (model.slug === configuredModel) return true
    return Array.isArray(model.aliases) && model.aliases.some(alias => alias === configuredModel)
  })
  return model
    ? { status: "ready" }
    : { status: "unavailable", reason: `Provider does not support configured model ${configuredModel}.` }
}

/** Uses the invocation credential and launcher paths, without opening a provider session. */
/** A gateway replaces Codex sign-in, so its adapter never prepares a credential home. */
function withoutReplacedCredentials<TOptions extends ProviderAgentAdapterOptions<never, never>>(options: TOptions): TOptions {
  if (options.gateway === undefined || (options.credentials === undefined && options.credentialProfile === undefined)) return options
  return { ...options, credentialProfile: undefined, credentials: undefined }
}

export async function inspectAgentProvider<TRuntimeConfig extends AgentRuntimeConfig>(
  configuredOptions: ProviderAgentAdapterOptions<TRuntimeConfig>,
  context: AgentProviderCredentialContext<TRuntimeConfig>,
  inspectionOptions: { checkRequirements?: boolean } = {},
): Promise<AgentProviderStatus> {
  // With VITEHUB_MODELS=emulate, a run calls only the AI emulator, so inspection probes no provider and reads no credential.
  const emulatedStatus = emulatedProviderStatus(configuredOptions.provider, context)
  if (emulatedStatus) return emulatedStatus
  const options = withoutReplacedCredentials(configuredOptions)
  const signal = context.abortSignal
  if (isChatGPTGateway(options.gateway)) {
    const status = await inspectChatGPTGateway(options.gateway, context)
    return resolveInstalledProviderExecutable("codex") ? status
      : withProviderStatusError({ ...status, readiness: "unavailable", reason: "Install @openai/codex in this app so the ChatGPT gateway can launch Codex." }, agentDiagnostics.AGENT_R1026())
  }
  const checkRequirements = inspectionOptions.checkRequirements !== false
  // The toolchain exists only after an invocation prepares its checkout.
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
    // Environment resolvers can select a different account on each inspection. Do not reuse a
    // result until that environment has a stable credential scope.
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
    if (resolvedGateway?.home) root ??= await mkdtemp(join(tmpdir(), "vitehub-provider-inspection-"))
    const gateway = resolvedGateway && root ? await materializeAgentDriverGatewayHome(resolvedGateway, join(root, "gateway-home")) : resolvedGateway
    const overrides = withAgentDriverGatewayEnvironment(gateway, configuredOverrides)
    if (home && overrides?.CODEX_HOME !== undefined) throw agentDiagnostics.AGENT_R0906({ message: "[vitehub] driver.credentials owns CODEX_HOME." })
    const environment = providerEnvironment({
      ...(!home ? inheritedHomeEnvironment(options.provider) : {}),
      ...overrides,
    })
    // Host values such as LC_ALL=C are not secrets. Redacting them would mangle the status text.
    const launchSecretEnvironmentKeys = providerSecretEnvironmentKeys(overrides, [])
    const credentialSecrets = await codexCredentialSecrets(home?.homePath)
    const launchArgs = [options.providerSettings?.launchArgs, gateway?.launchArgs, ...(home ? ['-c "cli_auth_credentials_store=\\"file\\""'] : [])].filter(Boolean).join(" ")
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
      const launcher = await materializeProviderLauncher(root, providerLaunch, launchSecretEnvironmentKeys, launchDiagnosticSecrets, root, requirementCapture)
      binaryPath = launcher.path
      launchDiagnosticPath = launcher.diagnosticPath
    }
    signal?.throwIfAborted()
    let missingCommands = options.launch === undefined
      ? await missingProviderCommands(requirements, environment, launchSecretEnvironmentKeys, root || process.cwd(), signal)
      : undefined
    signal?.throwIfAborted()
    const sessionModel = agentDriverSessionModel(gateway, options.model)
    const snapshot = await inspectProvider({
      provider: providerHarnessProfiles[options.provider].runtimeKind, environment, signal,
      settings: providerRuntimeSettings(options.provider, options.agentId, withAgentDriverGatewayModel(options.provider, gateway, options.model, { ...options.providerSettings, ...(binaryPath ? { binaryPath } : {}), ...(home ? { homePath: home.homePath } : {}), ...(launchArgs ? { launchArgs } : {}), ...(sessionModel ? { model: sessionModel } : {}) })),
    })
    // A custom launcher records the child's stderr. Without it, a failed probe reports only the exit code.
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
    const exhausted = snapshot.usageLimits?.windows.some(window => window.usedPercent >= 100)
    const modelCompatibility = providerModelCompatibility(snapshot, options.model, options.gateway === undefined)
    // SAFETY: provider-runtime snapshots may expose the optional workspace-capacity evidence.
    const workspaceCapacity = providerReadinessCheck((snapshot as ProviderReadinessSnapshot).workspaceCapacity)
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
        windows: snapshot.usageLimits.windows,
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

async function waitForProviderOperation<T>(
  operation: Promise<T>,
  signal: AbortSignal | undefined,
  disposeLateResult?: (value: T) => void | Promise<void>,
  observeLateCleanup?: (cleanup: Promise<void>) => void,
  disposeLateError?: () => void | Promise<void>,
): Promise<T> {
  if (signal?.aborted && disposeLateResult) {
    const cleanup = operation.then(disposeLateResult, disposeLateError)
    observeLateCleanup?.(cleanup)
    void cleanup.catch(() => undefined)
  }
  signal?.throwIfAborted()
  if (!signal) return await operation
  let rejectAbort: ((reason: unknown) => void) | undefined
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject
  })
  const abort = () => rejectAbort?.(signal.reason ?? new DOMException("[vitehub] Provider Agent Driver invocation aborted.", "AbortError"))
  signal.addEventListener("abort", abort, { once: true })
  try {
    return await Promise.race([operation, aborted])
  }
  catch (error) {
    if (signal.aborted && disposeLateResult) {
      const cleanup = operation.then(disposeLateResult, disposeLateError)
      observeLateCleanup?.(cleanup)
      void cleanup.catch(() => undefined)
    }
    throw error
  }
  finally {
    signal.removeEventListener("abort", abort)
  }
}

function createProviderCleanupSignal(invocationSignal: AbortSignal | undefined): { dispose: () => void, signal: AbortSignal } {
  const controller = new AbortController()
  const timeout = setTimeout(() => {
    controller.abort(new DOMException("[vitehub] Provider Agent Driver cleanup timed out.", "TimeoutError"))
  }, providerCleanupTimeoutMs)
  const abort = () => controller.abort(invocationSignal?.reason ?? new DOMException("[vitehub] Provider Agent Driver invocation aborted.", "AbortError"))
  if (invocationSignal?.aborted) abort()
  else invocationSignal?.addEventListener("abort", abort, { once: true })
  return {
    dispose() {
      clearTimeout(timeout)
      invocationSignal?.removeEventListener("abort", abort)
    },
    signal: controller.signal,
  }
}

function providerCleanupTimedOut(error: unknown): boolean {
  return error instanceof DOMException
    && error.name === "TimeoutError"
    && error.message === "[vitehub] Provider Agent Driver cleanup timed out."
}

async function removeProviderRoot(root: string): Promise<void> {
  if (dirname(root) !== tmpdir() || !basename(root).startsWith("vitehub-provider-")) {
    throw agentDiagnostics.AGENT_R0693({ message: `[vitehub] Refusing to remove unexpected Provider Agent Driver root: ${root}` })
  }
  if (process.platform === "win32") return await rm(root, { force: true, recursive: true })
  await new Promise<void>((resolve, reject) => {
    const child = spawn("rm", ["-rf", "--", root], { stdio: "ignore" })
    let settled = false
    const finish = (error?: unknown) => {
      if (settled) return
      settled = true
      if (error) reject(error)
      else resolve()
    }
    child.once("error", finish)
    child.once("close", (code, childSignal) => {
      if (code === 0) finish()
      else finish(agentDiagnostics.AGENT_R0694({ message: `[vitehub] Provider Agent Driver root cleanup exited with ${childSignal ? `signal ${childSignal}` : `code ${code}`}.` }))
    })
  })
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

// SAFETY: Provider driver normalization establishes the asserted provider runtime contract.
const emptyToolInputSchema = { additionalProperties: false, properties: {}, type: "object" } as const

function toolJsonSchema(schema: AgentToolSchema | undefined): Record<string, unknown> {
  if (!schema) return emptyToolInputSchema
  const jsonSchema = agentToolJsonSchema(schema, "input")
  if (!jsonSchema) throw agentDiagnostics.AGENT_R0695({ message: "[vitehub] Provider Agent Driver tools require JSON Schema-compatible input validation." })
  return jsonSchema
}

async function validateToolInput(tool: AgentToolDefinition, input: unknown): Promise<unknown> {
  if (!tool.inputSchema) return input
  if (hasAgentToolStandardSchema(tool.inputSchema)) {
    const standard = tool.inputSchema["~standard"]
    if (!standard) throw agentDiagnostics.AGENT_R0696({ message: `[vitehub] Invalid schema for Agent tool "${tool.name}".` })
    const result = await standard.validate(input)
    if (result.issues?.length) throw agentDiagnostics.AGENT_R0697({ message: `[vitehub] Invalid input for Agent tool "${tool.name}".` })
    return "value" in result ? result.value : input
  }
  const { Validator } = await import("@cfworker/json-schema")
  // SAFETY: Provider driver normalization establishes the asserted provider runtime contract.
  const result = new Validator({ ...tool.inputSchema } as never, "7").validate(input)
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

function toolResult(value: unknown) {
  const text = typeof value === "string" ? value : JSON.stringify(value) ?? String(value)
  // SAFETY: Provider driver normalization establishes the asserted provider runtime contract.
  return { content: [{ text, type: "text" as const }] }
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
      // SAFETY: Provider driver normalization establishes the asserted provider runtime contract.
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
          // SAFETY: Provider driver normalization establishes the asserted provider runtime contract.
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
            // SAFETY: Provider driver normalization establishes the asserted provider runtime contract.
            approvals.set(approvalRequest.id as string, (approved) => {
              // SAFETY: Provider driver normalization establishes the asserted provider runtime contract.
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
            // SAFETY: Provider driver normalization establishes the asserted provider runtime contract.
            approvals.delete(approvalRequest.id as string)
          })
          if (approved) {
            // Let an MCP cancellation already in transit settle before turning
            // the user's approval into a side effect.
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
        return { content: [{ text: formatRuntimeDiagnosticError(toolError), type: "text" }], isError: true }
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
    files: {
      async exists(path, options) {
        options?.signal?.throwIfAborted()
        // SAFETY: Provider driver normalization establishes the asserted provider runtime contract.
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
      async read(path, options) {
        // SAFETY: Provider driver normalization establishes the asserted provider runtime contract.
        return await readFile(path, { signal: options?.signal }).then(value => new Uint8Array(value), error => (error as NodeJS.ErrnoException).code === "ENOENT" ? null : Promise.reject(error))
      },
      async remove(path, options) {
        options?.signal?.throwIfAborted()
        await rm(path, { force: true, recursive: options?.recursive })
        options?.signal?.throwIfAborted()
      },
      async write(path, content, options) {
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
            // SAFETY: Provider driver normalization establishes the asserted provider runtime contract.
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
        const killProcessGroup = (killSignal: NodeJS.Signals) => {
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
              resolve()
            }, 250)
          })
        }
        signal?.addEventListener("abort", terminate, { once: true })
        if (signal?.aborted) terminate()
        child.stdout.setEncoding("utf8").on("data", chunk => stdout += chunk)
        child.stderr.setEncoding("utf8").on("data", chunk => stderr += chunk)
        // An aborted child emits `error` when termination is requested and
        // `close` only after its stdio and process have actually closed. Keep
        // the original failure, but do not let Workspace cleanup race the
        // still-live child.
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
  // SAFETY: Provider driver normalization establishes the asserted provider runtime contract.
  const facade = workspace as ReadonlyWorkspaceFacade & { startSession?: StartSession }
  // SAFETY: Provider driver normalization establishes the asserted provider runtime contract.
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
  // SAFETY: Provider driver normalization establishes the asserted provider runtime contract.
  const materialize = (workspace as ReadonlyWorkspaceFacade & { materializeSources?: ReadonlyWorkspaceFacade["fs"]["materializeSources"] } | undefined)?.materializeSources
    || workspace?.fs.materializeSources
  if (!materialize || (paths && !paths.length)) return
  // SAFETY: Provider driver normalization establishes the asserted provider runtime contract.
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
    // A nested pull-request checkout becomes the provider root. Keep only sources
    // that are inside that root and rebase their mount so citations stay relative
    // to the directory the provider actually reads.
    const mount = !providerMount
      ? status.mountPath
      : status.mountPath === providerMount
        ? ""
        : status.mountPath.startsWith(`${providerMount}/`)
          ? status.mountPath.slice(providerMount.length + 1)
          : undefined
    if (mount === undefined) return []
    // Only overlaps within the session's selected paths can make ownership ambiguous.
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
    // Match GitHub Source root normalization before validating repository paths.
    const configuredRoot = rawRoot.replace(/\\/g, "/").split("/").filter(part => part && part !== ".").join("/")
    if (configuredRoot.split("/").includes("..")) return []
    const materializedRevisionId = status.revision.id
    // Selected paths can materialize independently while a branch advances.
    if (materialized.sources.some(candidate => candidate.source === status.source
      && candidate.mountPath === status.mountPath
      && (candidate.revision?.id !== materializedRevisionId || candidate.revision.immutable !== true))) return []
    const isProviderCheckout = providerCheckout !== undefined && status.mountPath === providerMount
    // The managed checkout replaces the mounted source subtree with the full
    // repository, so a source-level root no longer describes the provider's
    // filesystem or its GitHub citation path.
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
  // driver.cwd is the working copy. There is no session to materialize, snapshot, or write back.
  if (inPlace) return { provenance: providerSourceProvenance(context, materializedSources), pullRequestRoot: false }
  const sessionOptions: WorkspaceSessionOptions = {
    abortSignal: context.input.abortSignal,
    // The Driver owns this temporary root and removes it after the run, so close() must not restore it.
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
    // Workspace setup can resolve the channel's pull request metadata while it
    // creates the session. Use that current plan for both checkout validation
    // and provenance so the provider sees the verified head SHA and repository.
    const resolvedPullRequest = pullRequestCheckoutPlan(context.context)
    pullRequest = resolvedPullRequest
    checkoutPullRequest = Boolean(resolvedPullRequest && (!paths || paths.some(path => !path || !resolvedPullRequest.mount || resolvedPullRequest.mount === path || resolvedPullRequest.mount.startsWith(`${path}/`))))
    if (resolvedPullRequest && checkoutPullRequest) {
      // Give the Driver shell a real checkout so it can fetch, commit, and push with the Agent forge access.
      await preparePullRequestCheckout(session, resolvedPullRequest, {
        abortSignal: context.input.abortSignal,
        env: await forgeGitEnvironment(providerMetadataContext(context), context.runtime, resolvedPullRequest, context.input.abortSignal),
      })
    }
  }
  catch (error) {
    await session.close({ abortSignal: context.input.abortSignal }).catch(() => undefined)
    throw error
  }
  const providerMount = checkoutPullRequest ? pullRequest?.mount : undefined
  const provenance = providerSourceProvenance(context, materializedSources, providerMount, checkoutPullRequest ? pullRequest : undefined)
  const gitInit = await session.exec("git", ["init", "-q"], { abortSignal: context.input.abortSignal })
  // Workspace adapters may return the legacy host-style `code` field.
  // SAFETY: legacy workspace adapters expose `code` while the production contract exposes `exitCode`.
  const gitInitCode = gitInit.exitCode ?? (gitInit as { code?: number }).code
  if (gitInitCode !== 0) {
    await session.close({ abortSignal: context.input.abortSignal }).catch(() => undefined)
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

/** Closes the Workspace session. It commits the changes only when the invocation completed without `failed`. */
async function closeWorkspace(context: AgentAdapterRunContext, session: WorkspaceSession | undefined, failed: boolean, abortSignal: AbortSignal) {
  if (!session) return
  try {
    if (failed || !context.workspaceDefinition || context.workspaceMode !== "write") return
    if (workspaceAutoCommitDisabled(context.workspaceDefinition, context.workspaceAutoCommit)) return
    const diff = await session.diff({ abortSignal })
    const definition = workspaceDefinitionWithAutoCommitRules(context.workspaceDefinition, context.workspaceAutoCommit)
    const commit = resolveWorkspaceAutoCommit(definition, diff)
    if (!commit) return
    await session.commit({ abortSignal, message: commit.message || "provider-workspace-session" })
    setAgentWorkspaceDiff(context.context, diff)
  }
  finally {
    await session.close({ abortSignal })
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
    context.instructions,
    resolveMessageChannelInstructions(context.context, context),
    agentOutputInstructions(context.output),
  ].map(value => value?.trim()).filter((value): value is string => Boolean(value)).join("\n\n")
  return content ? await composeInstructionDocument(content, {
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
// The image types that the provider runtime sends to the model as image input
// (`isProviderSendTurnSupportedImageMimeType` in `@t3tools/contracts`).
const providerInlineImageMediaTypes = new Set(["image/gif", "image/jpeg", "image/png", "image/webp"])

function imageMediaTypeFromBytes(declared: string, bytes: Uint8Array): string {
  const starts = (offset: number, ...signature: number[]) => signature.every((byte, index) => bytes[offset + index] === byte)
  if (starts(0, 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)) return "image/png"
  if (starts(0, 0xFF, 0xD8, 0xFF)) return "image/jpeg"
  if (starts(0, 0x47, 0x49, 0x46, 0x38)) return "image/gif"
  if (starts(0, 0x52, 0x49, 0x46, 0x46) && starts(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp"
  return declared.toLowerCase()
}

// `attachmentBytes` raises these when an attachment does not fit in the remaining bytes.
const overBudgetAttachmentCodes = new Set(["AGENT_R0702", "AGENT_R0705", "AGENT_R0706", "AGENT_R0707"])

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
    : isArrayBufferValue(data) ? new Uint8Array(data) : isUint8ArrayValue(data) ? new Uint8Array(data) : attachmentStringBytes(data, part.mediaType)
  if (bytes.byteLength > maxBytes) throw agentDiagnostics.AGENT_R0707({ message: `[vitehub] Provider attachment exceeds maxBytes (${maxBytes}).` })
  return bytes
}

/**
 * Current and coalesced input attachments use the byte budget first and must resolve. Images
 * from the other user messages in this turn's prompt, such as chat history kept by
 * `triggerHistory.maxImages`, use what remains; one that cannot be read or does not fit is left out.
 * The report names every attachment that the model receives or that was left out, with the reason.
 */
async function prepareAttachments(runtime: ProviderRuntime, context: AgentAdapterRunContext, threadId: ThreadId, maxBytes: number, resumed: boolean, includeHistory: boolean, provider: ProviderAgentAdapterOptions["provider"]) {
  const owners = new Map<AttachmentPart, Message>(context.messages.flatMap(message => message.parts.filter(isAttachmentPart).map(part => [part, message] as const)))
  const entry = (part: AttachmentPart, origin: InputAttachmentOrigin) => inputAttachmentEntry(part, owners.get(part), origin)
  const current = providerInputAttachments(context.messages, context.runtime.run?.messageId)
  const currentParts = new Set<AttachmentPart>(current)
  const historyMessages = (resumed ? latestUserMessages(context.messages) : context.messages).filter(message => message.role === "user")
  const report: InputAttachmentsReport = { sent: [], skipped: selectedOutAttachments(historyMessages) }
  const history: AttachmentPart[] = []
  for (const part of historyMessages.flatMap(message => message.parts.filter(isAttachmentPart))) {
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
  let remaining = maxBytes
  const resolved = new Map<AttachmentPart, Uint8Array>()
  for (const part of current) {
    if (part.type !== "image") throw agentDiagnostics.AGENT_R0708({ message: "[vitehub] Provider Agent Drivers currently support image attachments only." })
    const bytes = await attachmentBytes(part, remaining)
    remaining -= bytes.byteLength
    resolved.set(part, bytes)
  }
  for (const part of history) {
    if (remaining <= 0) {
      report.skipped.push({ ...entry(part, "history"), reason: "byte-budget" })
      continue
    }
    try {
      const bytes = await attachmentBytes(part, remaining)
      remaining -= bytes.byteLength
      resolved.set(part, bytes)
    } catch (error) {
      const code = isRuntimeRecord(error) ? error.code : undefined
      report.skipped.push({ ...entry(part, "history"), reason: typeof code === "string" && overBudgetAttachmentCodes.has(code) ? "byte-budget" : attachmentFetchFailure(error) })
    }
  }
  if (!resolved.size) return { report }
  await mkdir(runtime.attachmentsDirectory, { recursive: true })
  const attachments = []
  // Keep message order so the images line up with the history they came from.
  for (const part of [...history, ...current]) {
    const bytes = resolved.get(part)
    if (!bytes) continue
    const mediaType = imageMediaTypeFromBytes(part.mediaType, bytes)
    const inline = providerInlineImageMediaTypes.has(mediaType)
    const staged = { ...entry(part, currentParts.has(part) ? "current" : "history"), bytes: bytes.byteLength, mediaType }
    if (!inline && provider === "claude-code") {
      report.skipped.push({ ...staged, reason: "not-inline" })
      continue
    }
    const id = attachmentId(threadId)
    const extension = imageExtensions[mediaType] || extname(part.name || "").toLowerCase() || ".bin"
    await writeFile(join(runtime.attachmentsDirectory, `${id}${extension}`), bytes)
    // The provider runtime gives the model only the saved path of other image types.
    if (inline) report.sent.push(staged)
    else report.skipped.push({ ...staged, reason: "not-inline" })
    attachments.push({
      id,
      mimeType: mediaType,
      name: part.name || basename(`${id}${extension}`),
      sizeBytes: bytes.byteLength,
      // SAFETY: Provider driver normalization establishes the asserted provider runtime contract.
      type: "image" as const,
    })
  }
  return attachments.length ? { attachments, report } : { report }
}

function approvalDecision(approved: boolean): ProviderApprovalDecision {
  return approved ? "accept" : "decline"
}

async function respondToInput(runtime: ProviderRuntime, threadId: ThreadId, messages: Message[], approvals: Map<string, (approved: boolean) => boolean>, capabilityApprovalIds: Set<string>): Promise<boolean> {
  let responded = false
  for (const part of latestUserMessages(messages).flatMap(message => message.parts)) {
    if (part.type === "approval-decision") {
      const resolveApproval = approvals.get(part.id)
      if (resolveApproval) {
        responded = resolveApproval(part.approved) || responded
      }
      else if (!capabilityApprovalIds.has(part.id)) {
        responded = true
        // SAFETY: Provider driver normalization establishes the asserted provider runtime contract.
        await runtime.respondToRequest(threadId, part.id as never, approvalDecision(part.approved))
      }
    }
    if (part.type === "data-agent-input" && part.data && typeof part.data === "object") {
      // SAFETY: Provider driver normalization establishes the asserted provider runtime contract.
      const data = part.data as { answers?: unknown, requestId?: unknown }
      if (typeof data.requestId === "string" && data.answers && typeof data.answers === "object") {
        responded = true
        // SAFETY: Provider driver normalization establishes the asserted provider runtime contract.
        await runtime.respondToUserInput(threadId, data.requestId as never, data.answers as ProviderUserInputAnswers)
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
  previousTotalProcessedTokens?: number
  lastUsageEvent?: object
  reasoningOutputTokens: number
  reasoningOutputTokensComplete: boolean
  observedPartition: boolean
}

function usageEvent(event: Extract<ProviderRuntimeEvent, { type: "thread.token-usage.updated" }>, options: {
  accumulator: ProviderInvocationUsageAccumulator
  model?: string
  provider: ProviderHarness
  resumed: boolean
  transport?: "gateway"
}): StreamEvent {
  const partitionedUsage = providerHarnessProfile(options.provider).usage === "cumulative-partitions"
  const usage = event.payload.usage
  const usedTokens = usage.usedTokens ?? usage.lastUsedTokens
  const inputTokens = usage.inputTokens ?? usage.lastInputTokens
  const outputTokens = usage.outputTokens ?? usage.lastOutputTokens
  const partitionTotal = inputTokens !== undefined && outputTokens !== undefined ? inputTokens + outputTokens : undefined
  // `eventId` identifies the telemetry update, not the response partition.
  // Using it here makes every snapshot look like a new response and prevents
  // Codex usage updates from completing a single partition.
  const responseIdentity = event.itemId
  const signature = responseIdentity === undefined
    ? JSON.stringify([inputTokens, outputTokens, usage.cachedInputTokens, usage.reasoningOutputTokens, usedTokens])
    : JSON.stringify([responseIdentity, inputTokens, outputTokens, usage.cachedInputTokens, usage.reasoningOutputTokens, usedTokens])
  const cumulative = usage.totalProcessedTokens
  // A sole raw itemless snapshot can acquire its first measured partition.
  // A changed known cumulative total instead establishes a distinct partition.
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
    // Without a response boundary, snapshots cannot establish invocation totals.
    // Keep the latest measured evidence raw so it cannot be priced as a call.
    // A cumulative-only snapshot still supports the legacy invocation total;
    // ambiguity begins once an actual response partition is observed.
    // An identity-free snapshot without measurable input/output tokens is
    // cumulative evidence only; keep the legacy cumulative fallback available
    // until an actual partition has been observed.
    if (partitionTotal !== undefined) options.accumulator.observedPartition = true
    // Same-total itemless snapshots enrich or correct the current measured call;
    // they do not introduce an uncorrelatable partition.
    const sameMeasuredCall = partitionTotal !== undefined
      && cumulative !== undefined
      && cumulative === options.accumulator.previousTotalProcessedTokens
      && options.accumulator.calls.at(-1)?.usage !== undefined
    if (partitionTotal !== undefined && !sameMeasuredCall) {
      options.accumulator.partitionComplete = false
      options.accumulator.identityAmbiguous = true
    }
    const snapshot = { ...(options.model ? { model: options.model } : {}), provider: options.provider, ...(options.transport ? { transport: options.transport } : {}), raw: usage }
    if (options.accumulator.lastUsageEvent && options.accumulator.lastResponseIdentity === undefined && options.accumulator.previousTotalProcessedTokens === undefined) {
      options.accumulator.calls[options.accumulator.calls.length - 1] = snapshot
    }
    else options.accumulator.calls.push(snapshot)
    options.accumulator.lastCallIdentity = undefined
  }
  if (unmatchedIdentityFree || (partitionedUsage && responseIdentity === undefined && cumulative !== undefined && options.accumulator.lastResponseIdentity !== undefined)) options.accumulator.identityAmbiguous = true
  // An itemless measured partition cannot be attributed to a prior identified
  // response (even when that response already has a measured call). Keep the
  // aggregate unknown rather than pricing evidence from an unrelated response.
  if (partitionedUsage && responseIdentity === undefined && partitionTotal !== undefined
    && options.accumulator.lastResponseIdentity !== undefined) {
    options.accumulator.identityAmbiguous = true
  }
  // An itemless measured snapshot cannot complete an earlier raw-only call
  // unless the narrowly proven sole-call completion path applies. Keep the
  // aggregate unknown whenever an unresolved call would otherwise be hidden.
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
      raw: usage,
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
      raw: usage,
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
      // Clear ambiguity only when every retained call now has measured usage.
      // Earlier unresolved raw-only partitions must keep aggregate evidence unknown.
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
      raw: usage,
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
    // A later snapshot can complete or correct the latest response's details.
    const calls = options.accumulator.calls
    options.accumulator.cachedInputTokensComplete = calls.every(call => typeof call.usage?.details?.cachedInputTokens === "number")
    options.accumulator.reasoningOutputTokensComplete = calls.every(call => typeof call.usage?.details?.reasoningOutputTokens === "number")
    options.accumulator.cachedInputTokens = calls.reduce((total, call) => total + (typeof call.usage?.details?.cachedInputTokens === "number" ? call.usage.details.cachedInputTokens : 0), 0)
    options.accumulator.reasoningOutputTokens = calls.reduce((total, call) => total + (typeof call.usage?.details?.reasoningOutputTokens === "number" ? call.usage.details.reasoningOutputTokens : 0), 0)
  }
  options.accumulator.previousTotalProcessedTokens = cumulative
  options.accumulator.lastSignature = signature
  options.accumulator.lastResponseIdentity = responseIdentity
  options.accumulator.lastUsageEvent = event
  const accumulatedPartition = partitionedUsage && options.accumulator.observedPartition && options.accumulator.partitionComplete && !options.accumulator.identityAmbiguous
  const totalTokens = accumulatedPartition
    ? options.accumulator.inputTokens + options.accumulator.outputTokens
    : partitionedUsage && options.accumulator.observedPartition
      ? undefined
      : partitionTotal ?? usedTokens ?? (options.resumed ? undefined : cumulative)
  // Codex reports thread-wide totalProcessedTokens alongside latest-response partitions.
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
      raw: usage,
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

function terminalUsageEvent(event: Extract<ProviderRuntimeEvent, { type: "turn.completed" | "turn.aborted" }>, options: {
  model?: string
  provider: ProviderHarness
  transport?: "gateway"
}): StreamEvent | undefined {
  const usage = event.payload.tokenUsage
  if (!usage || usage.usageStatus === "unavailable"
    || usage.inputTokens === undefined || usage.outputTokens === undefined
    || !Number.isFinite(usage.inputTokens) || !Number.isFinite(usage.outputTokens)) return
  // The runtime accumulates these counters within this turn, including after
  // resume. Latest-response snapshots cannot establish the same totals.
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
        outputTokenDetails: { ...(usage.reasoningTokens === undefined ? {} : { reasoningTokens: usage.reasoningTokens }) },
        details: { usageStatus: usage.usageStatus, usageScope: usage.usageScope, hasSubagents: usage.hasSubagents },
      },
    },
  }
}

function providerDataEvent(event: ProviderRuntimeEvent): StreamEvent {
  // SAFETY: Provider driver normalization establishes the asserted provider runtime contract.
  const payload = event.payload as Record<string, unknown>
  const id = event.itemId
    || (typeof payload.toolUseId === "string" ? payload.toolUseId : undefined)
    || (typeof payload.taskId === "string" ? payload.taskId : undefined)
    || event.requestId
    || event.turnId
    || event.eventId
  return { data: { kind: event.type, value: event.payload }, id, type: "data-agent-event" }
}

const providerDataItemTypes = new Set(["user_message", "assistant_message", "reasoning", "plan", "review_entered", "review_exited", "context_compaction", "error", "unknown"])

function isProviderToolItem(itemId: string | undefined, itemType: string): itemId is string {
  return Boolean(itemId) && !providerDataItemTypes.has(itemType)
}

function record(value: unknown): Record<string, unknown> | undefined {
  // SAFETY: Provider driver normalization establishes the asserted provider runtime contract.
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function providerResultError(value: unknown): string | undefined {
  const content = record(value)?.content
  if (typeof content === "string") return content || undefined
  if (!Array.isArray(content)) return
  const text = content.flatMap((part) => {
    const block = record(part)
    return typeof block?.text === "string" && block.text ? [block.text] : []
  }).join("\n")
  return text || undefined
}

function providerToolName(event: Extract<ProviderRuntimeEvent, { type: "item.completed" | "item.started" }>): string | undefined {
  const data = record(event.payload.data)
  const item = record(data?.item)
  return typeof data?.toolName === "string"
    ? data.toolName
    : typeof item?.tool === "string"
      ? item.tool
      : undefined
}

function providerToolDetails(event: Extract<ProviderRuntimeEvent, { type: "item.completed" | "item.started" }>) {
  const data = record(event.payload.data)
  const item = record(data?.item)
  const error = record(item?.error)
  const errorMessage = typeof error?.message === "string" ? error.message : providerResultError(data?.result)
  const isMcpTool = event.payload.itemType === "mcp_tool_call"
  const isCodexMcpTool = isMcpTool && item?.type === "mcpToolCall"
  const title = event.payload.title
  const failed = event.payload.status === "failed"
    || event.payload.status === "declined"
    || item?.status === "failed"
    || item?.status === "declined"
  return {
    durationMs: typeof item?.durationMs === "number" ? item.durationMs : undefined,
    error: failed
      ? errorMessage || event.payload.detail || "Provider tool failed."
      : undefined,
    input: isCodexMcpTool ? item.arguments : isMcpTool && data?.input !== undefined ? data.input : event.payload.data,
    output: isCodexMcpTool ? item.result : isMcpTool && data?.result !== undefined ? data.result : event.payload.data ?? event.payload.detail,
    title: isMcpTool && typeof title === "string" && title !== "MCP tool call" && title.trim()
      ? title
      : event.payload.itemType === "command_execution" ? commandTitle(data?.command) : undefined,
  }
}

// Codex wraps each command in a login shell. The inner command says what ran.
const shellWrapper = /^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh -l?c (?:'([\s\S]*)'|"([\s\S]*)")$/

function commandTitle(command: unknown): string | undefined {
  if (typeof command !== "string" || !command.trim()) return
  const wrapped = shellWrapper.exec(command.trim())
  if (!wrapped) return command.trim()
  const [, single, double = ""] = wrapped
  return single !== undefined ? single.replaceAll("'\\''", "'") : double.replaceAll(/\\(["\\$`])/g, "$1")
}

function providerToolActivity(
  event: Extract<ProviderRuntimeEvent, { type: "item.completed" | "item.started" }>,
  tools: AgentToolSet | undefined,
) {
  const name = providerToolName(event)
  // SAFETY: Provider driver normalization establishes the asserted provider runtime contract.
  return name && tools?.[name]?.activity ? tools[name].activity : { kind: "tool" as const }
}

function providerToolTitle(
  event: Extract<ProviderRuntimeEvent, { type: "item.completed" | "item.started" }>,
  tools: AgentToolSet | undefined,
  title: string | undefined,
  titles: Map<string, string>,
) {
  const name = providerToolName(event)
  if (title && event.itemId) titles.set(event.itemId, title)
  const resolved = title ?? (event.itemId ? titles.get(event.itemId) : undefined) ?? (name ? tools?.[name]?.title : undefined)
  if (event.type === "item.completed" && event.itemId) titles.delete(event.itemId)
  return resolved?.trim() ? resolved : undefined
}

function providerMessagePhase(event: Extract<ProviderRuntimeEvent, { type: "item.started" }>) {
  const data = record(event.payload.data)
  const item = record(data?.item)
  const phase = item?.phase ?? data?.phase
  if (phase === "commentary") return "commentary"
  if (phase === "final" || phase === "final_answer") return "final"
}

// The runtime reports a spawned sub-agent's messages under the parent turn. The raw
// notification keeps the sub-agent turn, so that text is activity, not the final answer.
function isSubAgentText(event: Extract<ProviderRuntimeEvent, { type: "content.delta" }>): boolean {
  const rawTurnId = record(record(event.raw)?.payload)?.turnId
  return typeof rawTurnId === "string" && event.turnId !== undefined && rawTurnId !== event.turnId
}

function providerTextDeltaId(event: Extract<ProviderRuntimeEvent, { type: "content.delta" }>): string {
  const payload = record(event.payload)
  const segment = typeof payload?.summaryIndex === "number"
    ? payload.summaryIndex
    : typeof payload?.contentIndex === "number"
      ? payload.contentIndex
      : 0
  return [event.payload.streamKind, event.itemId ?? event.turnId ?? "provider", segment].join(":")
}

function providerEvent(event: ProviderRuntimeEvent, tools: AgentToolSet | undefined, messagePhases: ReadonlyMap<string, "commentary" | "final">, options: {
  accumulator: ProviderInvocationUsageAccumulator
  model?: string
  provider: ProviderHarness
  resumed: boolean
  transport?: "gateway"
  toolTitles: Map<string, string>
}): StreamEvent[] {
  switch (event.type) {
    case "content.delta":
      if (event.payload.streamKind === "assistant_text") return [{ id: providerTextDeltaId(event), messageId: event.itemId ?? event.turnId ?? "provider", phase: isSubAgentText(event) ? "commentary" : event.itemId ? messagePhases.get(event.itemId) ?? "final" : "final", text: event.payload.delta, type: "text-delta" }]
      if (event.payload.streamKind === "command_output") return [providerDataEvent(event)]
      if (event.payload.streamKind === "reasoning_text" || event.payload.streamKind === "reasoning_summary_text") return [{ id: providerTextDeltaId(event), text: event.payload.delta, type: "reasoning-delta" }]
      return [{ id: providerTextDeltaId(event), phase: "commentary", text: event.payload.delta, type: "text-delta" }]
    case "item.started": {
      const details = providerToolDetails(event)
      return isProviderToolItem(event.itemId, event.payload.itemType)
        ? [{ activity: providerToolActivity(event, tools), id: event.itemId, input: details.input, name: providerToolName(event) || event.payload.title || event.payload.itemType, title: providerToolTitle(event, tools, details.title, options.toolTitles), type: "tool-call" }]
        : [providerDataEvent(event)]
    }
    case "item.completed": {
      const details = providerToolDetails(event)
      return isProviderToolItem(event.itemId, event.payload.itemType)
        ? [{
            activity: providerToolActivity(event, tools),
            ...details,
            id: event.itemId,
            name: providerToolName(event) || event.payload.title || event.payload.itemType,
            title: providerToolTitle(event, tools, details.title, options.toolTitles),
            type: "tool-result",
          }]
        : event.payload.itemType === "error" && event.payload.detail
          ? [{ error: event.payload.detail, type: "error" }]
          : [providerDataEvent(event)]
    }
    case "request.opened":
      return event.requestId ? [{ id: event.requestId, input: event.payload.args, name: event.payload.requestType, reason: event.payload.detail, type: "approval-request" }] : [providerDataEvent(event)]
    case "request.resolved":
      return event.requestId ? [{ approved: event.payload.decision === "accept" || event.payload.decision === "acceptForSession", id: event.requestId, reason: event.payload.decision, type: "approval-decision" }] : [providerDataEvent(event)]
    case "user-input.requested":
      return event.requestId ? [{ data: { questions: event.payload.questions, requestId: event.requestId, status: "requested" }, type: "data-agent-input" }] : [providerDataEvent(event)]
    case "user-input.resolved":
      return event.requestId ? [{ data: { answers: event.payload.answers, requestId: event.requestId, status: "resolved" }, type: "data-agent-input" }] : [providerDataEvent(event)]
    case "thread.token-usage.updated":
      return [usageEvent(event, options)]
    case "runtime.error":
      return [{ error: event.payload.message, type: "error" }]
    case "runtime.warning":
    case "config.warning":
    case "deprecation.notice":
      return [{ error: "message" in event.payload ? event.payload.message : event.payload.summary, recoverable: true, type: "error" }]
    case "thread.realtime.error":
      return [{ error: event.payload.message, recoverable: true, type: "error" }]
    case "session.exited":
      return event.payload.exitKind === "error" ? [{ error: event.payload.reason || "Provider session exited.", recoverable: event.payload.recoverable, type: "error" }] : [providerDataEvent(event)]
    case "turn.completed":
      const error = event.payload.errorMessage || (event.payload.state === "completed" ? undefined : `Provider turn ${event.payload.state}.`)
      const completedUsage = terminalUsageEvent(event, options)
      const completedEvents: StreamEvent[] = error
        ? [{ error, type: "error" }]
        : [{ reason: event.payload.stopReason || event.payload.state, type: "finish" }]
      return completedUsage ? [completedUsage, ...completedEvents] : completedEvents
    case "turn.aborted":
      const abortedUsage = terminalUsageEvent(event, options)
      const abortedEvents: StreamEvent[] = [{ error: `Provider turn aborted${event.payload.reason ? `: ${event.payload.reason}` : "."}`, type: "error" }]
      return abortedUsage ? [abortedUsage, ...abortedEvents] : abortedEvents
    case "turn.plan.updated":
      return [{ data: event.payload, id: event.turnId ? `plan:${event.turnId}` : undefined, type: "data-agent-plan" }]
    case "turn.diff.updated":
      return [{ data: event.payload, id: event.turnId ? `change:${event.turnId}` : undefined, type: "data-agent-diff" }]
    case "item.updated":
    case "tool.progress":
    case "tool.summary":
    case "task.started":
    case "task.progress":
    case "task.updated":
    case "task.completed":
      return [providerDataEvent(event)]
    default:
      return [providerDataEvent(event)]
  }
}

function isTerminalEvent(event: ProviderRuntimeEvent, turnId: TurnId): boolean {
  return event.turnId === turnId && (event.type === "turn.completed" || event.type === "turn.aborted")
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

/** Claude receives host attachment directories. Keep only directories that map into the Sandbox. */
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
  // With VITEHUB_MODELS=emulate, the run reads no credential and no gateway, and Codex calls only the AI emulator.
  const emulated = resolveModelEmulation(providerMetadataContext(context))
  if (emulated) {
    assertProviderEmulationSupported({ provider: options.provider, sandbox: Boolean(options.sandbox), tools: Object.keys(context.tools || {}).length })
  }
  const chatgptExpiry = !emulated && isChatGPTGateway(options.gateway) ? new AbortController() : undefined
  let chatgptExpiryTimer: ReturnType<typeof setTimeout> | undefined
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
  const transportSessionId = context.runtime.run?.threadId
  const chatSessionId = context.context.get("chat.sessionId")
  const sessionId = chatSessionId || transportSessionId
  const sessionKey = sessionId
    ? JSON.stringify([context.runtime.run?.origin || "unknown", context.invoker.kind, context.invoker.id, sessionId])
    : undefined
  // SAFETY: The provider runtime accepts the transport thread ID or a generated non-empty UUID.
  const threadId = (transportSessionId || crypto.randomUUID()) as ThreadId
  const auxiliary = isAuxiliaryAgentAdapterContext(context)
  // Sandbox, ChatGPT, gateway, and emulator homes last one invocation; replay history on the next one.
  const preservesProviderSession = !auxiliary && !options.sandbox && !chatgptExpiry && !emulated && !(options.gateway && agentDriverGatewayReplacesHome(options.provider)) && (options.provider !== "codex"
    || options.credentials === undefined
    || Boolean(options.credentialProfile?.trim()))
  const releaseSessionLock = sessionKey && !auxiliary
    ? await acquireProviderSessionLock(sessionLocks, sessionKey, effectiveSignal)
    : undefined
  let root: string
  let launchRoot: string | undefined
  let temporaryRoot: { root: string, path: string } | undefined
  // A Sandbox stops its own processes when it closes.
  const providerPass = options.sandbox ? undefined : crypto.randomUUID()
  let releaseCwdLock: (() => void) | undefined
  // driver.cwd is owned by the application. Title and progress summary runs keep a disposable root.
  let ownsRoot = true
  let eventLog: Awaited<ReturnType<typeof open>> | undefined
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
      // An application-owned checkout is shared mutable state. Serialize all provider
      // runs that target the same directory so generated instructions, capabilities,
      // and provider files cannot overlap or restore each other's changes.
      releaseCwdLock = await acquireProviderSessionLock(cwdLocks, providerRoot, effectiveSignal)
    }
    try {
      launchRoot = options.launch === undefined && !options.sandbox && !chatgptExpiry ? undefined : await mkdtemp(join(tmpdir(), "vitehub-provider-launch-"))
      // The provider and its commands run on this host, so they get a temporary
      // directory that the invocation removes. A Sandbox has its own filesystem.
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
  let workspaceSession: WorkspaceSession | undefined
  // Filled after the checkout exists. Workspace commands read it when they run.
  const toolchainPath: string[] = []
  // A pull request can be mounted below the Workspace root. The provider must
  // run from the checkout itself, while the Workspace session keeps the outer
  // root so it can preserve unrelated mounted sources.
  let providerCwd = root
  let workspaceCommandCwd = "/workspace"
  let sourceProvenance: ProviderSourceProvenance[] = []
  let onProviderExit: AgentProviderLaunchCommand["onExit"]
  let runtime: ProviderRuntime | undefined
  let providerLaunchDiagnosticPath: string | undefined
  let providerSandbox: ProviderSandboxSession | undefined
  let clearActiveSandbox: (() => void) | undefined
  let providerSandboxRelay: ProviderSandboxRelay | undefined
  const providerSandboxHomeFiles: Record<string, string | Uint8Array> = {}
  let claudeSandboxPromptFile: string | undefined
  let providerLaunchSecretEnvironmentKeys: readonly string[] = []
  let providerLaunchDiagnosticSecrets: readonly string[] = []
  let providerRuntimeEnvironment: Record<string, string> | undefined
  let chatgptCommandEnvironment: Record<string, string> | undefined
  const workspaceCommandEnvironment = (environment: Record<string, string> | undefined) => {
    const base = chatgptCommandEnvironment ?? providerRuntimeEnvironment
    return workspaceBrowserEnvironment(
      browserRuntimeEnvironment(context.context),
      base ? { ...base, ...environment, ...(chatgptExpiry ? { [chatgptTokenEnvironment]: "", VITEHUB_MCP_BEARER_TOKEN: "" } : {}) } : environment,
    )
  }
  let developerInstructionsDigest: string | undefined
  let sessionStore: PartitionedProviderSessionStore | undefined
  let codexCredentialHome: CodexCredentialHome | undefined
  let toolServer: Awaited<ReturnType<typeof startToolServer>> | undefined
  let chatgptTransport: Awaited<ReturnType<typeof startChatGPTTransport>> | undefined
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
  let caught: unknown
  let completed = false
  let acceptingSteering = true
  let abort: (() => void) | undefined
  let unregister: (() => void) | undefined
    const generatedProviderFiles: GeneratedProviderFile[] = []
  let restoreGeneratedGitMetadata: (() => Promise<void>) | undefined
    let claudePromptFile: string | undefined
  let providerSkillDirectory: string | undefined
  const memoryResumeState = preservesProviderSession && sessionKey ? resumeCursors.get(sessionKey) : undefined
  let pendingResumeCursor = memoryResumeState?.cursor
  let resumeInstructions = memoryResumeState?.instructions
  let deferredSessionConsume: Promise<void> | undefined
  let runtimeCleanupDeferred = false
  let deferredRuntimeCleanup: Promise<void> | undefined
  let deferredRuntimeFailure: unknown
  let releaseDeferredRuntimeStopped: (() => void) | undefined
  const deferredRuntimeStopped = new Promise<void>((resolve) => {
    releaseDeferredRuntimeStopped = resolve
  })
  let rootCleanup: Promise<void> | undefined
  const closeProviderSandbox = async () => {
    // Closing a Sandbox can synchronize an authoritative cwd back, so a close failure fails the invocation.
    await Promise.all([
      providerSandboxRelay?.close().catch(() => undefined),
      providerSandbox?.session.close(),
    ])
  }
  const removeOwnedRoot = () => ownsRoot ? removeProviderRoot(root) : Promise.resolve()
  // A command can leave a file that the invocation cannot remove. That must not fail
  // the invocation. A later invocation removes the root after this process stops.
  const removeTemporaryRoot = () => temporaryRoot ? removeProviderRoot(temporaryRoot.root).catch(() => undefined) : Promise.resolve()
  const removeRoots = () => Promise.all([
    removeOwnedRoot(),
    removeTemporaryRoot(),
    launchRoot ? rm(launchRoot, { force: true, recursive: true }) : undefined,
  ]).then(() => undefined)
  const stopPassProcesses = () => providerPass ? stopMarkedProcesses(providerPassEnvironmentKey, providerPass) : Promise.resolve()
  const cleanupRoot = () => rootCleanup ??= closeProviderSandbox().then(stopPassProcesses).then(removeRoots, async (error: unknown) => {
    await removeRoots().catch(() => undefined)
    throw error
  })
  let workspaceCleanupDeferred = false
  let deferredWorkspaceCleanup: Promise<void> | undefined
  const activeWorkspaceCommands = new Set<Promise<unknown>>()
  let releaseWorkspaceCleanup: (() => void) | undefined
  const workspaceCleanup = new Promise<void>((resolve) => {
    releaseWorkspaceCleanup = resolve
  })
  let clearActiveWorkspaceCommands: (() => void) | undefined
  let clearActiveWorkspaceFiles: (() => void) | undefined
  const observeLateCleanup = (cleanup: Promise<void>) => {
    void cleanup.catch(() => undefined)
    try {
      context.runtime.waitUntil(cleanup)
    }
    catch {}
  }
  const deferRuntimeCleanup = (cleanup: Promise<void>) => {
    runtimeCleanupDeferred = true
    deferredRuntimeCleanup = cleanup
    observeLateCleanup(cleanup)
  }
  const deferSessionConsume = (cleanup: Promise<void>) => {
    deferredSessionConsume = cleanup
    observeLateCleanup(cleanup)
  }
  const deferWorkspaceSessionCleanup = (cleanup: Promise<void>) => {
    workspaceCleanupDeferred = true
    deferredWorkspaceCleanup = cleanup
    observeLateCleanup(cleanup)
  }
  const releaseCodexCredentialHome = async (reason?: unknown) => {
    const home = codexCredentialHome
    if (!home) return
    await home.release(reason)
    if (codexCredentialHome === home) codexCredentialHome = undefined
  }
  const finalizeDeferredRuntime = async (sessionThreadId?: ThreadId, turnId?: TurnId) => {
    try {
      if (sessionThreadId && turnId) await runtime!.interruptTurn(sessionThreadId, turnId).catch(() => undefined)
      if (sessionThreadId) await runtime!.stopSession(sessionThreadId)
    }
    finally {
      try {
        await runtime!.close()
      }
      catch (error) {
        deferredRuntimeFailure = codexRuntimeCleanupFailure(error)
        throw error
      }
      finally {
        releaseDeferredRuntimeStopped?.()
        await workspaceCleanup
        await cleanupRoot()
      }
    }
  }
  try {
    effectiveSignal?.throwIfAborted()
    const preparedWorkspace = await waitForProviderOperation(
      prepareWorkspace(context, root, !ownsRoot, toolchainPath),
      effectiveSignal,
      async (lateWorkspace) => {
        try {
          await lateWorkspace?.session?.close()
        }
        finally {
          await cleanupRoot()
        }
      },
      deferWorkspaceSessionCleanup,
      cleanupRoot,
    )
    workspaceSession = preparedWorkspace?.session
    sourceProvenance = preparedWorkspace?.provenance || []
    if (preparedWorkspace?.projectRoot) {
      providerCwd = preparedWorkspace.projectRoot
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
    if (workspaceSession) {
      clearActiveWorkspaceFiles = setActiveAgentWorkspaceFiles(context.context, {
        async readFile(path) {
          try {
            return { active: true, body: await workspaceSession!.readFile(path, { encoding: "binary" }) }
          }
          catch {
            return { active: true, body: undefined }
          }
        },
      })
      clearActiveWorkspaceCommands = setActiveAgentWorkspaceCommands(context.context, (command, args, execOptions) => {
        const environment = workspaceCommandEnvironment(execOptions?.env)
        const execution = workspaceSession!.exec(command, args, {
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
      // In-place runs have no Workspace session, but capability commands still need to execute
      // in the provider checkout. Bind them directly to the local host and map /workspace paths.
      clearActiveWorkspaceCommands = setActiveAgentWorkspaceCommands(context.context, async (command, args, execOptions) => {
        const requested = execOptions?.cwd || "/workspace"
        const suffix = requested.replace(/^\/workspace(?:\/|$)/, "")
        const cwd = resolve(root, suffix)
        if (cwd !== root && !cwd.startsWith(`${root}/`)) throw agentDiagnostics.AGENT_WORKSPACE_COMMAND_CWD_OUTSIDE()
        const { abortSignal, ...hostOptions } = execOptions || {}
        const environment = workspaceCommandEnvironment(execOptions?.env)
        const execution = localWorkspaceHost({ path: [browserRuntimeEnvironment(context.context)?.PATH, ...toolchainPath].filter((entry): entry is string => Boolean(entry)) }).exec(command, args, {
          ...hostOptions,
          ...(environment ? { env: environment } : {}),
          cwd: execOptions?.cwd === undefined ? providerCwd : cwd,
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
    codexCredentialHome = emulated ? undefined : await waitForProviderOperation(
      prepareCodexCredentialHome(options, context),
      effectiveSignal,
      async (home) => {
        codexCredentialHome = home
        try {
          await releaseCodexCredentialHome()
        }
        catch {
          await releaseCodexCredentialHome()
        }
      },
      observeLateCleanup,
    )
    const resolverContext: AgentProviderCredentialContext<TRuntimeConfig> = {
      ...providerMetadataContext(context),
      abortSignal: effectiveSignal,
      purpose: "invocation",
    }
    // A run that opts out of the managed checkout still acts on its pull
    // request's repositories, so keep credentials scoped to them. Other runs
    // reach the Agent's GitHub Sources.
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
    // The emulator owns the run. Only a Sandbox run has no temporary root, and the emulator cannot reach a Sandbox.
    let emulatedCodexHome: string | undefined
    let gateway: ResolvedAgentDriverGateway | undefined
    if (emulated) {
      if (!temporaryRoot) throw agentDiagnostics.AGENT_MODELS_EMULATE_SANDBOX_UNSUPPORTED()
      emulatedCodexHome = join(temporaryRoot.root, "codex-home")
      await mkdir(emulatedCodexHome, { mode: 0o700 })
      gateway = await waitForProviderOperation(emulatedCodexGateway(resolverContext, { cwd: providerCwd, root: temporaryRoot.root }), effectiveSignal)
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
      else chatgptExpiryTimer = setTimeout(expire, Math.min(remaining, 2_147_483_647))
      effectiveSignal?.throwIfAborted()
    }
    if (gateway?.chatgpt) {
      chatgptTransport = await waitForProviderOperation(
        startChatGPTTransport(gateway.chatgpt, effectiveSignal),
        effectiveSignal,
        transport => transport.close(),
        observeLateCleanup,
      )
      gateway = {
        ...gateway,
        environment: { [chatgptTokenEnvironment]: "" },
        launchArgs: chatgptCodexLaunchArgs(chatgptTransport.url),
      }
    }
    // driver.env can override the forge access environment. The gateway owns its own variables. Auxiliary and emulated
    // runs compose driver.env.T3CODE_CODEX_LAUNCH_ARGS into their launch arguments below, before the gateway arguments.
    const providerEnvironmentOverrides = withAgentDriverGatewayEnvironment(gateway, githubEnvironment
      ? { ...githubEnvironment, ...configuredEnvironmentOverrides }
      : configuredEnvironmentOverrides, { auxiliary: auxiliary || emulated })
    if (codexCredentialHome && providerEnvironmentOverrides?.CODEX_HOME !== undefined) {
      throw agentDiagnostics.AGENT_R0713({ message: "[vitehub] driver.credentials owns CODEX_HOME and cannot be combined with resolved driver.env.CODEX_HOME." })
    }
    if ((options.reasoningEffort !== undefined || options.reasoningSummary !== undefined)
      && providerEnvironmentOverrides?.T3CODE_CODEX_LAUNCH_ARGS !== undefined) {
      throw agentDiagnostics.AGENT_R0714({ message: "[vitehub] Codex reasoning options cannot be combined with resolved driver.env.T3CODE_CODEX_LAUNCH_ARGS." })
    }
    if (options.provider === "codex" && providerEnvironmentOverrides?.T3_MCP_BEARER_TOKEN !== undefined && providerEnvironmentOverrides.VITEHUB_MCP_BEARER_TOKEN === undefined) {
      throw agentDiagnostics.AGENT_MCP_BEARER_TOKEN_RENAMED()
    }
    const finalizeLateRuntimeCreation = async () => {
      releaseDeferredRuntimeStopped?.()
      await workspaceCleanup
      await cleanupRoot()
    }
    if (options.sessionStorePath !== undefined && (typeof options.sessionStorePath !== "string" || !options.sessionStorePath.trim())) {
      throw agentDiagnostics.AGENT_R0715({ message: "[vitehub] driver.sessionStorePath must be a non-empty string." })
    }
    sessionStore = options.sessionStorePath && preservesProviderSession && sessionKey
      ? partitionProviderSessionStore(
          await waitForProviderOperation(
            providerSessionStore(options.sessionStorePath, createSqliteProviderRuntimeSessionStore),
            effectiveSignal,
          ),
          sessionKey,
          options.provider,
        )
      : undefined
    const durableResumeState = sessionStore
      ? await waitForProviderOperation(
          sessionStore.consume(),
          effectiveSignal,
          () => undefined,
          deferSessionConsume,
        )
      : undefined
    let resumeCursor = pendingResumeCursor ?? durableResumeState?.cursor
    if (pendingResumeCursor === undefined && durableResumeState !== undefined) {
      pendingResumeCursor = durableResumeState.cursor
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
    providerRuntimeEnvironment = providerEnvironment({
      ...(!codexCredentialHome ? inheritedHomeEnvironment(options.provider) : {}),
      // Test fixtures, tool caches, and Node's compile cache go to $TMPDIR. driver.env can replace it.
      ...(temporaryRoot ? { TEMP: temporaryRoot.path, TMP: temporaryRoot.path, TMPDIR: temporaryRoot.path } : {}),
      ...providerEnvironmentOverrides,
      ...capabilityEnvironment,
      VITEHUB_BROWSER_ACTIVE: capabilityEnvironment?.VITEHUB_BROWSER_ACTIVE || "0",
      ...(providerPass ? { [providerPassEnvironmentKey]: providerPass } : {}),
      ...(capabilityEnvironment?.LD_LIBRARY_PATH
        ? { LD_LIBRARY_PATH: [capabilityEnvironment.LD_LIBRARY_PATH, providerEnvironmentOverrides?.LD_LIBRARY_PATH].filter(Boolean).join(delimiter) }
        : {}),
      // driver.toolchain comes after managed capability commands and before the host PATH.
      ...(capabilityEnvironment?.PATH || toolchainPath.length
        ? { PATH: `${[capabilityEnvironment?.PATH, ...toolchainPath].filter(Boolean).join(delimiter)}${delimiter}${providerEnvironmentOverrides?.PATH || process.env.PATH || ""}` }
        : {}),
    })
    // A fresh Codex Home has no sign-in, config, or MCP server that could reach a real provider.
    if (emulatedCodexHome) providerRuntimeEnvironment.CODEX_HOME = emulatedCodexHome
    const nativeUnattendedTools = options.provider === "codex" && options.permissions === "allow-edits-unattended" && Object.keys(context.tools || {}).length > 0
    const providerAgentTools = context.tools ? withAgentToolExecutionBudget(context.tools, context.executionBudget) : context.tools
    if (nativeUnattendedTools) {
      toolServer = await waitForProviderOperation(
        startToolServer(providerAgentTools!, effectiveSignal, emitToolEvent, capabilityApprovals, capabilityApprovalIds),
        effectiveSignal,
        lateToolServer => lateToolServer.close(),
        observeLateCleanup,
      )
      if (!gateway?.chatgpt) providerRuntimeEnvironment.VITEHUB_MCP_BEARER_TOKEN = toolServer.mcp.authorizationHeader.slice("Bearer ".length)
    }
    let providerLauncher: string | undefined
    let chatgptHome: string | undefined
    if (gateway?.chatgpt) {
      if (!launchRoot || typeof providerCommand !== "string") throw agentDiagnostics.AGENT_R1015()
      providerRuntimeEnvironment.VITEHUB_MCP_BEARER_TOKEN = ""
      chatgptCommandEnvironment = { ...providerRuntimeEnvironment, [chatgptTokenEnvironment]: "" }
      chatgptHome = join(launchRoot, "codex-home")
      await mkdir(chatgptHome, { mode: 0o700 })
      providerRuntimeEnvironment.CODEX_HOME = chatgptHome
      providerRuntimeEnvironment = Object.fromEntries(Object.entries(providerRuntimeEnvironment).filter(([key]) => chatgptLaunchEnvironmentKeys.has(key)))
      // Codex also launches helpers such as git outside shell tools. Pin their
      // search path to the host, resolving relative entries before changing cwd.
      providerRuntimeEnvironment.PATH = (process.env.PATH ?? "").split(delimiter).filter(Boolean).map(entry => resolve(entry)).join(delimiter)
      delete providerRuntimeEnvironment.PATHEXT
      if (process.env.PATHEXT !== undefined) providerRuntimeEnvironment.PATHEXT = process.env.PATHEXT
      providerLaunchSecretEnvironmentKeys = providerSecretEnvironmentKeys(providerEnvironmentOverrides, [chatgptTokenEnvironment, "VITEHUB_MCP_BEARER_TOKEN"])
      const launcher = await materializeProviderLauncher(launchRoot, { command: process.execPath, args: [providerCommand] }, providerLaunchSecretEnvironmentKeys, [], providerCwd, undefined, gateway.chatgpt.clientInfo, [...Object.keys(providerRuntimeEnvironment), "VITEHUB_MCP_BEARER_TOKEN"])
      providerLauncher = launcher.path
      providerLaunchDiagnosticPath = launcher.diagnosticPath
    }
    if (options.launch !== undefined) {
      if (typeof providerCommand !== "string") {
        throw agentDiagnostics.AGENT_R0716({ message: "[vitehub] driver.providerSettings.binaryPath must be a string." })
      }
      const requiredEnvironment = Object.freeze([
        "VITEHUB_BROWSER_ACTIVE",
        // A launcher that forwards only required names must keep the credential or emulator Codex Home.
        ...(codexCredentialHome || emulatedCodexHome ? ["CODEX_HOME"] : []),
        ...(Object.keys(context.tools || {}).length ? ["VITEHUB_MCP_BEARER_TOKEN"] : []),
        ...Object.keys(gateway?.environment || {}),
      ])
      providerLaunchSecretEnvironmentKeys = providerSecretEnvironmentKeys(providerEnvironmentOverrides, requiredEnvironment)
      const launchContext: AgentProviderLaunchContext<TRuntimeConfig> = {
        ...resolverContext,
        command: providerCommand,
        providerCommand,
        cwd: providerCwd,
        environment: Object.freeze({ ...providerRuntimeEnvironment }),
        requiredEnvironment,
      }
      const launch = normalizedProviderLaunch(await waitForProviderOperation(
        Promise.resolve(resolveRuntimeValue(options.launch, launchContext)),
        effectiveSignal,
      ))
      if (launch.prepare) await waitForProviderOperation(Promise.resolve(launch.prepare({ abortSignal: effectiveSignal })), effectiveSignal)
      effectiveSignal?.throwIfAborted()
      providerLaunchDiagnosticSecrets = providerLaunchSecretValues(launch)
      onProviderExit = launch.onExit
      invariant(launchRoot, "the Provider Agent Driver creates launchRoot whenever driver.launch is set")
      const materializedLauncher = await waitForProviderOperation(
        materializeProviderLauncher(launchRoot, launch, providerLaunchSecretEnvironmentKeys, providerLaunchDiagnosticSecrets, providerCwd),
        effectiveSignal,
      )
      providerLauncher = materializedLauncher.path
      providerLaunchDiagnosticPath = materializedLauncher.diagnosticPath
    }
    // Launch may restore source Git ancestry after Workspace initialization.
    // Only host-prepared checkout ancestry owns an otherwise ordinary Workspace root.
    let pullRequestRoot = preparedWorkspace?.pullRequestRoot === true
      || (!ownsRoot && Boolean(await lstat(join(root, ".git")).catch(() => undefined)))
    if (!pullRequestRoot && workspaceSession && !preparedWorkspace?.projectRoot) {
      const expected = await waitForProviderOperation(
        preparedProviderCheckoutHead(root),
        effectiveSignal,
      )
      if (expected) {
        const head = await waitForProviderOperation(
          workspaceSession.exec("git", ["rev-parse", "--verify", "HEAD"], { abortSignal: effectiveSignal }),
          effectiveSignal,
        )
        if (head.exitCode !== 0 || head.stdout.trim() !== expected) throw agentDiagnostics.AGENT_PROVIDER_CHECKOUT_HEAD_CHANGED()
        pullRequestRoot = true
      }
    }
    // Host launch preparation must see source-authored instruction files.
    let instructions = await waitForProviderOperation(resolveInstructions(options, context), effectiveSignal)
    let materializeInstructions = Boolean(instructions)
    let turnInstructions: string | undefined
    if (!instructions && options.provider === "claude-code") {
      const nativeInstructions = await readFile(join(providerCwd, providerHarnessProfile(options.provider).instructionFile), "utf8").catch(() => undefined)
      if (nativeInstructions !== undefined) instructions = nativeInstructions
      else {
        instructions = await readFile(join(providerCwd, "AGENTS.md"), "utf8").catch(() => undefined)
        materializeInstructions = Boolean(instructions)
      }
    }
    const preserveNativeInstructions = !materializeInstructions
    const provenanceInstructions = sourceProvenanceInstructions(sourceProvenance)
    if (!instructions && provenanceInstructions && options.provider !== "claude-code") {
      instructions = await readFile(join(providerCwd, providerHarnessProfile(options.provider).instructionFile), "utf8").catch(() => undefined)
    }
    if (provenanceInstructions) {
      instructions = [instructions, provenanceInstructions].filter(Boolean).join("\n\n")
      materializeInstructions = true
    }
    const unmergedInstructions = instructions && materializeInstructions && !options.sandbox && (pullRequestRoot || preparedWorkspace?.projectRoot)
      ? await unmergedProviderGitFiles(providerCwd)
      : new Set<string>()
    // Codex renders AGENTS.md under a header that contains the absolute cwd, and
    // an owned root is new for each invocation. Driver instructions go to Codex
    // developer instructions instead, which come before every cwd-dependent
    // message, so the provider can reuse the cached prompt prefix across
    // invocations. A launch-argument override would drop them, so it keeps AGENTS.md.
    const generatedCodexInstructionsArg = instructions === undefined
      ? undefined
      : codexDeveloperInstructionsArg(instructions)
    const hasCallerDeveloperInstructions = [options.providerSettings?.launchArgs, providerRuntimeEnvironment.T3CODE_CODEX_LAUNCH_ARGS]
      .some(args => typeof args === "string" && args.includes("developer_instructions")
        && !(auxiliary && args.includes(generatedCodexInstructionsArg ?? "\u0000")))
    const codexDeveloperInstructions = options.provider === "codex"
      && !options.sandbox
      && instructions
      && materializeInstructions
      && !preserveNativeInstructions
      && Buffer.byteLength(instructions) <= codexDeveloperInstructionsMaxBytes
      && (auxiliary || providerRuntimeEnvironment.T3CODE_CODEX_LAUNCH_ARGS === undefined)
      && !hasCallerDeveloperInstructions
      ? instructions
      : undefined
    const effectiveCodexInstructions = options.provider === "codex" ? (codexDeveloperInstructions ?? instructions) : undefined
    if (options.provider === "codex") {
      // Even when ViteHub has no driver instructions, Codex may read a native
      // AGENTS.md. Fingerprint that source and the launch configuration so a
      // resumed thread never silently keeps stale instruction state.
      const fallbackInstructions = effectiveCodexInstructions ?? await readFile(join(providerCwd, "AGENTS.md"), "utf8").catch(() => "")
      let digestInput = codexDeveloperInstructions === undefined
        ? JSON.stringify([fallbackInstructions, options.providerSettings?.launchArgs, providerRuntimeEnvironment?.T3CODE_CODEX_LAUNCH_ARGS])
        : codexDeveloperInstructions
      if (unmergedInstructions.has("AGENTS.md")) {
        // Conflict repair leaves native instructions active alongside the Driver
        // instructions. Their current contents must also match before resuming.
        const nativeInstructions = await Promise.all(["AGENTS.md", "AGENTS.override.md"].map(name =>
          readFile(join(providerCwd, name), "utf8").catch(() => null)))
        digestInput = JSON.stringify([digestInput, nativeInstructions])
      }
      developerInstructionsDigest = createHash("sha256").update(digestInput).digest("hex")
    }
    // Codex renders developer instructions only when a thread starts. Resume a
    // thread only with the instructions it started with; otherwise start a new
    // thread, which receives the transcript and the current instructions.
    // A one-sided or changed digest means the thread started with different
    // effective instructions. Two matching digests are safe to resume.
    if (resumeCursor !== undefined && ((developerInstructionsDigest === undefined) !== (resumeInstructions === undefined)
      || (developerInstructionsDigest !== undefined
        && resumeInstructions !== developerInstructionsDigest))) {
      resumeCursor = undefined
      pendingResumeCursor = undefined
    }
    const inspectedTools = inspectAgentTools(context.tools)
    if (!isAuxiliaryAgentAdapterContext(context)) {
      const workspace = getAgentTelemetryConfiguration(context.context)?.source.workspace
      // An in-place cwd or a managed PR checkout is not the retained Workspace tree.
      const revision = preparedWorkspace?.pullRequestCheckout ? undefined : workspaceSession?.revision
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
      // The provider reads these from Sandbox Home, so the checked-out tree stays unchanged.
      if (options.provider === "claude-code") {
        claudeSandboxPromptFile = ".claude/vitehub-system-prompt.md"
        providerSandboxHomeFiles[claudeSandboxPromptFile] = instructions
      }
      else {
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
        // Deliver generated instructions once, without Claude's native @path imports.
        // Preserve native instruction files when only adding source provenance.
        if (!preserveNativeInstructions && !unmergedInstructions.has("CLAUDE.md")) {
          generatedProviderFiles.push(await materializeGeneratedProviderFile(providerCwd, join(providerCwd, "CLAUDE.md"), ""))
        }
        claudePromptFile = join(providerCwd, ".claude", "vitehub-system-prompt.md")
        generatedProviderFiles.push(await materializeGeneratedProviderFile(providerCwd, claudePromptFile, promptFileInstructions))
      } else if (unmergedInstructions.has(providerHarnessProfile(options.provider).instructionFile)) {
        if (codexDeveloperInstructions === undefined) turnInstructions = instructions
      } else {
        const generated = await materializeGeneratedProviderFile(providerCwd, join(providerCwd, providerHarnessProfile(options.provider).instructionFile), codexDeveloperInstructions === undefined ? instructions : "")
        if (preserveNativeInstructions && provenanceInstructions && generated.content !== undefined) {
          // Remove only the injected text so native instruction edits reach Workspace write-back.
          generated.appendedContent = `${generated.content.length ? "\n\n" : ""}${provenanceInstructions}`
        }
        generatedProviderFiles.push(generated)
      }
    }
    // Provider Skills go to one private folder outside the checkout, so the
    // checkout keeps only its own files. A Sandbox reads them from its Home.
    const privateHome = gateway?.home ? gateway.environment[gateway.home.env] : undefined
    const providerSkills = await selectProviderSkills({
      colocated: context.context.get(colocatedAgentSkillsContextKey),
      cwd: providerCwd,
      privateHome: privateHome !== undefined,
      provider: options.provider,
      sources: sourceSkillMounts(context.workspaceDefinition?.sources),
      workspaceRoot: root,
    })
    if (privateHome !== undefined && providerHarnessProfile(options.provider).skills?.extra.kind === "private-home") await materializeProviderSkills(providerSkills, options.provider, privateHome)
    else if (options.sandbox) await addProviderSandboxSkills(providerSkills, options.provider, providerSandboxHomeFiles)
    else if (temporaryRoot) providerSkillDirectory = await materializeProviderSkills(providerSkills, options.provider, join(temporaryRoot.root, "skills"))
    if (pullRequestRoot || preparedWorkspace?.projectRoot) {
      restoreGeneratedGitMetadata = await protectGeneratedProviderGitFiles(providerCwd, generatedProviderFiles.map(file => file.path))
    }
    // A root pull request checkout is the Driver's repository. Do not add a baseline commit to its branch.
    if (workspaceSession && !pullRequestRoot) {
      await workspaceSession.exec("git", ["add", "-A"], { abortSignal: effectiveSignal })
      await workspaceSession.exec("git", ["-c", "user.name=ViteHub", "-c", "user.email=vitehub@localhost", "commit", "--allow-empty", "-qm", "vitehub provider baseline"], { abortSignal: effectiveSignal })
    }
    if (options.sandbox) {
      invariant(launchRoot, "the Provider Agent Driver creates launchRoot whenever the Agent has a sandbox")
      const configuredCommand = options.providerSettings?.binaryPath
      if (configuredCommand !== undefined && typeof configuredCommand !== "string") {
        throw agentDiagnostics.AGENT_R0716({ message: "[vitehub] driver.providerSettings.binaryPath must be a string." })
      }
      // In a Sandbox, binaryPath names the provider command inside the Sandbox.
      const sandboxCommand = configuredCommand?.trim() || providerHarnessProfile(options.provider).command
      const sandboxContext: AgentRunCallbackContext<TRuntimeConfig, CALL_OPTIONS> = {
        ...providerMetadataContext(context),
        input: context.input,
        run: context.runtime.run,
      }
      providerSandbox = await waitForProviderOperation(
        openProviderSandbox({ command: sandboxCommand, context: sandboxContext, definition: options.sandbox, files: providerSandboxHomeFiles, signal: effectiveSignal }),
        effectiveSignal,
        lateSandbox => lateSandbox.session.close(),
        observeLateCleanup,
      )
      clearActiveSandbox = setActiveProviderSandbox(context.context, providerSandbox)
      if (claudeSandboxPromptFile) claudePromptFile = posix.join(providerSandbox.home, claudeSandboxPromptFile)
      const explicitEnvironment = Object.keys(providerEnvironmentOverrides || {})
      const preparedEnvironment = { ...providerRuntimeEnvironment }
      providerLaunchSecretEnvironmentKeys = providerSecretEnvironmentKeys(providerEnvironmentOverrides, Object.keys(context.tools || {}).length ? ["VITEHUB_MCP_BEARER_TOKEN"] : [])
      providerLaunchDiagnosticPath = join(launchRoot, "sandbox-diagnostic.json")
      providerSandboxRelay = await startProviderSandboxRelay({
        sandbox: providerSandbox,
        command: sandboxCommand,
        diagnosticPath: providerLaunchDiagnosticPath,
        environment: received => providerSandboxEnvironment({ explicit: explicitEnvironment, host: process.env, prepared: preparedEnvironment, received }),
        filterArgs: options.provider === "claude-code" ? claudeSandboxArgs : undefined,
        launchRoot,
        localCwd: providerCwd,
        localRoot: root,
      })
      providerLauncher = providerSandboxRelay.launcher
    }
    // The runtime chooses T3CODE_CODEX_LAUNCH_ARGS over settings. On the emulator, the emulator arguments must come last
    // so that they win, so the environment arguments join the list like on an auxiliary run.
    const composedEnvironmentLaunchArgs = options.provider === "codex" && (auxiliary || emulated)
      ? providerRuntimeEnvironment.T3CODE_CODEX_LAUNCH_ARGS
      : undefined
    const generatedLaunchArgs = options.provider === "codex" ? codexLaunchArgs(options) : undefined
    const launchArgs = [
      options.providerSettings?.launchArgs,
      ...(claudePromptFile ? [`--append-system-prompt-file ${JSON.stringify(claudePromptFile)}`] : []),
      // Claude Code reads `.claude/skills` in every `--add-dir` directory.
      ...(providerSkillDirectory && providerHarnessProfile(options.provider).skills?.extra.kind === "added-directory" ? [`--add-dir ${JSON.stringify(providerSkillDirectory)}`] : []),
      composedEnvironmentLaunchArgs,
      generatedLaunchArgs,
      ...(codexDeveloperInstructions === undefined ? [] : [codexDeveloperInstructionsArg(codexDeveloperInstructions)]),
      gateway?.launchArgs,
      ...(gateway?.chatgpt ? [
        codexConfigArg("mcp_servers", "{}"),
        codexConfigArg("projects", `{${JSON.stringify(providerCwd)}={trust_level="untrusted"}}`),
        // Command tools have no ChatGPT token. Keep their search path and managed
        // Chromium loaders separate from the credential-bearing processes.
        ...Object.entries({
          PATH: chatgptCommandEnvironment?.PATH ?? "",
          ...(capabilityEnvironment?.LD_LIBRARY_PATH ? { LD_LIBRARY_PATH: capabilityEnvironment.LD_LIBRARY_PATH } : {}),
          ...(capabilityEnvironment?.FONTCONFIG_PATH ? { FONTCONFIG_PATH: capabilityEnvironment.FONTCONFIG_PATH } : {}),
        }).map(([key, value]) => codexConfigArg(`shell_environment_policy.set.${key}`, JSON.stringify(value))),
      ] : []),
      // The assigned host tools enforce Capability authorization themselves.
      // Preauthorize their exact names so unattended native approval cannot
      // reject them before the host receives the request. Shell policy stays intact.
      ...(nativeUnattendedTools && !gateway?.chatgpt
        ? [
          ...(toolServer ? [`-c 'mcp_servers.vitehub-invocation.url=${JSON.stringify(toolServer.mcp.endpoint)}'`] : []),
          '-c \'mcp_servers.vitehub-invocation.bearer_token_env_var="VITEHUB_MCP_BEARER_TOKEN"\'',
          // Clear only this invocation's transport token in native shell tools.
          // Preserve the caller's existing environment exclusions.
          '-c \'shell_environment_policy.set.VITEHUB_MCP_BEARER_TOKEN=""\'',
          // CLI override paths split on dots without parsing quoted TOML keys.
          // An inline table preserves the exact tool names, including punctuation.
          `-c '${(`mcp_servers.vitehub-invocation.tools={${Object.keys(context.tools ?? {}).map(name => `${JSON.stringify(name)}={approval_mode="approve"}`).join(",")}}`).replaceAll("'", "'\\''")}'`,
        ]
        : []),
      // A login shell reads /etc/profile, which sets PATH again on Debian. It drops the PATH that the run sets (managed
      // browser CLI, toolchain, driver.env) and, on a launched runner such as SSH, the folder of Codex's apply_patch.
      ...(options.provider === "codex" && (options.launch !== undefined || capabilityEnvironment?.PATH || toolchainPath.length || providerEnvironmentOverrides?.PATH)
        ? ['-c "allow_login_shell=false"']
        : []),
      ...(codexCredentialHome ? ['-c "cli_auth_credentials_store=\\"file\\""'] : []),
    ].filter(Boolean).join(" ") || undefined
    if (options.provider === "claude-code"
      && materializeInstructions
      && typeof options.providerSettings?.launchArgs === "string"
      && shellArgTokens(options.providerSettings.launchArgs).some(token => token === "--append-system-prompt-file" || token.startsWith("--append-system-prompt-file="))) {
      throw agentDiagnostics.AGENT_R0924({ message: "[vitehub] Claude launchArgs cannot include --append-system-prompt-file when instructions are materialized. Compose the caller prompt file contents into driver.instructions and remove the flag." })
    }
    // The runtime chooses environment arguments over settings. Give auxiliary
    // overrides the complete argument list, including managed credential storage.
    if (composedEnvironmentLaunchArgs !== undefined && launchArgs !== undefined) {
      providerRuntimeEnvironment.T3CODE_CODEX_LAUNCH_ARGS = launchArgs
    }
    const settings = Object.fromEntries(Object.entries({
      ...options.providerSettings,
      binaryPath: providerLauncher || providerExecutable,
      ...(codexCredentialHome ? { homePath: codexCredentialHome.homePath } : {}),
      ...(chatgptHome ? { homePath: chatgptHome } : {}),
      ...(emulatedCodexHome ? { homePath: emulatedCodexHome, shadowHomePath: undefined } : {}),
      ...(launchArgs === undefined ? {} : { launchArgs }),
    }).filter(([, value]) => value !== undefined))
    const runtimeSettings = providerRuntimeSettings(options.provider, options.agentId, withAgentDriverGatewayModel(options.provider, gateway, options.model, settings))
    const eventLogRoot = temporaryRoot?.root ?? launchRoot
    const runtimeOptions: Parameters<typeof createProviderRuntime>[0] = {
      cwd: providerCwd,
      environment: providerRuntimeEnvironment,
      provider: providerHarnessProfiles[options.provider].runtimeKind,
      ...(sessionStore ? { sessionStore: sessionStore.runtime } : {}),
      ...(Object.keys(runtimeSettings).length ? { settings: runtimeSettings } : {}),
    }
    runtime = await waitForProviderOperation(
      createProviderRuntime(runtimeOptions),
      effectiveSignal,
      async lateRuntime => {
        try {
          await lateRuntime.close()
        }
        catch (error) {
          deferredRuntimeFailure = codexRuntimeCleanupFailure(error)
          throw error
        }
        finally {
          await finalizeLateRuntimeCreation()
        }
      },
      deferRuntimeCleanup,
      finalizeLateRuntimeCreation,
    )
    effectiveSignal?.throwIfAborted()
    if (!toolServer && Object.keys(context.tools || {}).length) {
      toolServer = await waitForProviderOperation(
        startToolServer(providerAgentTools!, effectiveSignal, emitToolEvent, capabilityApprovals, capabilityApprovalIds),
        effectiveSignal,
        lateToolServer => lateToolServer.close(),
        observeLateCleanup,
      )
    }
    const events = runtime.events[Symbol.asyncIterator]()
    let nextEvent = events.next()
    effectiveSignal?.throwIfAborted()
    const permissions = options.permissions ?? defaultAgentProviderPermissions
    const sandboxPolicy = options.provider === "codex" && (permissions === "allow-edits" || permissions === "allow-edits-unattended")
      ? await codexWorkspaceWritePolicy(options.workspaceWrite, providerSandbox
        ? { sandbox: providerSandbox.session, signal: effectiveSignal }
        : { environment: providerRuntimeEnvironment })
      : undefined
    effectiveSignal?.throwIfAborted()
    const session = await waitForProviderOperation(runtime.startSession({
      cwd: providerCwd,
      // ChatGPT's launcher consumes the private thread configuration and restores
      // the complete MCP map, including unattended approval modes. Other Drivers
      // use their launch configuration for unattended tools.
      mcp: chatgptTransport ? chatgptSessionConfiguration(chatgptTransport.key, toolServer ? {
        url: toolServer.mcp.endpoint,
        http_headers: { Authorization: toolServer.mcp.authorizationHeader },
        ...(nativeUnattendedTools ? { tools: Object.fromEntries(Object.keys(context.tools ?? {}).map(name => [name, { approval_mode: "approve" as const }])) } : {}),
      } : undefined) : nativeUnattendedTools ? undefined : toolServer?.mcp,
      model: agentDriverSessionModel(gateway, options.model),
      resumeCursor,
      runtimeMode: providerRuntimeMode[permissions],
      ...(providerSkillDirectory && providerHarnessProfile(options.provider).skills?.extra.kind === "skill-root" ? { skillRoots: [providerSkillDirectory] } : {}),
      // Deny native permission escalation without removing the edit-mode boundary.
      ...(permissions === "allow-edits-unattended" ? { approvalPolicy: "never" as const } : {}),
      ...(sandboxPolicy ? { sandboxPolicy } : {}),
      threadId,
    }), effectiveSignal, session => finalizeDeferredRuntime(session.threadId), deferRuntimeCleanup, () => finalizeDeferredRuntime())
    const eventLogPath = sessionLog ? await sessionLog.path : eventLogRoot && join(eventLogRoot, providerEventLogFile)
    if (eventLogPath) {
      await mkdir(dirname(eventLogPath), { mode: 0o700, recursive: true })
      eventLog = await open(eventLogPath, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NONBLOCK, 0o600)
      if (!sessionLog?.wroteMetadata) {
        await eventLog.appendFile(`${JSON.stringify({
          type: "meta",
          kind: runtimeOptions.provider,
          cwd: session.cwd ?? providerCwd,
          model: session.model,
          threadId,
          startedAt: session.createdAt ?? new Date().toISOString(),
        })}\n`)
        if (sessionLog) sessionLog.wroteMetadata = true
      }
    }
    if (session.resumeCursor !== undefined) pendingResumeCursor = session.resumeCursor
    // The provider runtime starts a new native thread when it cannot resume the
    // requested one. Opaque cursors do not identify a thread, so they count as resumed.
    const requestedNativeThreadId = providerNativeThreadId(resumeCursor)
    const startedNativeThreadId = providerNativeThreadId(session.resumeCursor)
31
    const resumeFailed = requestedNativeThreadId !== undefined && requestedNativeThreadId !== startedNativeThreadId
    const resumed = resumeCursor !== undefined && !resumeFailed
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
          "vitehub.provider.requested_thread.id": requestedNativeThreadId,
          "vitehub.provider.started_thread.id": startedNativeThreadId,
        },
        name: "agent.provider.session.resume-failed",
        type: "run",
      })
    }
    const { attachments, report: attachmentReport } = await waitForProviderOperation(
      // A Sandbox provider cannot read host attachment files, so it gets no history images.
      prepareAttachments(runtime, context, threadId, options.execution?.attachments?.maxBytes ?? defaultProviderAttachmentMaxBytes, resumed, !options.sandbox, options.provider),
      effectiveSignal,
      () => finalizeDeferredRuntime(threadId),
      deferRuntimeCleanup,
      () => finalizeDeferredRuntime(threadId),
    )
    // The lost native thread had the earlier attachments, so replay them like an unpreserved session.
    const replayAttachments = (!preservesProviderSession || resumeFailed) && context.messages.length > 1
    const prompt = providerPrompt(context.messages, resumed, context.prompt, replayAttachments) || (attachments?.length ? "Inspect the attached image." : undefined)
    if (!prompt) throw agentDiagnostics.AGENT_R0718({ message: "[vitehub] Provider Agent Driver invocation requires a prompt, user message, or image attachment." })
    effectiveSignal?.throwIfAborted()
    const activeRuntime = runtime
    const invocationId = ownedAgentInvocationControlId(context.runtime)
    let activeTurnId: string | undefined
    let drainingSteering = false
    const pendingSteering = new Set<Promise<void>>()
    if (invocationId && !isAuxiliaryAgentAdapterContext(context)) {
      unregister = registerAgentInvocationInputHandler(invocationId, {
        async sendInput(input, inputOptions) {
          if (inputOptions.mode === "steer") {
            const steering = agentSteeringInput(input)
            if ("issue" in steering) return { outcome: "unsupported", reason: steering.issue }
            const text = steering.text
            if (!acceptingSteering || drainingSteering || !activeTurnId) return "unsupported"
            let finishSteering!: () => void
            const pending = new Promise<void>((resolve) => { finishSteering = resolve })
            pendingSteering.add(pending)
            try {
              const steered = await activeRuntime.sendTurn({ threadId, input: text })
              if (steered.turnId !== activeTurnId) {
                await activeRuntime.interruptTurn(threadId, steered.turnId).catch(() => undefined)
                return "unsupported"
              }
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
            return await respondToInput(activeRuntime, threadId, messages, capabilityApprovals, capabilityApprovalIds) ? "accepted" : "unsupported"
          }
          catch {
            return "unavailable"
          }
        },
        get support() { return { respond: true, steer: activeTurnId !== undefined && acceptingSteering && !drainingSteering } },
      })
    }
    const turn = await waitForProviderOperation(
      runtime.sendTurn({ attachments, input: turnInstructions ? `${turnInstructions}\n\n${prompt}` : prompt, threadId }),
      effectiveSignal,
      lateTurn => finalizeDeferredRuntime(threadId, lateTurn.turnId),
      deferRuntimeCleanup,
      () => finalizeDeferredRuntime(threadId),
    )
    activeTurnId = turn.turnId
    if (turn.resumeCursor !== undefined) pendingResumeCursor = turn.resumeCursor
    let rejectAbort: ((reason: unknown) => void) | undefined
    const aborted = new Promise<never>((_resolve, reject) => {
      rejectAbort = reject
    })
    abort = () => {
      void activeRuntime.interruptTurn(threadId, turn.turnId).catch(() => undefined)
      rejectAbort?.(effectiveSignal?.reason ?? new DOMException("[vitehub] Provider Agent Driver invocation aborted.", "AbortError"))
    }
    const messagePhases = new Map<string, "commentary" | "final">()
    const toolTitles = new Map<string, string>()
    const usageAccumulator: ProviderInvocationUsageAccumulator = {
      cachedInputTokens: 0,
      cachedInputTokensComplete: true,
      calls: [],
      inputTokens: 0,
      outputTokens: 0,
      partitionComplete: true,
      reasoningOutputTokens: 0,
      reasoningOutputTokensComplete: true,
      observedPartition: false,
    }
    if (effectiveSignal?.aborted) abort()
    else effectiveSignal?.addEventListener("abort", abort, { once: true })
    // Recorded once the provider accepts the turn, so a rejected or cancelled turn shows no images as sent.
    // The abort handler is already installed, so a slow trace write cannot delay cancelling the turn.
    await Promise.race([traceAgentInputAttachments({
      context: context.context,
      driverContributions: context.driverContributions,
      input: context.input,
      invoker: context.invoker,
      run: context.runtime.run,
      runtime: context.runtime,
    }, attachmentReport), aborted])
    for (;;) {
      if (pendingToolEvents.length) {
        yield pendingToolEvents.shift()!
        continue
      }
      const raced = await Promise.race([
        nextEvent.then(result => ({ provider: result })),
        // SAFETY: Provider driver normalization establishes the asserted provider runtime contract.
        waitForToolEvent().then(() => ({ tool: true as const })),
        aborted,
      ])
      if ("tool" in raced) {
        yield pendingToolEvents.shift()!
        continue
      }
      const current = raced.provider
      if (!current.done && eventLog) await eventLog.appendFile(`${JSON.stringify(current.value)}\n`)
      if (current.done) throw agentDiagnostics.AGENT_R0719({ message: "[vitehub] Provider Agent Driver event stream ended before the turn completed." })
      if (current.value.threadId && current.value.threadId !== threadId) {
        nextEvent = events.next()
        continue
      }
      if (current.value.turnId && current.value.turnId !== turn.turnId) {
        nextEvent = events.next()
        continue
      }
      if ((!invocationId || isAuxiliaryAgentAdapterContext(context)) && current.value.type === "request.opened" && current.value.requestId) {
        // SAFETY: A request.opened event always carries the provider approval request identifier expected by respondToRequest.
        await activeRuntime.respondToRequest(threadId, current.value.requestId as never, "decline")
      }
      if (current.value.type === "item.started" && current.value.itemId) {
        const phase = providerMessagePhase(current.value)
        if (phase) messagePhases.set(current.value.itemId, phase)
      }
      const normalized = providerEvent(current.value, context.tools, messagePhases, {
        accumulator: usageAccumulator,
        model: options.model,
        provider: options.provider,
        resumed,
        transport: gateway ? "gateway" : undefined,
        toolTitles,
      }).map(event => event.type === "usage" && gateway?.keyLabel
        ? { ...event, usageRecord: { ...event.usageRecord, credentialSource: { label: gateway.keyLabel, source: "explicit" } } }
        : event)
      if (current.value.type === "item.completed" && current.value.itemId) messagePhases.delete(current.value.itemId)
      const failure = normalized.find(event => event.type === "error" && !event.recoverable)
      if (failure?.type === "error") {
        caught = chatgptExpiry ? chatgptProviderError(JSON.stringify(current.value), isChatGPTGateway(options.gateway) ? options.gateway.connection : undefined) ?? agentDiagnostics.AGENT_R1023() : agentDiagnostics.AGENT_R0726({ message: failure.error })
        if (chatgptExpiry) failure.error = caught instanceof Error ? caught.message : "ChatGPT plan inference failed."
        if (codexCredentialHome?.scope && /spend.?cap|spend(ing)? limit|budget.*exceed|quota.*exhaust/i.test(failure.error)) {
          if (recentProviderQuotaFailures.size >= 128) recentProviderQuotaFailures.clear()
          recentProviderQuotaFailures.set(codexCredentialHome.scope, { message: failure.error, expiresAt: Date.now() + 30_000 })
        }
      }
      if (current.value.type === "session.exited") {
        const { exitKind, reason } = current.value.payload
        const cause = exitKind === "error" && reason ? agentDiagnostics.AGENT_R0726({ message: reason }) : undefined
        caught = agentDiagnostics.AGENT_R0721({ cause, message: `[vitehub] Provider Agent Driver session exited before the turn completed${reason ? `: ${reason}` : "."}` })
      }
      if (current.value.turnId === turn.turnId && current.value.type === "turn.aborted") {
        caught = effectiveSignal?.aborted
          ? effectiveSignal.reason ?? new DOMException("[vitehub] Provider Agent Driver invocation aborted.", "AbortError")
          : agentDiagnostics.AGENT_R0722({ message: `[vitehub] Provider Agent Driver turn aborted${current.value.payload.reason ? `: ${current.value.payload.reason}` : "."}` })
        if (effectiveSignal?.aborted) {
          // Deliver measured terminal usage before cancellation closes the stream.
          for (const event of normalized) {
            if (event.type === "usage") yield event
          }
          throw caught
        }
      }
      if (isTerminalEvent(current.value, turn.turnId) && !caught) completed = true
      while (pendingToolEvents.length) yield pendingToolEvents.shift()!
      if (isTerminalEvent(current.value, turn.turnId) && !caught) {
        // A submitted steering request may settle after the terminal event.
        // Keep the stream open until its acceptance evidence has been drained.
        drainingSteering = true
        let timeout: ReturnType<typeof setTimeout> | undefined
        try {
          const drainResult = await Promise.race([
            Promise.all(pendingSteering).then(() => "drained" as const),
            new Promise<"timeout">(resolve => timeout = setTimeout(() => resolve("timeout"), providerCleanupTimeoutMs)),
            aborted,
          ])
          if (drainResult === "timeout") {
            caught = agentDiagnostics.AGENT_R0723({ message: "[vitehub] Provider Agent steering did not settle before cleanup timed out." })
          }
        }
        finally {
          acceptingSteering = false
          if (timeout) clearTimeout(timeout)
        }
        while (pendingToolEvents.length) yield pendingToolEvents.shift()!
      }
      if (chatgptExpiry && caught) throw caught
      for (const event of normalized) yield event
      if (caught) throw caught
      if (isTerminalEvent(current.value, turn.turnId)) break
      nextEvent = events.next()
    }
  }
  catch (error) {
    const launchFailure = await providerLaunchFailure(
      providerLaunchDiagnosticPath,
      providerRuntimeEnvironment,
      providerLaunchSecretEnvironmentKeys,
      providerLaunchDiagnosticSecrets,
      error,
    )
    caught = (chatgptExpiry ? chatgptProviderError(error, isChatGPTGateway(options.gateway) ? options.gateway.connection : undefined) : undefined) ?? launchFailure ?? error
    throw caught
  }
  finally {
    if (chatgptExpiryTimer) clearTimeout(chatgptExpiryTimer)
    acceptingSteering = false
    unregister?.()
    clearActiveSandbox?.()
    clearActiveWorkspaceCommands?.()
    clearActiveWorkspaceFiles?.()
    if (abort) effectiveSignal?.removeEventListener("abort", abort)
    const cleanupErrors: unknown[] = []
    if (eventLog) await eventLog.close().catch(error => { cleanupErrors.push(error) })
    const cleanup = createProviderCleanupSignal(completed ? undefined : effectiveSignal)
    let cleanupTimedOut = false
    let invocationCleanupDeferred: Promise<void> | undefined
    let forcedRootCleanup: Promise<void> | undefined
    let runtimeCleanupSettled = false
    let runtimeCleanupFailure: unknown
    if (runtimeCleanupDeferred) {
      observeLateCleanup((async () => {
        let timeout: ReturnType<typeof setTimeout> | undefined
        const stopped = await Promise.race([
          deferredRuntimeStopped.then(() => true),
          new Promise<false>(resolve => timeout = setTimeout(() => resolve(false), providerCleanupTimeoutMs)),
        ])
        if (timeout) clearTimeout(timeout)
        if (stopped) runtimeCleanupSettled = true
        else cleanupTimedOut = true
        await releaseCodexCredentialHome(stopped
          ? deferredRuntimeFailure
          : agentDiagnostics.AGENT_R0723({ message: "[vitehub] Provider Agent Driver deferred runtime cleanup timed out." }))
      })())
    }
    let exitCallbackPending = false
    let exitCallbackFailed = false
    let workspaceFinalization: Promise<void> | undefined
    const finalizeWorkspace = (signal = cleanup.signal) => workspaceFinalization ??= (async () => {
      try {
        for (const generated of generatedProviderFiles.reverse()) await restoreGeneratedProviderFile(generated)
      }
      catch (error) {
        cleanupErrors.push(error)
      }
      try {
        await restoreGeneratedGitMetadata?.()
      }
      catch (error) {
        cleanupErrors.push(error)
      }
      try {
        await closeWorkspace(
          context,
          workspaceSession,
          Boolean(caught ?? cleanupErrors[0] ?? !completed),
          signal,
        )
      }
      catch (error) {
        cleanupErrors.push(error)
      }
      finally {
        releaseWorkspaceCleanup?.()
      }
    })()
    const toolCleanup = Promise.all([
      Promise.resolve().then(() => toolServer?.close()),
      Promise.resolve().then(() => chatgptTransport?.close()),
    ])
    const shutdownTask = (async () => {
      const runtimeCleanup = runtimeCleanupDeferred
        ? deferredRuntimeStopped.finally(() => runtimeCleanupSettled = true)
        : Promise.resolve()
            .then(() => runtime?.close())
            .catch((error) => {
              runtimeCleanupFailure = codexRuntimeCleanupFailure(error)
              throw error
            })
            .finally(() => runtimeCleanupSettled = true)
      const runtimeAndToolCleanup = await Promise.allSettled([
        runtimeCleanup,
        toolCleanup,
      ])
      for (const result of runtimeAndToolCleanup) {
        const repeatsInvocationFailure = caught !== undefined
          && result.status === "rejected"
          && (result.reason === caught || result.reason === effectiveSignal?.reason)
        if (result.status === "rejected" && !repeatsInvocationFailure) cleanupErrors.push(result.reason)
      }
      if (!runtimeCleanupDeferred) {
        try {
          const runtimeResult = runtimeAndToolCleanup[0]
          await releaseCodexCredentialHome(runtimeResult?.status === "rejected" ? codexRuntimeCleanupFailure(runtimeResult.reason) : undefined)
        }
        catch (error) {
          cleanupErrors.push(error)
        }
      }
      for (const result of await Promise.allSettled(activeWorkspaceCommands)) {
        if (result.status === "rejected" && !caught) cleanupErrors.push(result.reason)
      }
    })()
    const exitCallbackTask = shutdownTask.then(async () => {
      if (onProviderExit && !isAuxiliaryAgentAdapterContext(context) && !runtimeCleanupFailure && !deferredRuntimeFailure && !cleanupTimedOut) {
        exitCallbackPending = true
        const exitCleanup = createProviderCleanupSignal(undefined)
        try {
          await waitForProviderOperation(
            Promise.resolve().then(() => onProviderExit!({ cwd: providerCwd, abortSignal: exitCleanup.signal })),
            exitCleanup.signal,
          )
        }
        catch (error) {
          exitCallbackFailed = true
          cleanupErrors.push(error)
        }
        finally {
          exitCallbackPending = false
          exitCleanup.dispose()
        }
      }
    })
    const cleanupTask = exitCallbackTask.then(async () => {
      const finalizationCleanup = createProviderCleanupSignal(undefined)
      const finalizationTask = (async () => {
        await finalizeWorkspace(finalizationCleanup.signal)
        if (!runtimeCleanupDeferred && !workspaceCleanupDeferred) {
          try {
            await cleanupRoot()
          }
          catch (error) {
            cleanupErrors.push(error)
          }
        }
      })()
      try {
        await waitForProviderOperation(finalizationTask, finalizationCleanup.signal)
      }
      finally {
        finalizationCleanup.dispose()
      }
    })
    try {
      await waitForProviderOperation(shutdownTask, cleanup.signal)
      cleanup.dispose()
      await cleanupTask
      if (codexCredentialHome) {
        try {
          await releaseCodexCredentialHome()
        }
        catch (error) {
          cleanupErrors.push(error)
        }
      }
    }
    catch (error) {
      cleanupTimedOut = providerCleanupTimedOut(error)
      const repeatsInvocationFailure = caught !== undefined && (error === caught || error === effectiveSignal?.reason)
      if (!repeatsInvocationFailure) cleanupErrors.push(error)
      if (cleanupTimedOut) {
        if (runtimeCleanupFailure !== undefined) cleanupErrors.push(runtimeCleanupFailure)
        try {
          await releaseCodexCredentialHome(runtimeCleanupFailure ?? (runtimeCleanupSettled ? undefined : error))
        }
        catch (releaseError) {
          cleanupErrors.push(releaseError)
        }
        forcedRootCleanup = toolCleanup
          .catch(() => undefined)
          .then(() => finalizeWorkspace())
          .finally(cleanupRoot)
        observeLateCleanup(forcedRootCleanup)
        void cleanupTask.catch(() => undefined)
      }
      else if (repeatsInvocationFailure && !runtimeCleanupDeferred && !workspaceCleanupDeferred) {
        let timeout: ReturnType<typeof setTimeout> | undefined
        const cleanupTimeout = agentDiagnostics.AGENT_R0725({ message: "[vitehub] Provider Agent Driver invocation cleanup timed out." })
        invocationCleanupDeferred = Promise.race([
          shutdownTask.then(() => true),
          new Promise<false>(resolve => timeout = setTimeout(() => resolve(false), providerCleanupTimeoutMs)),
        ]).then(async (stopped) => {
          if (stopped) await exitCallbackTask
          else cleanupTimedOut = true
        }).finally(async () => {
          if (timeout) clearTimeout(timeout)
          try {
            await releaseCodexCredentialHome(runtimeCleanupFailure ?? (runtimeCleanupSettled ? undefined : cleanupTimeout))
          }
          finally {
            await finalizeWorkspace()
            await cleanupRoot()
          }
        })
        observeLateCleanup(invocationCleanupDeferred)
        void cleanupTask.catch(() => undefined)
      }
    }
    finally {
      cleanup.dispose()
    }
    // Keep the checkout lock held until every cleanup path that can still touch
    // the provider root has settled. A forced root cleanup may finish while a
    // deferred runtime shutdown is still stopping provider code in that root.
    const deferredResourceCleanups = [
      forcedRootCleanup,
      invocationCleanupDeferred,
      cleanupTimedOut ? cleanupTask : undefined,
      deferredRuntimeCleanup,
      deferredWorkspaceCleanup,
    ].filter((cleanup): cleanup is Promise<void> => cleanup !== undefined)
    if (deferredSessionConsume) deferredResourceCleanups.push(deferredSessionConsume)
    const deferredCleanup = deferredResourceCleanups.length
      ? Promise.allSettled(deferredResourceCleanups).then(() => undefined)
      : undefined
    if (preservesProviderSession && sessionKey) {
      if (completed && caught === undefined && cleanupErrors.length === 0 && !deferredCleanup && pendingResumeCursor !== undefined) {
        try {
          const resumeState = { cursor: pendingResumeCursor, ...(developerInstructionsDigest === undefined ? {} : { instructions: developerInstructionsDigest }) }
          await sessionStore?.commit(resumeState)
          resumeCursors.set(sessionKey, resumeState)
        }
        catch (error) {
          cleanupErrors.push(error)
          resumeCursors.delete(sessionKey)
          try {
            await sessionStore?.invalidate()
          }
          catch (invalidationError) {
            cleanupErrors.push(invalidationError)
          }
        }
      }
      else {
        resumeCursors.delete(sessionKey)
        try {
          await sessionStore?.invalidate()
        }
        catch (error) {
          cleanupErrors.push(error)
        }
      }
    }
    const releaseLocks = () => {
      releaseCwdLock?.()
      releaseSessionLock?.()
    }
    if (deferredCleanup) void deferredCleanup.then(releaseLocks, releaseLocks)
    else releaseLocks()
    if (cleanupErrors.length) {
      const cleanupError = new AggregateError(caught === undefined ? cleanupErrors : [caught, ...cleanupErrors], "[vitehub] Provider Agent Driver cleanup failed.")
      if (completed && caught === undefined && !exitCallbackPending && !exitCallbackFailed && cleanupErrors.every(providerCleanupTimedOut)) {
        yield { error: cleanupError.message, recoverable: true, type: "error" }
      }
      else throw cleanupError
    }
  }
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
      // A turn can end with several final assistant messages. The result is the latest one.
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

export function createProviderAgentAdapter<
  CALL_OPTIONS = unknown,
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
>(configuredOptions: ProviderAgentAdapterOptions<TRuntimeConfig, CALL_OPTIONS>): AgentAdapter<CALL_OPTIONS, TRuntimeConfig> {
  assertProviderExecutionOptions(configuredOptions.provider, configuredOptions)
  const options = withoutReplacedCredentials(configuredOptions)
  const resumeCursors = new Map<string, ProviderResumeState>()
  const sessionLocks = new Map<string, Promise<void>>()
  const cwdLocks = new Map<string, Promise<void>>()
  const sessionLogs = new WeakMap<AgentAdapterRunContext["context"], ProviderSessionLog>()
  const launch = async function* (
    context: AgentAdapterRunContext<CALL_OPTIONS, TRuntimeConfig>,
    reportSessionLog?: (path: string) => void,
  ) {
    // Keep the invocation deadline active across launch retries and their backoff. Each
    // runProvider attempt still gets its own timeout for normal provider work.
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
      () => runProvider(options, resumeCursors, sessionLocks, cwdLocks, retryContext, sessionLog, keyAttempt),
      retrySignal,
      providerLaunchRetryDelaysMs,
    ))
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
