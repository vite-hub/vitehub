import traverse from "@babel/traverse"
import { end, keyName, line, listItemRemoval, quoteString, start } from "@vite-hub/internal/ast"

import type { NodePath } from "@babel/traverse"
import type { File, Identifier, ImportSpecifier, Node } from "@babel/types"
import type { CodeStyle } from "@vite-hub/internal/ast"
import type MagicString from "magic-string"

export type HubCasing = "camelCase" | "snake_case"

const coreModules = {
  "drizzle-orm/pg-core": { creators: new Set(["pgTableCreator"]), members: new Map([["pgTable", "table"], ["pgView", "view"], ["pgMaterializedView", "materializedView"], ["pgSchema", "schema"]]) },
  "drizzle-orm/sqlite-core": { creators: new Set(["sqliteTableCreator"]), members: new Map([["sqliteTable", "table"], ["sqliteView", "view"], ["view", "view"]]) },
}

function coreModule(source: string) {
  if (source === "drizzle-orm/pg-core" || source === "drizzle-orm/sqlite-core") return coreModules[source]
}

export function isHubCasing(value: string | undefined): value is HubCasing {
  return value === "snake_case" || value === "camelCase"
}

function addCreatorCasing(path: NodePath, output: MagicString, casing: HubCasing, style: CodeStyle): boolean {
  const call = path.parent
  if ((call.type !== "CallExpression" && call.type !== "OptionalCallExpression") || call.callee !== path.node) return false
  if (call.arguments.length === 2 && call.arguments.every(argument => argument.type !== "SpreadElement")) return true
  const argument = call.arguments[0]
  if (call.arguments.length !== 1 || !argument || argument.type === "SpreadElement") return false
  output.appendLeft(end(argument), `, ${quoteString(casing, style)}`)
  return true
}

function columnName(words: string[], casing: HubCasing): string {
  if (casing === "snake_case") return words.join("_").toLowerCase()
  return words.map((word, index) => index ? word[0]!.toUpperCase() + word.slice(1) : word.toLowerCase()).join("")
}

function legacyColumnName(key: string, casing: HubCasing): string | undefined {
  if (!/\P{ASCII}/u.test(key)) return
  const input = key.replace(/['\u2019]/g, "")
  const legacy = columnName(input.match(/[\da-z]+|[A-Z]+(?![a-z])|[A-Z][\da-z]+/g) ?? [], casing)
  const current = columnName(input.match(/[\d\p{Ll}\p{Lo}]+|\p{Lu}+(?![\p{Ll}\p{Lo}])|\p{Lu}[\d\p{Ll}\p{Lo}]+/gu) ?? [], casing)
  if (legacy !== current) return legacy
}

/** Moves database casing to Drizzle 1.0 builders and lists the references and column keys to check by hand. */
export function rewriteTableCasing(code: string, program: File, output: MagicString, casing: HubCasing, style: CodeStyle) {
  const helper = casing === "camelCase" ? "camelCase" : "snakeCase"
  const unhandled = new Set<number>()
  const columns = new Map<number, Map<string, string>>()
  const imports = new Map<string, NodePath<ImportSpecifier>[]>()
  const rewrites = new Map<string, { path: NodePath<Identifier>, member: string }[]>()
  const removed = new Set<ImportSpecifier>()
  const identifiers = new Set<string>()
  let changed = false
  const report = (node: Node) => unhandled.add(line(node))

  traverse(program, {
    Identifier: path => { identifiers.add(path.node.name) },
    ObjectProperty(path) {
      if (!path.parentPath.isObjectExpression()) return
      const key = keyName(path.node.key, path.node.computed)
      const legacy = key === undefined ? undefined : legacyColumnName(key, casing)
      if (key === undefined || legacy === undefined) return
      const at = line(path.node.key)
      const names = columns.get(at) ?? new Map<string, string>()
      names.set(key, legacy)
      columns.set(at, names)
    },
    ExportAllDeclaration(path) {
      if (path.node.exportKind !== "type" && coreModule(path.node.source.value)) report(path.node)
    },
    ExportNamedDeclaration(path) {
      const { source, specifiers, exportKind } = path.node
      const core = source && coreModule(source.value)
      if (!core || exportKind === "type") return
      for (const specifier of specifiers) {
        if (specifier.type === "ExportNamespaceSpecifier") {
          report(specifier)
          continue
        }
        if (specifier.type !== "ExportSpecifier" || specifier.exportKind === "type") continue
        const imported = keyName(specifier.local)
        if (imported !== undefined && (core.members.has(imported) || core.creators.has(imported))) report(specifier)
      }
    },
    ImportDeclaration(path) {
      const source = path.node.source.value
      const core = coreModule(source)
      if (!core || path.node.importKind === "type") return
      for (const specifier of path.get("specifiers")) {
        const refs = path.scope.getBinding(specifier.node.local.name)?.referencePaths ?? []
        if (specifier.isImportNamespaceSpecifier()) {
          for (const ref of refs) {
            const access = ref.parentPath
            if (!(access?.isMemberExpression() || access?.isOptionalMemberExpression()) || access.node.object !== ref.node) {
              report(ref.node)
              continue
            }
            const property = keyName(access.node.property, access.node.computed)
            const member = property === undefined ? undefined : core.members.get(property)
            if (property === undefined || (access.node.computed && (member || core.creators.has(property)))) report(access.node)
            else if (member) {
              output.overwrite(start(access.node.property), end(access.node.property), `${helper}.${member}`)
              changed = true
            }
            else if (core.creators.has(property)) {
              if (addCreatorCasing(access, output, casing, style)) changed = true
              else report(access.node)
            }
          }
        }
        if (!specifier.isImportSpecifier() || specifier.node.importKind === "type") continue
        const imported = keyName(specifier.node.imported)!
        if (imported === helper) {
          const candidates = imports.get(source) ?? []
          candidates.push(specifier)
          imports.set(source, candidates)
        }
        if (core.creators.has(imported)) {
          for (const ref of refs) {
            if (addCreatorCasing(ref, output, casing, style)) changed = true
            else report(ref.node)
          }
          continue
        }
        const member = core.members.get(imported)
        if (!member || refs.length === 0) continue
        const sites = rewrites.get(source) ?? []
        let keep = false
        for (const ref of refs) {
          if (ref.isIdentifier() && !ref.parentPath?.isExportSpecifier()) sites.push({ path: ref, member })
          else {
            report(ref.node)
            keep = true
          }
        }
        if (!keep) removed.add(specifier.node)
        rewrites.set(source, sites)
      }
    },
  })

  const newHelpers = new Map<string, string>()
  for (const [source, sites] of rewrites) {
    if (!sites.length) continue
    const existing = imports.get(source)?.find(candidate => sites.every(({ path }) => path.scope.getBinding(candidate.node.local.name)?.path.node === candidate.node))
    let local = existing?.node.local.name ?? helper
    if (!existing) {
      const alias = `drizzle${helper[0]!.toUpperCase()}${helper.slice(1)}`
      if (identifiers.has(local)) local = alias
      for (let suffix = 2; identifiers.has(local); suffix++) local = `${alias}${suffix}`
      identifiers.add(local)
      newHelpers.set(source, local === helper ? helper : `${helper} as ${local}`)
    }
    for (const { path, member } of sites) {
      const shorthand = path.parentPath?.isObjectProperty() && path.parentPath.node.shorthand
      output.overwrite(start(path.node), end(path.node), `${shorthand ? `${path.node.name}: ` : ""}${local}.${member}`)
    }
    changed = true
  }

  for (const declaration of program.program.body) {
    if (declaration.type !== "ImportDeclaration") continue
    const removable = declaration.specifiers.filter((specifier): specifier is ImportSpecifier => specifier.type === "ImportSpecifier" && removed.has(specifier))
    if (!removable.length) continue
    const replacement = newHelpers.get(declaration.source.value)
    if (replacement) {
      const first = removable.shift()!
      output.overwrite(start(first), end(first), replacement)
      newHelpers.delete(declaration.source.value)
    }
    if (removable.length === declaration.specifiers.length) {
      const after = /^(?:\r?\n)/.exec(code.slice(end(declaration)))?.[0].length ?? 0
      output.remove(start(declaration), end(declaration) + after)
    }
    else {
      for (const specifier of removable) output.remove(...listItemRemoval(code, specifier))
    }
  }
  for (const [source, specifier] of newHelpers) {
    const declaration = program.program.body.find(node => node.type === "ImportDeclaration" && node.source.value === source)!
    output.appendLeft(start(declaration), `import { ${specifier} } from ${quoteString(source, style)}${style.semicolons ? ";" : ""}\n`)
  }

  return { unhandled: [...unhandled].sort((a, b) => a - b), columns: changed ? columns : new Map<number, Map<string, string>>() }
}
