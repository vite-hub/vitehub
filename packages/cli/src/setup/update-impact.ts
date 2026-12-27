import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"

import { keyName, line, parseProgram } from "@vite-hub/internal/ast"
import { listMatchingFiles } from "@vite-hub/internal/definition-catalog"
import { renames } from "@vite-hub/internal/renames"
import { dirname, join, relative } from "pathe"
import semver from "semver"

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

const packageNames = ["vite-hub", ...modules.map(module => `@vite-hub/${module}`)]

export type AffectedPackages = Map<string, Map<string, boolean>>

export async function crossesRelease(root: string, name: string, specifier: string | undefined, target: string | undefined, installedVersions?: Map<string, string | null>): Promise<boolean> {
  if (!packageNames.includes(name) || !specifier || !target || semver.lt(target, version)) return false
  const range = semver.validRange(specifier)
  const tag = specifier === "latest" || specifier === "next"
  if (!range && !tag) return false
  const from = range ? semver.minVersion(range) : null
  if (from && !semver.lt(from, version)) return false
  const require = createRequire(join(root, "package.json"))
  for (const folder of require.resolve.paths(name) ?? []) {
    const file = join(folder, name, "package.json")
    let installed: string | null | undefined = installedVersions?.get(file)
    if (installed === undefined) {
      if (!existsSync(file)) {
        installedVersions?.set(file, null)
        continue
      }
      const parsed: unknown = JSON.parse(await readFile(file, "utf8")).version
      installed = typeof parsed === "string" ? parsed : ""
      installedVersions?.set(file, installed)
    }
    if (installed === null) continue
    if (installed && semver.valid(installed) && (tag || (range && semver.satisfies(installed, range)))) {
      return semver.lt(installed, version)
    }
    break
  }
  return from !== null
}

function moduleFor(source: string, selected: Set<string>) {
  return modules.find(module => (source === `vite-hub/${module}` && selected.has("vite-hub"))
    || (source === `@vite-hub/${module}` && selected.has(source)))
}

function importedCall(path: NodePath, name: string, module: string, symbol: string, selected: Set<string>) {
  const imported = path.scope.getBinding(name)?.path
  return imported?.isImportSpecifier() && keyName(imported.node.imported) === symbol
    && imported.parentPath.isImportDeclaration() && moduleFor(imported.parentPath.node.source.value, selected) === module
}

function tupleIndex(path: NodePath, name: string, selected: Set<string>) {
  const binding = path.scope.getBinding(name)
  if (!binding?.constant || !binding.path.isVariableDeclarator()) return
  const { id, init } = binding.path.node
  if (id.type !== "ArrayPattern" || init?.type !== "AwaitExpression") return
  const call = init.argument
  if (call.type !== "CallExpression" || call.callee.type !== "Identifier") return
  if (!importedCall(binding.path, call.callee.name, "rate-limit", "checkRateLimit", selected)) return
  return id.elements.indexOf(binding.identifier)
}

function inspect(path: string, source: string, impacts: UpdateImpact[], visit: typeof traverse, selected: Set<string>) {
  let program: ReturnType<typeof parseProgram>
  try {
    program = parseProgram(source, { jsx: path.endsWith("x"), typescript: /\.[cm]?tsx?$/u.test(path) })
  }
  catch {
    impacts.push({ path, line: 1, message: "Could not parse this file. Review its ViteHub calls for 0.11.0.", fixable: false })
    return
  }
  visit(program, {
    ImportDeclaration({ node }) {
      const module = moduleFor(node.source.value, selected)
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
      if (callee.type !== "Identifier" || !importedCall(call, callee.name, "schedule", "defineSchedule", selected)) return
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
      const { node, parent } = member
      if ((node.type !== "MemberExpression" && node.type !== "OptionalMemberExpression") || node.object.type !== "Identifier") return
      const field = keyName(node.property, node.computed)
      if (field === "allowed" && tupleIndex(member, node.object.name, selected) === 1) {
        impacts.push({ path, line: line(node), message: "checkRateLimit() no longer returns decision.allowed. Handle RATE_LIMIT_LIMITED and RATE_LIMIT_UNAVAILABLE on the error before using the decision.", fixable: false })
      }
      if (field !== "code" || parent.type !== "BinaryExpression" || !["===", "!==", "==", "!="].includes(parent.operator)) return
      const other = parent.left === node ? parent.right : parent.left
      if (other.type !== "StringLiteral" || tupleIndex(member, node.object.name, selected) !== 0) return
      for (const row of rules) {
        if (row.kind !== "renamed-error-code" || row.module !== "rate-limit" || row.from !== other.value) continue
        impacts.push({ path, line: line(other), message: `${row.from} is now covered by ${row.to.join(" or ")}. Review this branch: the new code also matches other failures.`, fixable: false })
      }
    },
  })
}

function selectedPackages(root: string, directory: string, affected: AffectedPackages): Set<string> {
  return new Set(packageNames.filter((name) => {
    for (let folder = directory; ; folder = dirname(folder)) {
      const crosses = affected.get(folder)?.get(name)
      if (crosses !== undefined) return crosses
      if (folder === root || folder === dirname(folder) || existsSync(join(folder, "node_modules", name, "package.json"))) return false
    }
  }))
}

export async function updateImpact(root: string, affected: AffectedPackages): Promise<UpdateImpact[]> {
  const impacts: UpdateImpact[] = []
  if (![...affected.values()].some(packages => [...packages.values()].includes(true))) return impacts
  const selectedByDirectory = new Map<string, Set<string>>()
  for (const file of listMatchingFiles(root, name => /\.[cm]?[jt]sx?$/iu.test(name) && !/\.d\.[cm]?[jt]sx?$/iu.test(name))) {
    const directory = dirname(file)
    const selected = selectedByDirectory.get(directory) ?? selectedPackages(root, directory, affected)
    selectedByDirectory.set(directory, selected)
    if (!selected.size) continue
    const before = await readFile(file, "utf8")
    if (!modules.some(name => [`vite-hub/${name}`, `@vite-hub/${name}`].some(source => moduleFor(source, selected) && before.includes(source)))) continue
    const { default: visit } = await import("@babel/traverse")
    inspect(relative(root, file), before, impacts, visit, selected)
  }
  return impacts
}
