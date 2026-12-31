import { posix } from "node:path"

import { loadJustBashBrowser } from "../internal/just-bash.ts"
import type { JustBashInstance } from "../internal/just-bash.ts"
import { createJustBashDriver } from "../providers/just-bash.ts"
import { normalizeLimit, raceTimeout, ShellSessionCore, truncateText, utf8ByteLength } from "../runtime/session.ts"
import { analyzeWorkspaceInspectionCommand } from "./command-analysis.ts"
import { devNullPath, workspaceMountPoint } from "./filesystem.ts"
import { cleanWorkspaceShellPath } from "./path.ts"

import type { ShellDriver, ShellObservation } from "../runtime/types.ts"
import type { ExecutionBudget } from "@vite-hub/runtime"
import type { ShellNetworkGrantExecutor } from "../providers/just-bash.ts"
import type { WorkspaceInspectionCommandSegment } from "./command-analysis.ts"
import type { WorkspaceShellFileSystem } from "./filesystem.ts"
import type { SearchableShellWorkspace } from "./types.ts"
import type { SimpleCommandNode, WordNode } from "just-bash"

interface WorkspaceInspectionCommandOptions {
  budget?: ExecutionBudget
  budgetCharged?: boolean
  broadSearchPaths?: string[]
  commands?: string[]
  cwd?: string
  fs: WorkspaceShellFileSystem
  maxOutputLength?: number
  networkGrants?: ShellNetworkGrantExecutor
  driver?: ShellDriver
  signal?: AbortSignal
  timeout?: number
}

export async function runWorkspaceInspectionCommand(
  _input: SearchableShellWorkspace,
  command: string,
  options: WorkspaceInspectionCommandOptions,
): Promise<ShellObservation> {
  options.signal?.throwIfAborted()
  const maxOutputLength = options.maxOutputLength === undefined
    ? 30_000
    : normalizeLimit(options.maxOutputLength)
  const timeout = options.timeout ?? 30_000
  const driver = options.driver && options.networkGrants && await usesWorkspaceNetworkGrant(command)
    ? undefined
    : options.driver
  const chargeRejected = () => {
    if (!options.budgetCharged) options.budget?.recordToolCall(utf8ByteLength(command))
  }
  const segments = await analyzeWorkspaceInspectionCommand(command)
  const unsupportedSyntax = preflightUnsupportedWorkspaceSyntax(command, segments, options.commands, Boolean(driver))
  if (unsupportedSyntax) { chargeRejected(); return limitInspectionObservation(unsupportedSyntax, maxOutputLength) }
  const preflight = await raceTimeout<ShellObservation | undefined>({
    timeout,
    signal: options.signal,
    rejectOnCallerAbort: true,
    timeoutReason: new Error("Workspace inspection preflight timed out."),
    run: signal => preflightWorkspaceInspection(command, segments, options.fs, options.broadSearchPaths, options.cwd, signal),
    onTimeout: () => ({ command, cwd: options.cwd, event: "command_timed_out", exitCode: null, stderr: `[vitehub] Workspace shell command timed out after ${timeout}ms.`, stdout: "", timedOut: true, workspaceGuardrail: { kind: "timeout" } }),
  })
  if (preflight) { chargeRejected(); return limitInspectionObservation(preflight, maxOutputLength) }
  const pipedBroadSearch = preflightPipedSearchWithoutPath(segments, options.broadSearchPaths)
  if (pipedBroadSearch) { chargeRejected(); return limitInspectionObservation(pipedBroadSearch, maxOutputLength) }
  const unsupported = preflightUnsupportedWorkspaceCommand(command, segments, options.commands, Boolean(driver))
  if (unsupported) { chargeRejected(); return limitInspectionObservation(unsupported, maxOutputLength) }
  const cwd = options.cwd || workspaceMountPoint
  const shellDriver = driver ?? getCachedJustBashDriver(options.fs, options.commands, cwd, options.networkGrants)
  const session = new ShellSessionCore(shellDriver, { maxOutputLength, timeout })
  const result = await session.exec(command, {
    budget: options.budget,
    budgetCharged: options.budgetCharged,
    cwd,
    timeout,
    signal: options.signal,
    workspacePaths: workspaceSessionPaths(segments, cwd),
  })
  const noMatchFeedback = searchNoMatchFeedback(segments, result, options.broadSearchPaths, options.cwd)

  if (!noMatchFeedback) return result
  const bounded = truncateText(noMatchFeedback, maxOutputLength)
  return {
    ...result,
    stdout: bounded.content,
    outputTruncated: result.outputTruncated || bounded.truncated,
    workspaceGuardrail: { kind: "no_match" },
  }
}

function limitInspectionObservation(observation: ShellObservation, maxLength: number | undefined): ShellObservation {
  const stdout = truncateText(observation.stdout, maxLength)
  const stderr = truncateText(observation.stderr, maxLength)
  if (!stdout.truncated && !stderr.truncated) return observation
  return {
    ...observation,
    stdout: stdout.content,
    stderr: stderr.content,
    outputTruncated: true,
  }
}

function workspaceSessionPaths(segments: WorkspaceInspectionCommandSegment[], cwd = workspaceMountPoint): string[] | undefined {
  try {
    const paths = new Set<string>()
    let currentCwd = cwd
    for (const segment of segments) {
      const words = segment.words
      if (words[0] === "cd") {
        const path = words[1] || workspaceMountPoint
        if (isWorkspacePathCandidate(path)) currentCwd = resolvedWorkspaceCwd(currentCwd, path)
        continue
      }
      for (const path of segment.paths) {
        const resolvedPath = resolveConcreteWorkspacePath(currentCwd, path)
        if (resolvedPath) paths.add(resolvedPath)
      }
    }
    return paths.size ? [...paths].sort() : undefined
  }
  catch {
    return undefined
  }
}

function preflightPipedSearchWithoutPath(segments: WorkspaceInspectionCommandSegment[], broadSearchPaths: string[] = []): ShellObservation | undefined {
  try {
    for (const segment of segments) {
      if (segment.separatorAfter !== "|" || segment.paths.length) continue
      const name = segment.words[0]
      if (name === "rg" || name === "grep") return broadWorkspaceSearchFeedback(broadSearchPaths)
    }
  }
  catch {
    return undefined
  }
}

let networkGrantAstParserPromise: Promise<JustBashInstance> | undefined

function loadNetworkGrantAstParser(): Promise<JustBashInstance> {
  networkGrantAstParserPromise ??= loadJustBashBrowser()
    .then(({ Bash }) => new Bash({ commands: [] }))
    .catch((error: unknown) => {
      networkGrantAstParserPromise = undefined
      throw error
    })
  return networkGrantAstParserPromise
}

function mayContainAnsiCQuoting(command: string): boolean {
  const dollar = command.indexOf("$")
  return dollar !== -1 && command.indexOf("'", dollar + 1) !== -1
}

function mayContainCurlCommand(command: string): boolean {
  if (mayContainAnsiCQuoting(command)) return true
  const c = command.indexOf("c")
  if (c === -1) return false
  const u = command.indexOf("u", c + 1)
  if (u === -1) return false
  const r = command.indexOf("r", u + 1)
  if (r === -1) return false
  return command.indexOf("l", r + 1) !== -1
}

export async function usesWorkspaceNetworkGrant(command: string): Promise<boolean> {
  if (!mayContainCurlCommand(command)) return false
  try {
    const parser = await loadNetworkGrantAstParser()
    return containsCurlCommand(parser.transform(command).ast)
  }
  catch {
    return false
  }
}

function containsCurlCommand(node: object): boolean {
  if ("type" in node && node.type === "SimpleCommand") {
    const { name } = node as SimpleCommandNode
    if (name && staticCommandWord(name.parts) === "curl") return true
  }
  return Object.values(node).some(value => value && typeof value === "object" && containsCurlCommand(value))
}

function staticCommandWord(parts: WordNode["parts"]): string | undefined {
  let word = ""
  for (const part of parts) {
    if (part.type === "Literal" || part.type === "SingleQuoted" || part.type === "Escaped") word += part.value
    else if (part.type === "DoubleQuoted") {
      const quoted = staticCommandWord(part.parts)
      if (quoted === undefined) return undefined
      word += quoted
    }
    else return undefined
  }
  return word
}

const maxParallelPathChecks = 16
const maxCachedDriversPerFs = 16
const defaultJustBashDrivers = new WeakMap<WorkspaceShellFileSystem, Map<string, ShellDriver>>()
const networkGrantIds = new WeakMap<ShellNetworkGrantExecutor, number>()
let nextNetworkGrantId = 1

function networkGrantCacheId(networkGrants: ShellNetworkGrantExecutor | undefined): number {
  if (!networkGrants) return 0
  let id = networkGrantIds.get(networkGrants)
  if (id === undefined) {
    id = nextNetworkGrantId++
    networkGrantIds.set(networkGrants, id)
  }
  return id
}

function commandsCacheKey(commands: readonly string[] | undefined): string {
  if (commands === undefined) return "*"
  if (commands.length === 0) return "[]"
  return JSON.stringify([...new Set(commands)].sort())
}

function getCachedJustBashDriver(
  fs: WorkspaceShellFileSystem,
  commands: string[] | undefined,
  cwd: string,
  networkGrants: ShellNetworkGrantExecutor | undefined,
): ShellDriver {
  let drivers = defaultJustBashDrivers.get(fs)
  if (!drivers) {
    drivers = new Map()
    defaultJustBashDrivers.set(fs, drivers)
  }
  const key = `${networkGrantCacheId(networkGrants)}\0${cwd.length}:${cwd}\0${commandsCacheKey(commands)}`
  const existing = drivers.get(key)
  if (existing) {
    if (drivers.size > 1) {
      drivers.delete(key)
      drivers.set(key, existing)
    }
    return existing
  }
  const created = createJustBashDriver({
    commands,
    cwd,
    fs,
    networkGrants,
  })
  if (drivers.size >= maxCachedDriversPerFs) {
    const oldestKey = drivers.keys().next().value
    if (oldestKey !== undefined) drivers.delete(oldestKey)
  }
  drivers.set(key, created)
  return created
}

async function preflightWorkspaceInspection(
  command: string,
  segments: WorkspaceInspectionCommandSegment[],
  fs: WorkspaceShellFileSystem,
  broadSearchPaths: string[] = [],
  cwd = workspaceMountPoint,
  signal?: AbortSignal,
): Promise<ShellObservation | undefined> {
  const missingPathSegments: Array<{ segment: WorkspaceInspectionCommandSegment, cwd: string }> = []
  let collectMissingPaths = true
  try {
    for await (const entry of walkWorkspaceInspectionCommand(segments, fs, cwd, signal)) {
      signal?.throwIfAborted()
      if (collectMissingPaths) {
        if (entry.segment.separatorAfter === "||") {
          collectMissingPaths = false
        }
        else {
          missingPathSegments.push(entry)
          if (entry.segment.separatorAfter === "&&") collectMissingPaths = false
        }
      }
      if (isBroadWorkspaceSearch(entry.segment, broadSearchPaths, entry.cwd)) {
        return broadWorkspaceSearchFeedback(broadSearchPaths)
      }
    }
  }
  catch {
    signal?.throwIfAborted()
  }

  try {
    for (const { segment, cwd: segmentCwd } of missingPathSegments) {
      signal?.throwIfAborted()
      const resolvedPaths: string[] = []
      let resolutionFailed = false
      for (const path of segment.paths) {
        try {
          if (!isConcreteWorkspacePath(path)) continue
          const absolutePath = resolvedWorkspaceCwd(segmentCwd, path)
          if (posix.normalize(absolutePath) === devNullPath) continue
          resolvedPaths.push(cleanWorkspaceShellPath(absolutePath))
        }
        catch {
          resolutionFailed = true
          break
        }
      }
      if (resolvedPaths.length === 1) {
        const exists = await fs.exists(resolvedPaths[0]!)
        signal?.throwIfAborted()
        if (!exists) return missingWorkspacePathFeedback(command, resolvedPaths[0]!)
      }
      else if (resolvedPaths.length > 1) {
        const checkPath = async (path: string) => {
          try {
            return await fs.exists(path)
          }
          catch {
            return undefined
          }
        }
        const checks = resolvedPaths.slice(0, maxParallelPathChecks).map(checkPath)
        for (const [index, path] of resolvedPaths.entries()) {
          const exists = await checks.shift()
          signal?.throwIfAborted()
          if (exists === undefined) return undefined
          if (!exists) return missingWorkspacePathFeedback(command, path)
          const next = resolvedPaths[index + maxParallelPathChecks]
          if (next !== undefined) checks.push(checkPath(next))
        }
      }
      if (resolutionFailed) return undefined
    }
  }
  catch {
    signal?.throwIfAborted()
    return undefined
  }
  return undefined
}

async function* walkWorkspaceInspectionCommand(segments: WorkspaceInspectionCommandSegment[], fs: WorkspaceShellFileSystem, cwd: string, signal?: AbortSignal) {
  let currentCwd = cwd
  let skipAndChain = false
  let skipOrChain = false
  for (const segment of segments) {
    signal?.throwIfAborted()
    if (skipAndChain) {
      skipAndChain = segment.separatorAfter === "&&"
      continue
    }
    if (skipOrChain) {
      skipOrChain = segment.separatorAfter === "||"
      continue
    }
    const words = segment.words
    if (words[0] === "cd") {
      const path = words[1] || workspaceMountPoint
      if (!isWorkspacePathCandidate(path)) continue
      const resolvedPath = cleanWorkspaceShellPath(resolvedWorkspaceCwd(currentCwd, path))
      const directory = await workspacePathIsDirectory(fs, resolvedPath)
      signal?.throwIfAborted()
      if (segment.separatorAfter === "&&" && !directory) skipAndChain = true
      if (segment.separatorAfter === "||" && directory) skipOrChain = true
      if (directory) {
        currentCwd = resolvedPath ? posix.join(workspaceMountPoint, resolvedPath) : workspaceMountPoint
      }
      continue
    }
    yield { segment, cwd: currentCwd }
  }
}

async function workspacePathIsDirectory(fs: WorkspaceShellFileSystem, path: string) {
  if (path === "") return true
  try {
    return (await fs.stat(path)).isDirectory
  }
  catch {
    return false
  }
}

function missingWorkspacePathFeedback(command: string, resolvedPath: string): ShellObservation {
  return {
    command,
    event: "command_finished",
    exitCode: 0,
    stderr: "",
    stdout: [
      `[vitehub] Workspace path is not mounted: ${resolvedPath}`,
      "Configured Workspace Sources do not expose this path.",
      "This usually means the Workspace Source configuration or materialized source selection does not include it.",
    ].join("\n") + "\n",
    workspaceGuardrail: { kind: "missing_path", path: resolvedPath },
  }
}

function isBroadWorkspaceSearch(segment: WorkspaceInspectionCommandSegment, broadSearchPaths: string[] = [], cwd = workspaceMountPoint) {
  const name = segment.words[0]
  if (name === "rg" || name === "grep") {
    const paths = segment.paths
    const pipeSafeStdinFilter = name === "grep" && segment.followsPipe && !segment.searchRecursive
    return (paths.length === 0 && !pipeSafeStdinFilter)
      || paths.length > 4
      || paths.some(path => isBroadWorkspacePath(path, broadSearchPaths, cwd))
  }
  if (name === "find") {
    const paths = segment.paths
    return (paths.length === 0 && isBroadWorkspacePath(".", broadSearchPaths, cwd))
      || paths.some(path => isBroadWorkspacePath(path, broadSearchPaths, cwd))
  }
  return false
}

function broadWorkspaceSearchFeedback(broadSearchPaths: string[] = []): ShellObservation {
  const hint = broadSearchPaths.length
    ? ` Mounted search roots: ${broadSearchPaths.map(path => `"${path}"`).join(", ")}.`
    : " Expected a mounted source or subdirectory path."
  const feedback = [
    "[vitehub] Workspace search is too broad for this agent tool.",
    "The command targets the workspace root or too many paths.",
    "Workspace searches are bounded to mounted source subdirectories.",
  ].join("\n") + "\n"

  return {
    command: "",
    event: "policy_denied",
    exitCode: 126,
    stderr: `[vitehub] Workspace root search is too broad.${hint}\n`,
    stdout: feedback,
    workspaceGuardrail: { kind: "broad_search" },
  }
}

function isBroadWorkspacePath(path: string, broadSearchPaths: string[] = [], cwd = workspaceMountPoint) {
  const normalized = cleanWorkspaceShellPath(resolvedWorkspaceCwd(cwd, path)) || "."
  return normalized === "." || broadSearchPaths.includes(normalized)
}

function searchNoMatchFeedback(segments: WorkspaceInspectionCommandSegment[], result: ShellObservation, broadSearchPaths: string[] = [], cwd = workspaceMountPoint) {
  if (result.exitCode !== 1 || result.stderr || result.stdout) return ""
  try {
    let currentCwd = cwd
    for (const segment of segments) {
      const words = segment.words
      if (words[0] === "cd") {
        const path = words[1] || workspaceMountPoint
        if (isWorkspacePathCandidate(path)) currentCwd = resolvedWorkspaceCwd(currentCwd, path)
        continue
      }
      if (words[0] !== "rg" && words[0] !== "grep") {
        if (segment.separatorAfter === "&&") return ""
        continue
      }
      const paths = segment.paths
      const hasBroadPath = paths.some(path => {
        const resolved = cleanWorkspaceShellPath(resolvedWorkspaceCwd(currentCwd, path))
        return isBroadWorkspacePath(path, broadSearchPaths, currentCwd)
          || broadSearchPaths.some(root => resolved.startsWith(`${cleanWorkspaceShellPath(root)}/`))
      })
      if (!hasBroadPath) {
        if (segment.separatorAfter === "&&") return ""
        continue
      }
      return [
        "[vitehub] Search returned no matches in the mounted workspace source.",
        "Expected content may be outside the mounted workspace paths or under a different mounted subdirectory.",
      ].join("\n") + "\n"
    }
  }
  catch {
    return ""
  }
  return ""
}

function preflightUnsupportedWorkspaceCommand(command: string, segments: WorkspaceInspectionCommandSegment[], commands?: string[], strictDriver = false): ShellObservation | undefined {
  if (!strictDriver && (usesShellSubstitution(command) || usesCompoundShellSyntax(segments))) return undefined
  if (!commands) return undefined
  const allowed = new Set([...commands, "cd", "false", "true"])
  for (const segment of segments) {
    const executable = workspaceExecutable(segment.words)
    if (!executable || allowed.has(executable.name)) continue
    return unsupportedWorkspaceCommandFeedback(command, executable.name, commands)
  }
}

function preflightUnsupportedWorkspaceSyntax(command: string, segments: WorkspaceInspectionCommandSegment[], commands?: string[], strictDriver = false): ShellObservation | undefined {
  if (segments.some(segment => segment.invalid)) {
    return unsupportedWorkspaceCommandFeedback(command, "invalid shell syntax", commands)
  }
  if (usesShellSubstitution(command)) {
    if (strictDriver) return unsupportedWorkspaceCommandFeedback(command, "shell substitution", commands)
    return undefined
  }
  if (usesCompoundShellSyntax(segments)) {
    if (strictDriver) return unsupportedWorkspaceCommandFeedback(command, "compound shell syntax", commands)
    return undefined
  }
}

function unsupportedWorkspaceCommandFeedback(command: string, name: string, commands: string[] = []): ShellObservation {
  const available = [...new Set(commands)].sort()
  const formatted = available.length ? available.map(command => `\`${command}\``).join(", ") : "none"
  return {
    command,
    event: "policy_denied",
    exitCode: 126,
    stderr: `[vitehub] Unsupported workspace shell command: ${name}. Available commands: ${available.join(", ") || "none"}.\n`,
    stdout: [
      `[vitehub] Workspace shell command is not available: ${name}`,
      `Available workspace commands: ${formatted}.`,
      "This shell only supports configured Workspace inspection commands.",
    ].join("\n") + "\n",
  }
}

function usesShellSubstitution(command: string) {
  let quote: "'" | "\"" | undefined
  let escaped = false
  for (let index = 0; index < command.length; index++) {
    const char = command[index]!
    const next = command[index + 1]
    if (escaped) { escaped = false; continue }
    if (char === "\\") { escaped = true; continue }
    if (quote === "'") { if (char === "'") quote = undefined; continue }
    if (quote === "\"") {
      if (char === "\"") { quote = undefined; continue }
    }
    else if (char === "'" || char === "\"") {
      quote = char
      continue
    }
    if (char === "`" || char === "$" && next === "(" || (char === "<" || char === ">") && next === "(") return true
  }
  return false
}

function workspaceExecutable(words: string[]) {
  for (const [index, word] of words.entries()) {
    if (isAssignmentWord(word)) continue
    return { index, name: word }
  }
}

function usesCompoundShellSyntax(segments: WorkspaceInspectionCommandSegment[]) {
  return segments.some(segment => isCompoundShellSyntaxWord(segment.words[0] || ""))
}

function isCompoundShellSyntaxWord(word: string) {
  return word === "{"
    || word.startsWith("(")
    || /^[A-Za-z_][A-Za-z0-9_]*\(\)$/.test(word)
    || shellSyntaxWords.has(word)
}

function isAssignmentWord(word: string) {
  return /^[A-Za-z_][A-Za-z0-9_]*=.*/.test(word)
}

const shellSyntaxWords = new Set([
  "case",
  "do",
  "done",
  "elif",
  "else",
  "esac",
  "fi",
  "for",
  "function",
  "if",
  "select",
  "then",
  "time",
  "until",
  "while",
])

function isConcreteWorkspacePath(path: string) {
  return isWorkspacePathCandidate(path) && cleanWorkspaceShellPath(path) !== ""
}

function resolveConcreteWorkspacePath(cwd: string, path: string) {
  if (!isWorkspacePathCandidate(path)) return undefined
  try {
    const resolvedPath = cleanWorkspaceShellPath(resolvedWorkspaceCwd(cwd, path))
    return resolvedPath === "" ? undefined : resolvedPath
  }
  catch {
    return undefined
  }
}

function isWorkspacePathCandidate(path: string) {
  return Boolean(path) && path !== "-" && !/[$`*?[]/.test(path)
}

function resolvedWorkspaceCwd(cwd: string, path: string) {
  if (path.startsWith("/") && !path.startsWith(workspaceMountPoint)) {
    return path
  }
  if (path.startsWith(workspaceMountPoint)) return path
  const normalizedCwd = cleanWorkspaceShellPath(cwd)
  const resolvedPath = normalizedCwd ? posix.join(normalizedCwd, path) : path
  return posix.join(workspaceMountPoint, resolvedPath)
}
