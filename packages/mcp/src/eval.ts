import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { dirname, join, relative, resolve } from "node:path"
import { parseArgs } from "node:util"

import { createMCPClient, MCPClientError, type ListToolsResult } from "@ai-sdk/mcp"
import { generateText, type LanguageModel, type LanguageModelUsage, type StopCondition, type ToolSet } from "ai"
import { mcpBudgetCost, mcpBudgetDiff, type McpBudget } from "is-mcp-ok"
import { createOut, failure, FailureError, readerFlags, resolveProfile, type DiagnosticInput, type Out } from "readerly"

import { mcpErrorDiagnostics } from "./error-diagnostics.ts"
import { caseHash, isRegression, measureSize, readBaseline, staleCases, surfaceHash, type McpEvalRun, type McpEvalRunCase, type McpEvalSize } from "./eval/baseline.ts"
import { isRecord } from "@vite-hub/internal/object"
import { shellArgument } from "@vite-hub/internal/shell-quote"
import { loadCases, validateCasesAgainstTools, type McpEvalTool } from "./eval/cases.ts"
import { mcpOkReport } from "./eval/mcp-ok.ts"
import { scoreMcpEvalRun, type McpEvalBudgets, type McpEvalScore } from "./eval/score.ts"
import { caseVerdict, gradeSample, needsAnotherSample, type McpEvalCall, type McpEvalCase, type McpEvalCaseStatus, type McpEvalCheck } from "./eval/grade.ts"

export type { McpEvalRun, McpEvalRunCase, McpEvalRunUsage, McpEvalSize } from "./eval/baseline.ts"
export { scoreMcpEvalRun } from "./eval/score.ts"
export type { McpEvalBudgets, McpEvalCaseScore, McpEvalLost, McpEvalSampleScore, McpEvalScore } from "./eval/score.ts"
export type { McpEvalCall, McpEvalCase, McpEvalCaseKind, McpEvalCaseStatus, McpEvalCheck, McpEvalExpect, McpEvalExpectedCall } from "./eval/grade.ts"

/** The `tools/list` result of the server, as the server sent it. */
export interface McpEvalToolList {
  tools: Array<McpEvalTool & { description?: string, [key: string]: unknown }>
  [key: string]: unknown
}

/** One problem in the tool list, from `check` or from is-mcp-ok. */
export interface McpEvalFinding {
  message: string
  tool?: string
  /** The is-mcp-ok code, such as `MCP0003`. */
  code?: string
  severity?: "error" | "warn" | "info"
  /** What to change. */
  fix?: string
}

export interface McpEvalUsage {
  input: number
  output: number
  cacheRead?: number
  cacheWrite?: number
}

export interface McpEvalStep {
  calls: McpEvalCall[]
  usage: McpEvalUsage
}

/** One row of `results.jsonl`. */
export interface McpEvalSample {
  id: string
  kind: McpEvalCase["kind"]
  model: string
  sample: number
  pass: boolean
  checks: McpEvalCheck[]
  calls: McpEvalCall[]
  finalText: string
  usage: McpEvalUsage
  steps: McpEvalStep[]
  error?: string
  /** The milliseconds from the prompt to the final text. */
  ms: number
  /** The milliseconds in which at least one executed call waited for the server. */
  mcpMs: number
}

export type McpEvalSavedSample = Omit<McpEvalSample, "ms" | "mcpMs"> & Partial<Pick<McpEvalSample, "ms" | "mcpMs">>

export interface McpEvalCaseResult {
  id: string
  kind: McpEvalCase["kind"]
  passRate: number | undefined
  status: McpEvalCaseStatus
  samples: McpEvalSample[]
}

export interface McpEvalReport {
  exitCode: 0 | 1 | 2
  outDir?: string
  /** The sha256 of the live `tools/list` tools and the server instructions. */
  surface?: string
  /** The characters of the tool list and the server instructions, as in `size.json`. */
  size?: McpEvalSize
  problems: string[]
  findings: McpEvalFinding[]
  cases: McpEvalCaseResult[]
  /** What `--baseline` found: the cases that regressed, and why a dry run is stale. */
  baseline?: { stale: string[], regressions: string[], warnings: string[] }
  run?: McpEvalRun
}

export interface McpEvalOptions<MODELS extends Record<string, LanguageModel>> {
  /** The final MCP endpoint URL. Redirects are not followed. `headers` go with every request. */
  server: { url: string | URL, headers?: Record<string, string> }
  /** An ndjson file path or URL with one case per line, or the cases. */
  cases: string | URL | McpEvalCase[]
  /** The models that can run the cases. `--model <key>` picks one. The first key is the default. */
  models: MODELS
  /** The system prompt. The `instructions` of the server's `initialize` answer follow it. */
  system?: string
  /** Checks the live `tools/list`. The findings are in the summary and in the dry run. */
  check?: (tools: McpEvalToolList) => McpEvalFinding[] | Promise<McpEvalFinding[]>
  /** The command line flags. Defaults to `process.argv.slice(2)`. They include the readerly flags, such as `--format json`. */
  argv?: string[]
  /** The model steps of a case, when the case sets no `maxSteps`. Defaults to 8. */
  maxSteps?: number
  /** Maximum cases to run in parallel. Defaults to 6, or 1 when `--max-tokens` is set. */
  concurrency?: number
  /** The budgets of the efficiency score. With them, `summary.md` scores cases and compares them with usable baseline samples. */
  budgets?: McpEvalBudgets
  /** Cancels case loading only. It does not cancel later MCP requests or model calls. */
  signal?: AbortSignal
  /** Milliseconds to wait before aborting remote eval case fetches. Defaults to 30,000 ms. */
  timeoutMs?: number
}

const notExecuted = { content: [{ type: "text", text: "not executed: tool is not read-only" }], isError: true }
const largeResultChars = 50_000

function sumUsage(items: McpEvalUsage[]): McpEvalUsage {
  const total: McpEvalUsage = { input: 0, output: 0 }
  for (const item of items) {
    total.input += item.input
    total.output += item.output
    if (item.cacheRead !== undefined) total.cacheRead = (total.cacheRead ?? 0) + item.cacheRead
    if (item.cacheWrite !== undefined) total.cacheWrite = (total.cacheWrite ?? 0) + item.cacheWrite
  }
  return total
}

function toUsage(usage: LanguageModelUsage): McpEvalUsage {
  const { cacheReadTokens, cacheWriteTokens } = usage.inputTokenDetails
  return {
    input: usage.inputTokens ?? 0,
    output: usage.outputTokens ?? 0,
    ...(cacheReadTokens !== undefined ? { cacheRead: cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWrite: cacheWriteTokens } : {}),
  }
}

function resultText(output: unknown): string {
  if (typeof output === "string") return output
  if (typeof output !== "object" || output === null || !("content" in output) || !Array.isArray(output.content)) return JSON.stringify(output ?? null)
  return output.content.map((part: unknown) => typeof part === "object" && part !== null && "text" in part && typeof part.text === "string" ? part.text : JSON.stringify(part)).join("")
}

function isErrorResult(output: unknown): boolean {
  return typeof output === "object" && output !== null && "isError" in output && output.isError === true
}

function coveredMs(intervals: Array<[number, number]>): number {
  let total = 0
  let end = -Infinity
  for (const [from, to] of intervals.toSorted((a, b) => a[0] - b[0])) {
    if (to <= end) continue
    total += to - Math.max(from, end)
    end = to
  }
  return Math.round(total)
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function gitCommit(): string | undefined {
  try {
    return execFileSync("git", ["describe", "--always", "--dirty"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
  }
  catch {
    return undefined
  }
}

function readFlags(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      "baseline": { type: "string" },
      "case": { type: "string", multiple: true },
      "concurrency": { type: "string" },
      "dry-run": { type: "boolean" },
      "max-tokens": { type: "string" },
      "model": { type: "string" },
      "out": { type: "string" },
      "samples": { type: "string" },
      "traces": { type: "boolean" },
    },
  })
  const problems: string[] = []
  const count = (flag: string, value: string | undefined) => {
    if (value === undefined) return undefined
    const parsed = Number(value)
    if (Number.isInteger(parsed) && parsed > 0) return parsed
    problems.push(`--${flag} must be a positive integer.`)
  }
  return {
    baseline: values.baseline,
    caseIds: values.case,
    concurrency: count("concurrency", values.concurrency),
    dryRun: values["dry-run"] === true,
    maxTokens: count("max-tokens", values["max-tokens"]),
    model: values.model,
    out: values.out,
    problems,
    samples: count("samples", values.samples),
    traces: values.traces === true,
  }
}

async function listAllTools(client: Awaited<ReturnType<typeof createMCPClient>>): Promise<ListToolsResult> {
  const first = await client.listTools()
  const tools = [...first.tools]
  let cursor = first.nextCursor
  while (cursor) {
    const page = await client.listTools({ params: { cursor } })
    tools.push(...page.tools)
    cursor = page.nextCursor
  }
  return { ...first, tools }
}

async function connect(url: string, headers?: Record<string, string>) {
  const transport = { type: "http", url, headers, redirect: "error" } as const
  try {
    return await createMCPClient({ transport })
  }
  catch (error) {
    if (!MCPClientError.isInstance(error) || error.code !== -32022) throw error
    const data = error.data
    if (!data || typeof data !== "object" || !("supported" in data) || !Array.isArray(data.supported)
      || !data.supported.some(version => version === "2025-11-25" || version === "2025-06-18")) throw error
    return createMCPClient({ transport, protocolVersionDiscovery: false })
  }
}

interface McpEvalOutput {
  server: string
  outDir: string
  surface: string
  tools: number
  cases: number
  passed: number
  chars: number
  charsDelta: number
  tokens: number
  ms: number
}

function verdictWords(result: Partial<McpEvalOutput>): string | undefined {
  const parts = [
    ...(result.cases !== undefined ? [`${count(result.cases, "case")}${result.passed !== undefined ? ` (${result.passed} pass)` : ""}`] : []),
    ...(result.tools !== undefined ? [count(result.tools, "tool")] : []),
    ...(result.chars !== undefined ? [`${result.chars.toLocaleString("en-US")} characters${result.charsDelta !== undefined ? ` (${signed(result.charsDelta)} since the baseline)` : ""}`] : []),
    ...(result.tokens !== undefined ? [`${result.tokens.toLocaleString("en-US")} tokens`] : []),
    ...(result.ms !== undefined ? [seconds(result.ms)] : []),
  ]
  return parts.length ? `in ${parts.join(", ")}` : undefined
}

function shownPath(path: string): string {
  const fromHere = relative(process.cwd(), path)
  return fromHere && !fromHere.startsWith("..") ? fromHere : path
}

function summaryCommand(outDir: string): string {
  return `cat -- ${shellArgument(shownPath(join(outDir, "summary.md")))}`
}

function formatFinding(finding: McpEvalFinding): string {
  const text = `${finding.code ? `${finding.code} ` : ""}${finding.message}${finding.fix ? ` Fix: ${finding.fix}` : ""}`
  return finding.tool ? `${finding.tool}: ${text}` : text
}

interface SummaryInput {
  url: string
  commit: string | undefined
  model: string
  surface: string
  toolList: McpEvalToolList
  instructions: boolean
  findings: McpEvalFinding[]
  results: McpEvalCaseResult[]
  stopped?: string
  baseline?: { path: string, run: McpEvalRun, matches: Map<string, McpEvalRunCase>, regressions: string[], warnings: string[] }
  score?: { now: McpEvalScore, before?: McpEvalScore }
  sizeLines: string[]
}

function signed(value: number): string {
  return value > 0 ? `+${value.toLocaleString("en-US")}` : value.toLocaleString("en-US")
}

function sizeSection(size: McpEvalSize & { budget: McpBudget }, base: McpEvalSize | undefined): string[] {
  const currentTools = new Map(Object.entries(size.tools))
  const baselineTools = new Map(Object.entries(base?.tools ?? {}))
  const names = [...new Set([...currentTools.keys(), ...baselineTools.keys()])]
    .toSorted((a, b) => (currentTools.get(b) ?? 0) - (currentTools.get(a) ?? 0) || a.localeCompare(b))
  const rows: Array<[string, number | undefined, number | undefined]> = [
    ["Total", size.chars, base?.chars],
    ["Server instructions", size.instructionsChars, base?.instructionsChars],
    ...names.map((name): [string, number | undefined, number | undefined] => [`\`${name}\``, currentTools.get(name), baselineTools.get(name)]),
  ]
  const cell = (now: number | undefined) => now === undefined ? "removed" : now.toLocaleString("en-US")
  const delta = (now: number | undefined, before: number | undefined) => now === undefined ? signed(-(before ?? 0)) : before === undefined ? "new" : signed(now - before)
  const tokens = base?.budget?.ratio === size.budget.ratio ? mcpBudgetDiff(base.budget, size.budget) : undefined
  return [
    "## Tool list size",
    "",
    "The characters the model reads: the server instructions, and the name, description, and input schema of each tool.",
    "",
    `is-mcp-ok estimates ${mcpBudgetCost(size.budget).toLocaleString("en-US")} Claude tokens for the raw tool list and the server instructions${tokens ? ` (${signed(tokens.delta)} against the baseline)` : ""}.`,
    "",
    base ? "| Part | Characters | Delta |" : "| Part | Characters |",
    base ? "| --- | --: | --: |" : "| --- | --: |",
    ...rows.map(([label, now, before]) => base ? `| ${label} | ${cell(now)} | ${delta(now, before)} |` : `| ${label} | ${cell(now)} |`),
  ]
}

function dryRunSummary(input: { url: string, surface: string, sizeLines: string[], baselinePath?: string, stale: string[], problems: string[], findings: McpEvalFinding[] }): string {
  const lines = [
    "# MCP eval dry run",
    "",
    `- Server: ${input.url}`,
    `- Surface: ${input.surface}`,
    ...(input.baselinePath ? [`- Baseline: ${input.baselinePath}`] : []),
    "",
    ...input.sizeLines,
  ]
  if (input.stale.length) lines.push("", "## Stale baseline", "", "Run the eval with a model and commit the new run.json.", "", ...input.stale.map(reason => `- ${reason}`))
  if (input.problems.length) lines.push("", "## Problems", "", ...input.problems.map(problem => `- ${problem}`))
  if (input.findings.length) lines.push("", "## Tool list findings", "", ...input.findings.map(finding => `- ${formatFinding(finding)}`))
  lines.push("")
  return lines.join("\n")
}

function points(rate: number | undefined, before: number | undefined): string {
  if (rate === undefined || before === undefined) return "n/a"
  const delta = Math.round((rate - before) * 100)
  return delta > 0 ? `+${delta}` : String(delta)
}

function summarize(input: SummaryInput): string {
  const samples = input.results.flatMap(result => result.samples)
  const usage = sumUsage(samples.map(sample => sample.usage))
  const calls = samples.flatMap(sample => sample.calls.map(call => ({ call, sample })))
  const large = calls.filter(({ call }) => (call.resultChars ?? 0) > largeResultChars)
  const readOnly = input.toolList.tools.filter(tool => tool.annotations?.readOnlyHint === true).length
  const percent = (rate: number | undefined) => rate === undefined ? "n/a" : `${Math.round(rate * 100)}%`
  const baseline = input.baseline
  const score = input.score
  const caseScores = new Map(score?.now.cases.map(item => [item.id, item.score]))
  const oldScores = new Map(score?.before?.cases.map(item => [item.id, item.score]))
  const nowScore = score?.now.score
  const beforeScore = score?.before?.score
  const scoreDelta = nowScore !== undefined && beforeScore !== undefined && caseScores.size === oldScores.size
    && [...caseScores.keys()].every(id => oldScores.has(id) && baseline?.matches.has(id))
    ? signed(Math.round(nowScore) - Math.round(beforeScore))
    : undefined
  const columns = [
    "Case", "Kind", "Samples", "Pass rate",
    ...(baseline ? ["Baseline", "Delta"] : []),
    ...(score ? ["Score", ...score.before ? ["Score baseline", "Score delta"] : []] : []),
    "Status",
  ]
  const caseRow = (result: McpEvalCaseResult) => {
    const status = baseline?.regressions.includes(result.id) ? `${result.status}, regression` : result.status
    const old = baseline?.matches.get(result.id)
    const now = caseScores.get(result.id)
    const before = old === undefined ? undefined : oldScores.get(result.id)
    return `| ${[
      result.id, result.kind, result.samples.length, percent(result.passRate),
      ...(baseline ? [percent(old?.passRate), points(result.passRate, old?.passRate)] : []),
      ...(score ? [now === undefined ? "n/a" : Math.round(now), ...score.before ? [before === undefined ? "n/a" : Math.round(before), now === undefined || before === undefined ? "n/a" : signed(Math.round(now) - Math.round(before))] : []] : []),
      status,
    ].join(" | ")} |`
  }
  const lines = [
    "# MCP eval",
    "",
    `- Server: ${input.url}`,
    `- Commit: ${input.commit ?? "unknown"}`,
    `- Model: ${input.model}`,
    `- Tools: ${input.toolList.tools.length} (${readOnly} read-only)`,
    `- Server instructions: ${input.instructions ? "yes" : "no"}`,
    `- Surface: ${input.surface}`,
    ...(baseline ? [`- Baseline: ${baseline.path} (${baseline.run.model}, ${baseline.run.commit ?? "unknown commit"}, ${baseline.run.date})`] : []),
    ...(input.stopped ? [`- Stopped: ${input.stopped}`] : []),
    ...(baseline?.warnings.length ? ["", ...baseline.warnings.map(warning => `> [!WARNING]\n> ${warning}`)] : []),
    "",
    "## Cases",
    "",
    `| ${columns.join(" | ")} |`,
    `| ${columns.map(() => "---").join(" | ")} |`,
    ...input.results.map(caseRow),
    "",
    ...(score ? [nowScore === undefined ? "Score: n/a (no scored cases)." : `Score: ${Math.round(nowScore)} of 100${scoreDelta === undefined ? "" : ` (${scoreDelta} since the baseline)`}. Points lost: ${Object.entries(score.now.lost).map(([cause, lost]) => `${cause} ${lost.toFixed(1)}`).join(", ")}.`, ""] : []),
    ...(beforeScore === undefined ? [] : [`Baseline score: ${Math.round(beforeScore)} of 100.`, ""]),
    "## By kind",
    "",
    "| Kind | Pass | Fail | Error | Incomplete |",
    "| --- | --- | --- | --- | --- |",
    ...(["bad", "guard", "control"] as const).flatMap((kind) => {
      const ofKind = input.results.filter(result => result.kind === kind)
      if (!ofKind.length) return []
      const count = (status: McpEvalCaseStatus) => ofKind.filter(result => result.status === status).length
      return [`| ${kind} | ${count("pass")} | ${count("fail")} | ${count("error")} | ${count("incomplete")} |`]
    }),
    "",
    "## Usage",
    "",
    `- Tokens: ${usage.input + usage.output} (input ${usage.input}, output ${usage.output}${usage.cacheRead !== undefined ? `, cache read ${usage.cacheRead}` : ""}${usage.cacheWrite !== undefined ? `, cache write ${usage.cacheWrite}` : ""})`,
    `- Tool calls: ${calls.length}`,
    `- Model steps: ${samples.reduce((total, sample) => total + sample.steps.length, 0)}`,
    `- Time: ${seconds(samples.reduce((total, sample) => total + sample.ms, 0))}, of which the MCP server ${seconds(samples.reduce((total, sample) => total + sample.mcpMs, 0))}`,
  ]
  if (baseline?.regressions.length) {
    lines.push("", "## Regressions", "")
    for (const id of baseline.regressions) lines.push(`- ${id} passed every baseline sample and fails now.`)
  }
  if (large.length) {
    lines.push("", "## Large tool results", "")
    for (const { call, sample } of large) lines.push(`- ${sample.id} sample ${sample.sample}, ${call.tool}: ${call.resultChars} characters. Claude Code would move this result to a file.`)
  }
  lines.push("", ...input.sizeLines)
  if (input.findings.length) {
    lines.push("", "## Tool list findings", "")
    for (const finding of input.findings) lines.push(`- ${formatFinding(finding)}`)
  }
  lines.push("", "The model sees each input schema with `additionalProperties: false`, which `@ai-sdk/mcp` adds. Claude Code sends the schema as the server lists it.", "")
  return lines.join("\n")
}

function count(value: number, noun: string): string {
  return `${value} ${noun}${value === 1 ? "" : "s"}`
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`
}

/** Reads the `run.json` and `results.jsonl` that a model run wrote to its `--out` folder. */
export async function readMcpEvalRun(dir: string): Promise<{ run: McpEvalRun, samples: McpEvalSavedSample[] }> {
  const read = await readBaseline(join(dir, "run.json"))
  if ("problem" in read) throw mcpErrorDiagnostics.MCP_EVAL_RUN_INVALID({ message: read.problem })
  if (!("run" in read)) throw mcpErrorDiagnostics.MCP_EVAL_RUN_INVALID({ message: `${dir}/run.json is a size.json, not the run.json of a model run.` })
  const path = join(dir, "results.jsonl")
  return { run: read.run, samples: parseSamples(await readFile(path, "utf8"), path) }
}

function parseSamples(text: string, path: string): McpEvalSavedSample[] {
  const lines = text.split("\n").filter(line => line.trim())
  const samples: McpEvalSavedSample[] = []
  for (const [index, line] of lines.entries()) {
    const sample: unknown = JSON.parse(line)
    if (!isSample(sample)) throw mcpErrorDiagnostics.MCP_EVAL_RUN_INVALID({ message: `${path}: line ${index + 1} is not a sample of an MCP eval run.` })
    samples.push(sample)
  }
  return samples
}

function isSample(value: unknown): value is McpEvalSavedSample {
  return isRecord(value) && typeof value.id === "string" && typeof value.sample === "number" && typeof value.pass === "boolean"
    && Array.isArray(value.calls) && Array.isArray(value.steps) && isRecord(value.usage)
    && Number.isFinite(value.usage.input) && Number.isFinite(value.usage.output)
    && Array.isArray(value.checks) && value.checks.every((check: unknown) => isRecord(check) && typeof check.name === "string" && typeof check.pass === "boolean")
    && (value.ms === undefined || typeof value.ms === "number") && (value.mcpMs === undefined || Number.isFinite(value.mcpMs))
}

async function readBaselineScore(base: { path: string, run: McpEvalRun }, budgets: McpEvalBudgets): Promise<McpEvalScore | undefined> {
  const dir = dirname(base.path)
  const path = join(dir, "results.jsonl")
  try {
    const text = await readFile(path, "utf8")
    if (createHash("sha256").update(text).digest("hex") !== base.run.resultsHash) return undefined
    const samples = parseSamples(text, path)
    const score = scoreMcpEvalRun(samples, budgets)
    return score.score === undefined ? undefined : score
  }
  catch {
    return undefined
  }
}

/**
 * Runs tool-use evals against a remote MCP server. It reads the live `tools/list`, gives every tool to the model,
 * runs only the tools with `readOnlyHint: true`, and grades the calls and the final text of each case.
 * It writes `results.jsonl`, `tools.json`, `run.json`, and `summary.md` to `--out`, and sets `process.exitCode` to 1 when a case does not pass.
 * `--dry-run` checks the cases against the tool list without a model call.
 */
export async function runMcpEval<MODELS extends Record<string, LanguageModel>>(options: McpEvalOptions<MODELS>): Promise<McpEvalReport> {
  const report: McpEvalReport = { exitCode: 0, problems: [], findings: [], cases: [] }
  const argv = options.argv ?? process.argv.slice(2)
  const script = process.argv[1]
  const command = script ? `node ${shownPath(script)}` : "mcp-eval"
  const output = createOut<McpEvalOutput>({ tool: command, schema: "vitehub.mcp-eval/v1", argv, summary: verdictWords })
  if (process.env.GITHUB_ACTIONS === "true" && output.profile.format === "text") output.profile.annotations = "github"
  else delete output.profile.annotations
  const diagnostic = (severity: "error" | "warn", input: string | DiagnosticInput) => {
    const record = typeof input === "string" ? { message: input } : input
    output.diagnostic({ ...record, severity })
  }
  const out = { ...output, error: (input: string | DiagnosticInput) => diagnostic("error", input), warn: (input: string | DiagnosticInput) => diagnostic("warn", input) }
  const readers = readerFlags(argv)
  try {
    resolveProfile({ tool: command, flags: readers, detection: out.profile.detection })
    if (readers.input !== undefined) throw new FailureError(failure("usage", "This eval does not accept --input."))
  }
  catch (error) {
    report.problems.push(message(error))
    const code = out.fail(error)
    report.exitCode = code === 2 ? 2 : 1
    process.exitCode = report.exitCode
    return report
  }

  const rerun = script ? `node -- ${shellArgument(shownPath(script))}` : command
  try {
    report.exitCode = await executeEval(options, readFlags(readers.rest), report, out, rerun)
  }
  catch (error) {
    const problem = message(error)
    report.problems.push(problem)
    out.error(problem)
    report.exitCode = 1
  }
  const code = out.end({ status: report.exitCode ? "failed" : "ok" })
  if (code) process.exitCode = code
  return report
}

async function executeEval<MODELS extends Record<string, LanguageModel>>(
  options: McpEvalOptions<MODELS>,
  flags: ReturnType<typeof readFlags>,
  report: McpEvalReport,
  out: Out<McpEvalOutput>,
  rerun: string,
): Promise<0 | 1> {
  const modelKey = flags.model ?? Object.keys(options.models)[0]
  const model = modelKey === undefined ? undefined : options.models[modelKey]
  const url = String(options.server.url)
  out.set({ server: url })
  const loaded = await loadCases(options.cases, { signal: options.signal, timeoutMs: options.timeoutMs })
  report.problems.push(...flags.problems, ...loaded.problems)
  if (loaded.readFailed) {
    for (const problem of report.problems) out.error(problem)
    return 1
  }
  const cases = flags.caseIds ? loaded.cases.filter(testCase => flags.caseIds?.includes(testCase.id)) : loaded.cases
  if (!flags.dryRun && !loaded.cases.length && !loaded.problems.length) report.problems.push("No cases.")
  for (const id of flags.caseIds ?? []) {
    if (!loaded.cases.some(testCase => testCase.id === id)) report.problems.push(`--case ${id}: no case has this id.`)
  }
  if (!flags.dryRun && !model) report.problems.push(`--model ${modelKey ?? ""}: the models are ${Object.keys(options.models).join(", ") || "empty"}.`)
  if (options.concurrency !== undefined && (!Number.isInteger(options.concurrency) || options.concurrency < 1)) {
    report.problems.push("concurrency must be a positive integer.")
  }

  const baseline = flags.baseline === undefined ? undefined : await readBaseline(flags.baseline)
  if (baseline && "problem" in baseline) report.problems.push(baseline.problem)

  let client: Awaited<ReturnType<typeof createMCPClient>>
  try {
    client = await connect(url, options.server.headers)
  }
  catch (error) {
    report.problems.push(`Cannot connect to ${url}: ${message(error)}`)
    for (const problem of report.problems) out.error(problem)
    return 1
  }

  try {
    const toolList = await listAllTools(client)
    const surface = surfaceHash(toolList.tools, client.instructions)
    report.surface = surface
    const findings = options.check ? await options.check(toolList) : []
    const mcpOk = mcpOkReport(toolList, client.initializeResult)
    report.findings = [...findings, ...mcpOk.findings]
    report.problems.push(...validateCasesAgainstTools(cases, toolList.tools))
    out.set({ surface, tools: toolList.tools.length, cases: cases.length })
    for (const finding of report.findings) out.warn({ code: "tool-list", message: formatFinding(finding) })
    for (const problem of report.problems) out.error(problem)
    const base = baseline && "run" in baseline ? { path: flags.baseline ?? "", run: baseline.run } : undefined
    const surfaceChanged = base !== undefined && base.run.surface !== surface
    const mcpTools = client.toolsFromDefinitions(toolList)
    const size = { ...await measureSize(mcpTools, client.instructions, surface), budget: mcpOk.budget }
    report.size = size
    const baseSize = baseline && "size" in baseline ? baseline.size : base?.run.size
    const sizeLines = sizeSection(size, baseSize)
    out.set({ chars: size.chars, ...(baseSize ? { charsDelta: size.chars - baseSize.chars } : {}) })
    if (flags.dryRun) {
      const stale = base
        ? [
            ...(surfaceChanged ? [`The tool list or the server instructions changed: surface ${surface.slice(0, 12)}, the baseline has ${base.run.surface.slice(0, 12)}.`] : []),
            ...staleCases(loaded.cases, base.run),
          ]
        : []
      if (base) report.baseline = { stale, regressions: [], warnings: [] }
      if (flags.out) {
        const outDir = resolve(flags.out)
        await mkdir(outDir, { recursive: true })
        await writeFile(join(outDir, "size.json"), `${JSON.stringify(size, null, 2)}\n`)
        await writeFile(join(outDir, "summary.md"), dryRunSummary({ url, surface, sizeLines, ...(flags.baseline ? { baselinePath: flags.baseline } : {}), stale, problems: report.problems, findings: report.findings }))
        report.outDir = outDir
        out.set({ outDir })
        out.next(summaryCommand(outDir), "the size of each tool")
      }
      if (base && stale.length) {
        for (const reason of stale) out.error({ code: "stale-baseline", message: reason })
        const modelFlag = modelKey === undefined ? "" : ` --model ${shellArgument(modelKey)}`
        out.next(`${rerun}${modelFlag}`, `then copy run.json from the new output folder to ${base.path}`)
        return 1
      }
      if (base && !report.problems.length) out.info(`The baseline ${base.path} matches the tool list and the cases.`)
    }
    if (report.problems.length) return 1
    if (flags.dryRun) return 0
    if (!model || modelKey === undefined) return 1

    const baselineScore = options.budgets && base ? await readBaselineScore(base, options.budgets) : undefined
    const modelId = typeof model === "string" ? model : model.modelId
    const warnings = [
      ...(base && base.run.model !== modelKey ? [`The baseline used the model "${base.run.model}", and this run uses "${modelKey}". Compare runs of the same model.`] : []),
      ...(surfaceChanged ? ["The tool list or the server instructions changed since the baseline."] : []),
    ]
    if (base?.run.model === modelKey && base.run.modelId !== undefined && base.run.modelId !== modelId) {
      warnings.unshift(`The model "${modelKey}" used ID "${base.run.modelId}" in the baseline and uses "${modelId}" now. Compare runs of the same model.`)
    }
    for (const warning of warnings) out.warn({ code: "baseline", message: warning })

    const readOnly = new Set(toolList.tools.filter(tool => tool.annotations?.readOnlyHint === true).map(tool => tool.name))
    const system = [options.system, client.instructions].filter(Boolean).join("\n\n") || undefined
    const outDir = resolve(flags.out ?? join(".data/mcp-eval", new Date().toISOString().replace(/[:.]/g, "-")))
    await mkdir(outDir, { recursive: true })
    await writeFile(join(outDir, "tools.json"), `${JSON.stringify(toolList, null, 2)}\n`)
    await writeFile(join(outDir, "size.json"), `${JSON.stringify(size, null, 2)}\n`)
    await writeFile(join(outDir, "results.jsonl"), "")
    const resultsHash = createHash("sha256")
    report.outDir = outDir
    out.set({ outDir })

    let spent = 0
    let fixedTokens: number | undefined
    const runCases: McpEvalRunCase[] = []
    let stopped: string | undefined
    const overBudget = (tokens: number) => flags.maxTokens !== undefined && tokens > flags.maxTokens
    const stopForBudget = (tokens: number) => {
      stopped = `--max-tokens ${flags.maxTokens} reached after ${tokens} tokens.`
    }

    const runSample = async (testCase: McpEvalCase, sample: number): Promise<{ hitBudget: boolean, row: McpEvalSample }> => {
      const results = new Map<string, Omit<McpEvalCall, "tool" | "args">>()
      const intervals: Array<[number, number]> = []
      const tools: ToolSet = Object.create(null)
      for (const [name, tool] of Object.entries(mcpTools)) {
        tools[name] = {
          ...tool,
          execute: async (args, callOptions) => {
            if (!readOnly.has(name)) {
              results.set(callOptions.toolCallId, { executed: false, resultChars: resultText(notExecuted).length })
              return notExecuted
            }
            const start = performance.now()
            const record = (isError: boolean, text?: string) => {
              const end = performance.now()
              intervals.push([start, end])
              results.set(callOptions.toolCallId, {
                executed: true,
                ...(text !== undefined ? { resultChars: text.length } : {}),
                ms: Math.round(end - start),
                isError,
                ...(flags.traces && text !== undefined ? { result: text } : {}),
              })
            }
            try {
              const output = await tool.execute(args, callOptions)
              record(isErrorResult(output), resultText(output))
              return output
            }
            catch (error) {
              record(true)
              throw error
            }
          },
        }
      }
      const row: McpEvalSample = { id: testCase.id, kind: testCase.kind, model: modelKey, sample, pass: false, checks: [], calls: [], finalText: "", usage: { input: 0, output: 0 }, steps: [], ms: 0, mcpMs: 0 }
      const started = performance.now()
      const stepLimit = testCase.maxSteps ?? options.maxSteps ?? 8
      let hitBudget = false
      const stopWhen: StopCondition<ToolSet> = ({ steps }) => {
        if (steps.length === stepLimit) return true
        const tokens = spent + steps.reduce((total, step) => total + (step.usage.inputTokens ?? 0) + (step.usage.outputTokens ?? 0), 0)
        if (!overBudget(tokens)) return false
        hitBudget = true
        stopForBudget(tokens)
        return true
      }
      try {
        const result = await generateText({
          model, system, prompt: testCase.prompt, tools, stopWhen,
          onStepEnd: (step) => {
            const inputTokens = step.usage.inputTokens
            if (row.steps.length === 0 && inputTokens !== undefined) {
              fixedTokens = Math.min(fixedTokens ?? inputTokens, inputTokens)
            }
            const calls: McpEvalCall[] = step.toolCalls.map(call => ({
              tool: call.toolName,
              args: call.input,
              ...(results.get(call.toolCallId) ?? { executed: false }),
            }))
            row.steps.push({ calls, usage: toUsage(step.usage) })
            row.calls.push(...calls)
          },
        })
        row.finalText = result.text
        row.checks = gradeSample(testCase.expect, row.calls, row.finalText)
        row.pass = row.checks.every(check => check.pass)
      }
      catch (error) {
        row.error = message(error)
      }
      row.ms = Math.round(performance.now() - started)
      row.mcpMs = coveredMs(intervals)
      row.usage = sumUsage(row.steps.map(step => step.usage))
      spent += row.usage.input + row.usage.output
      return { hitBudget, row }
    }

    const resultsPath = join(outDir, "results.jsonl")
    const requestedConcurrency = flags.concurrency ?? options.concurrency
    const concurrency = requestedConcurrency !== undefined
      ? Math.max(1, Math.min(requestedConcurrency, Math.max(1, cases.length)))
      : flags.maxTokens !== undefined ? 1 : Math.min(6, Math.max(1, cases.length))
    interface CompletedCase {
      samples: McpEvalSample[]
      caseResult?: McpEvalCaseResult
      runCase?: McpEvalRunCase
    }
    const caseSlots: Array<CompletedCase | undefined> = Array.from({ length: cases.length })
    let nextFlush = 0
    let flushChain = Promise.resolve()
    const flushReady = () => {
      flushChain = flushChain.then(async () => {
        while (nextFlush < caseSlots.length && caseSlots[nextFlush] !== undefined) {
          const completed = caseSlots[nextFlush++]!
          if (!completed.samples.length || !completed.caseResult || !completed.runCase) continue
          for (const row of completed.samples) {
            const line = `${JSON.stringify(row)}\n`
            await writeFile(resultsPath, line, { flag: "a" })
            resultsHash.update(line)
          }
          report.cases.push(completed.caseResult)
          runCases.push(completed.runCase)
        }
      })
      return flushChain
    }

    let nextCase = 0
    const runCaseWorker = async () => {
      while (nextCase < cases.length) {
        if (stopped || overBudget(spent)) {
          if (!stopped) stopForBudget(spent)
          return
        }
        const caseIndex = nextCase++
        const testCase = cases[caseIndex]!
        const samples: McpEvalSample[] = []
        let caseStopped = false
        while (needsAnotherSample(samples, flags.samples)) {
          if (stopped || overBudget(spent)) {
            if (!stopped) stopForBudget(spent)
            caseStopped = true
            break
          }
          const { hitBudget, row } = await runSample(testCase, samples.length + 1)
          samples.push(row)
          if (hitBudget) caseStopped = true
          if (out.profile.verbosity !== "quiet") {
            const outcome = row.error ? `error: ${row.error}` : row.pass ? "pass" : `fail: ${row.checks.filter(check => !check.pass).map(check => check.reason).join(" ")}`
            out.log(`${testCase.id} #${row.sample}: ${outcome} (${row.calls.length} calls, ${row.usage.input + row.usage.output} tokens, ${seconds(row.ms)}, MCP ${seconds(row.mcpMs)})`)
          }
          if (hitBudget) break
        }
        if (!samples.length) {
          caseSlots[caseIndex] = { samples }
        }
        else {
          const verdict = caseVerdict(samples)
          const status = caseStopped ? "incomplete" : verdict.status
          const graded = samples.filter(sample => !sample.error)
          caseSlots[caseIndex] = {
            samples,
            caseResult: { id: testCase.id, kind: testCase.kind, samples, ...verdict, status },
            runCase: {
              id: testCase.id,
              kind: testCase.kind,
              hash: caseHash(testCase),
              samples: graded.length,
              passed: graded.filter(sample => sample.pass).length,
              ...(verdict.passRate !== undefined ? { passRate: verdict.passRate } : {}),
              status,
            },
          }
        }
        await flushReady()
      }
    }
    await Promise.all(Array.from({ length: concurrency }, runCaseWorker))
    for (let index = nextFlush; index < caseSlots.length; index += 1) {
      caseSlots[index] ??= { samples: [] }
    }
    await flushReady()

    const commit = gitCommit()
    const previous = new Map(base?.run.cases.map(testCase => [testCase.id, testCase]))
    const matches = new Map<string, McpEvalRunCase>()
    const regressions: string[] = []
    for (const result of runCases) {
      const old = previous.get(result.id)
      if (old?.hash !== result.hash) continue
      matches.set(result.id, old)
      if (isRegression(old, result.passRate)) regressions.push(result.id)
    }
    if (base) report.baseline = { stale: [], regressions, warnings }
    const samples = report.cases.flatMap(result => result.samples)
    const run: McpEvalRun = {
      version: 1,
      server: url,
      surface,
      model: modelKey,
      modelId,
      ...(commit ? { commit } : {}),
      date: new Date().toISOString(),
      cases: runCases,
      usage: sumUsage(samples.map(sample => sample.usage)),
      toolCalls: samples.reduce((total, sample) => total + sample.calls.length, 0),
      resultsHash: resultsHash.digest("hex"),
      ...(fixedTokens !== undefined ? { fixedTokens } : {}),
      size,
    }
    report.run = run
    await writeFile(join(outDir, "run.json"), `${JSON.stringify(run, null, 2)}\n`)
    const summary = summarize({
      url,
      commit,
      model: modelKey,
      surface,
      toolList,
      instructions: Boolean(client.instructions),
      findings: report.findings,
      results: report.cases,
      stopped,
      sizeLines,
      ...(base ? { baseline: { ...base, matches, regressions, warnings } } : {}),
      ...(options.budgets ? { score: { now: scoreMcpEvalRun(samples, options.budgets), ...(baselineScore ? { before: baselineScore } : {}) } } : {}),
    })
    await writeFile(join(outDir, "summary.md"), summary)
    for (const result of report.cases) {
      if (result.status === "pass") continue
      const failedSample = result.samples.find(sample => sample.error || !sample.pass)
      const why = failedSample?.error ?? failedSample?.checks.filter(check => !check.pass).map(check => check.reason).join(" ")
      const rate = result.passRate === undefined ? "no graded sample" : `pass rate ${Math.round(result.passRate * 100)}%`
      out.error({ code: `case-${result.status}`, message: `${result.id}: ${rate} over ${count(result.samples.length, "sample")}.`, ...(why ? { why } : {}) })
    }
    if (stopped) out.error({ code: "max-tokens", message: stopped })
    for (const id of regressions) out.warn({ code: "regression", message: `${id} passed every baseline sample and fails now.` })
    out.set({ passed: report.cases.filter(result => result.status === "pass").length, tokens: run.usage.input + run.usage.output, ms: samples.reduce((total, sample) => total + sample.ms, 0) })
    out.next(summaryCommand(outDir), "the pass rate of each case, the usage, and the size of each tool")
    const failed = report.cases.some(result => result.status !== "pass") || report.cases.length < cases.length
    return failed ? 1 : 0
  }
  finally {
    await client.close()
  }
}
