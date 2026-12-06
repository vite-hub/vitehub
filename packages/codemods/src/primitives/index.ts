import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { detectStyle, end, line, parseProgram, quoteString, start, walk } from "@vite-hub/internal/ast"
import type { Node } from "@vite-hub/internal/ast"
import { durationText, renames } from "@vite-hub/internal/renames"
import type { RenameRow } from "@vite-hub/internal/renames"
import MagicString from "magic-string"

import { readDependencies } from "../shared/detect.ts"
import { listSources } from "../shared/source-files.ts"

import type { Codemod, CodemodContext, CodemodResult, FileEdit, FollowUp } from "../types.ts"

interface Planned {
  after: string | undefined
  followUps: Omit<FollowUp, "file">[]
}

function importedModules(program: ReturnType<typeof parseProgram>): Set<string> {
  const modules = new Set<string>()
  for (const statement of program.program.body) {
    if (statement.type !== "ImportDeclaration") continue
    const match = /^(?:@)?vite-hub\/([^/]+)/.exec(statement.source.value)
    if (match?.[1]) modules.add(match[1])
  }
  return modules
}

function importedNames(program: ReturnType<typeof parseProgram>, module: string): Map<string, string> {
  const names = new Map<string, string>()
  for (const statement of program.program.body) {
    if (statement.type !== "ImportDeclaration" || !new RegExp(`^(?:@)?vite-hub/${module}(?:/|$)`).test(statement.source.value)) continue
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportSpecifier" && specifier.imported.type === "Identifier") names.set(specifier.local.name, specifier.imported.name)
    }
  }
  return names
}

function propertyKey(node: Node): string | undefined {
  if (node.type !== "ObjectProperty" && node.type !== "ObjectMethod") return undefined
  if (node.key.type === "Identifier" && !node.computed) return node.key.name
  if (node.key.type === "StringLiteral") return node.key.value
  return undefined
}

function resultRows(node: Node, present: readonly RenameRow[], names: (module: string) => Map<string, string> | undefined): Extract<RenameRow, { kind: "renamed-result-field" }>[] {
  if (node.type !== "VariableDeclarator" || node.init?.type !== "AwaitExpression" && node.init?.type !== "CallExpression") return []
  const call = node.init.type === "AwaitExpression" ? node.init.argument : node.init
  if (call.type !== "CallExpression" || call.callee.type !== "MemberExpression" || call.callee.computed || call.callee.property.type !== "Identifier") return []
  const entry = call.callee.object
  if (entry.type !== "CallExpression" || entry.callee.type !== "Identifier") return []
  const method = call.callee.property.name
  const callee = entry.callee.name
  return present.filter((row): row is Extract<RenameRow, { kind: "renamed-result-field" }> => row.kind === "renamed-result-field" && row.calls.includes(method) && names(row.module)?.get(callee) === row.use)
}

function memberCall(node: Node): { object: string, property: string } | undefined {
  if (node.type !== "CallExpression" || node.callee.type !== "MemberExpression" || node.callee.computed) return undefined
  const { object, property } = node.callee
  return object.type === "Identifier" && property.type === "Identifier" ? { object: object.name, property: property.name } : undefined
}

export function planRenames(file: string, code: string, rows: readonly RenameRow[]): Planned | undefined {
  const errorCodes = new Map(rows.flatMap(row => row.kind === "renamed-error-code" && code.includes(row.from) ? [[row.from, row] as const] : []))
  if (!/vite-hub\//.test(code) && !errorCodes.size) return undefined
  const program = parseProgram(code, { jsx: file.endsWith("x"), typescript: /\.[cm]?tsx?$/.test(file) })
  const modules = importedModules(program)
  const present = rows.filter(row => row.kind !== "renamed-error-code" && modules.has(row.module))
  if (!present.length && !errorCodes.size) return undefined
  const style = detectStyle(code, program)
  const output = new MagicString(code)
  const followUps: Planned["followUps"] = []
  let changed = false
  const namesByModule = new Map([...modules].map(module => [module, importedNames(program, module)]))
  const trackedResults = new Map<string, Extract<RenameRow, { kind: "renamed-result-field" }>[]>()
  walk(program, (node) => {
    if (node.type === "StringLiteral") {
      const row = errorCodes.get(node.value)
      if (!row) return
      if (row.to.length === 1) {
        output.overwrite(start(node), end(node), quoteString(row.to[0]!, style))
        changed = true
      }
      else followUps.push({ line: line(node), message: `\`vite-hub/${row.module}\` no longer returns or throws \`${row.from}\`. Compare with the code for this case: ${row.to.map(code => `\`${code}\``).join(", ")}.` })
      return
    }
    if (node.type === "VariableDeclarator") {
      const result = node.id.type === "ArrayPattern" ? node.id.elements[1] : undefined
      const rows = resultRows(node, present, module => namesByModule.get(module))
      if (result?.type === "Identifier" && rows.length) trackedResults.set(result.name, rows)
      return
    }
    if (node.type === "MemberExpression" || node.type === "OptionalMemberExpression") {
      if (node.computed || node.object.type !== "Identifier" || node.property.type !== "Identifier") return
      const property = node.property
      const row = trackedResults.get(node.object.name)?.find(entry => entry.from === property.name)
      if (row) followUps.push({ line: line(property), message: `The result of \`${row.use}()\` no longer has \`${row.from}\`. Read \`${row.to}\` instead.` })
      return
    }
    if (node.type === "ImportDeclaration") {
      for (const row of present) {
        if (row.kind !== "removed-export") continue
        const names = namesByModule.get(row.module)
        if (names && [...names.values()].includes(row.name) && new RegExp(`^(?:@)?vite-hub/${row.module}(?:/|$)`).test(node.source.value)) {
          followUps.push({ line: line(node), message: `\`${row.name}\` no longer exists in \`vite-hub/${row.module}\`. ${row.fix}` })
        }
      }
      return
    }
    if (node.type !== "CallExpression") return
    for (const row of present) {
      if (row.kind === "number-duration") {
        const member = memberCall(node)
        if (!member || `${member.object}.${member.property}` !== row.call) continue
        const argument = node.arguments[row.argument]
        const target = row.option && argument?.type === "ObjectExpression"
          ? argument.properties.find(property => propertyKey(property) === row.option)
          : undefined
        const value = target?.type === "ObjectProperty" ? target.value : argument
        if (value?.type !== "NumericLiteral") continue
        output.overwrite(start(value), end(value), quoteString(durationText(value.value, row.unit), style))
        changed = true
        continue
      }
      if (row.kind === "removed-export" || row.kind === "renamed-result-field" || row.kind === "renamed-error-code") continue
      const imported = node.callee.type === "Identifier" ? namesByModule.get(row.module)?.get(node.callee.name) : undefined
      if (imported !== row.call) continue
      const options = node.arguments[0]
      if (options?.type !== "ObjectExpression") continue
      for (const property of options.properties) {
        const key = propertyKey(property)
        if (row.kind === "renamed-option" && key === row.from && property.type === "ObjectProperty") {
          output.overwrite(start(property.key), end(property.key), property.shorthand ? `${row.to}: ${row.from}` : row.to)
          changed = true
        }
        else if (row.kind === "removed-option" && key === row.name) {
          followUps.push({ line: line(property), message: `\`${row.call}()\` no longer reads \`${row.name}\`. ${row.fix}` })
        }
      }
    }
  })
  return changed || followUps.length ? { after: changed ? output.toString() : undefined, followUps } : undefined
}

async function plan(cwd: string): Promise<{ edits: FileEdit[], followUps: FollowUp[] }> {
  const edits: FileEdit[] = []
  const followUps: FollowUp[] = []
  for (const file of await listSources(cwd)) {
    const before = await readFile(join(cwd, file), "utf8")
    try {
      const result = planRenames(file, before, renames)
      if (!result) continue
      if (result.after !== undefined) edits.push({ path: file, before, after: result.after })
      followUps.push(...result.followUps.map(followUp => ({ ...followUp, file })))
    }
    catch (error) {
      followUps.push({ file, message: `The codemod could not parse this file (${error instanceof Error ? error.message : String(error)}). Check it against the Doctor rule \`vitehub/no-removed-apis\`.` })
    }
  }
  return { edits, followUps }
}

async function hasViteHub(cwd: string): Promise<boolean> {
  const dependencies = await readDependencies(cwd)
  return [...dependencies.keys()].some(name => name === "vite-hub" || name.startsWith("@vite-hub/"))
}

async function migrate({ cwd }: CodemodContext): Promise<CodemodResult> {
  if (!(await hasViteHub(cwd))) return { summary: "found no app that depends on vite-hub", edits: [], followUps: [], notes: [], nextSteps: [] }
  const { edits, followUps } = await plan(cwd)
  return {
    summary: edits.length ? `updated renamed options and number durations in ${edits.length} file(s)` : followUps.length ? "left files that need a manual check" : "found no renamed or removed primitive API",
    edits,
    followUps,
    notes: [],
    nextSteps: [],
  }
}

export const primitives: Codemod = {
  name: "primitives",
  description: "Apply the rename tables of the ViteHub primitives: renamed options and number durations",
  usage: "[dir]",
  async detect({ cwd }) {
    if (!(await hasViteHub(cwd))) return undefined
    for (const file of await listSources(cwd)) {
      try {
        if (planRenames(file, await readFile(join(cwd, file), "utf8"), renames)?.after !== undefined) return { reason: `${file} uses a renamed option, a renamed error code, or a number duration` }
      }
      catch {
        continue
      }
    }
    return undefined
  },
  run: migrate,
}
