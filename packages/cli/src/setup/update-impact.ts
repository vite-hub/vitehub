import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"

import { end, keyName, line, parseProgram, start } from "@vite-hub/internal/ast"
import { listSourceFiles } from "@vite-hub/internal/definition-catalog"
import { renames } from "@vite-hub/internal/renames"
import { dirname, join, relative } from "pathe"
import semver from "semver"

import { resolveDependencySpecifier } from "./project.ts"

import type traverse from "@babel/traverse"
import type { NodePath } from "@babel/traverse"

export interface UpdateImpact {
  path: string
  line: number
  message: string
  fixable: boolean
}

const version = "0.11.0"
const modules = ["rate-limit", "schedule"]
const rules = renames.filter(row => modules.includes(row.module))

export type AffectedPackages = Map<string, Set<string>>

export async function noteUpdate(affected: AffectedPackages, root: string, name: string, specifier: string, target: string | undefined) {
  const candidates = modules.filter(module => name === "vite-hub" || name === `@vite-hub/${module}`)
  if (!candidates.length || !await crossesRelease(root, name, specifier, target)) return
  const selected = affected.get(root) ?? new Set<string>()
  for (const module of candidates) selected.add(module)
  affected.set(root, selected)
}

async function crossesRelease(root: string, name: string, specifier: string, target: string | undefined): Promise<boolean> {
  if (!target || semver.lt(target, version)) return false
  const range = await resolveDependencySpecifier(root, name, specifier)
  if (!range || !semver.validRange(range)) return false
  const from = semver.minVersion(range)
  if (!from || !semver.lt(from, version)) return false
  const require = createRequire(join(root, "package.json"))
  for (const folder of require.resolve.paths(name) ?? []) {
    const file = join(folder, name, "package.json")
    if (!existsSync(file)) continue
    const installed: unknown = JSON.parse(await readFile(file, "utf8")).version
    if (typeof installed === "string" && semver.satisfies(installed, range)) return semver.lt(installed, version)
    break
  }
  return true
}

function importedFrom(source: string, module: string) {
  return source === `vite-hub/${module}` || source === `@vite-hub/${module}`
}

function importedCall(path: NodePath, name: string, module: string, symbol: string) {
  const imported = path.scope.getBinding(name)?.path
  return imported?.isImportSpecifier() && keyName(imported.node.imported) === symbol
    && imported.parentPath.isImportDeclaration() && importedFrom(imported.parentPath.node.source.value, module)
}

function tupleIndex(path: NodePath, name: string) {
  const binding = path.scope.getBinding(name)
  if (!binding?.constant || !binding.path.isVariableDeclarator()) return
  const { id, init } = binding.path.node
  if (id.type !== "ArrayPattern" || init?.type !== "AwaitExpression") return
  const call = init.argument
  if (call.type !== "CallExpression" || call.callee.type !== "Identifier") return
  if (!importedCall(binding.path, call.callee.name, "rate-limit", "checkRateLimit")) return
  return id.elements.indexOf(binding.identifier)
}

function inspect(path: string, source: string, impacts: UpdateImpact[], visit: typeof traverse, fix: boolean, selected: Set<string>) {
  let program: ReturnType<typeof parseProgram>
  try {
    program = parseProgram(source, { jsx: path.endsWith("x"), typescript: /\.[cm]?tsx?$/u.test(path) })
  }
  catch {
    impacts.push({ path, line: 1, message: "Could not parse this file. Review its ViteHub calls for 0.11.0.", fixable: false })
    return source
  }
  const edits: { start: number, end: number, value: string }[] = []
  visit(program, {
    ImportDeclaration({ node }) {
      const module = modules.find(name => selected.has(name) && importedFrom(node.source.value, name))
      if (!module) return
      for (const item of node.specifiers) {
        if (item.type !== "ImportSpecifier") continue
        const name = keyName(item.imported)
        for (const row of rules) {
          if (row.kind === "removed-export" && row.module === module && row.name === name) impacts.push({ path, line: line(item), message: `${name} was removed. ${row.fix}`, fixable: false })
        }
      }
    },
    CallExpression(call) {
      const { callee, arguments: args } = call.node
      if (!selected.has("schedule") || callee.type !== "Identifier" || !importedCall(call, callee.name, "schedule", "defineSchedule")) return
      const options = args[0]
      if (options?.type !== "ObjectExpression") {
        impacts.push({ path, line: line(call.node), message: "Check the options passed to defineSchedule(). Rename handler to run.", fixable: false })
        return
      }
      for (const property of options.properties) {
        if (property.type === "SpreadElement" || !keyName(property.key, property.computed)) {
          impacts.push({ path, line: line(property), message: "Check these schedule options for a handler to rename to run.", fixable: false })
          continue
        }
        for (const row of rules) {
          if (row.kind !== "renamed-option" || row.call !== "defineSchedule" || row.from !== keyName(property.key, property.computed)) continue
          impacts.push({ path, line: line(property), message: `Rename defineSchedule() option ${row.from} to ${row.to} and review its context.`, fixable: false })
        }
      }
    },
    "MemberExpression|OptionalMemberExpression"(member: NodePath) {
      if (!selected.has("rate-limit")) return
      const { node, parent } = member
      if ((node.type !== "MemberExpression" && node.type !== "OptionalMemberExpression") || node.object.type !== "Identifier") return
      const field = keyName(node.property, node.computed)
      if (field === "allowed" && tupleIndex(member, node.object.name) === 1) {
        impacts.push({ path, line: line(node), message: "checkRateLimit() no longer returns decision.allowed. Handle RATE_LIMIT_LIMITED and RATE_LIMIT_UNAVAILABLE on the error before using the decision.", fixable: false })
      }
      if (field !== "code" || parent.type !== "BinaryExpression" || !["===", "!==", "==", "!="].includes(parent.operator)) return
      const other = parent.left === node ? parent.right : parent.left
      if (other.type !== "StringLiteral" || tupleIndex(member, node.object.name) !== 0) return
      for (const row of rules) {
        if (row.kind !== "renamed-error-code" || row.module !== "rate-limit" || row.from !== other.value) continue
        const fixable = row.to.length === 1
        impacts.push({ path, line: line(other), message: `Replace ${row.from} with ${row.to.join(" or ")}.`, fixable })
        if (fix && fixable) edits.push({ start: start(other) + 1, end: end(other) - 1, value: row.to[0]! })
      }
    },
  })
  for (const edit of edits.reverse()) source = source.slice(0, edit.start) + edit.value + source.slice(edit.end)
  return source
}

export async function updateImpact(root: string, affected: AffectedPackages, fix: boolean) {
  const impacts: UpdateImpact[] = []
  const edits: { path: string, before: string, after: string }[] = []
  if (!affected.size) return { impacts, edits }
  for (const file of listSourceFiles(root)) {
    let owner = dirname(file)
    while (owner !== root && !existsSync(join(owner, "package.json"))) owner = dirname(owner)
    const selected = affected.get(owner)
    if (!selected) continue
    const before = await readFile(file, "utf8")
    if (!modules.some(name => selected.has(name) && before.includes(`vite-hub/${name}`))) continue
    const { default: visit } = await import("@babel/traverse")
    const after = inspect(relative(root, file), before, impacts, visit, fix, selected)
    if (before !== after) edits.push({ path: file, before, after })
  }
  return { impacts, edits }
}
