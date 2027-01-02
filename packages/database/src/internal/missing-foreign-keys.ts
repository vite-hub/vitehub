/**
 * Finds the columns of new tables that are named like a link to another table of the same database, such as
 * `customer_id` beside `customers`, and have no foreign key and no reason for that in the schema source.
 *
 * It reports only tables that the source files of the app declare. A table that a package declares, or a column that the
 * app spreads from another object, has no line in the app where its author could write a reason. It does not report an id
 * whose name matches no table, such as `stripe_price_id` or `owner_id`.
 */
import { createRequire } from "node:module"

import { createPathsMatcher } from "get-tsconfig"
import { isAbsolute, normalize, resolve } from "pathe"

import { argumentExpression, objectProperties, scanSourceFile, staticString, walk } from "@vite-hub/internal/build/scan-module"
import { hostAliases, readInheritedTsconfig, resolveSourceImport } from "./source-dependencies.ts"

import type { Argument, Expression, Node, ObjectExpression, ScannedModule } from "@vite-hub/internal/build/scan-module"
import type { SnapshotEntity } from "./owned-tables.ts"

export interface MissingForeignKey {
  column: string
  file: string
  line: number
  table: string
  target: string
}

interface SchemaColumn {
  explained: boolean
  file: string
  line: number
}

const reason = /\bno foreign key\b[^\p{L}\p{N}\n]+[\p{L}\p{N}]/iu

function nameKey(name: string): string {
  return `_${(name.match(/[A-Z]?[a-z0-9]+|[A-Z]+/g) ?? []).map(word => word.toLowerCase()).join("_")}`
}

function findLinkedTable(column: string, tables: readonly string[]): string | undefined {
  const link = column.match(/^(.+?)(?:_id|Id)$/)?.[1]
  if (!link) return
  const key = nameKey(link)
  const forms = [key, `${key}s`]
  if (/(?:[sxz]|ch|sh)$/.test(key)) forms.push(`${key}es`)
  if (/[^aeiou]y$/.test(key)) forms.push(`${key.slice(0, -1)}ies`)
  return tables.find(table => forms.includes(nameKey(table)))
    ?? tables.find(table => forms.some(form => nameKey(table).endsWith(form)))
}

function collectModules(file: string, alias: Record<string, string>, matchPaths: ReturnType<typeof createPathsMatcher>, modules: Map<string, ScannedModule>, imports: WeakMap<Node, ScannedModule>): void {
  if (modules.has(file) || file.includes("/node_modules/") || !/\.[cm]?[jt]sx?$/.test(file)) return
  const module = scanSourceFile(file)
  modules.set(file, module)
  for (const statement of module.program.body) {
    if (statement.type !== "ImportDeclaration" && statement.type !== "ExportNamedDeclaration" && statement.type !== "ExportAllDeclaration") continue
    const specifier = statement.source?.value
    if (!specifier) continue
    const prefix = Object.keys(alias).find(name => specifier === name || specifier.startsWith(`${name}/`))
    const paths = prefix ? [alias[prefix] + specifier.slice(prefix.length)] : specifier.startsWith(".") || isAbsolute(specifier) ? [specifier] : matchPaths?.(specifier) ?? []
    for (const path of paths) {
      const imported = resolveSourceImport(path, file, createRequire(file))
      if (!imported) continue
      collectModules(normalize(imported), alias, matchPaths, modules, imports)
      const dependency = modules.get(normalize(imported))
      if (dependency) imports.set(statement, dependency)
      break
    }
  }
}

type Constants = ReadonlyMap<string, Expression>

function memberKey(value: Expression | undefined) {
  if (value?.type !== "MemberExpression" || value.object.type !== "Identifier") return
  const name = value.computed ? staticString(value.property) : value.property.type === "Identifier" ? value.property.name : undefined
  if (name !== undefined) return { namespace: value.object.name, name }
}

function localValue(argument: Argument | undefined, constants: Constants): Expression | undefined {
  const value = argumentExpression(argument)
  const member = memberKey(value)
  if (member && !constants.has(member.namespace)) return constants.get(`${member.namespace}.${member.name}`) ?? value
  return value?.type === "Identifier" ? constants.get(value.name) : value
}

function columnsObject(argument: Argument | undefined, constants: Constants): ObjectExpression | undefined {
  const value = localValue(argument, constants)
  const columns = value?.type === "ArrowFunctionExpression" && value.body.type !== "BlockStatement" ? localValue(value.body, constants) : value
  return columns?.type === "ObjectExpression" ? columns : undefined
}

function columnName(value: Expression | undefined, constants: Constants, owners: WeakMap<Node, { values: Constants }>): string | undefined {
  const seen = new Set<Expression>()
  let call = value
  while (call?.type === "CallExpression" && !seen.has(call)) {
    seen.add(call)
    constants = owners.get(call)?.values ?? constants
    if (call.callee.type !== "MemberExpression") break
    const receiver = localValue(call.callee.object, constants)
    if (receiver?.type !== "CallExpression") break
    call = receiver
  }
  return call?.type === "CallExpression" ? staticString(localValue(call.arguments[0], constants)) : undefined
}

type Factory = Extract<Node, { params: unknown, body: unknown, async: boolean }>

const tableBuilders = ["table", "pgTable", "sqliteTable"]

function exportedValues(module: ScannedModule, bindings?: Constants) {
  const values = new Map(bindings)
  const exported = new Map<string, Expression>()
  for (const statement of module.program.body) {
    if (statement.type === "ImportDeclaration") {
      for (const specifier of statement.specifiers) {
        if (specifier.type === "ImportSpecifier" && specifier.imported.type === "Identifier" && tableBuilders.includes(specifier.imported.name)) {
          values.set(specifier.local.name, specifier.imported)
        }
      }
    }
    if (statement.type === "ExportNamedDeclaration" && statement.source) {
      for (const { local, exported: name } of statement.specifiers) {
        if (local.type === "Identifier" && name.type === "Identifier" && tableBuilders.includes(local.name)) exported.set(name.name, local)
      }
    }
    const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement
    if (declaration?.type === "FunctionDeclaration" && declaration.id) {
      values.set(declaration.id.name, declaration)
      if (statement.type === "ExportNamedDeclaration") exported.set(declaration.id.name, declaration)
    }
    if (declaration?.type !== "VariableDeclaration" || declaration.kind !== "const") continue
    for (const { id, init } of declaration.declarations) {
      if (id.type !== "Identifier" || !init) continue
      const value = localValue(init, values)
      if (!value) continue
      values.set(id.name, value)
      if (statement.type === "ExportNamedDeclaration") exported.set(id.name, value)
    }
  }
  for (const statement of module.program.body) {
    if (statement.type === "ExportDefaultDeclaration") {
      const value = statement.declaration
      if (value.type === "ObjectExpression" || value.type === "FunctionDeclaration" || value.type === "FunctionExpression" || value.type === "ArrowFunctionExpression") exported.set("default", value)
      if (value.type === "Identifier" && values.has(value.name)) exported.set("default", values.get(value.name)!)
    }
    if (statement.type !== "ExportNamedDeclaration" || statement.source) continue
    for (const { local, exported: name } of statement.specifiers) {
      if (local.type !== "Identifier" || name.type !== "Identifier") continue
      const value = values.get(local.name)
      if (value) exported.set(name.name, value)
    }
  }
  return { exported, values }
}

function importedName(specifier: Extract<Node, { type: "ImportDefaultSpecifier" | "ImportSpecifier" }>) {
  return specifier.type === "ImportDefaultSpecifier" ? "default" : specifier.imported.type === "Identifier" ? specifier.imported.name : specifier.imported.value
}

function resolveExport(module: ScannedModule, name: string, imports: WeakMap<Node, ScannedModule>, seen = new Set<ScannedModule>()): { module: ScannedModule, value: Expression, values: Constants } | undefined {
  if (seen.has(module)) return
  seen.add(module)
  const { exported, values } = exportedValues(module)
  const value = exported.get(name)
  if (value) return { module, value, values }
  for (const statement of module.program.body) {
    const dependency = imports.get(statement)
    if (!dependency) continue
    if (statement.type === "ExportNamedDeclaration") {
      const match = statement.specifiers.find(item => item.exported.type === "Identifier" && item.exported.name === name)
      if (match?.local.type === "Identifier") return resolveExport(dependency, match.local.name, imports, seen)
    }
  }
  for (const statement of module.program.body) {
    const local = statement.type === "ExportDefaultDeclaration" && name === "default" ? statement.declaration
      : statement.type === "ExportNamedDeclaration" && !statement.source
        ? statement.specifiers.find(item => item.exported.type === "Identifier" && item.exported.name === name)?.local
        : undefined
    if (local?.type !== "Identifier") continue
    for (const entry of module.program.body) {
      if (entry.type !== "ImportDeclaration") continue
      const dependency = imports.get(entry)
      const specifier = entry.specifiers.find(item => item.local.name === local.name)
      if (!dependency || !specifier || specifier.type === "ImportNamespaceSpecifier") continue
      return resolveExport(dependency, importedName(specifier), imports, seen)
    }
  }
  if (name === "default") return
  for (const statement of module.program.body) {
    if (statement.type !== "ExportAllDeclaration" || statement.exported) continue
    const dependency = imports.get(statement)
    const result = dependency && resolveExport(dependency, name, imports, seen)
    if (result) return result
  }
}

function readSchemaColumns(modules: Iterable<ScannedModule>, imports: WeakMap<Node, ScannedModule>) {
  const columns = new Map<string, SchemaColumn>()
  const inferred = new Map<string, SchemaColumn | undefined>()
  const owners = new WeakMap<Node, { module: ScannedModule, values: Constants }>()
  const contexts = new Map<ScannedModule, { imported: Constants, tableNames: Set<string>, values: Constants }>()
  const sources = new Map<Expression, ScannedModule>()
  for (const module of modules) {
    const { program } = module
    const imported = new Map<string, Expression>()
    const namespaces = new Map<string, ScannedModule>()
    const tableNames = new Set(tableBuilders)
    for (const statement of program.body) {
      if (statement.type !== "ImportDeclaration") continue
      const dependency = imports.get(statement)
      for (const specifier of statement.specifiers) {
        if (specifier.type === "ImportNamespaceSpecifier") {
          if (dependency) namespaces.set(specifier.local.name, dependency)
          continue
        }
        const name = importedName(specifier)
        if (tableNames.has(name)) tableNames.add(specifier.local.name)
        const binding = dependency && resolveExport(dependency, name, imports)
        if (!binding) continue
        imported.set(specifier.local.name, binding.value)
        sources.set(binding.value, binding.module)
      }
    }
    if (namespaces.size) {
      walk(program, (node) => {
        if (node.type !== "MemberExpression") return
        const member = memberKey(node)
        if (!member) return
        const dependency = namespaces.get(member.namespace)
        if (!dependency) return
        const binding = resolveExport(dependency, member.name, imports)
        if (!binding) return
        imported.set(`${member.namespace}.${member.name}`, binding.value)
        sources.set(binding.value, binding.module)
      })
    }
    contexts.set(module, { imported, tableNames, values: exportedValues(module, imported).values })
  }
  for (const [value, module] of sources) owners.set(value, { module, values: contexts.get(module)!.values })
  for (const [module, { imported }] of contexts) {
    const active = new Set<Factory>()
    const visit = (root: Node, bindings: Constants, factories: ReadonlyMap<string, Factory>, origin: ScannedModule) => {
      const { tableNames } = contexts.get(origin)!
      const scopes = new WeakMap<Node, { constants: Constants, functions: ReadonlyMap<string, Factory> }>()
      walk(root, (node, parent) => {
        const scope = parent && scopes.get(parent)
        let constants = scope?.constants ?? bindings
        let functions = scope?.functions ?? factories
        if (node.type === "Program" || node.type === "BlockStatement") {
          const values = new Map(constants)
          const local = new Map(functions)
          for (const statement of node.body) {
            const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement
            if (declaration?.type === "FunctionDeclaration" && declaration.id) local.set(declaration.id.name, declaration)
            if (declaration?.type !== "VariableDeclaration") continue
            for (const { id, init } of declaration.declarations) {
              if (id.type !== "Identifier") continue
              const builder = init?.type === "Identifier" && tableNames.has(init.name) ? init : undefined
              const value = declaration.kind === "const" ? localValue(init ?? undefined, values) ?? builder : undefined
              if (value) values.set(id.name, value)
              else values.delete(id.name)
              if (value?.type === "ArrowFunctionExpression" || value?.type === "FunctionExpression") local.set(id.name, value)
              else local.delete(id.name)
            }
          }
          constants = values
          functions = local
        }
        scopes.set(node, { constants, functions })
        if (node.type === "FunctionDeclaration" || node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression") {
          const values = new Map(constants)
          for (const param of node.params) if (param.type === "Identifier") values.delete(param.name)
          scopes.set(node, { constants: values, functions })
        }
        if (node.type !== "CallExpression") return
        const candidate = node.callee.type === "Identifier" || node.callee.type === "MemberExpression" ? localValue(node.callee, constants) : undefined
        const factory = candidate?.type === "ArrowFunctionExpression" || candidate?.type === "FunctionExpression" || candidate?.type === "FunctionDeclaration"
          ? candidate
          : node.callee.type === "Identifier" && functions.get(node.callee.name)
        if (factory && factory.body && factory.params.length && !active.has(factory)) {
          const definition = owners.get(factory)
          const values = new Map(definition?.values ?? constants)
          for (const [index, param] of factory.params.entries()) {
            if (param.type !== "Identifier") continue
            const value = localValue(node.arguments[index], constants)
            if (value) {
              values.set(param.name, value)
              if (value.type === "ObjectExpression" && !owners.has(value)) owners.set(value, { module: origin, values: constants })
            }
            else values.delete(param.name)
          }
          active.add(factory)
          visit(factory.body, values, definition ? new Map() : functions, definition?.module ?? origin)
          active.delete(factory)
        }
        const resolved = candidate?.type === "Identifier" || candidate?.type === "MemberExpression" ? candidate : node.callee
        const callee = resolved.type === "MemberExpression" ? resolved.property : resolved
        if (callee.type !== "Identifier" || !tableNames.has(callee.name)) return
        const table = staticString(localValue(node.arguments[0], constants))
        const object = table === undefined ? undefined : columnsObject(node.arguments[1], constants)
        if (!object) return
        const receiver = resolved.type === "MemberExpression" ? localValue(resolved.object, constants) : undefined
        const schema = receiver?.type === "CallExpression" && callee.name === "table"
          ? staticString(localValue(receiver.arguments[0], owners.get(receiver)?.values ?? constants)) ?? "public"
          : "public"
        const owner = owners.get(object)
        const { comments, source, file } = owner?.module ?? origin
        let previousEnd = object.start
        const properties = objectProperties(object)
        for (const [index, property] of properties.entries()) {
          const { end, start } = property.node
          const next = properties[index + 1]?.node.start ?? object.end
          const explained = comments.some(comment => comment.start >= previousEnd && comment.end <= next
            && (comment.start >= start ? !source.slice(end, comment.start).includes("\n") : index === 0 || source.slice(previousEnd, comment.start).includes("\n"))
            && reason.test(source.slice(comment.start, comment.end)))
          previousEnd = end
          const bindings = owner?.values ?? constants
          const builder = localValue(property.value, bindings)
          const explicit = columnName(builder, bindings, owners)
          const name = explicit ?? property.key
          if (!name) continue
          const column = { explained, file, line: source.slice(0, start).split("\n").length }
          columns.set(JSON.stringify([schema, table, name]), column)
          if (explicit === undefined) {
            const key = JSON.stringify([schema, table, nameKey(name)])
            inferred.set(key, inferred.has(key) ? undefined : column)
          }
        }
      })
    }
    visit(module.program, imported, new Map(), module)
  }
  return { columns, inferred }
}

/** Lists the unexplained links of `newTables`. `ddl` is the full snapshot, and `schemaFiles` are the Definition files. */
export function findMissingForeignKeys({ alias = {}, configDir, ddl, newTables, schemaFiles }: {
  alias?: Record<string, string>
  configDir: string
  ddl: readonly SnapshotEntity[]
  newTables: readonly { schema: string, table: string }[]
  schemaFiles: readonly string[]
}): MissingForeignKey[] {
  const tables = ddl.flatMap(entity => entity.entityType === "tables" && entity.name ? [entity.name] : [])
  const answered = new Set(ddl
    .filter(entity => entity.entityType === "fks" || (entity.entityType === "pks" && entity.columns?.length === 1))
    .flatMap(entity => (entity.columns ?? []).map(column => JSON.stringify([entity.schema || "public", entity.table, column]))))
  const links = ddl.flatMap(({ entityType, name, table, schema: namespace }) => {
    const schema = namespace || "public"
    if (entityType !== "columns" || !name || !table || answered.has(JSON.stringify([schema, table, name]))) return []
    if (!newTables.some(created => created.schema === schema && created.table === table)) return []
    const target = findLinkedTable(name, tables.filter(candidate => candidate !== table))
    return target ? [{ column: name, table, target, schema }] : []
  })
  if (!links.length) return []
  const imports = new WeakMap<Node, ScannedModule>()
  const modules = new Map<string, ScannedModule>()
  const config = readInheritedTsconfig(configDir)
  const matchPaths = config && createPathsMatcher(config)
  const aliases = Object.fromEntries(hostAliases(alias))
  for (const file of schemaFiles) collectModules(normalize(resolve(file)), aliases, matchPaths, modules, imports)
  const { columns, inferred } = readSchemaColumns(modules.values(), imports)
  return links.flatMap(({ schema, ...link }) => {
    const column = columns.get(JSON.stringify([schema, link.table, link.column]))
      ?? inferred.get(JSON.stringify([schema, link.table, nameKey(link.column)]))
    return column && !column.explained ? [{ ...link, file: column.file, line: column.line }] : []
  })
}
