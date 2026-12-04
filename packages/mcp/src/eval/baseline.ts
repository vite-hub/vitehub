import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"

import { asSchema, type ToolSet } from "ai"
import type { McpBudget } from "is-mcp-ok"

import type { McpEvalCase, McpEvalCaseKind, McpEvalCaseStatus } from "./grade.ts"
import { isRecord } from "@vite-hub/internal/object"

export interface McpEvalRunCase {
  id: string
  kind: McpEvalCaseKind
  hash: string
  samples: number
  passed: number
  passRate?: number
  status: McpEvalCaseStatus
}

export interface McpEvalRunUsage {
  input: number
  output: number
  cacheRead?: number
  cacheWrite?: number
}

/** The `run.json` of a model run. Commit it, then pass it to `--baseline`. */
export interface McpEvalRun {
  version: 1
  server: string
  surface: string
  model: string
  modelId?: string
  commit?: string
  date: string
  cases: McpEvalRunCase[]
  usage: McpEvalRunUsage
  toolCalls: number
  /** The SHA-256 of `results.jsonl`, to match samples to this run even if this file is renamed. */
  resultsHash?: string
  /** The fewest input tokens of a first model step: the system prompt, the tool list, and the shortest case prompt. */
  fixedTokens?: number
  size?: McpEvalSize
}

/**
 * The `size.json` of a run: the characters of what the model reads, which are the server instructions and the name,
 * description, and input schema of each tool. Output schemas and annotations do not count. It holds no tool result,
 * so you can commit it and pass it to `--baseline`.
 */
export interface McpEvalSize {
  version: 1
  surface: string
  chars: number
  instructionsChars: number
  tools: Record<string, number>
  /** is-mcp-ok's Claude token estimate for the raw `tools/list` and instructions. Older `size.json` files omit this. */
  budget?: McpBudget
}

export async function measureSize(tools: ToolSet, instructions: string | undefined, surface: string): Promise<McpEvalSize> {
  const sizes = Object.fromEntries(await Promise.all(Object.entries(tools).map(async ([name, tool]) => {
    const schema = await asSchema(tool.inputSchema).jsonSchema
    const descriptionChars = typeof tool.description === "string" ? tool.description.length : 0
    return [name, name.length + descriptionChars + JSON.stringify(schema).length] as const
  })))
  const instructionsChars = instructions?.length ?? 0
  return { version: 1, surface, chars: instructionsChars + Object.values(sizes).reduce((total, chars) => total + chars, 0), instructionsChars, tools: sizes }
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted)
  if (!isRecord(value)) return value
  return Object.fromEntries(Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => [key, sorted(value[key])]))
}

function sha256(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(sorted(value)) ?? "null").digest("hex")
}

export function surfaceHash(tools: unknown[], instructions: string | undefined): string {
  return sha256({ instructions: instructions ?? null, tools })
}

export function caseHash(testCase: McpEvalCase): string {
  return sha256({ id: testCase.id, kind: testCase.kind, prompt: testCase.prompt, expect: testCase.expect, maxSteps: testCase.maxSteps })
}

function isRunCase(value: unknown): value is McpEvalRunCase {
  return isRecord(value) && typeof value.id === "string" && typeof value.hash === "string"
    && typeof value.samples === "number" && typeof value.passed === "number" && typeof value.status === "string"
    && (value.passRate === undefined || typeof value.passRate === "number")
}

function isBudget(value: unknown): value is McpBudget {
  return isRecord(value) && typeof value.ratio === "number" && typeof value.instructions === "number" && typeof value.total === "number"
    && Array.isArray(value.tools) && value.tools.every(tool => isRecord(tool) && typeof tool.tool === "string" && typeof tool.total === "number")
}

function isSize(value: unknown): value is McpEvalSize {
  return isRecord(value) && value.version === 1 && typeof value.surface === "string" && typeof value.chars === "number"
    && typeof value.instructionsChars === "number" && isRecord(value.tools) && Object.values(value.tools).every(chars => typeof chars === "number")
    && (value.budget === undefined || isBudget(value.budget))
}

function isRun(value: unknown): value is McpEvalRun {
  return isRecord(value) && value.version === 1 && typeof value.surface === "string" && typeof value.model === "string"
    && Array.isArray(value.cases) && value.cases.every(isRunCase)
    && (value.size === undefined || isSize(value.size))
}

export async function readBaseline(path: string): Promise<{ run: McpEvalRun } | { size: McpEvalSize } | { problem: string }> {
  try {
    const value: unknown = JSON.parse(await readFile(path, "utf8"))
    if (isRun(value)) return { run: value }
    if (isSize(value)) return { size: value }
    return { problem: `--baseline ${path}: the file is not the run.json or the size.json of an MCP eval run (version 1).` }
  }
  catch (error) {
    return { problem: `--baseline ${path}: ${error instanceof Error ? error.message : String(error)}` }
  }
}

export function staleCases(cases: McpEvalCase[], baseline: McpEvalRun): string[] {
  const before = new Map(baseline.cases.map(testCase => [testCase.id, testCase.hash]))
  const now = new Set(cases.map(testCase => testCase.id))
  const stale: string[] = []
  for (const testCase of cases) {
    const hash = before.get(testCase.id)
    if (hash === undefined) stale.push(`${testCase.id}: the case is not in the baseline.`)
    else if (hash !== caseHash(testCase)) stale.push(`${testCase.id}: the case changed since the baseline.`)
  }
  for (const testCase of baseline.cases) {
    if (!now.has(testCase.id)) stale.push(`${testCase.id}: the baseline has this case, but the cases do not.`)
  }
  return stale
}

export function isRegression(baseline: McpEvalRunCase | undefined, passRate: number | undefined): boolean {
  return baseline !== undefined && baseline.samples > 0 && baseline.passed === baseline.samples && passRate !== undefined && passRate <= 0.5
}
