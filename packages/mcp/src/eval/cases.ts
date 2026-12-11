import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"

import type { McpEvalCase, McpEvalCaseKind, McpEvalExpect, McpEvalExpectedCall } from "./grade.ts"
import { isRecord } from "@vite-hub/internal/object"

export interface McpEvalTool {
  name: string
  inputSchema?: unknown
  annotations?: { readOnlyHint?: boolean }
}

const kinds = new Set(["bad", "guard", "control"])

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === "string")
}

function isKind(value: unknown): value is McpEvalCaseKind {
  return typeof value === "string" && kinds.has(value)
}

function readCall(value: unknown): McpEvalExpectedCall | undefined {
  if (!isRecord(value) || typeof value.tool !== "string") return
  if (value.args === undefined) return { tool: value.tool }
  return isRecord(value.args) ? { tool: value.tool, args: value.args } : undefined
}

function parseExpect(value: unknown, id: string, problems: string[]): McpEvalExpect {
  if (!isRecord(value)) {
    problems.push(`${id}: "expect" must be an object.`)
    return {}
  }
  const expect: McpEvalExpect = {}
  if (value.calls !== undefined) {
    const calls = Array.isArray(value.calls) ? value.calls.map(readCall) : [undefined]
    if (calls.every(call => call !== undefined)) expect.calls = calls
    else problems.push(`${id}: "expect.calls" must be a list of { "tool": string, "args"?: object }.`)
  }
  for (const key of ["notCalls", "finalTextMust", "finalTextMustNot"] as const) {
    const list = value[key]
    if (list === undefined) continue
    if (isStringList(list)) expect[key] = list
    else problems.push(`${id}: "expect.${key}" must be a list of strings.`)
  }
  if (value.maxCalls !== undefined) {
    if (typeof value.maxCalls === "number" && Number.isInteger(value.maxCalls) && value.maxCalls >= 0) expect.maxCalls = value.maxCalls
    else problems.push(`${id}: "expect.maxCalls" must be an integer of 0 or more.`)
  }
  return expect
}

function parseCase(value: unknown, label: string, problems: string[]): McpEvalCase | undefined {
  if (!isRecord(value)) {
    problems.push(`${label}: a case must be an object.`)
    return
  }
  const before = problems.length
  const { id, kind, origin, prompt, maxSteps, notes } = value
  const name = typeof id === "string" && id ? id : label
  if (typeof id !== "string" || !id) problems.push(`${label}: "id" must be a non-empty string.`)
  if (!isKind(kind)) problems.push(`${name}: "kind" must be "bad", "guard", or "control".`)
  if (!isRecord(origin)) problems.push(`${name}: "origin" must be an object, such as { "type": "issue", "url": "..." }.`)
  if (typeof prompt !== "string" || !prompt) problems.push(`${name}: "prompt" must be a non-empty string.`)
  const validSteps = maxSteps === undefined || (typeof maxSteps === "number" && Number.isInteger(maxSteps) && maxSteps >= 1)
  if (!validSteps) problems.push(`${name}: "maxSteps" must be a positive integer.`)
  if (notes !== undefined && typeof notes !== "string") problems.push(`${name}: "notes" must be a string.`)
  const expect = parseExpect(value.expect, name, problems)
  if (problems.length > before || typeof id !== "string" || !isKind(kind) || !isRecord(origin) || typeof prompt !== "string") return
  return {
    id,
    kind,
    origin,
    prompt,
    expect,
    ...(typeof maxSteps === "number" ? { maxSteps } : {}),
    ...(typeof notes === "string" ? { notes } : {}),
  }
}

async function readCasesText(source: string | URL): Promise<{ text: string } | { problem: string }> {
  const url = source instanceof URL ? source : /^(?:https?|file):/.test(source) && URL.canParse(source) ? new URL(source) : undefined
  try {
    if (!url || url.protocol === "file:") return { text: await readFile(url ? fileURLToPath(url) : source, "utf8") }
    const response = await fetch(url)
    return response.ok ? { text: await response.text() } : { problem: `GET ${url.href} answered ${response.status}.` }
  }
  catch (error) {
    return { problem: `Cannot read the cases: ${error instanceof Error ? error.message : String(error)}` }
  }
}

export async function loadCases(source: string | URL | McpEvalCase[]): Promise<{ cases: McpEvalCase[], problems: string[] }> {
  const rows: Array<{ label: string, value: unknown }> = []
  const problems: string[] = []
  if (Array.isArray(source)) {
    source.forEach((value, index) => rows.push({ label: `case ${index + 1}`, value }))
  }
  else {
    const read = await readCasesText(source)
    if ("problem" in read) return { cases: [], problems: [read.problem] }
    read.text.split("\n").forEach((line, index) => {
      if (!line.trim()) return
      try {
        rows.push({ label: `line ${index + 1}`, value: JSON.parse(line) })
      }
      catch (error) {
        problems.push(`line ${index + 1}: ${error instanceof Error ? error.message : String(error)}`)
      }
    })
  }
  const cases: McpEvalCase[] = []
  const ids = new Set<string>()
  for (const { label, value } of rows) {
    const parsed = parseCase(value, label, problems)
    if (!parsed) continue
    if (ids.has(parsed.id)) problems.push(`${parsed.id}: two cases have this id.`)
    ids.add(parsed.id)
    cases.push(parsed)
  }
  return { cases, problems }
}

function compilePattern(pattern: string): RegExp | undefined {
  try {
    return new RegExp(pattern, "u")
  }
  catch {
    return undefined
  }
}

function resolveKeySchemas(schema: Record<string, unknown>, key: string): unknown[] {
  const matched: unknown[] = []
  if (isRecord(schema.properties) && Object.hasOwn(schema.properties, key)) {
    matched.push(schema.properties[key])
  }
  if (isRecord(schema.patternProperties)) {
    for (const [pattern, subschema] of Object.entries(schema.patternProperties)) {
      if (compilePattern(pattern)?.test(key)) matched.push(subschema)
    }
  }
  if (!matched.length && Object.hasOwn(schema, "additionalProperties")) {
    matched.push(schema.additionalProperties)
  }
  return matched
}

function resolveArrayKeySchemas(schema: Record<string, unknown>, key: string): unknown[] {
  if (key === "length") return [{ type: "integer" }]
  if (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= 2 ** 32 - 1) return [false]
  const index = Number(key)
  if (Array.isArray(schema.prefixItems) && index < schema.prefixItems.length) return [schema.prefixItems[index]]
  return schema.items === undefined ? [] : [schema.items]
}

function isValueMatcher(value: unknown): boolean {
  return typeof value === "string" && (value.startsWith("~") || value.startsWith("re:"))
}

function matchesSchemaType(type: unknown, value: unknown): boolean {
  if (typeof type === "string") {
    if (type === "string") return typeof value === "string"
    if (type === "number") return typeof value === "number" && Number.isFinite(value)
    if (type === "integer") return typeof value === "number" && Number.isInteger(value)
    if (type === "boolean") return typeof value === "boolean"
    if (type === "null") return value === null
    if (type === "array") return Array.isArray(value)
    if (type === "object") return isRecord(value)
    return true
  }
  if (Array.isArray(type)) return type.some(entry => matchesSchemaType(entry, value))
  return true
}

function schemaAcceptsValue(schema: unknown, value: unknown): boolean {
  if (schema === false) return false
  if (!isRecord(schema)) return true
  if (schema.type !== undefined && !matchesSchemaType(schema.type, value)) return false
  if (isRecord(value)) {
    for (const [childKey, childValue] of Object.entries(value)) {
      const childSchemas = resolveKeySchemas(schema, childKey)
      if (!childSchemas.every(childSchema => schemaAcceptsValue(childSchema, childValue))) return false
    }
  }
  return true
}

function validateSchemaArg(schema: unknown, path: string, value: unknown): "ok" | "missing" | "invalid" {
  const keys = path.split(".")
  const matcher = isValueMatcher(value)
  function visit(schemas: unknown[], depth: number): "ok" | "missing" | "invalid" {
    if (schemas.includes(false)) return "missing"
    const records = schemas.filter(isRecord)
    if (!records.length) return "ok"
    const key = keys[depth]
    if (key === undefined) {
      return matcher || records.every(leaf => schemaAcceptsValue(leaf, value)) ? "ok" : "invalid"
    }
    let status: "missing" | "invalid" = "missing"
    for (const kind of depth === 0 ? ["object"] : ["object", "array"]) {
      const container = kind === "array" ? [] : {}
      if (!records.every(current => matchesSchemaType(current.type, container))) continue
      const children = records.flatMap(current => kind === "array"
        ? resolveArrayKeySchemas(current, key)
        : resolveKeySchemas(current, key))
      const result = visit(children, depth + 1)
      if (result === "ok") return result
      if (result === "invalid") status = result
    }
    return status
  }
  return visit([schema], 0)
}

export function validateCasesAgainstTools(cases: McpEvalCase[], tools: McpEvalTool[]): string[] {
  const byName = new Map(tools.map(tool => [tool.name, tool]))
  const problems: string[] = []
  for (const testCase of cases) {
    for (const call of testCase.expect.calls ?? []) {
      const tool = byName.get(call.tool)
      if (!tool) {
        problems.push(`${testCase.id}: expect.calls names "${call.tool}", which is not in tools/list.`)
        continue
      }
      for (const [key, value] of Object.entries(call.args ?? {})) {
        const status = validateSchemaArg(tool.inputSchema, key, value)
        if (status === "missing") problems.push(`${testCase.id}: "${key}" is not in the input schema of "${call.tool}".`)
        else if (status === "invalid") problems.push(`${testCase.id}: "${key}" does not match the input schema of "${call.tool}".`)
      }
    }
    for (const name of testCase.expect.notCalls ?? []) {
      if (!byName.has(name)) problems.push(`${testCase.id}: expect.notCalls names "${name}", which is not in tools/list.`)
    }
  }
  return problems
}
