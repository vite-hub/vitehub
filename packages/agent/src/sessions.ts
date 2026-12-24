/**
 * Reads provider session transcripts (Codex, Claude Code, and ViteHub provider runtime event logs)
 * into a provider-neutral `AgentSession` and converts or imports them as Agent Invocations.
 *
 * Invariants:
 * - Preserves step ordering, error diagnostics, usage totals, and output fidelity across single-pass reads.
 * - Low-level NDJSON scanning, JSON guards, content bounding, and diff parsing live in
 *   `./internal/session-parsing.ts`.
 */
import { isRecord } from "@vite-hub/internal/object"
import type { TraceEventLogEntry } from "@vite-hub/runtime"

import { journalDiagnostics } from "./journal-diagnostics.ts"
import {
  addedFileDiff,
  applyPatchChanges,
  bounded,
  boundedValue,
  deletedFileDiff,
  EMPTY_RECORD,
  EPOCH_TIMESTAMP,
  extractApplyPatch,
  firstNonEmptyLine,
  joinPartsText,
  joinReasoningParts,
  list,
  MAX_CONTENT_LENGTH,
  MAX_METADATA_LENGTH,
  nextJsonRecord,
  nextRawJsonObject,
  number,
  ownRecord,
  parseJson,
  parseJsonRecord,
  parseObjectSlice,
  readRecord,
  relativePath,
  string,
  unifiedDiffChanges,
} from "./internal/session-parsing.ts"
import type { FileChange, JsonLineCursor, JsonRecord } from "./internal/session-parsing.ts"
import { agentInvocationId, boundedIdentity } from "./invocations/identity.ts"
import type { AgentInvocationAnnotationValue, AgentInvocationStore, AgentInvocationStoreCreateInput } from "./invocations.ts"

/** Built-in harness IDs. `acp` is the fallback for an ACP agent without a recorded id. */
export const agentSessionProviders = ["codex", "claude-code", "gemini", "antigravity", "opencode", "cursor", "grok", "pi", "kimi", "kiro", "fx", "muse", "acp"] as const

/** A coding agent harness whose session files ViteHub reads. */
export type AgentSessionProvider = (typeof agentSessionProviders)[number] | (string & {})

export interface AgentSessionUsage {
  inputTokens: number
  /** Included in `inputTokens`. */
  cachedInputTokens: number
  outputTokens: number
  reasoningTokens: number
  totalTokens: number
}

/** Assistant text. `reasoning` is thinking, `commentary` is a progress note, `final` is the answer. */
export interface AgentSessionMessage {
  type: "message"
  id: string
  timestamp: string
  phase: "commentary" | "final" | "reasoning"
  text: string
}

/**
 * One tool call. Commands use the name `command_execution` with `input.command`, and `output.output` and
 * `output.exitCode` when known. File edits have `kind: "change"` and `output.item.changes` with unified diff hunks.
 */
export interface AgentSessionTool {
  type: "tool"
  id: string
  timestamp: string
  completedAt?: string
  durationMs?: number
  name: string
  title?: string
  kind?: "change" | "tool"
  input?: unknown
  output?: unknown
  error?: string
}

export type AgentSessionStep = AgentSessionMessage | AgentSessionTool

/** A provider session file, read into one provider-neutral shape. */
export interface AgentSession {
  provider: AgentSessionProvider
  /** The provider's session id. */
  id?: string
  cwd?: string
  model?: string
  reasoningEffort?: string
  /** Version of the provider CLI that wrote the file. */
  version?: string
  startedAt?: string
  completedAt?: string
  status: "completed" | "failed"
  error?: string
  /** The first user message. */
  prompt?: string
  /** The final answer. */
  text?: string
  steps: AgentSessionStep[]
  usage: AgentSessionUsage
}

export interface AgentSessionConfiguration {
  /** Skills the harness offered the agent. */
  skills?: { name: string, description?: string, source?: string }[]
  mcpServers?: { name: string, status?: string }[]
  tools?: { name: string, description?: string }[]
  /** The Workspace that holds the session's files: a ViteHub Workspace name and the history ref and revision of this session. */
  workspace?: { name: string, ref?: string, revision?: string, base?: string }
}

export interface AgentSessionImportOptions {
  /** The Agent the session belongs to. The Console lists it under this name. */
  agentName: string
  /** Your id for the run. Importing the same `agentName` and `runId` again replaces the record. */
  runId: string
  invoker?: { id: string, kind?: string, label?: string }
  /** The session title in the Console. */
  title?: string
  annotations?: Record<string, AgentInvocationAnnotationValue>
  /** Added to the session's recorded configuration, so the Console shows what the agent had. */
  configuration?: AgentSessionConfiguration
  /** The price of the session's usage. The CLIs report none, so the caller prices it, for example from models.dev. */
  cost?: { usd: string, estimated?: boolean, source?: string }
}

export interface AgentSessionImportResult {
  /** The Invocation record id. The Console opens it at `/_vitehub/agents/<agentName>/invocations/<id>`. */
  id: string
  created: boolean
  replaced: boolean
}

interface PendingTool extends AgentSessionTool { changes?: FileChange[] }

const codexExitCodePattern = /Process exited with code (-?\d+)/
const codexWallTimePattern = /Wall time: ([\d.]+) seconds/

function fileChangeOutput(changes: FileChange[]) {
  return { item: { type: "fileChange", changes } }
}

function emptyUsage(): AgentSessionUsage {
  return { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0, totalTokens: 0 }
}

function commandOf(step: AgentSessionTool): string {
  return string(readRecord(step.input).command) ?? ""
}

const codexShellTools = new Set(["container.exec", "exec_command", "local_shell", "shell"])

function codexCommandOutput(raw: unknown): { output: string, exitCode?: number, durationMs?: number } {
  const value = parseJsonRecord(raw)
  if (value) {
    const metadata = readRecord(value.metadata)
    const seconds = number(metadata.duration_seconds)
    return { output: string(value.output) ?? "", exitCode: number(metadata.exit_code), durationMs: seconds === undefined ? undefined : Math.round(seconds * 1000) }
  }
  const text = string(raw) ?? ""
  const exit = codexExitCodePattern.exec(text)
  const wall = codexWallTimePattern.exec(text)
  const marker = text.indexOf("Output:\n")
  return {
    output: marker === -1 ? text : text.slice(marker + "Output:\n".length),
    exitCode: exit ? Number(exit[1]) : undefined,
    durationMs: wall ? Math.round(Number(wall[1]) * 1000) : undefined,
  }
}

function codexToolCall(name: string, rawArguments: unknown, id: string, timestamp: string, cwd: string | undefined): PendingTool {
  const input = parseJson(rawArguments)
  const args = readRecord(input)
  const command = string(args.cmd) ?? (Array.isArray(args.command) ? args.command.join(" ") : string(args.command))
  if (!codexShellTools.has(name) || command === undefined) return { type: "tool", id, timestamp, name, input }
  const patch = extractApplyPatch(command)
  const workdir = string(args.workdir) ?? cwd
  return {
    type: "tool",
    id,
    timestamp,
    name: "command_execution",
    input: { command, ...(workdir ? { cwd: workdir } : {}) },
    ...(patch ? { changes: applyPatchChanges(patch, workdir) } : {}),
  }
}

function finishCodexTool(step: PendingTool, raw: unknown, timestamp: string): void {
  step.completedAt = timestamp
  const changes = step.changes
  delete step.changes
  if (step.name === "command_execution") {
    const result = codexCommandOutput(raw)
    step.output = {
      command: commandOf(step),
      output: result.output,
      ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode }),
      ...(changes ? fileChangeOutput(changes) : {}),
    }
    if (result.durationMs !== undefined) step.durationMs = result.durationMs
    if (result.exitCode !== undefined && result.exitCode !== 0) step.error = `Exited with code ${result.exitCode}.`
    if (changes) step.kind = "change"
    return
  }
  if (step.name === "apply_patch") {
    step.output = { ...fileChangeOutput(changes ?? []), output: string(raw) ?? "" }
    return
  }
  step.output = parseJson(raw)
}

function codexUsage(info: unknown): AgentSessionUsage | undefined {
  const total = readRecord(info).total_token_usage
  if (!isRecord(total)) return
  return {
    inputTokens: number(total.input_tokens) ?? 0,
    cachedInputTokens: number(total.cached_input_tokens) ?? 0,
    outputTokens: number(total.output_tokens) ?? 0,
    reasoningTokens: number(total.reasoning_output_tokens) ?? 0,
    totalTokens: number(total.total_tokens) ?? 0,
  }
}

/**
 * Read a Codex session file (`$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl`).
 * Developer and context messages are left out. Reasoning appears only when Codex wrote a summary for it
 * (`model_reasoning_summary`); encrypted reasoning has no text to show.
 */
export function readCodexSession(text: string): AgentSession {
  const session: AgentSession = { provider: "codex", status: "completed", steps: [], usage: emptyUsage() }
  const tools = new Map<string, PendingTool>()
  const cursor: JsonLineCursor = { offset: 0 }
  for (let line = nextJsonRecord(text, cursor); line !== undefined; line = nextJsonRecord(text, cursor)) {
    const payload = readRecord(line.payload)
    const timestamp = string(line.timestamp) ?? session.completedAt ?? EPOCH_TIMESTAMP
    session.startedAt ??= timestamp
    session.completedAt = timestamp
    if (line.type === "session_meta") {
      session.id ??= string(payload.id)
      session.cwd ??= string(payload.cwd)
      session.version ??= string(payload.cli_version)
      continue
    }
    if (line.type === "turn_context") {
      session.model ??= string(payload.model)
      session.reasoningEffort ??= string(payload.effort) ?? string(payload.reasoning_effort)
      continue
    }
    if (line.type === "event_msg") {
      if (payload.type === "user_message") session.prompt ??= string(payload.message)
      else if (payload.type === "token_count") session.usage = codexUsage(payload.info) ?? session.usage
      else if (payload.type === "task_complete") session.text = string(payload.last_agent_message) ?? session.text
      else if (payload.type === "turn_aborted") {
        session.status = "failed"
        session.error = `The turn was aborted${string(payload.reason) ? `: ${payload.reason}` : "."}`
      }
      else if (payload.type === "error") {
        session.status = "failed"
        session.error = string(payload.message) ?? "Codex reported an error."
      }
      continue
    }
    if (line.type !== "response_item") continue
    if (payload.type === "message" && payload.role === "user") {
      if (session.prompt !== undefined) continue
      const userText = joinPartsText(list(payload.content))
      if (userText.trim() && !userText.trimStart().startsWith("<")) session.prompt = userText
      continue
    }
    if (payload.type === "message" && payload.role === "assistant") {
      const messageText = joinPartsText(list(payload.content))
      if (!messageText.trim()) continue
      session.steps.push({ type: "message", id: string(payload.id) ?? `message-${session.steps.length}`, timestamp, phase: payload.phase === "final_answer" ? "final" : "commentary", text: messageText })
      continue
    }
    if (payload.type === "reasoning") {
      const reasoning = joinReasoningParts(list(payload.summary), list(payload.content))
      if (reasoning.trim()) session.steps.push({ type: "message", id: string(payload.id) ?? `reasoning-${session.steps.length}`, timestamp, phase: "reasoning", text: reasoning })
      continue
    }
    if (payload.type === "function_call" || payload.type === "custom_tool_call") {
      const id = string(payload.call_id) ?? `tool-${session.steps.length}`
      const name = string(payload.name) ?? "tool"
      let step: PendingTool
      if (payload.type === "function_call") step = codexToolCall(name, payload.arguments, id, timestamp, session.cwd)
      else if (name === "apply_patch" && typeof payload.input === "string") step = { type: "tool", id, timestamp, name, kind: "change", input: { patch: payload.input }, changes: applyPatchChanges(payload.input, session.cwd) }
      else step = { type: "tool", id, timestamp, name, input: payload.input }
      session.steps.push(step)
      tools.set(id, step)
      continue
    }
    if (payload.type === "function_call_output" || payload.type === "custom_tool_call_output") {
      const step = tools.get(string(payload.call_id) ?? "")
      if (step) finishCodexTool(step, payload.output, timestamp)
      continue
    }
    if (payload.type === "web_search_call") {
      const action = ownRecord(payload.action)
      const query = string(action.query)
      session.steps.push({
        type: "tool",
        id: string(payload.id) ?? `web-search-${session.steps.length}`,
        timestamp,
        completedAt: timestamp,
        name: "web_search",
        title: query ? `Searched the web for ${query}` : "Searched the web",
        input: action,
        output: { status: payload.status },
      })
    }
  }
  for (const step of tools.values()) delete step.changes
  session.text ??= session.steps.findLast((step): step is AgentSessionMessage => step.type === "message" && step.phase === "final")?.text
  return session
}

const claudeFileTools = new Set(["Edit", "MultiEdit", "NotebookEdit", "Write"])

function claudeToolResultText(content: unknown): string {
  if (typeof content === "string") return content
  const parts = list(content)
  if (parts.length === 0) return ""
  if (parts.length === 1) {
    const part = parts[0]
    return isRecord(part) && part.type === "text" ? string(part.text) ?? "" : ""
  }
  let text = ""
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]
    if (isRecord(part) && part.type === "text") {
      const partText = string(part.text)
      if (partText) text += partText
    }
  }
  return text
}

function structuredPatchDiff(hunks: readonly unknown[]): string {
  let diff = ""
  for (let index = 0; index < hunks.length; index++) {
    const hunk = hunks[index]
    if (!isRecord(hunk) || !Array.isArray(hunk.lines)) continue
    diff += `@@ -${number(hunk.oldStart) ?? 0},${number(hunk.oldLines) ?? 0} +${number(hunk.newStart) ?? 0},${number(hunk.newLines) ?? 0} @@\n${hunk.lines.join("\n")}\n`
  }
  return diff
}

function claudeToolCall(block: JsonRecord, timestamp: string, cwd: string | undefined): AgentSessionTool {
  const input = ownRecord(block.input)
  const name = string(block.name) ?? "tool"
  const step: AgentSessionTool = { type: "tool", id: string(block.id) ?? `tool-${timestamp}`, timestamp, name, input }
  if (name === "Bash") {
    step.input = { command: string(input.command) ?? "", ...(cwd ? { cwd } : {}) }
    step.title = string(input.description)
  }
  else if (claudeFileTools.has(name)) {
    step.kind = "change"
  }
  const filePath = string(input.file_path)
  if (filePath) step.title ??= `${name} ${relativePath(filePath, cwd)}`
  return step
}

function finishClaudeTool(step: AgentSessionTool, block: JsonRecord, result: unknown, timestamp: string, cwd: string | undefined): void {
  step.completedAt = timestamp
  const text = claudeToolResultText(block.content)
  if (block.is_error === true) step.error = text || "The tool failed."
  if (step.name === "Bash") {
    let output = text
    if (isRecord(result)) {
      const stdout = string(result.stdout)
      const stderr = string(result.stderr)
      output = stdout && stderr ? `${stdout}\n${stderr}` : (stdout || stderr || "")
    }
    step.output = { command: commandOf(step), output: output || text }
    return
  }
  if (step.kind === "change") {
    const input = readRecord(step.input)
    const details = readRecord(result)
    const path = string(input.file_path) ?? string(details.filePath) ?? ""
    const patch = list(details.structuredPatch)
    const created = details.type === "create"
    let diff = ""
    if (patch.length) diff = structuredPatchDiff(patch)
    else if (created && typeof details.content === "string") diff = addedFileDiff(details.content)
    else if (step.name === "Write" && typeof input.content === "string") diff = addedFileDiff(input.content)
    step.output = { ...fileChangeOutput([{ path: relativePath(path, cwd), kind: created ? "add" : "update", diff }]), output: text }
    return
  }
  step.output = text || result
}

/**
 * Read a Claude Code session file (`$CLAUDE_CONFIG_DIR/projects/<project>/<session>.jsonl`).
 * Thinking blocks become reasoning steps. Subagent (sidechain) lines are left out.
 */
export function readClaudeCodeSession(text: string): AgentSession {
  const session: AgentSession = { provider: "claude-code", status: "completed", steps: [], usage: emptyUsage() }
  const tools = new Map<string, AgentSessionTool>()
  const usageByMessage = new Map<string, JsonRecord>()
  const cursor: JsonLineCursor = { offset: 0 }
  for (let raw = nextRawJsonObject(text, cursor); raw !== undefined; raw = nextRawJsonObject(text, cursor)) {
    if (!raw.includes('"assistant"') && !raw.includes('"user"') && !raw.includes("\\u")) continue
    const line = parseObjectSlice(raw)
    if (!line || line.isSidechain === true || (line.type !== "user" && line.type !== "assistant")) continue
    const timestamp = string(line.timestamp) ?? session.completedAt ?? EPOCH_TIMESTAMP
    session.startedAt ??= timestamp
    session.completedAt = timestamp
    session.id ??= string(line.sessionId)
    session.cwd ??= string(line.cwd)
    session.version ??= string(line.version)
    const message = readRecord(line.message)
    const content = message.content
    if (line.type === "user") {
      if (line.isMeta === true) continue
      if (typeof content === "string") {
        session.prompt ??= content
        continue
      }
      for (const block of list(content)) {
        if (!isRecord(block)) continue
        if (block.type === "text") session.prompt ??= string(block.text)
        if (block.type === "tool_result") {
          const step = tools.get(string(block.tool_use_id) ?? "")
          if (step) finishClaudeTool(step, block, line.toolUseResult, timestamp, session.cwd)
        }
      }
      continue
    }
    session.model ??= string(message.model)
    const messageId = string(message.id)
    if (messageId && isRecord(message.usage)) usageByMessage.set(messageId, message.usage)
    if (message.stop_reason === "refusal") {
      session.status = "failed"
      session.error = "The model refused."
    }
    for (const block of list(content)) {
      if (!isRecord(block)) continue
      const thinking = string(block.thinking)
      const blockText = string(block.text)
      if (block.type === "thinking" && thinking?.trim()) session.steps.push({ type: "message", id: `${messageId ?? "thinking"}:${session.steps.length}`, timestamp, phase: "reasoning", text: thinking })
      else if (block.type === "text" && blockText?.trim()) session.steps.push({ type: "message", id: `${messageId ?? "text"}:${session.steps.length}`, timestamp, phase: "commentary", text: blockText })
      else if (block.type === "tool_use") {
        const step = claudeToolCall(block, timestamp, session.cwd)
        session.steps.push(step)
        tools.set(step.id, step)
      }
    }
  }
  for (const usage of usageByMessage.values()) {
    const cacheRead = number(usage.cache_read_input_tokens) ?? 0
    const input = (number(usage.input_tokens) ?? 0) + cacheRead + (number(usage.cache_creation_input_tokens) ?? 0)
    const output = number(usage.output_tokens) ?? 0
    session.usage.inputTokens += input
    session.usage.cachedInputTokens += cacheRead
    session.usage.outputTokens += output
    session.usage.totalTokens += input + output
  }
  const final = session.steps.findLast((step): step is AgentSessionMessage => step.type === "message" && step.phase === "commentary")
  if (final) {
    final.phase = "final"
    session.text = final.text
  }
  return session
}

function isAgentSessionProvider(value: unknown): value is AgentSessionProvider {
  return typeof value === "string" && value.trim().length > 0
}

function runtimeMeta(line: JsonRecord | undefined): JsonRecord | undefined {
  return line?.type === "meta" && typeof line.kind === "string" ? line : undefined
}

function parseFirstRuntimeMeta(text: string): { meta: JsonRecord, nextOffset: number } | undefined {
  const first = firstNonEmptyLine(text)
  if (!first) return undefined
  const meta = runtimeMeta(parseJsonRecord(first.line))
  return meta ? { meta, nextOffset: first.nextOffset } : undefined
}

/** Whether `text` is a provider event log with a `meta` line. */
export function isProviderRuntimeEventLog(text: string): boolean {
  return parseFirstRuntimeMeta(text) !== undefined
}

function runtimeProvider(meta: JsonRecord | undefined): AgentSessionProvider {
  const agentId = meta?.agentId
  if (meta?.kind === "acp" && isAgentSessionProvider(agentId)) return agentId
  return isAgentSessionProvider(meta?.kind) ? meta.kind : "acp"
}

function runtimeFileChanges(data: JsonRecord, cwd: string | undefined, codex: boolean): FileChange[] {
  const fileName = string(data.fileName)
  const diff = string(data.diff)
  const details = list(data.changes).filter(isRecord).flatMap((change) => {
    const path = string(change.path)
    return path ? [{ path: relativePath(path, cwd), kind: string(change.operation) ?? "update" }] : []
  })
  const single = details.length === 1 ? details[0] : undefined
  if (codex && single && diff && (single.kind === "add" || single.kind === "delete")) {
    return [{ ...single, diff: single.kind === "add" ? addedFileDiff(diff) : deletedFileDiff(diff) }]
  }
  const changes = diff ? unifiedDiffChanges(diff, fileName ?? single?.path, cwd) : []
  if (details.length) {
    const hunksByPath = new Map(changes.map(change => [change.path, change.diff]))
    return details.map(change => ({ ...change, diff: hunksByPath.get(change.path) ?? (single ? changes[0]?.diff : undefined) ?? "" }))
  }
  if (changes.length) return changes
  return fileName ? [{ path: relativePath(fileName, cwd), kind: "update", diff: "" }] : []
}

function nativeFileChanges(output: JsonRecord, cwd: string | undefined): FileChange[] {
  return list(output.changes).filter(isRecord).flatMap((change) => {
    const path = string(change.path)
    if (!path) return []
    const kind = string(readRecord(change.kind).type) ?? "update"
    const diff = string(change.diff) ?? ""
    const patch = diff && (kind === "add" ? addedFileDiff(diff) : kind === "delete" ? deletedFileDiff(diff) : diff)
    return [{ path: relativePath(path, cwd), kind, diff: patch }]
  })
}

interface RuntimeItem {
  step: AgentSessionStep
  itemType: string
  turnId?: string
  text: string
  output: string
  completed?: boolean
}

function addRuntimeUsage(usage: AgentSessionUsage, tokenUsage: unknown): boolean {
  if (!isRecord(tokenUsage) || tokenUsage.usageStatus === "unavailable") return false
  const input = number(tokenUsage.inputTokens) ?? 0
  const output = number(tokenUsage.outputTokens) ?? 0
  usage.inputTokens += input
  usage.cachedInputTokens += number(tokenUsage.cachedInputTokens) ?? 0
  usage.outputTokens += output
  usage.reasoningTokens += number(tokenUsage.reasoningTokens) ?? number(tokenUsage.reasoningOutputTokens) ?? 0
  usage.totalTokens += input + output
  return true
}

function runtimeSnapshotUsage(snapshot: unknown): AgentSessionUsage | undefined {
  if (!isRecord(snapshot)) return
  const input = number(snapshot.inputTokens) ?? 0
  const output = number(snapshot.outputTokens) ?? 0
  return {
    inputTokens: input,
    cachedInputTokens: number(snapshot.cachedInputTokens) ?? 0,
    outputTokens: output,
    reasoningTokens: number(snapshot.reasoningOutputTokens) ?? 0,
    totalTokens: number(snapshot.totalProcessedTokens) ?? (input + output || (number(snapshot.usedTokens) ?? 0)),
  }
}

function finishRuntimeTool(item: RuntimeItem, payload: JsonRecord, timestamp: string, cwd: string | undefined, codex: boolean): void {
  const step = item.step
  if (step.type !== "tool") return
  const data = readRecord(payload.data)
  step.completedAt = timestamp
  if (item.itemType === "command_execution") {
    const command = string(data.command) ?? commandOf(step)
    const exitCode = number(data.exitCode)
    step.input = { command, ...(cwd ? { cwd } : {}) }
    step.output = { command, output: string(data.output) ?? item.output, ...(exitCode === undefined ? {} : { exitCode }) }
    if (exitCode !== undefined && exitCode !== 0) step.error = `Exited with code ${exitCode}.`
  }
  else if (item.itemType === "file_change") {
    const fileName = string(data.fileName)
    step.input = fileName ? { fileName: relativePath(fileName, cwd) } : {}
    step.output = { ...fileChangeOutput(runtimeFileChanges(data, cwd, codex)), output: item.output }
  }
  else {
    const output = data.output ?? data.result ?? data.results ?? (item.output || undefined)
    if (output !== undefined) step.output = output
  }
  if (payload.status === "failed") step.error ??= string(payload.detail) ?? "The tool failed."
  if (payload.status === "declined") step.error ??= "The tool call was declined."
}

function runtimeToolName(itemType: string, data: JsonRecord): string {
  if (itemType === "command_execution" || itemType === "file_change") return itemType
  return string(data.toolName) ?? itemType
}

const runtimeToolItemTypes = new Set(["command_execution", "file_change", "mcp_tool_call", "dynamic_tool_call", "collab_agent_tool_call", "web_search", "file_search", "image_view"])

function readProviderRuntimeSessionLines(
  text: string,
  initialMeta: JsonRecord | undefined,
  offset: number,
  provider?: AgentSessionProvider,
): AgentSession {
  const cursor: JsonLineCursor = { offset }
  const meta = initialMeta ?? runtimeMeta(nextJsonRecord(text, cursor))
  if (!meta) throw journalDiagnostics.AGENT_R1040({ provider, known: true })
  const session: AgentSession = {
    provider: provider ?? runtimeProvider(meta),
    id: string(meta.threadId),
    cwd: string(meta.cwd),
    model: string(meta.model),
    startedAt: string(meta.startedAt),
    status: "completed",
    steps: [],
    usage: emptyUsage(),
  }
  const items = new Map<string, RuntimeItem>()
  const activeTurns = new Set<string | undefined>()
  const finishedTurns = new Set<string | undefined>()
  let lastActiveTurnId: string | undefined
  let lastItemKey: string | undefined
  let lastItem: RuntimeItem | undefined
  let turnUsage = false
  let snapshotUsage: AgentSessionUsage | undefined
  let turnTokens: unknown

  const fail = (message: string) => {
    session.status = "failed"
    session.error ??= message
  }
  const getItem = (itemId: string): RuntimeItem | undefined => {
    if (itemId === lastItemKey) return lastItem
    const known = items.get(itemId)
    if (known) {
      lastItemKey = itemId
      lastItem = known
    }
    return known
  }
  const itemFor = (itemId: string, itemType: string, payload: JsonRecord, timestamp: string, turnId: unknown): RuntimeItem => {
    const known = getItem(itemId)
    if (known) return known
    const data = readRecord(payload.data)
    let step: AgentSessionStep
    if (itemType === "assistant_message" || itemType === "commentary" || itemType === "reasoning") {
      step = { type: "message", id: itemId, timestamp, phase: itemType === "reasoning" ? "reasoning" : "commentary", text: "" }
    }
    else {
      const name = runtimeToolName(itemType, data)
      step = { type: "tool", id: itemId, timestamp, name, ...(itemType === "file_change" ? { kind: "change" as const } : {}) }
      const title = string(payload.title)
      if (title && itemType !== "command_execution" && itemType !== "file_change") step.title = title
      if (itemType === "command_execution") step.input = { command: string(data.command) ?? "", ...(session.cwd ? { cwd: session.cwd } : {}) }
    }
    const item: RuntimeItem = { step, itemType, turnId: string(turnId), text: "", output: "" }
    items.set(itemId, item)
    session.steps.push(step)
    lastItemKey = itemId
    lastItem = item
    return item
  }

  for (let line = nextJsonRecord(text, cursor); line !== undefined; line = nextJsonRecord(text, cursor)) {
    const threadId = string(line.threadId)
    if (line.type === "meta" || (threadId && session.id && threadId !== session.id)) throw journalDiagnostics.AGENT_SESSION_LOG_MULTIPLE_SESSIONS()
    session.id ??= threadId
    const timestamp = string(line.createdAt) ?? session.completedAt ?? session.startedAt ?? EPOCH_TIMESTAMP
    session.startedAt ??= timestamp
    session.completedAt = timestamp
    const turnId = string(line.turnId)
    if (turnId !== undefined && turnId !== lastActiveTurnId && !finishedTurns.has(turnId)) {
      activeTurns.add(turnId)
      lastActiveTurnId = turnId
    }
    const lineType = line.type
    if (lineType === "text" || lineType === "reasoning") {
      const key = string(line.id)
      if (key) {
        const delta = string(line.text) ?? ""
        const known = getItem(key)
        if (known) known.text += delta
        else {
          const kind = lineType === "reasoning" ? "reasoning" : line.phase === "commentary" ? "commentary" : "assistant_message"
          itemFor(key, kind, EMPTY_RECORD, timestamp, turnId).text += delta
        }
      }
      continue
    }
    if (lineType === "tool-start" || lineType === "tool-end") {
      const key = string(line.id)
      if (!key) continue
      const name = string(line.name) ?? "tool"
      const input = readRecord(line.input)
      const item = itemFor(key, name === "fileChange" ? "file_change" : name, { data: input, title: line.title }, timestamp, turnId)
      if (item.step.type !== "tool") continue
      if (line.input !== undefined) item.step.input = line.input
      if (lineType === "tool-end") {
        const output = readRecord(line.output)
        if (item.itemType === "file_change") {
          item.step.completedAt = timestamp
          item.step.output = { ...fileChangeOutput(nativeFileChanges(output, session.cwd)), output: item.output }
        }
        else {
          finishRuntimeTool(item, { data: { ...output, output: output.aggregatedOutput ?? line.output } }, timestamp, session.cwd, true)
        }
        item.step.error ??= string(line.error)
      }
      continue
    }
    if (lineType === "data") {
      if (line.kind === "userMessage") session.prompt ??= string(line.value)
      continue
    }
    if (lineType === "failure") {
      fail(string(line.message) ?? "The provider reported an error.")
      continue
    }
    if (lineType === "usage") {
      if (line.scope === "turn") turnTokens = line.tokens
      continue
    }
    if (lineType === "exit") {
      if (line.failed) fail(string(line.reason) ?? "The provider session exited with an error.")
      continue
    }
    if (lineType === "terminal") {
      activeTurns.delete(turnId)
      finishedTurns.add(turnId)
      if (turnId === lastActiveTurnId) lastActiveTurnId = undefined
      const measured = readRecord(line.usage).usageStatus !== "unavailable" ? line.usage : undefined
      if (addRuntimeUsage(session.usage, measured ?? line.tokenUsage ?? turnTokens)) turnUsage = true
      turnTokens = undefined
      if (line.outcome !== "completed") fail(string(line.reason) ?? "The turn ended early.")
      continue
    }
    const payload = readRecord(line.payload)
    if (lineType === "content.delta") {
      const itemId = string(line.itemId)
      if (!itemId) continue
      const item = getItem(itemId)
      if (!item) continue
      const delta = string(payload.delta) ?? ""
      if (payload.streamKind === "command_output" || payload.streamKind === "file_change_output") item.output += delta
      else item.text += delta
      continue
    }
    if (lineType === "turn.started") {
      activeTurns.add(turnId)
      if (turnId !== undefined) lastActiveTurnId = turnId
      session.model ??= string(payload.model)
      session.reasoningEffort ??= string(payload.effort)
      continue
    }
    if (lineType === "item.started" || lineType === "item.updated" || lineType === "item.completed") {
      const itemId = string(line.itemId)
      const itemType = string(payload.itemType)
      if (!itemId || !itemType) continue
      if (itemType === "user_message") {
        session.prompt ??= string(readRecord(payload.data).text) ?? string(payload.detail)
        continue
      }
      if (itemType !== "assistant_message" && itemType !== "reasoning" && !runtimeToolItemTypes.has(itemType)) continue
      const item = itemFor(itemId, itemType, payload, timestamp, line.turnId)
      if (item.step.type === "tool" && itemType !== "command_execution" && itemType !== "file_change") {
        const data = readRecord(payload.data)
        const input = data.input ?? data.patterns ?? data.pattern
        if (input !== undefined) item.step.input = input
      }
      if (lineType !== "item.completed") continue
      item.completed = true
      if (item.step.type === "message") {
        item.step.text = string(readRecord(payload.data).text) ?? item.text
        continue
      }
      finishRuntimeTool(item, payload, timestamp, session.cwd, meta.kind === "codex")
      continue
    }
    if (lineType === "turn.completed") {
      activeTurns.delete(turnId)
      finishedTurns.add(turnId)
      if (turnId === lastActiveTurnId) lastActiveTurnId = undefined
      if (addRuntimeUsage(session.usage, payload.tokenUsage)) turnUsage = true
      if (payload.state !== "completed") fail(string(payload.errorMessage) ?? `The turn ended ${string(payload.state) ?? "early"}.`)
      continue
    }
    if (lineType === "turn.aborted") {
      activeTurns.delete(turnId)
      finishedTurns.add(turnId)
      if (turnId === lastActiveTurnId) lastActiveTurnId = undefined
      if (addRuntimeUsage(session.usage, payload.tokenUsage)) turnUsage = true
      fail(`The turn was aborted${string(payload.reason) ? `: ${payload.reason}` : "."}`)
      continue
    }
    if (lineType === "thread.token-usage.updated") snapshotUsage = runtimeSnapshotUsage(payload.usage) ?? snapshotUsage
    else if (lineType === "runtime.error") fail(string(payload.message) ?? "The provider runtime reported an error.")
    else if (lineType === "session.exited" && payload.exitKind === "error") fail(string(payload.reason) ?? "The provider session exited with an error.")
  }

  if (!finishedTurns.size || activeTurns.size) fail("The event log ended before the turn finished.")
  if (!turnUsage && snapshotUsage) session.usage = snapshotUsage
  const answers = new Map<string | undefined, AgentSessionMessage>()
  for (const item of items.values()) {
    if (item.step.type !== "message") continue
    if (!item.completed) item.step.text = item.text
    if (finishedTurns.has(item.turnId) && item.itemType === "assistant_message" && item.step.text.trim()) answers.set(item.turnId, item.step)
  }
  session.steps = session.steps.filter(step => step.type === "tool" || step.text.trim())
  let lastAnswerText: string | undefined
  for (const answer of answers.values()) {
    answer.phase = "final"
    lastAnswerText = answer.text
  }
  session.text = lastAnswerText
  return session
}

/**
 * Read a provider event log with a `meta` line followed by native harness
 * events or legacy provider events. Each line belongs to one session.
 * `provider` names the harness when the meta line cannot, such as an ACP agent that the meta line calls `acp`.
 * A command without an exit code keeps it unknown.
 */
export function readProviderRuntimeSession(text: string, provider?: AgentSessionProvider): AgentSession {
  return readProviderRuntimeSessionLines(text, undefined, 0, provider)
}

/**
 * Read a session file. Each harness can read a Driver event log. `codex` and
 * `claude-code` also read their native session files.
 */
export function readAgentSession(provider: AgentSessionProvider, text: string): AgentSession {
  if (isAgentSessionProvider(provider)) {
    const runtime = parseFirstRuntimeMeta(text)
    if (runtime) return readProviderRuntimeSessionLines(text, runtime.meta, runtime.nextOffset, provider)
  }
  if (provider === "codex") return readCodexSession(text)
  if (provider === "claude-code") return readClaudeCodeSession(text)
  throw journalDiagnostics.AGENT_R1040({ provider, known: agentSessionProviders.some(known => known === provider) })
}

function durationMs(from: string, to: string): number | undefined {
  const value = Date.parse(to) - Date.parse(from)
  return Number.isFinite(value) && value >= 0 ? value : undefined
}

/**
 * The finished Agent Invocation record of a session, with the session's own timestamps. The id is the one ViteHub
 * gives a run of `agentName` with `runId` (`agentInvocationId(runId, agentName)`), so
 * `/_vitehub/agents/<agentName>/invocations/<id>` opens it in the Console.
 */
export async function agentSessionInvocation(session: AgentSession, options: AgentSessionImportOptions): Promise<AgentInvocationStoreCreateInput> {
  const { agentName, runId } = options
  if (!agentName?.trim() || !runId?.trim()) throw journalDiagnostics.AGENT_R1041()
  const id = await agentInvocationId(runId, agentName)
  const traceId = await boundedIdentity(JSON.stringify(["trace", agentName, runId]))
  const startedAt = session.startedAt ?? new Date().toISOString()
  const completedAt = session.completedAt ?? startedAt
  const invoker = options.invoker ?? { id: "import", kind: "import", label: "Imported session" }
  const ids = { "agent.invocation.id": runId, "agent.run.id": runId }
  const invokerAttributes = { "agent.invoker.id": invoker.id, "agent.invoker.kind": invoker.kind ?? "import", "agent.invoker.label": invoker.label ?? invoker.id }
  const observations: TraceEventLogEntry[] = []
  const add = (name: string, timestamp: string, attributes: Record<string, unknown>, owner: "agent" | "vitehub" = "agent", type: "error" | "run" = "run") => {
    const phase = owner === "vitehub" ? "setup" : "execution"
    observations.push({
      name,
      type,
      trace: { id: traceId },
      activity: { owner, phase },
      attributes: { ...ids, ...attributes, "vitehub.activity.owner": owner, "vitehub.activity.phase": phase },
      sequence: observations.length + 1,
      timestamp,
    })
  }

  const extra = options.configuration ?? {}
  const configuration = {
    agent: { name: agentName },
    capabilities: [],
    driver: {
      kind: session.provider,
      provider: session.provider,
      ...(session.model ? { model: { id: session.model, provider: session.provider } } : {}),
      ...(session.reasoningEffort ? { reasoningEffort: session.reasoningEffort } : {}),
      ...(session.version ? { version: session.version } : {}),
    },
    runtime: { name: "import" },
    ...(extra.skills ? { skills: extra.skills.slice(0, 200) } : {}),
    ...(extra.mcpServers ? { mcpServers: extra.mcpServers.slice(0, 50) } : {}),
    ...(extra.tools ? { tools: extra.tools.slice(0, 200) } : {}),
    ...(extra.workspace ? { workspace: extra.workspace } : {}),
  }
  const fingerprint = await boundedIdentity(JSON.stringify(configuration))
  add("vitehub.agent.configured", startedAt, { "vitehub.agent.configuration": { ...configuration, fingerprint }, "vitehub.agent.configuration.fingerprint": fingerprint }, "vitehub")
  add("agent.invocation.start", startedAt, {
    ...invokerAttributes,
    "runtime.name": "import",
    "input.hasPrompt": Boolean(session.prompt),
    ...(session.prompt ? { "input.prompt": bounded(session.prompt), "input.prompt.truncated": session.prompt.length > MAX_CONTENT_LENGTH } : {}),
    "session.provider": session.provider,
    ...(session.id ? { "session.id": session.id } : {}),
  })
  const title = options.title?.trim().slice(0, MAX_METADATA_LENGTH)
  let titleSequence: number | undefined
  if (title) {
    add("agent.title.recorded", startedAt, { "vitehub.session.title": title })
    titleSequence = observations.length
  }

  for (const step of session.steps) {
    if (step.type === "message") {
      add("agent.message.delta", step.timestamp, { "message.id": step.id, "message.phase": step.phase, "message.role": "assistant", "message.content": bounded(step.text) })
      continue
    }
    const tool = {
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.tool.call.id": step.id,
      "gen_ai.tool.name": step.name,
      "step.id": step.id,
      "tool.id": step.id,
      "tool.name": step.name,
      "vitehub.activity.kind": step.kind ?? "tool",
      ...(step.title ? { "tool.title": bounded(step.title, MAX_METADATA_LENGTH) } : {}),
    }
    add("agent.tool.start", step.timestamp, { ...tool, "tool.hasInput": step.input !== undefined, ...(step.input === undefined ? {} : { "tool.input": boundedValue(step.input) }) })
    const finishedAt = step.completedAt ?? step.timestamp
    add("agent.tool.finish", finishedAt, {
      ...tool,
      "tool.durationMs": step.durationMs ?? durationMs(step.timestamp, finishedAt) ?? 0,
      "tool.hasOutput": step.output !== undefined,
      ...(step.output === undefined ? {} : { "tool.output": boundedValue(step.output) }),
      ...(step.error ? { "tool.error": bounded(step.error) } : {}),
    })
  }

  const usage = session.usage
  const estimated = options.cost?.estimated ?? true
  const cost = options.cost
    ? { usd: options.cost.usd, estimated, source: options.cost.source ?? "custom", display: `${estimated ? "~" : ""}$${options.cost.usd}` }
    : undefined
  const totalTokens = usage.totalTokens || usage.inputTokens + usage.outputTokens
  const usageRecord = {
    model: session.model ?? "unknown",
    provider: session.provider,
    ...(cost ? { cost } : {}),
    usage: {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      totalTokens,
      inputTokenDetails: { cacheReadTokens: usage.cachedInputTokens },
      outputTokenDetails: { reasoningTokens: usage.reasoningTokens },
    },
  }
  add("agent.usage.recorded", completedAt, {
    "usage.model": usageRecord.model,
    "usage.provider": session.provider,
    "usage.inputTokens": usage.inputTokens,
    "usage.cachedInputTokens": usage.cachedInputTokens,
    "usage.outputTokens": usage.outputTokens,
    "usage.reasoningTokens": usage.reasoningTokens,
    "usage.totalTokens": totalTokens,
    "usage.hasCost": Boolean(cost),
    ...(cost ? { "usage.costUsd": cost.usd, "usage.costEstimated": cost.estimated, "usage.costSource": cost.source } : {}),
    "usage.hasRaw": false,
  })

  const failed = session.status === "failed"
  add("agent.stream.finish", completedAt, { "finish.reason": failed ? "error" : "completed" })
  add(failed ? "agent.invocation.error" : "agent.invocation.finish", completedAt, {
    ...invokerAttributes,
    "runtime.name": "import",
    "input.hasPrompt": Boolean(session.prompt),
    "invocation.durationMs": durationMs(startedAt, completedAt) ?? 0,
    "usage.record": usageRecord,
    ...(failed
      ? { "error.message": session.error ?? "The session failed." }
      : { "result.hasValue": Boolean(session.text), "result.kind": "text", ...(session.text ? { "result.text": bounded(session.text) } : {}) }),
  }, "agent", failed ? "error" : "run")

  return {
    id,
    agentName,
    traceId,
    status: failed ? "failed" : "completed",
    createdAt: startedAt,
    startedAt,
    updatedAt: completedAt,
    ...(failed ? { failedAt: completedAt } : { completedAt }),
    ...(title ? { title, titleSequence } : {}),
    ...(options.annotations ? { annotations: options.annotations } : {}),
    observations,
  }
}

/**
 * Write a session to an Agent Invocation store as a finished Invocation. Importing the same `agentName` and `runId`
 * again replaces the earlier record, so the store must implement `delete()`.
 */
export async function importAgentSession(store: AgentInvocationStore, session: AgentSession, options: AgentSessionImportOptions): Promise<AgentSessionImportResult> {
  const record = await agentSessionInvocation(session, options)
  await store.open?.()
  const existing = await store.getSummary(record.id)
  if (existing) {
    if (!store.delete) throw journalDiagnostics.AGENT_R1042()
    const outcome = await store.delete(record.id)
    if (outcome === "not-terminal") throw journalDiagnostics.AGENT_R1043({ id: record.id })
  }
  const { created } = await store.create(record)
  return { id: record.id, created, replaced: Boolean(existing) }
}
