import { isRecord } from "@vite-hub/internal/object"
import type { TraceEventLogEntry } from "@vite-hub/runtime"

import { agentDiagnostics } from "./agent-diagnostics.ts"
import { agentInvocationId, boundedIdentity } from "./invocations.ts"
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

type JsonRecord = Record<string, unknown>
interface FileChange { path: string, kind: string, diff: string }
interface PendingTool extends AgentSessionTool { changes?: FileChange[] }

const MAX_CONTENT_LENGTH = 32 * 1024
const MAX_METADATA_LENGTH = 512

function parseLines(text: string): JsonRecord[] {
  const values: JsonRecord[] = []
  for (const line of text.split("\n")) {
    if (!line.trim()) continue
    try {
      const value: unknown = JSON.parse(line)
      if (isRecord(value)) values.push(value)
    }
    catch {
      // A session file that is still being written can end in a partial line.
    }
  }
  return values
}

function record(value: unknown): JsonRecord {
  return isRecord(value) ? value : {}
}

function string(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

function number(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return value
  try {
    return JSON.parse(value)
  }
  catch {
    return value
  }
}

function partsText(parts: unknown[]): string[] {
  return parts.map(part => string(record(part).text) ?? "")
}

function bounded(value: string, limit = MAX_CONTENT_LENGTH): string {
  if (value.length <= limit) return value
  return `${value.slice(0, limit)}\n… ${value.length - limit} more characters`
}

function boundedValue(value: unknown): unknown {
  if (typeof value === "string") return bounded(value)
  if (Array.isArray(value)) return value.map(boundedValue)
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, boundedValue(item)]))
  return value
}

function relativePath(path: string, cwd: string | undefined): string {
  if (!cwd || !path.startsWith(`${cwd}/`)) return path.replace(/^\/+/, "")
  return path.slice(cwd.length + 1)
}

function addedFileDiff(content: string): string {
  const lines = (content.endsWith("\n") ? content.slice(0, -1) : content).split("\n")
  return `@@ -0,0 +1,${lines.length} @@\n${lines.map(line => `+${line}`).join("\n")}\n`
}

function deletedFileDiff(content: string): string {
  const lines = content.replace(/\n$/, "").split("\n")
  return `@@ -1,${lines.length} +0,0 @@\n${lines.map(line => `-${line}`).join("\n")}\n`
}

function applyPatchChanges(patch: string, cwd: string | undefined): FileChange[] {
  const changes: { kind: string, path: string, movePath?: string, hunks: string[] }[] = []
  let current: (typeof changes)[number] | undefined
  let hunk: { header: string, lines: string[] } | undefined
  const closeHunk = () => {
    if (!current || !hunk?.lines.length) return
    const oldLines = hunk.lines.filter(line => !line.startsWith("+")).length
    const newLines = hunk.lines.filter(line => !line.startsWith("-")).length
    current.hunks.push(`@@ -${oldLines ? 1 : 0},${oldLines} +${newLines ? 1 : 0},${newLines} @@${hunk.header ? ` ${hunk.header}` : ""}\n${hunk.lines.join("\n")}\n`)
    hunk = undefined
  }
  for (const line of patch.split("\n")) {
    const file = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line)
    if (file) {
      closeHunk()
      current = { kind: file[1]!.toLowerCase(), path: relativePath(file[2]!.trim(), cwd), hunks: [] }
      changes.push(current)
      continue
    }
    if (!current || line === "*** End Patch" || line === "*** End of File") continue
    const move = /^\*\*\* Move to: (.+)$/.exec(line)
    if (move) {
      current.movePath = relativePath(move[1]!.trim(), cwd)
      continue
    }
    if (line.startsWith("@@")) {
      closeHunk()
      hunk = { header: line.replace(/^@@\s*/, ""), lines: [] }
      continue
    }
    if (/^[ +-]/.test(line)) {
      hunk ??= { header: "", lines: [] }
      hunk.lines.push(line)
    }
  }
  closeHunk()
  return changes.map(change => ({ path: change.movePath ?? change.path, kind: change.kind, diff: change.hunks.join("") }))
}

function fileChangeOutput(changes: FileChange[]) {
  return { item: { type: "fileChange", changes } }
}

function emptyUsage(): AgentSessionUsage {
  return { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0, totalTokens: 0 }
}

function commandOf(step: AgentSessionTool): string {
  return string(record(step.input).command) ?? ""
}

const codexShellTools = new Set(["container.exec", "exec_command", "local_shell", "shell"])

function codexCommandOutput(raw: unknown): { output: string, exitCode?: number, durationMs?: number } {
  const value = parseJson(raw)
  if (isRecord(value)) {
    const metadata = record(value.metadata)
    const seconds = number(metadata.duration_seconds)
    return { output: string(value.output) ?? "", exitCode: number(metadata.exit_code), durationMs: seconds === undefined ? undefined : Math.round(seconds * 1000) }
  }
  const text = string(raw) ?? ""
  const exit = /Process exited with code (-?\d+)/.exec(text)
  const wall = /Wall time: ([\d.]+) seconds/.exec(text)
  const marker = text.indexOf("Output:\n")
  return {
    output: marker === -1 ? text : text.slice(marker + "Output:\n".length),
    exitCode: exit ? Number(exit[1]) : undefined,
    durationMs: wall ? Math.round(Number(wall[1]) * 1000) : undefined,
  }
}

function codexToolCall(name: string, rawArguments: unknown, id: string, timestamp: string, cwd: string | undefined): PendingTool {
  const input = parseJson(rawArguments)
  const args = record(input)
  const command = string(args.cmd) ?? (Array.isArray(args.command) ? args.command.join(" ") : string(args.command))
  if (!codexShellTools.has(name) || command === undefined) return { type: "tool", id, timestamp, name, input }
  const patch = /\*\*\* Begin Patch[\s\S]*?\*\*\* End Patch/.exec(command)?.[0]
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
  const total = record(info).total_token_usage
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
  for (const line of parseLines(text)) {
    const payload = record(line.payload)
    const timestamp = string(line.timestamp) ?? session.completedAt ?? new Date(0).toISOString()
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
      const userText = partsText(list(payload.content)).join("")
      if (userText.trim() && !userText.trimStart().startsWith("<")) session.prompt ??= userText
      continue
    }
    if (payload.type === "message" && payload.role === "assistant") {
      const messageText = partsText(list(payload.content)).join("")
      if (!messageText.trim()) continue
      session.steps.push({ type: "message", id: string(payload.id) ?? `message-${session.steps.length}`, timestamp, phase: payload.phase === "final_answer" ? "final" : "commentary", text: messageText })
      continue
    }
    if (payload.type === "reasoning") {
      const reasoning = partsText([...list(payload.summary), ...list(payload.content)]).filter(Boolean).join("\n\n")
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
      const action = record(payload.action)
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
  return list(content).map(part => isRecord(part) && part.type === "text" ? string(part.text) ?? "" : "").join("")
}

function structuredPatchDiff(hunks: unknown[]): string {
  return hunks.map((hunk) => {
    if (!isRecord(hunk) || !Array.isArray(hunk.lines)) return ""
    return `@@ -${number(hunk.oldStart) ?? 0},${number(hunk.oldLines) ?? 0} +${number(hunk.newStart) ?? 0},${number(hunk.newLines) ?? 0} @@\n${hunk.lines.join("\n")}\n`
  }).join("")
}

function claudeToolCall(block: JsonRecord, timestamp: string, cwd: string | undefined): AgentSessionTool {
  const input = record(block.input)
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
    const output = isRecord(result) ? [string(result.stdout), string(result.stderr)].filter(Boolean).join("\n") : text
    step.output = { command: commandOf(step), output: output || text }
    return
  }
  if (step.kind === "change") {
    const input = record(step.input)
    const details = record(result)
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
  for (const line of parseLines(text)) {
    if (line.isSidechain === true || (line.type !== "user" && line.type !== "assistant")) continue
    const timestamp = string(line.timestamp) ?? session.completedAt ?? new Date(0).toISOString()
    session.startedAt ??= timestamp
    session.completedAt = timestamp
    session.id ??= string(line.sessionId)
    session.cwd ??= string(line.cwd)
    session.version ??= string(line.version)
    const message = record(line.message)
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

/** Whether `text` is a provider event log with a `meta` line. */
export function isProviderRuntimeEventLog(text: string): boolean {
  const first = text.split("\n").find(line => line.trim())
  if (!first) return false
  try {
    return runtimeMeta(record(JSON.parse(first))) !== undefined
  }
  catch {
    return false
  }
}

function runtimeProvider(meta: JsonRecord | undefined): AgentSessionProvider {
  const agentId = meta?.agentId
  if (meta?.kind === "acp" && isAgentSessionProvider(agentId)) return agentId
  return isAgentSessionProvider(meta?.kind) ? meta.kind : "acp"
}

function unifiedDiffChanges(diff: string, fallbackPath: string | undefined, cwd: string | undefined): FileChange[] {
  const files: { oldPath?: string, newPath?: string, hunks: string[] }[] = []
  let current: (typeof files)[number] | undefined
  let hunk: string[] | undefined
  let oldLines = 0
  let newLines = 0
  const closeHunk = () => {
    if (current && hunk?.length) current.hunks.push(`${hunk.join("\n")}\n`)
    hunk = undefined
  }
  const headerPath = (value: string) => {
    const path = value.split("\t", 1)[0]!.trim()
    if (path.startsWith('"') && path.endsWith('"')) {
      const quoted = path.slice(1, -1).replace(/\\(["\\tnr])/g, (_, escaped: string) => escaped === "t" ? "\t" : escaped === "n" ? "\n" : escaped === "r" ? "\r" : escaped)
      return quoted.replace(/^[ab]\//, "")
    }
    return path.replace(/^[ab]\//, "")
  }
  const lines = diff.split(/\r?\n/)
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!
    if (hunk && line.startsWith("\\ ")) {
      hunk.push(line)
      continue
    }
    if (hunk && (oldLines > 0 || newLines > 0) && /^[ +-]/.test(line)) {
      if (!line.startsWith("+")) oldLines--
      if (!line.startsWith("-")) newLines--
      hunk.push(line)
      continue
    }
    if (line.startsWith("--- ") && lines[index + 1]?.startsWith("+++ ")) {
      closeHunk()
      current = { oldPath: headerPath(line.slice(4)), newPath: headerPath(lines[++index]!.slice(4)), hunks: [] }
      files.push(current)
      continue
    }
    const range = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line)
    if (range) {
      closeHunk()
      if (!current) {
        current = { hunks: [] }
        files.push(current)
      }
      hunk = [line]
      oldLines = Number(range[1] ?? 1)
      newLines = Number(range[2] ?? 1)
    }
  }
  closeHunk()
  return files.map((file) => {
    const added = file.oldPath === "/dev/null" || (file.hunks[0] ?? "").startsWith("@@ -0,0 ")
    const deleted = file.newPath === "/dev/null"
    const path = (deleted ? file.oldPath : file.newPath ?? file.oldPath) ?? fallbackPath ?? ""
    return { path: relativePath(path, cwd), kind: added ? "add" : deleted ? "delete" : "update", diff: file.hunks.join("") }
  })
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
    const kind = string(record(change.kind).type) ?? "update"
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
  const data = record(payload.data)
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

/**
 * Read a provider event log with a `meta` line followed by native harness
 * events or legacy provider events. Each line belongs to one session.
 * `provider` names the harness when the meta line cannot, such as an ACP agent that the meta line calls `acp`.
 * A command without an exit code keeps it unknown.
 */
export function readProviderRuntimeSession(text: string, provider?: AgentSessionProvider): AgentSession {
  const lines = parseLines(text)
  const meta = runtimeMeta(lines[0])
  if (!meta) throw agentDiagnostics.AGENT_R1040({ provider, known: true })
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
  let turnUsage = false
  let snapshotUsage: AgentSessionUsage | undefined
  let turnTokens: unknown
  const fail = (message: string) => {
    session.status = "failed"
    session.error ??= message
  }
  const itemFor = (itemId: string, itemType: string, payload: JsonRecord, timestamp: string, turnId: unknown): RuntimeItem => {
    const known = items.get(itemId)
    if (known) return known
    const data = record(payload.data)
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
    return item
  }
  for (const line of lines.slice(1)) {
    const threadId = string(line.threadId)
    if (line.type === "meta" || (threadId && session.id && threadId !== session.id)) throw agentDiagnostics.AGENT_SESSION_LOG_MULTIPLE_SESSIONS()
    session.id ??= threadId
    const payload = record(line.payload)
    const timestamp = string(line.createdAt) ?? session.completedAt ?? session.startedAt ?? new Date(0).toISOString()
    session.startedAt ??= timestamp
    session.completedAt = timestamp
    const turnId = string(line.turnId)
    if (turnId !== undefined && !finishedTurns.has(turnId)) activeTurns.add(turnId)
    const itemId = string(line.itemId)
    const itemType = string(payload.itemType)
    if (line.type === "text" || line.type === "reasoning") {
      const key = string(line.id)
      const kind = line.type === "reasoning" ? "reasoning" : line.phase === "commentary" ? "commentary" : "assistant_message"
      if (key) itemFor(key, kind, {}, timestamp, turnId).text += string(line.text) ?? ""
      continue
    }
    if (line.type === "tool-start" || line.type === "tool-end") {
      const key = string(line.id)
      if (!key) continue
      const name = string(line.name) ?? "tool"
      const input = record(line.input)
      const item = itemFor(key, name === "fileChange" ? "file_change" : name, { data: input, title: line.title }, timestamp, turnId)
      if (item.step.type !== "tool") continue
      if (line.input !== undefined) item.step.input = line.input
      if (line.type === "tool-end") {
        const output = record(line.output)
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
    if (line.type === "data" && line.kind === "userMessage") session.prompt ??= string(line.value)
    if (line.type === "failure") fail(string(line.message) ?? "The provider reported an error.")
    if (line.type === "usage" && line.scope === "turn") turnTokens = line.tokens
    if (line.type === "exit" && line.failed) fail(string(line.reason) ?? "The provider session exited with an error.")
    if (line.type === "terminal") {
      activeTurns.delete(turnId)
      finishedTurns.add(turnId)
      const measured = record(line.usage).usageStatus !== "unavailable" ? line.usage : undefined
      if (addRuntimeUsage(session.usage, measured ?? line.tokenUsage ?? turnTokens)) turnUsage = true
      turnTokens = undefined
      if (line.outcome !== "completed") fail(string(line.reason) ?? "The turn ended early.")
      continue
    }
    if (line.type === "turn.started") {
      activeTurns.add(turnId)
      session.model ??= string(payload.model)
      session.reasoningEffort ??= string(payload.effort)
      continue
    }
    if (line.type === "content.delta" && itemId) {
      const item = items.get(itemId)
      const delta = string(payload.delta) ?? ""
      if (!item) continue
      if (payload.streamKind === "command_output" || payload.streamKind === "file_change_output") item.output += delta
      else item.text += delta
      continue
    }
    if ((line.type === "item.started" || line.type === "item.updated" || line.type === "item.completed") && itemId && itemType) {
      if (itemType === "user_message") {
        session.prompt ??= string(record(payload.data).text) ?? string(payload.detail)
        continue
      }
      if (itemType !== "assistant_message" && itemType !== "reasoning" && !runtimeToolItemTypes.has(itemType)) continue
      const item = itemFor(itemId, itemType, payload, timestamp, line.turnId)
      if (item.step.type === "tool" && itemType !== "command_execution" && itemType !== "file_change") {
        const data = record(payload.data)
        const input = data.input ?? data.patterns ?? data.pattern
        if (input !== undefined) item.step.input = input
      }
      if (line.type !== "item.completed") continue
      item.completed = true
      if (item.step.type === "message") {
        item.step.text = string(record(payload.data).text) ?? item.text
        continue
      }
      finishRuntimeTool(item, payload, timestamp, session.cwd, meta.kind === "codex")
      continue
    }
    if (line.type === "turn.completed") {
      activeTurns.delete(turnId)
      finishedTurns.add(turnId)
      if (addRuntimeUsage(session.usage, payload.tokenUsage)) turnUsage = true
      if (payload.state !== "completed") fail(string(payload.errorMessage) ?? `The turn ended ${string(payload.state) ?? "early"}.`)
      continue
    }
    if (line.type === "turn.aborted") {
      activeTurns.delete(turnId)
      finishedTurns.add(turnId)
      if (addRuntimeUsage(session.usage, payload.tokenUsage)) turnUsage = true
      fail(`The turn was aborted${string(payload.reason) ? `: ${payload.reason}` : "."}`)
      continue
    }
    if (line.type === "thread.token-usage.updated") snapshotUsage = runtimeSnapshotUsage(payload.usage) ?? snapshotUsage
    else if (line.type === "runtime.error") fail(string(payload.message) ?? "The provider runtime reported an error.")
    else if (line.type === "session.exited" && payload.exitKind === "error") fail(string(payload.reason) ?? "The provider session exited with an error.")
  }
  if (!finishedTurns.size || activeTurns.size) fail("The event log ended before the turn finished.")
  if (!turnUsage && snapshotUsage) session.usage = snapshotUsage
  for (const item of items.values()) {
    if (!item.completed && item.step.type === "message") item.step.text = item.text
  }
  session.steps = session.steps.filter(step => step.type === "tool" || step.text.trim())
  const answers = new Map<string | undefined, AgentSessionMessage>()
  for (const item of items.values()) {
    if (finishedTurns.has(item.turnId) && item.itemType === "assistant_message" && item.step.type === "message" && item.step.text.trim()) answers.set(item.turnId, item.step)
  }
  for (const answer of answers.values()) answer.phase = "final"
  session.text = [...answers.values()].at(-1)?.text
  return session
}

/**
 * Read a session file. Each harness can read a Driver event log. `codex` and
 * `claude-code` also read their native session files.
 */
export function readAgentSession(provider: AgentSessionProvider, text: string): AgentSession {
  if (isAgentSessionProvider(provider) && isProviderRuntimeEventLog(text)) return readProviderRuntimeSession(text, provider)
  if (provider === "codex") return readCodexSession(text)
  if (provider === "claude-code") return readClaudeCodeSession(text)
  throw agentDiagnostics.AGENT_R1040({ provider, known: agentSessionProviders.some(known => known === provider) })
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
  if (!agentName?.trim() || !runId?.trim()) throw agentDiagnostics.AGENT_R1041()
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
  if (title) add("agent.title.recorded", startedAt, { "vitehub.session.title": title })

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

  const titleSequence = observations.find(observation => observation.name === "agent.title.recorded")?.sequence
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
    if (!store.delete) throw agentDiagnostics.AGENT_R1042()
    const outcome = await store.delete(record.id)
    if (outcome === "not-terminal") throw agentDiagnostics.AGENT_R1043({ id: record.id })
  }
  const { created } = await store.create(record)
  return { id: record.id, created, replaced: Boolean(existing) }
}
