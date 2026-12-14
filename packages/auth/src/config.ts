/*
 * Resolves the active Auth Definition and extensions without running app code.
 * Supplies the resolved configuration to the Vite and Nuxt integrations.
 */
import { existsSync, readFileSync, statSync } from "node:fs"
import { dirname, relative, resolve } from "node:path"

import { defaultExportExpression, dynamic, nodeText, objectProperties, scanModule, staticString, staticValue, unwrapExpression, walk } from "@vite-hub/internal/build/scan-module"

import { relativeDefinitionFile } from "@vite-hub/internal/inspect"
import type { CallExpression, Expression, Node, ObjectExpression, ScannedModule } from "@vite-hub/internal/build/scan-module"

import { assertAuthPages } from "./access-pages.ts"
import { accessRouteSyntaxError } from "./application-path.ts"
import { discoverAuthAbilities, discoverAuthExtensions, discoverLayerAuthDefinitions, discoverProjectAuthDefinition } from "./discovery.ts"
import { assertUniquePluginIds, authCoreModels, authExtensionKeys, differentFieldAttributes, effectiveFieldAttributes, mergeFieldDeclarations } from "./extension.ts"
import { normalizeAuthBasePath } from "./shared.ts"

import type {
  AuthOptions,
  AuthSourceSummary,
  ResolvedAuthAccessRoute,
  ResolvedAuthViteConfig,
} from "./types.ts"
import { authErrorDiagnostics } from "./error-diagnostics.ts"
import { hasObjectProperty, objectLiteral, readAdditionalField, readAuthAdditionalFields, readObjectEntries, readObjectPropertyValue, readStaticBooleanLiteral } from "./config-fields.ts"
import { assertAuthDatabaseIdStrategy, authDatabasePlacementError } from "./database-options.ts"
import { authSqlName, resolveAuthTableSpecs } from "./table-specs.ts"

import type { AuthSchemaOptions, AuthSchemaPlugin, AuthTableField } from "./table-specs.ts"

type PluginFactory = Exclude<AuthSchemaPlugin, `organization.${string}`> | "organization"

interface AuthSourceParts {
  file: string
  body: ObjectExpression
  pluginCalls: string[]
  plugins: Array<{ id: string, schemas: AuthSchemaPlugin[] }>
  pluginFields: PluginSchemaFields[]
}

interface DefinitionObjectBody extends AuthSourceParts {
  callback: boolean
  authDatabase: ReadonlySet<string>
}

interface AuthExtensionParts extends AuthSourceParts {
  additionalFields: AuthSchemaOptions["additionalFields"]
}

interface PluginSchemaFields {
  plugin: string
  file: string
  models: Array<{ model: string, columns: Array<{ field: string, declaration?: ObjectExpression }> }>
}

type LayerRootsByAlias = Readonly<Record<string, string>>

interface ScanContext {
  layers: LayerRootsByAlias
  rootDir: string
  ownsTables?: boolean
}
const authDatabaseModules: ReadonlySet<string> = new Set(["@vite-hub/auth/database", "vite-hub/auth/database"])

function readAuthDatabaseImports(module: ScannedModule): Set<string> {
  const names = new Set<string>()
  for (const statement of module.program.body) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type" || !authDatabaseModules.has(statement.source.value)) continue
    for (const specifier of statement.specifiers) {
      if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") continue
      const imported = specifier.imported.type === "Identifier" ? specifier.imported.name : specifier.imported.value
      if (imported === "authDatabase") names.add(specifier.local.name)
    }
  }
  return names
}

const authSchemaPluginImports: Readonly<Record<string, Readonly<Record<string, PluginFactory>>>> = {
  "better-auth/plugins": { admin: "admin", anonymous: "anonymous", lastLoginMethod: "lastLoginMethod", organization: "organization", phoneNumber: "phoneNumber", twoFactor: "twoFactor", username: "username" },
  "@better-auth/api-key": { apiKey: "apiKey" },
  "@better-auth/stripe": { stripe: "stripe" },
}

function pluginFactoriesOf(source: string): Readonly<Record<string, PluginFactory>> | undefined {
  return authSchemaPluginImports[source.startsWith("better-auth/plugins/") ? "better-auth/plugins" : source]
}

const viteExtensions = [".mjs", ".js", ".mts", ".ts", ".jsx", ".tsx", ".json"]
const typeScriptSources: Readonly<Record<string, readonly string[]>> = { ".js": [".ts", ".tsx"], ".jsx": [".tsx"], ".mjs": [".mts"], ".cjs": [".cts"] }

const isFile = (file: string): boolean => existsSync(file) && statSync(file).isFile()

function resolveLocalModule(importer: string, specifier: string): string | undefined {
  const path = resolve(dirname(importer), specifier)
  if (isFile(path)) return path
  const extension = Object.keys(typeScriptSources).find(item => path.endsWith(item))
  const candidates = [
    ...extension ? typeScriptSources[extension]!.map(item => path.slice(0, -extension.length) + item) : [],
    ...viteExtensions.map(item => path + item),
    ...viteExtensions.map(item => resolve(path, `index${item}`)),
  ]
  return candidates.find(isFile)
}

const nameOf = (node: { type: string, name?: string, value?: unknown }): string => node.type === "Identifier" ? node.name! : String(node.value)

function staticMemberName(member: Extract<Node, { type: "MemberExpression" }>): string | undefined {
  return member.computed ? staticString(member.property as Expression) : member.property.type === "Identifier" ? member.property.name : undefined
}

interface ModuleBindings {
  declarations: Map<string, Node[]>
  imports: Map<string, { file: string, imported: string }>
  exports: Map<string, { local: string } | { file: string, imported: string } | { plugin: PluginFactory | undefined }>
  exportAll: string[]
  exportAllFactories: Array<Readonly<Record<string, PluginFactory>>>
  pluginFactories: Map<string, PluginFactory>
  pluginNamespaces: Map<string, Readonly<Record<string, PluginFactory>>>
}

function addBoundNames(pattern: Node, names: string[]): void {
  walk(pattern, (node) => {
    if (node.type === "Identifier") names.push(node.name)
    if (node.type === "AssignmentPattern") {
      addBoundNames(node.left, names)
      return false
    }
  })
}

function readModuleBindings(module: ScannedModule, layers: LayerRootsByAlias): ModuleBindings {
  const bindings: ModuleBindings = { declarations: new Map(), imports: new Map(), exports: new Map(), exportAll: [], exportAllFactories: [], pluginFactories: new Map(), pluginNamespaces: new Map() }
  const localFile = (specifier: string) => {
    if (specifier.startsWith("./") || specifier.startsWith("../")) return resolveLocalModule(module.file, specifier)
    const alias = Object.keys(layers).find(name => specifier === name || specifier.startsWith(`${name}/`))
    return alias ? resolveLocalModule(module.file, resolve(layers[alias]!, specifier.slice(alias.length + 1))) : undefined
  }
  const declare = (name: string, node: Node) => bindings.declarations.set(name, [...bindings.declarations.get(name) ?? [], node])
  const readDeclaration = (declaration: Node, exported: boolean) => {
    const names: string[] = []
    if ((declaration.type === "FunctionDeclaration" || declaration.type === "ClassDeclaration") && declaration.id) names.push(declaration.id.name)
    if (declaration.type === "VariableDeclaration") {
      for (const declarator of declaration.declarations) {
        const bound: string[] = []
        addBoundNames(declarator.id, bound)
        for (const name of bound) declare(name, declarator)
        names.push(...bound)
      }
    }
    else for (const name of names) declare(name, declaration)
    if (exported) for (const name of names) bindings.exports.set(name, { local: name })
  }
  for (const statement of module.program.body) {
    if (statement.type === "ImportDeclaration") {
      if (statement.importKind === "type") continue
      const source = statement.source.value
      const factories = pluginFactoriesOf(source)
      const file = localFile(source)
      for (const specifier of statement.specifiers) {
        if (specifier.type === "ImportSpecifier" && specifier.importKind === "type") continue
        const imported = specifier.type === "ImportSpecifier" ? nameOf(specifier.imported) : specifier.type === "ImportDefaultSpecifier" ? "default" : "*"
        if (factories && imported === "*") bindings.pluginNamespaces.set(specifier.local.name, factories)
        if (factories && Object.hasOwn(factories, imported)) bindings.pluginFactories.set(specifier.local.name, factories[imported]!)
        if (file) bindings.imports.set(specifier.local.name, { file, imported })
      }
    }
    else if (statement.type === "ExportNamedDeclaration") {
      if (statement.exportKind === "type") continue
      if (statement.declaration) readDeclaration(statement.declaration, true)
      const file = statement.source ? localFile(statement.source.value) : undefined
      const factories = statement.source ? pluginFactoriesOf(statement.source.value) : undefined
      for (const specifier of statement.specifiers) {
        if (specifier.exportKind === "type") continue
        const local = nameOf(specifier.local)
        if (statement.source) {
          if (file) bindings.exports.set(nameOf(specifier.exported), { file, imported: local })
          else bindings.exports.set(nameOf(specifier.exported), { plugin: factories && Object.hasOwn(factories, local) ? factories[local] : undefined })
        }
        else bindings.exports.set(nameOf(specifier.exported), { local })
      }
    }
    else if (statement.type === "ExportAllDeclaration") {
      if (statement.exportKind === "type") continue
      const factories = statement.exported ? undefined : pluginFactoriesOf(statement.source.value)
      if (factories) bindings.exportAllFactories.push(factories)
      const file = localFile(statement.source.value)
      if (statement.exported) bindings.exports.set(nameOf(statement.exported), file ? { file, imported: "*" } : { plugin: undefined })
      else if (file) bindings.exportAll.push(file)
    }
    else if (statement.type === "ExportDefaultDeclaration") {
      declare("default", statement.declaration as Node)
      const value = defaultExportExpression(module)
      bindings.exports.set("default", { local: value?.type === "Identifier" ? value.name : "default" })
      const declaration = statement.declaration as Node
      if ((declaration.type === "FunctionDeclaration" || declaration.type === "ClassDeclaration") && declaration.id) declare(declaration.id.name, declaration)
    }
    else readDeclaration(statement as Node, false)
  }
  return bindings
}

interface PluginScope {
  module: ScannedModule
  locals?: ReadonlyMap<string, Expression | undefined>
}

function pluginFunctionScope(scope: PluginScope, factory: Pick<Extract<Node, { type: "ArrowFunctionExpression" }>, "params"> & { body?: Node | null }): PluginScope {
  const locals = new Map(scope.locals)
  for (const param of factory.params) {
    const names: string[] = []
    addBoundNames(param, names)
    for (const name of names) locals.set(name, undefined)
  }
  if (factory.body?.type === "BlockStatement") {
    for (const statement of factory.body.body) {
      if (statement.type !== "VariableDeclaration") continue
      for (const declaration of statement.declarations) {
        const names: string[] = []
        addBoundNames(declaration.id, names)
        const value = statement.kind === "const" && declaration.id.type === "Identifier" && declaration.init ? unwrapExpression(declaration.init) : undefined
        for (const name of names) locals.set(name, value)
      }
    }
  }
  return { module: scope.module, locals }
}

function readConfiguredPluginFields(
  definition: ScannedModule,
  options: Expression,
  body: ObjectExpression,
  moduleOf: (file: string) => ScannedModule,
  bindingsOf: (file: string) => ModuleBindings,
  scan: ScanContext,
  knownFactory: (callee: Node, scope: PluginScope) => PluginFactory | undefined,
  plugins: AuthSourceParts["plugins"],
): PluginSchemaFields[] {
  const start = readObjectPropertyValue(body, "plugins")
  if (!start) return []
  const active = new Set<Node>()
  const resolvingExports = new Set<string>()
  type Reader<T> = (node: Node, scope: PluginScope) => T | undefined
  function fromExport<T>(file: string, name: string, read: Reader<T>): T | undefined {
    const key = `${file}\0${name}`
    if (resolvingExports.has(key)) return
    resolvingExports.add(key)
    try {
      const bindings = bindingsOf(file)
      const target = bindings.exports.get(name)
      if (target && "file" in target) return fromExport(target.file, target.imported, read)
      if (target && "local" in target) return fromLocal(target.local, { module: moduleOf(file) }, read)
      if (!target && name !== "default") {
        for (const source of bindings.exportAll) {
          const value = fromExport(source, name, read)
          if (value !== undefined) return value
        }
      }
    }
    finally {
      resolvingExports.delete(key)
    }
  }
  function fromLocal<T>(name: string, scope: PluginScope, read: Reader<T>): T | undefined {
    if (scope.locals?.has(name)) return visit(scope.locals.get(name), scope, read)
    const bindings = bindingsOf(scope.module.file)
    const imported = bindings.imports.get(name)
    if (imported && imported.imported !== "*") return fromExport(imported.file, imported.imported, read)
    const declaration = bindings.declarations.get(name)?.[0]
    const value = name === "default" ? defaultExportExpression(scope.module) ?? declaration : declaration?.type === "VariableDeclarator" ? topLevelConstValue(scope.module, name) : declaration
    return visit(value, { module: scope.module }, read)
  }
  function visit<T>(node: Node | undefined, scope: PluginScope, read: Reader<T>): T | undefined {
    if (!node || active.has(node)) return
    active.add(node)
    try {
      if (node.type === "Identifier") return fromLocal(node.name, scope, read)
      if (node.type === "MemberExpression" && node.object.type === "Identifier" && !scope.locals?.has(node.object.name)) {
        const imported = bindingsOf(scope.module.file).imports.get(node.object.name)
        const name = staticMemberName(node)
        if (imported?.imported === "*" && name !== undefined) return fromExport(imported.file, name, read)
      }
      if (node.type === "CallExpression" && (node.callee.type === "Identifier" || node.callee.type === "MemberExpression")) {
        const registered = read === readPlugin
        const known = registered ? knownFactory(node.callee, scope) : undefined
        if (known) {
          const schemas = pluginSchemas(known, node, scope)
          plugins.push({ id: pluginIdOf(known), schemas })
          return
        }
        return visit(node.callee, scope, (factory, factoryScope) => {
          if (factory.type !== "ArrowFunctionExpression" && factory.type !== "FunctionExpression" && factory.type !== "FunctionDeclaration") return
          const body = factory.body
          if (!body) return
          const end = body.type === "BlockStatement" ? body.body.at(-1) : undefined
          const value = body.type !== "BlockStatement" ? body : end?.type === "ReturnStatement" ? end.argument ?? undefined : undefined
          if (!value || factory.async || ("generator" in factory && factory.generator) || (body.type === "BlockStatement" && !body.body.slice(0, -1).every(statement => statement.type === "VariableDeclaration" || statement.type === "ExpressionStatement"))) {
            if (registered && scan.ownsTables) throw authErrorDiagnostics.AUTH_PLUGIN_SCHEMA_UNREADABLE({
              plugin: nodeText(scope.module, node.callee),
              file: relative(scan.rootDir, factoryScope.module.file),
              detail: "the local factory must return a statically readable plugin object or plugin list",
            })
            return
          }
          return visit(unwrapExpression(value), pluginFunctionScope(factoryScope, factory), read)
        })
      }
      return read(node, scope)
    }
    finally {
      active.delete(node)
    }
  }
  type Entry = { value: Expression | undefined, scope: PluginScope }
  type ObjectEntries = { known: Map<string, Entry>, complete: boolean }
  function entries(value: Expression | undefined, scope: PluginScope, keysOnly = false, unreadable?: () => Error): ObjectEntries | undefined {
    const result = visit(value && unwrapExpression(value), scope, (object, objectScope) => object.type === "ObjectExpression" ? objectEntries(object, objectScope, keysOnly, unreadable) : undefined)
    if (!result && unreadable) throw unreadable()
    return result
  }
  function objectEntries(object: ObjectExpression, scope: PluginScope, keysOnly = false, unreadable?: () => Error): ObjectEntries {
    const known = new Map<string, Entry>()
    let complete = true
    for (const property of objectProperties(object)) {
      if (property.node.type === "SpreadElement") {
        const spread = entries(property.node.argument, scope, keysOnly, unreadable)
        if (!spread?.complete) {
          complete = false
          if (!keysOnly) known.clear()
        }
        if (spread) for (const [key, entry] of spread.known) known.set(key, entry)
      }
      else if (property.key) {
        const value = property.node.kind === "init" && !property.node.method ? property.value : undefined
        known.set(property.key, { value, scope })
      }
      else if (unreadable) throw unreadable()
      else {
        complete = false
        if (!keysOnly) known.clear()
      }
    }
    return { known, complete }
  }
  const objectAt = (entry: Entry | undefined, keysOnly = false, unreadable?: () => Error) => entry && entries(entry.value, entry.scope, keysOnly, unreadable)
  function canEnable(options: ObjectEntries | undefined, key: string): boolean {
    const flag = options?.known.get(key)
    if (!flag) return !options?.complete
    return !flag.value || !visit(unwrapExpression(flag.value), flag.scope, value => value.type === "Literal" && value.value === false)
  }
  function lastLoginStorage(expression: Expression, spread = false): boolean | undefined {
    const object = unwrapExpression(expression)
    if (object.type !== "ObjectExpression") return true
    let mayInherit = false
    for (const { key, node, value } of objectProperties(object).reverse()) {
      if (node.type === "SpreadElement") {
        const storage = lastLoginStorage(node.argument, true)
        if (storage !== undefined) return storage
      }
      else if (key === undefined) return true
      else if (key === "storeInDatabase") return node.kind !== "init" || node.method || value?.type !== "Literal" || value.value !== false
      else if (key === "__proto__" && node.kind === "init" && !node.method && !node.computed && !node.shorthand) mayInherit = !spread
    }
    return mayInherit || undefined
  }
  function pluginSchemas(plugin: PluginFactory, call: CallExpression, scope: PluginScope): AuthSchemaPlugin[] {
    if (plugin !== "organization" && plugin !== "lastLoginMethod") return [plugin]
    const [argument] = call.arguments
    if (!argument) return []
    if (plugin === "lastLoginMethod") return argument.type === "SpreadElement" || lastLoginStorage(argument) ? [plugin] : []
    const options = argument.type === "SpreadElement" ? undefined : entries(argument, scope)
    const schemas: AuthSchemaPlugin[] = []
    for (const key of ["teams", "dynamicAccessControl"] as const) {
      const option = options?.known.get(key)
      if (options?.complete && !option) continue
      if (canEnable(objectAt(option), "enabled")) schemas.push(`organization.${key}`)
    }
    return schemas
  }
  const fields: PluginSchemaFields[] = []
  const readPlugin: Reader<undefined> = (node, scope) => {
    if (node.type === "ArrayExpression") {
      for (const element of node.elements) {
        const value = element?.type === "SpreadElement" ? element.argument : element
        if (value) visit(unwrapExpression(value), scope, readPlugin)
      }
    }
    if (node.type !== "ObjectExpression") return
    const pluginObject = objectEntries(node, scope).known
    const id = pluginObject.get("id")
    const plugin = id && visit(id.value && unwrapExpression(id.value), id.scope, value => value.type === "Literal" && typeof value.value === "string" ? value.value : undefined)
    if (!plugin) return
    const file = scope.module.file
    const unreadable = (detail: string) => authErrorDiagnostics.AUTH_PLUGIN_SCHEMA_UNREADABLE({ plugin, file: relative(scan.rootDir, file), detail })
    const owned = scan.ownsTables
    const schema = objectAt(pluginObject.get("schema"), false, owned ? () => unreadable("`schema` must be an inline object literal or resolve to an object with static keys") : undefined)?.known
    const models: PluginSchemaFields["models"] = []
    for (const [model, entry] of schema ?? []) {
      if (!owned && !authCoreModels.some(core => core === model)) continue
      const label = `schema.${model}.fields`
      const invalidFields = () => unreadable(`\`${label}\` must be an inline object literal or resolve to an object with static keys`)
      const table = objectAt(entry, false, owned ? invalidFields : undefined)?.known
      const modelName = table?.get("modelName")
      if (owned && modelName && staticString(modelName.value) !== model) throw unreadable(`schema.${model}.modelName cannot rename the table`)
      const modelFields = objectAt(table?.get("fields"), !owned, owned ? invalidFields : undefined)?.known
      if (owned && !modelFields) throw invalidFields()
      const columns = [...modelFields ?? []].map(([field, { value, scope }]) => ({
        field,
        declaration: visit(value && unwrapExpression(value), scope, node => node.type === "ObjectExpression" ? node : undefined),
      }))
      models.push({ model, columns })
    }
    fields.push({ plugin, file, models })
  }
  const scope = { module: definition }
  visit(unwrapExpression(start), options.type === "ArrowFunctionExpression" || options.type === "FunctionExpression" ? pluginFunctionScope(scope, options) : scope, readPlugin)
  return fields
}

function readDefinitionSchemaPlugins(definition: ScannedModule, scan: ScanContext, options: Expression, body: ObjectExpression): Pick<AuthSourceParts, "plugins" | "pluginFields"> {
  const plugins: AuthSourceParts["plugins"] = []
  const modules = new Map<string, ScannedModule>([[definition.file, definition]])
  const moduleOf = (file: string): ScannedModule => {
    let module = modules.get(file)
    if (!module) modules.set(file, module = scanModule(readFileSync(file, "utf8"), file))
    return module
  }
  const bindingsByFile = new Map<string, ModuleBindings>()
  const bindingsOf = (file: string) => {
    let bindings = bindingsByFile.get(file)
    if (!bindings) bindingsByFile.set(file, bindings = readModuleBindings(moduleOf(file), scan.layers))
    return bindings
  }
  const exportedFactory = (file: string, name: string, seen = new Set<string>()): PluginFactory | undefined => {
    const key = `${file}\0${name}`
    if (seen.has(key)) return undefined
    seen.add(key)
    const bindings = bindingsOf(file)
    const target = bindings.exports.get(name)
    if (target && "plugin" in target) return target.plugin
    if (target && "file" in target) return exportedFactory(target.file, target.imported, seen)
    if (target) {
      const imported = bindings.imports.get(target.local)
      return bindings.pluginFactories.get(target.local) ?? (imported && imported.imported !== "*" ? exportedFactory(imported.file, imported.imported, seen) : undefined)
    }
    const factories = bindings.exportAllFactories.find(item => Object.hasOwn(item, name))
    if (factories) return factories[name]
    for (const exported of bindings.exportAll) {
      const plugin = exportedFactory(exported, name, seen)
      if (plugin) return plugin
    }
    return undefined
  }
  const knownFactory = (callee: Node, scope: PluginScope): PluginFactory | undefined => {
    const bindings = bindingsOf(scope.module.file)
    if (callee.type === "Identifier" && !scope.locals?.has(callee.name)) {
      const imported = bindings.imports.get(callee.name)
      return bindings.pluginFactories.get(callee.name) ?? (imported && imported.imported !== "*" ? exportedFactory(imported.file, imported.imported) : undefined)
    }
    if (callee.type !== "MemberExpression" || callee.object.type !== "Identifier" || scope.locals?.has(callee.object.name)) return
    const name = staticMemberName(callee)
    if (name === undefined) return
    const factories = bindings.pluginNamespaces.get(callee.object.name)
    if (factories) return Object.hasOwn(factories, name) ? factories[name] : undefined
    const imported = bindings.imports.get(callee.object.name)
    if (imported?.imported === "*") return exportedFactory(imported.file, name)
  }
  const pluginFields = readConfiguredPluginFields(definition, options, body, moduleOf, bindingsOf, scan, knownFactory, plugins)
  return { plugins, pluginFields }
}

function readReturnedObject(callback: Expression): ObjectExpression | undefined {
  if (callback.type !== "ArrowFunctionExpression") return
  if (callback.body.type !== "BlockStatement") {
    const body = unwrapExpression(callback.body)
    return body.type === "ObjectExpression" ? body : undefined
  }
  let returned: Expression | null | undefined
  walk(callback.body, (node) => {
    if (returned !== undefined) return false
    if (node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression") return false
    if (node.type === "ReturnStatement") {
      returned = node.argument
      return false
    }
  })
  const value = returned ? unwrapExpression(returned) : undefined
  return value?.type === "ObjectExpression" ? value : undefined
}

function topLevelConstValue(module: ScannedModule, name: string): Expression | undefined {
  for (const statement of module.program.body) {
    const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement
    if (declaration?.type !== "VariableDeclaration" || declaration.kind !== "const") continue
    for (const declarator of declaration.declarations) {
      if (declarator.id.type === "Identifier" && declarator.id.name === name) return declarator.init ? unwrapExpression(declarator.init) : undefined
    }
  }
}

function exportedDefineAuthCall(module: ScannedModule): CallExpression | undefined {
  const exported = defaultExportExpression(module)
  const call = exported?.type === "Identifier" ? topLevelConstValue(module, exported.name) : exported
  return call?.type === "CallExpression" && call.callee.type === "Identifier" && call.callee.name === "defineAuth" ? call : undefined
}

function readPluginCalls(module: ScannedModule, body: ObjectExpression | undefined): string[] {
  const label = (node: Node): string => node.type === "SpreadElement"
    ? `...${label(node.argument)}`
    : node.type === "CallExpression"
      ? `${nodeText(module, node.callee)}()`
      : node.type === "Identifier" ? node.name : node.type === "ObjectExpression" ? staticString(readObjectPropertyValue(node, "id")) ?? "(object)" : "(expression)"
  const plugins = readObjectPropertyValue(body, "plugins")
  return plugins?.type === "ArrayExpression" ? plugins.elements.flatMap(element => element ? [label(element)] : []) : plugins ? [label(plugins)] : []
}

function readDefinitionObjectBody(file: string, scan: ScanContext): DefinitionObjectBody | undefined {
  const module = scanModule(readFileSync(file, "utf8"), file)
  const authDatabase = readAuthDatabaseImports(module)
  const call = exportedDefineAuthCall(module)
  if (!call) return
  const argument = call.arguments[0]
  if (argument === undefined || argument.type === "SpreadElement") return
  const options = unwrapExpression(argument)
  if (options.type === "ObjectExpression") {
    assertAuthDatabasePlacement(options, options, authDatabase)
    return { authDatabase, body: options, callback: false, file, pluginCalls: readPluginCalls(module, options), ...readDefinitionSchemaPlugins(module, { ...scan, ownsTables: Boolean(readAuthDatabaseCall(options, authDatabase)) }, options, options) }
  }
  const returned = readReturnedObject(options)
  assertAuthDatabasePlacement(options, returned, authDatabase)
  assertOneReturnWithPages(options)
  return returned === undefined ? undefined : { authDatabase, body: returned, callback: true, file, pluginCalls: readPluginCalls(module, returned), ...readDefinitionSchemaPlugins(module, { ...scan, ownsTables: Boolean(readAuthDatabaseCall(returned, authDatabase)) }, options, returned) }
}

function assertAuthDatabasePlacement(options: Expression, body: ObjectExpression | undefined, names: ReadonlySet<string>): void {
  const calls: CallExpression[] = []
  walk(options, (node) => {
    if (node.type === "CallExpression" && node.callee.type === "Identifier" && names.has(node.callee.name)) calls.push(node)
  })
  if (!calls.length) return
  if (calls.length !== 1 || calls[0] !== readAuthDatabaseCall(body, names)) throw authDatabasePlacementError()
  if (options.type === "ArrowFunctionExpression" && options.body.type === "BlockStatement") {
    let returns = 0
    walk(options.body, (node) => {
      if (node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression") return false
      if (node.type === "ReturnStatement") returns++
    })
    const unconditional = options.body.body.some(statement => statement.type === "ReturnStatement" && statement.argument && unwrapExpression(statement.argument) === body)
    if (returns !== 1 || !unconditional) throw authDatabasePlacementError()
  }
  assertAuthDatabaseIdStrategy(readAuthGenerateId(body))
}

function readAuthGenerateId(body: ObjectExpression | undefined): unknown {
  const advanced = objectLiteral(readObjectPropertyValue(body, "advanced"))
  const database = objectLiteral(readObjectPropertyValue(advanced, "database"))
  const generateId = readObjectPropertyValue(database, "generateId")
  return generateId && staticValue(generateId)
}

function readStaticStringProperty(body: ObjectExpression | undefined, property: string, label: string): string | undefined {
  if (!hasObjectProperty(body, property)) return
  const value = staticString(readObjectPropertyValue(body, property))
  if (typeof value === "undefined") {
    throw authErrorDiagnostics.AUTH_C0001({ message: `\`defineAuth()\` ${label} must be an inline string literal.` })
  }
  if (value.trim().length === 0 || value !== value.trim()) {
    throw authErrorDiagnostics.AUTH_C0002({ message: `\`defineAuth()\` ${label} must be a non-empty trimmed string.` })
  }
  return value
}

function readStaticRouteProperty(body: ObjectExpression | undefined, property: string, label: string): string | undefined {
  const value = readStaticStringProperty(body, property, label)
  if (typeof value !== "undefined" && !value.startsWith("/")) {
    throw authErrorDiagnostics.AUTH_C0003({ message: `\`defineAuth()\` ${label} must start with \`/\`.` })
  }
  return value
}

function assertOnlyObjectKeys(body: ObjectExpression | undefined, allowed: Set<string>, label: string): void {
  const unknownEntry = readObjectEntries(body).find(entry => !entry.key || !allowed.has(entry.key))
  if (!unknownEntry) return
  if (!unknownEntry.key) {
    throw authErrorDiagnostics.AUTH_C0005({ message: `\`defineAuth()\` ${label} must use static object keys.` })
  }
  throw authErrorDiagnostics.AUTH_C0006({ message: `\`defineAuth()\` ${label} does not support the "${unknownEntry.key}" option.` })
}

function assertStaticObjectKeys(body: ObjectExpression | undefined, label: string): void {
  if (readObjectEntries(body).some(entry => !entry.key)) {
    throw authErrorDiagnostics.AUTH_C0007({ message: `\`defineAuth()\` ${label} must use static object keys.` })
  }
}

function readAuthRouteConfig(body: ObjectExpression | undefined): false | string {
  const basePath = normalizeAuthBasePath(readStaticStringProperty(body, "basePath", "basePath"))
  if (!hasObjectProperty(body, "route")) return basePath

  const route = readStaticBooleanLiteral(readObjectPropertyValue(body, "route"))
  if (route === false) return false
  throw authErrorDiagnostics.AUTH_C0008({ message: "`defineAuth()` route can only be `false` when provided." })
}

function assertLiteralAccessRoute(route: string, label: string): void {
  const message = accessRouteSyntaxError(route, label)
  if (message) throw authErrorDiagnostics.AUTH_C0068({ message })
}

function readAuthAccessRoute(entry: Expression | undefined, index: number): ResolvedAuthAccessRoute {
  const route = staticString(entry)
  if (typeof route !== "undefined") {
    if (!route.startsWith("/")) {
      throw authErrorDiagnostics.AUTH_C0009({ message: `\`defineAuth()\` access.routes[${index}] must start with \`/\`.` })
    }
    assertLiteralAccessRoute(route, `access.routes[${index}]`)
    return { route }
  }

  const routeObject = objectLiteral(entry && unwrapExpression(entry))
  if (typeof routeObject === "undefined") {
    throw authErrorDiagnostics.AUTH_C0010({ message: `\`defineAuth()\` access.routes[${index}] must be an inline route string or route object.` })
  }

  assertOnlyObjectKeys(routeObject, new Set(["authorize", "method", "role", "route"]), `access.routes[${index}]`)

  const resolvedRoute = readStaticRouteProperty(routeObject, "route", `access.routes[${index}].route`)
  if (!resolvedRoute) {
    throw authErrorDiagnostics.AUTH_C0011({ message: `\`defineAuth()\` access.routes[${index}].route is required.` })
  }
  assertLiteralAccessRoute(resolvedRoute, `access.routes[${index}].route`)

  const method = readStaticStringProperty(routeObject, "method", `access.routes[${index}].method`)
  const keys = readObjectEntries(routeObject).map(entry => entry.key)
  const resolved: ResolvedAuthAccessRoute = {
    route: resolvedRoute,
  }
  if (keys.includes("authorize")) resolved.authorize = true
  if (keys.includes("role")) resolved.role = true
  if (method) resolved.method = method
  return resolved
}

function readAuthAccessRoutesConfig(body: ObjectExpression | undefined): ResolvedAuthAccessRoute[] {
  const access = objectLiteral(readObjectPropertyValue(body, "access"))
  if (!access || !hasObjectProperty(access, "routes")) return []

  const routes = readObjectPropertyValue(access, "routes")
  if (routes?.type !== "ArrayExpression") {
    throw authErrorDiagnostics.AUTH_C0012({ message: "`defineAuth()` access.routes must be an inline array." })
  }

  return routes.elements.map((entry, index) => readAuthAccessRoute(entry === null || entry.type === "SpreadElement" ? undefined : entry, index))
}

function readAuthAccessPublicConfig(body: ObjectExpression | undefined): string[] {
  const access = objectLiteral(readObjectPropertyValue(body, "access"))
  if (!access || !hasObjectProperty(access, "public")) return []

  const routes = readObjectPropertyValue(access, "public")
  if (routes?.type !== "ArrayExpression") {
    throw authErrorDiagnostics.AUTH_C0064({ message: "`defineAuth()` access.public must be an inline array." })
  }

  return routes.elements.map((entry, index) => {
    const route = entry === null || entry.type === "SpreadElement" ? undefined : staticString(entry)
    if (typeof route === "undefined" || !route.startsWith("/")) {
      throw authErrorDiagnostics.AUTH_C0064({ message: `\`defineAuth()\` access.public[${index}] must be an inline route string that starts with \`/\`.` })
    }
    return route
  })
}

function readAuthAccessSignInConfig(body: ObjectExpression | undefined): Pick<ResolvedAuthViteConfig["access"], "afterSignIn" | "signIn"> {
  const access = objectLiteral(readObjectPropertyValue(body, "access"))
  if (!access) return {}
  const resolved: Pick<ResolvedAuthViteConfig["access"], "afterSignIn" | "signIn"> = {}
  if (hasObjectProperty(access, "signIn")) {
    const value = readObjectPropertyValue(access, "signIn")
    const page = staticString(value)
    const provider = objectLiteral(value)
    if (provider) resolved.signIn = { provider: true }
    else if (page?.startsWith("/") && !/^\/[/\\]/.test(page)) resolved.signIn = { page }
    else throw authErrorDiagnostics.AUTH_C0028({ message: "`defineAuth()` access.signIn must be an inline path that starts with one `/`, such as `'/login'`, or an inline object, such as `{ provider: 'github' }`." })
  }
  if (hasObjectProperty(access, "afterSignIn")) {
    const afterSignIn = staticString(readObjectPropertyValue(access, "afterSignIn"))
    if (!afterSignIn?.startsWith("/") || /^\/[/\\]/.test(afterSignIn)) throw authErrorDiagnostics.AUTH_AFTER_SIGN_IN_INVALID()
    resolved.afterSignIn = afterSignIn
  }
  return resolved
}

function assertOneReturnWithPages(options: Expression): void {
  if (options.type !== "ArrowFunctionExpression" || options.body.type !== "BlockStatement") return
  const returned: (Expression | null | undefined)[] = []
  walk(options.body, (node) => {
    if (node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression") return false
    if (node.type === "ReturnStatement") returned.push(node.argument)
  })
  const declaresPages = (argument: Expression | null | undefined) => {
    const body = objectLiteral(argument ? unwrapExpression(argument) : undefined)
    if (!hasObjectProperty(body, "access")) return false
    const access = readObjectPropertyValue(body, "access")
    const object = objectLiteral(access && unwrapExpression(access))
    return !object || hasObjectProperty(object, "pages")
  }
  if (returned.length > 1 && returned.some(declaresPages)) {
    throw authErrorDiagnostics.AUTH_PAGE_ROUTES_INVALID({ message: "A `defineAuth()` callback that sets access.pages must have one `return`, so that the build reads the same pages as every request." })
  }
}

function readAuthAccessPagesConfig(body: ObjectExpression | undefined): Pick<ResolvedAuthViteConfig["access"], "pages"> {
  if (!hasObjectProperty(body, "access")) return {}
  const expression = readObjectPropertyValue(body, "access")
  const unwrapped = expression && unwrapExpression(expression)
  if (unwrapped?.type === "Identifier" && unwrapped.name === "undefined") return {}
  const access = objectLiteral(unwrapped)
  if (!access || readObjectEntries(access).some(entry => !entry.key)) {
    throw authErrorDiagnostics.AUTH_PAGE_ROUTES_INVALID({ message: "`defineAuth()` access must be an inline object with only static keys, without a spread, so that the build can read access.pages." })
  }
  if (!hasObjectProperty(access, "pages")) return {}
  const value = readObjectPropertyValue(access, "pages")
  const object = objectLiteral(value && unwrapExpression(value))
  const entries = readObjectEntries(object)
  if (!object || entries.some(entry => !entry.key)) {
    throw authErrorDiagnostics.AUTH_PAGE_ROUTES_INVALID({ message: "`defineAuth()` access.pages must be an inline object literal with string keys, such as `{ '/dashboard/**': 'user' }`." })
  }
  const pages = Object.fromEntries(entries.map(({ key, value }) => [key, value && staticValue(value)]))
  assertAuthPages(pages)
  return { pages }
}

function readAuthComponentsConfig(body: ObjectExpression | undefined): ResolvedAuthViteConfig["components"] {
  if (!hasObjectProperty(body, "components")) return
  const components = objectLiteral(readObjectPropertyValue(body, "components"))
  if (!components || readObjectEntries(components).some(entry => entry.key !== "prefix")) throw authErrorDiagnostics.AUTH_COMPONENTS_INVALID()
  if (!hasObjectProperty(components, "prefix")) return
  const prefix = staticString(readObjectPropertyValue(components, "prefix"))
  if (!prefix?.trim() || prefix !== prefix.trim()) throw authErrorDiagnostics.AUTH_COMPONENTS_INVALID()
  return { prefix }
}

function readAuthDatabaseCall(body: ObjectExpression | undefined, authDatabase: ReadonlySet<string>): CallExpression | undefined {
  const value = readObjectPropertyValue(body, "database")
  const expression = value && unwrapExpression(value)
  return expression?.type === "CallExpression" && expression.callee.type === "Identifier" && authDatabase.has(expression.callee.name) ? expression : undefined
}

function readAuthExtension(file: string, scan: ScanContext): AuthExtensionParts {
  const module = scanModule(readFileSync(file, "utf8"), file)
  const invalid = (option?: string) => authErrorDiagnostics.AUTH_EXTENSION_OPTION_INVALID({ file: relative(scan.rootDir, file), option })
  const call = defaultExportExpression(module)
  const argument = call?.type === "CallExpression" && call.callee.type === "Identifier" && call.callee.name === "extendAuth" ? call.arguments[0] : undefined
  const body = argument && argument.type !== "SpreadElement" ? objectLiteral(unwrapExpression(argument)) : undefined
  if (!body) throw invalid()
  const outside = (object: ObjectExpression, allowed: (key: string) => boolean) => readObjectEntries(object).find(entry => !allowed(entry.key))
  const option = outside(body, key => authExtensionKeys.has(key))
  if (option) throw invalid(option.key || "...")
  if (hasObjectProperty(body, "user")) {
    const user = objectLiteral(readObjectPropertyValue(body, "user"))
    const userOption = user ? outside(user, key => key === "additionalFields") : undefined
    if (!user || userOption) throw invalid(`user.${userOption?.key || "..."}`)
  }
  return { file, body, pluginCalls: readPluginCalls(module, body), ...readDefinitionSchemaPlugins(module, scan, body, body), additionalFields: readAuthAdditionalFields(body) }
}

const pluginIdOf = (plugin: PluginFactory): string => plugin.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)

function staticFieldAttributes(field: ObjectExpression, requiredByDefault = false): Record<string, unknown> {
  return effectiveFieldAttributes(Object.fromEntries(readObjectEntries(field).map(entry => [entry.key, entry.value ? staticValue(entry.value) : dynamic])), requiredByDefault)
}

function staticOptionFieldDeclarations(source: AuthSourceParts, rootDir: string) {
  return authCoreModels.flatMap(model => {
    const config = objectLiteral(readObjectPropertyValue(source.body, model))
    const fields = objectLiteral(readObjectPropertyValue(config, "additionalFields"))
    return readObjectEntries(fields).flatMap(({ key, value }) => {
      const attributes = objectLiteral(value)
      return key && attributes && readObjectEntries(attributes).every(entry => entry.key)
        ? [{ model, field: key, file: relative(rootDir, source.file), attributes: staticFieldAttributes(attributes) }]
        : []
    })
  })
}

function readAuthTablesConfig(definition: DefinitionObjectBody, extensions: readonly AuthExtensionParts[], rootDir: string): ResolvedAuthViteConfig["tables"] {
  const { authDatabase, body } = definition
  const call = readAuthDatabaseCall(body, authDatabase)
  const [argument, ...rest] = call?.arguments ?? []
  const name = argument === undefined ? "default" : argument.type === "SpreadElement" || rest.length ? undefined : staticString(argument)
  if (name === undefined || !name || name !== name.trim()) {
    throw authErrorDiagnostics.AUTH_C0052({ message: "`authDatabase()` takes the Database name as one inline string literal, such as `authDatabase(\"content\")`, or no argument for the `default` Database." })
  }
  const sources: AuthExtensionParts[] = [{ ...definition, additionalFields: call ? readAuthAdditionalFields(body) : undefined }, ...extensions]
  const file = (source: { file: string }) => relative(rootDir, source.file)
  assertUniquePluginIds(sources.map(source => ({ file: file(source), ids: [...source.plugins.map(plugin => plugin.id), ...source.pluginFields.map(written => written.plugin)] })))
  const plugins = [...new Set(sources.flatMap(source => source.plugins.flatMap(plugin => plugin.schemas)))].sort()
  const existing = call ? resolveAuthTableSpecs({ plugins }) : undefined
  const written = sources.flatMap(source => source.pluginFields.flatMap(plugin =>
    plugin.models.map(model => ({ ...model, file: file(plugin), plugin: plugin.plugin }))))
  const generated: Array<{ model: string, field: string, file: string, plugin: string, declaration: ObjectExpression, attributes: AuthTableField }> = []
  const manualModels: NonNullable<Exclude<ResolvedAuthViteConfig["tables"], false>["manualModels"]> = []
  const staticPlugins = written.flatMap(({ model, columns, file, plugin }) => {
    const generatedModel = existing && Object.hasOwn(existing, model)
    const unreadable = (detail: string) => authErrorDiagnostics.AUTH_PLUGIN_SCHEMA_UNREADABLE({ plugin, file, detail })
    if (existing && !generatedModel) manualModels.push({ model, file, plugin, fields: columns.map(({ field }) => field) })
    return columns.flatMap(({ field, declaration }) => {
      const label = `schema.${model}.fields.${field}`
      if (generatedModel) {
        if (!declaration) throw unreadable(`${label} must be an inline object or resolve to one`)
        if (readObjectEntries(declaration).some(entry => !entry.key)) throw unreadable(`${label} must have static attributes`)
        generated.push({ model, field, file, plugin, declaration, attributes: readAdditionalField(declaration, field, label, unreadable) })
      }
      else if (existing) {
        const fieldName = readObjectPropertyValue(declaration, "fieldName")
        if (fieldName && staticString(fieldName) !== field) throw unreadable(`${label}.fieldName cannot rename the column`)
        return []
      }
      return declaration && readObjectEntries(declaration).every(entry => entry.key)
        ? [{ model, field, file: `"${plugin}" in ${file}`, attributes: staticFieldAttributes(declaration, true) }]
        : []
    })
  })
  mergeFieldDeclarations([
    ...sources.flatMap(source => staticOptionFieldDeclarations(source, rootDir)),
    ...staticPlugins,
  ], (left, right) => differentFieldAttributes(left, right).filter(key => left[key] !== dynamic && right[key] !== dynamic))
  if (!existing) return false
  const mergedFields = mergeFieldDeclarations([
    ...sources.flatMap(source => Object.entries(source.additionalFields ?? {}).flatMap(([model, fields]) =>
      Object.entries(fields).map(([field, attributes]) => ({ model, field, file: file(source), attributes })))),
    ...generated,
  ].sort((a, b) => a.model.localeCompare(b.model) || a.field.localeCompare(b.field)))
  const columns = new Map(Object.entries(existing).map(([model, table]) =>
    [model, new Set(["id", ...Object.keys(table.fields), ...Object.keys(mergedFields[model] ?? {})])]))
  for (const { model, field, attributes: spec, declaration, plugin, file } of generated) {
    const invalid = (detail: string) => authErrorDiagnostics.AUTH_PLUGIN_SCHEMA_UNREADABLE({ plugin, file, detail: `${model}.${field} ${detail}` })
    const collision = [...columns.get(model)!].find(key => key !== field && authSqlName(key) === authSqlName(field))
    if (field === "id" || collision) throw invalid(`conflicts with the SQL column of ${model}.${collision ?? "id"}`)
    const target = spec.references
    if (target && !columns.get(target.model)?.has(target.field)) throw invalid(`references a missing column ${target.model}.${target.field}`)
    const column = existing[model]!.fields[field]
    if (!column) continue
    const attributes = differentFieldAttributes(effectiveFieldAttributes(spec), effectiveFieldAttributes(column))
      .filter(key => key === "required" || Object.hasOwn(spec, key) || (["unique", "index", "bigint"].includes(key) && hasObjectProperty(declaration, key)))
    if (attributes.length) throw invalid(`cannot change existing column attributes: ${attributes.join(", ")}`)
  }
  const additionalFields = Object.keys(mergedFields).length ? mergedFields : undefined
  const uuidIds = readAuthGenerateId(body) === "uuid"
  const schema: AuthSchemaOptions = { ...(plugins.length ? { plugins } : {}), ...(additionalFields ? { additionalFields } : {}), ...(uuidIds ? { generateId: "uuid" } : {}) }
  resolveAuthTableSpecs(schema)
  return { database: name, ...(plugins.length || additionalFields || uuidIds ? { schema } : {}), ...(manualModels.length ? { manualModels } : {}) }
}

function assertAppKeepsLayerTables(app: { handler: string, tables: ResolvedAuthViteConfig["tables"] }, serverDirs: readonly string[] | undefined, scan: ScanContext): void {
  const appSpecs = (database: string) => app.tables && app.tables.database === database ? resolveAuthTableSpecs(app.tables.schema) : {}
  for (const layer of discoverLayerAuthDefinitions(serverDirs)) {
    if (layer.handler === app.handler) continue
    const definition = readDefinitionObjectBody(layer.handler, scan)
    const tables = definition && readAuthTablesConfig(definition, [], scan.rootDir)
    if (!tables) continue
    const kept = appSpecs(tables.database)
    const dropped = Object.entries(resolveAuthTableSpecs(tables.schema)).flatMap(([model, spec]) => Object.hasOwn(kept, model)
      ? Object.keys(spec.fields).filter(field => !Object.hasOwn(kept[model]!.fields, field)).map(field => `${model}.${field}`)
      : [model])
    if (dropped.length) throw authErrorDiagnostics.AUTH_LAYER_DEFINITION_REPLACED({ app: relative(scan.rootDir, app.handler), layer: relative(scan.rootDir, layer.handler), dropped })
  }
}

function summarizeAuthSource(source: AuthSourceParts, rootDir: string): AuthSourceSummary {
  const additional = authCoreModels.flatMap((model) => {
    const value = readObjectPropertyValue(objectLiteral(readObjectPropertyValue(source.body, model)), "additionalFields")
    return readObjectEntries(objectLiteral(value && unwrapExpression(value))).map(entry => `${model}.${entry.key}`)
  })
  const written = source.pluginFields.flatMap(plugin => plugin.models.flatMap(({ model, columns }) => columns.map(({ field }) => `${model}.${field}`)))
  return { file: source.file, name: relativeDefinitionFile(rootDir, source.file), plugins: source.pluginCalls, fields: [...new Set([...additional, ...written])] }
}

function isPlacementLiteral(expression: Expression | undefined, keys: ReadonlySet<string>): boolean {
  if (readStaticBooleanLiteral(expression) !== undefined) return true
  const object = objectLiteral(expression)
  return object !== undefined && readObjectEntries(object).every(entry => keys.has(entry.key))
}

function assertAuthStorageConfig(body: ObjectExpression | undefined, callback: boolean, authDatabase: ReadonlySet<string>): void {
  const database = readObjectPropertyValue(body, "database")
  if (hasObjectProperty(body, "database") && !readAuthDatabaseCall(body, authDatabase) && staticString(database) !== "memory") {
    if (!callback || isPlacementLiteral(database, new Set(["dedicated", "name"]))) {
      throw authErrorDiagnostics.AUTH_C0014({ message: "`defineAuth()` database must be `authDatabase()` from `vite-hub/auth/database` or `\"memory\"`. `true` and `{ name }` do not create storage. Return another Better Auth adapter from the Definition callback." })
    }
  }
  if (hasObjectProperty(body, "secondaryStorage")) {
    const secondaryStorage = readObjectPropertyValue(body, "secondaryStorage")
    if (!callback || isPlacementLiteral(secondaryStorage, new Set(["store"]))) {
      throw authErrorDiagnostics.AUTH_C0017({ message: "`defineAuth()` secondaryStorage takes only a Better Auth adapter, from the Definition callback. `true` and `{ store }` do not create storage." })
    }
  }
}

interface AuthDiscovery {
  projectRoot?: string
  serverDirs?: readonly string[]
  layerAliases?: LayerRootsByAlias
}

export function usesAuthDatabase(project: AuthDiscovery & { projectRoot: string, viteRoot?: string }): boolean {
  return Boolean(resolveAuthViteConfig(undefined, project.viteRoot ?? project.projectRoot, project)?.tables)
}

/**
 * The client sources: `auth.client.ts` when the app has one, then each `auth.client.extend.ts` in merge order. A part
 * must be `export default extendAuthClient({ plugins })`.
 */
export function readAuthClientSources(client: string | undefined, extensions: readonly string[], rootDir: string): AuthSourceSummary[] {
  const read = (file: string, part: boolean): AuthSourceSummary => {
    const module = scanModule(readFileSync(file, "utf8"), file)
    const name = relativeDefinitionFile(rootDir, file)
    const call = defaultExportExpression(module)
    const argument = call?.type === "CallExpression" ? call.arguments[0] : undefined
    const body = argument && argument.type !== "SpreadElement" ? objectLiteral(unwrapExpression(argument)) : undefined
    if (part) {
      if (!body || call?.type !== "CallExpression" || call.callee.type !== "Identifier" || call.callee.name !== "extendAuthClient") throw authErrorDiagnostics.AUTH_EXTENSION_OPTION_INVALID({ file: name })
      const option = readObjectEntries(body).find(entry => entry.key !== "plugins")
      if (option) throw authErrorDiagnostics.AUTH_EXTENSION_OPTION_INVALID({ file: name, option: option.key || "..." })
    }
    return { file, name, plugins: readPluginCalls(module, body), fields: [] }
  }
  return [...client ? [read(client, false)] : [], ...extensions.map(file => read(file, true))]
}

export function resolveAuthViteConfig(
  options?: AuthOptions,
  rootDir: string = process.cwd(),
  discovery: AuthDiscovery = {},
): ResolvedAuthViteConfig | undefined {
  if (options === false) return

  const projectRoot = discovery.projectRoot ?? rootDir
  const found = discoverProjectAuthDefinition({ projectRoot, viteRoot: rootDir, serverDirs: discovery.serverDirs })
  const extensionFiles = discoverAuthExtensions(found?.rootDir ?? projectRoot, discovery)
  if (!found) {
    if (extensionFiles[0]) throw authErrorDiagnostics.AUTH_EXTENSION_WITHOUT_DEFINITION({ file: relative(projectRoot, extensionFiles[0]) })
    return
  }
  const { definition } = found
  rootDir = found.rootDir

  const scan: ScanContext = { layers: discovery.layerAliases ?? {}, rootDir: projectRoot }
  const definitionObject = readDefinitionObjectBody(definition.handler, scan)
  if (typeof definitionObject === "undefined") {
    throw authErrorDiagnostics.AUTH_C0019({ message: "`defineAuth()` options must be an inline object literal." })
  }
  const body = definitionObject.body
  assertStaticObjectKeys(body, "options")
  assertAuthStorageConfig(body, definitionObject.callback, definitionObject.authDatabase)
  const basePath = normalizeAuthBasePath(readStaticStringProperty(body, "basePath", "basePath"))

  const abilities = discoverAuthAbilities(rootDir, { serverDirs: discovery.serverDirs?.slice() })
  const publicRoutes = readAuthAccessPublicConfig(body)
  const components = readAuthComponentsConfig(body)
  const extensions = extensionFiles.map(file => readAuthExtension(file, { ...scan, ownsTables: Boolean(readAuthDatabaseCall(body, definitionObject.authDatabase)) }))
  const tables = readAuthTablesConfig(definitionObject, extensions, projectRoot)
  assertAppKeepsLayerTables({ handler: definition.handler, tables }, discovery.serverDirs, scan)
  return {
    ...(abilities ? { abilities } : {}),
    access: {
      routes: readAuthAccessRoutesConfig(body),
      ...(publicRoutes.length ? { public: publicRoutes } : {}),
      ...readAuthAccessSignInConfig(body),
      ...readAuthAccessPagesConfig(body),
    },
    basePath,
    ...(components ? { components } : {}),
    definition,
    projectRoot,
    rootDir,
    route: readAuthRouteConfig(body),
    sources: [definitionObject, ...extensions].map(source => summarizeAuthSource(source, projectRoot)),
    tables,
    ...(!definitionObject.callback && !["database", "preset"].some(key => hasObjectProperty(body, key)) ? { implicitMemory: true as const } : {}),
  }
}
