import type { RuleContext, ScriptVisitor } from "vite-doctor/extension"

import { viteHubInventory } from "./inventory.ts"

/** A script AST node from oxc-parser. */
export type AstNode = { type: string, [key: string]: unknown }
type Identifier = { type: "Identifier", name: string }

const wrapperTypes = new Set([
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
  "ChainExpression",
])
const moduleSourceTypes = new Set([
  "ImportDeclaration",
  "ExportNamedDeclaration",
  "ExportAllDeclaration",
  "ImportExpression",
])
const functionNodeTypes = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
])

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string"
}

function hasStringValueProperty(value: unknown): value is { value: string } {
  return typeof value === "object" && value !== null && !Array.isArray(value) && "value" in value && typeof value.value === "string"
}

function isWrapperNode(node: unknown): node is AstNode {
  return isNode(node) && wrapperTypes.has(node.type)
}

export function isNode(value: unknown): value is AstNode {
  return typeof value === "object" && value !== null && !Array.isArray(value) && "type" in value && typeof value.type === "string"
}

export function isNodeType<T extends string>(value: unknown, type: T): value is AstNode & { type: T } {
  return isNode(value) && value.type === type
}

export function isIdentifier(value: unknown, name?: string): value is Identifier {
  return isNode(value) && value.type === "Identifier" && typeof value.name === "string" && (name === undefined || value.name === name)
}

/** Removes parentheses, type assertions, `!`, and optional chains around an expression. */
export function unwrap(node: unknown): unknown {
  let current = node
  while (isWrapperNode(current)) current = current.expression
  return current
}

const parents = new WeakMap<object, AstNode>()

export function parentOf(node: unknown): AstNode | undefined {
  if (!isNode(node)) return
  if (isNode(node.parent)) return node.parent
  const linked: unknown = Reflect.get(node, "__doctorParent")
  return isNode(linked) ? linked : parents.get(node)
}

/** Returns the first parent that is not a wrapper from `unwrap()`. */
export function semanticParent(node: unknown): { parent: AstNode | undefined, child: unknown } {
  let child = node
  let parent = parentOf(node)
  while (parent && wrapperTypes.has(parent.type)) {
    child = parent
    parent = parentOf(parent)
  }
  return { parent, child }
}

export function stringValue(node: unknown): string | undefined {
  const target = unwrap(node)
  if (!isNode(target)) return
  if (target.type === "Literal" && typeof target.value === "string") return target.value
  if (target.type === "TemplateLiteral" && Array.isArray(target.expressions) && target.expressions.length === 0
    && Array.isArray(target.quasis) && target.quasis.length === 1) {
    const quasi = target.quasis[0]
    if (isNode(quasi) && typeof quasi.value === "object" && quasi.value !== null && !Array.isArray(quasi.value)
      && "cooked" in quasi.value && typeof quasi.value.cooked === "string") {
      return quasi.value.cooked
    }
  }
}

export function numberValue(node: unknown): number | undefined {
  const target = unwrap(node)
  if (isNodeType(target, "Literal") && typeof target.value === "number") return target.value
  if (isNodeType(target, "UnaryExpression") && target.operator === "-") {
    const value = numberValue(target.argument)
    return value === undefined ? undefined : -value
  }
}

export function booleanValue(node: unknown): boolean | undefined {
  const target = unwrap(node)
  if (isNodeType(target, "Literal") && typeof target.value === "boolean") return target.value
}

/** The static name of a property key: `a`, `"a"`, or `["a"]`. */
export function propertyName(property: unknown): string | undefined {
  if (!isNode(property) || (property.type !== "Property" && property.type !== "PropertyDefinition" && property.type !== "MethodDefinition")) return
  if (property.computed !== true && isIdentifier(property.key)) return property.key.name
  return stringValue(property.key)
}

/** The properties of an object literal, including spreads, in source order. */
export function objectProperties(node: unknown): AstNode[] {
  const target = unwrap(node)
  if (!isNodeType(target, "ObjectExpression") || !Array.isArray(target.properties)) return []
  return target.properties.filter(isNode)
}

export function objectProperty(node: unknown, name: string): AstNode | undefined {
  return objectProperties(node).findLast(property => propertyName(property) === name)
}

export function objectPropertyPaths(node: unknown, path: string): AstNode[] {
  const [head = "", ...rest] = path.split(".")
  const matches = head === "*" ? objectProperties(node) : [objectProperty(node, head)].filter(isNode)
  return rest.length ? matches.flatMap(property => objectPropertyPaths(unwrap(property.value), rest.join("."))) : matches
}

export function objectValue(node: unknown, name: string): unknown {
  return objectProperty(node, name)?.value
}

export function callArguments(node: unknown): unknown[] {
  const target = unwrap(node)
  return (isNodeType(target, "CallExpression") || isNodeType(target, "NewExpression")) && Array.isArray(target.arguments) ? target.arguments : []
}

/** Static member path of an expression, such as `["blob", "media", "put"]` for `blob.media.put`. */
export function memberPath(node: unknown): string[] | undefined {
  const target = unwrap(node)
  if (isIdentifier(target)) return [target.name]
  if (!isNodeType(target, "MemberExpression")) return
  const object = memberPath(target.object)
  if (!object) return
  const property = target.computed === true ? stringValue(target.property) : isIdentifier(target.property) ? target.property.name : undefined
  return property === undefined ? undefined : [...object, property]
}

/** The innermost Identifier at the root of a member chain or call chain: `kv` in `kv.store("a").get`. */
export function chainRoot(node: unknown): Identifier | undefined {
  const target = unwrap(node)
  if (isIdentifier(target)) return target
  if (isNodeType(target, "MemberExpression")) return chainRoot(target.object)
  if (isNodeType(target, "CallExpression")) return chainRoot(target.callee)
}

function moduleSpecifier(node: unknown): { specifier: string, typeOnly: boolean } | undefined {
  if (!isNode(node) || !moduleSourceTypes.has(node.type)) return
  if (!hasStringValueProperty(node.source)) return
  if (!isOptionalString(node.importKind) || !isOptionalString(node.exportKind)) return
  const rawSpecifiers = node.specifiers
  if (rawSpecifiers !== undefined && !Array.isArray(rawSpecifiers)) return
  let allTypeOnly = rawSpecifiers !== undefined && rawSpecifiers.length > 0
  if (rawSpecifiers) {
    for (const specifier of rawSpecifiers) {
      if (typeof specifier !== "object" || specifier === null || Array.isArray(specifier)) return
      const importKind: unknown = "importKind" in specifier ? specifier.importKind : undefined
      const exportKind: unknown = "exportKind" in specifier ? specifier.exportKind : undefined
      if (!isOptionalString(importKind) || !isOptionalString(exportKind)) return
      if (importKind !== "type" && exportKind !== "type") allTypeOnly = false
    }
  }
  return {
    specifier: node.source.value,
    typeOnly: node.importKind === "type" || node.exportKind === "type" || allTypeOnly,
  }
}

/** Visitors for every node that names a module: an import, a re-export, and `import()`. */
export function moduleSourceVisitors(visit: (node: AstNode, source: { specifier: string, typeOnly: boolean }) => void): ScriptVisitor {
  const handler = (node: unknown) => {
    const source = moduleSpecifier(node)
    if (source && isNode(node)) visit(node, source)
  }
  return { ImportDeclaration: handler, ExportNamedDeclaration: handler, ExportAllDeclaration: handler, ImportExpression: handler }
}

/**
 * Maps a ViteHub import path to one name for the owner package and the `vite-hub` facade:
 * `vite-hub/queue` and `@vite-hub/queue` both return `queue`.
 */
export function vitehubModule(specifier: string): string | undefined {
  const match = /^(?:vite-hub|@vite-hub)\/(.+)$/.exec(specifier)
  return match?.[1]
}

export function isFunctionNode(node: unknown): boolean {
  return isNode(node) && functionNodeTypes.has(node.type)
}

/** The nearest enclosing function, or `undefined` when the node runs at module scope. */
export function enclosingFunction(node: unknown): AstNode | undefined {
  let current = parentOf(node)
  while (current) {
    if (isFunctionNode(current)) return current
    if (current.type === "MethodDefinition" || current.type === "PropertyDefinition" && current.static !== true) return current
    current = parentOf(current)
  }
}

export type ImportOrigin = { source: string, name: string }
export type Binding = { origin?: ImportOrigin, init?: unknown, declaration?: AstNode }
type Scope = { parent?: Scope, functionScope: boolean, bindings: Map<string, Binding> }

function namespaceIdentifier(node: unknown): Identifier | undefined {
  if (isIdentifier(node)) return node
  if (isNodeType(node, "TSQualifiedName")) return namespaceIdentifier(node.left)
}

function instantiatesNamespace(node: unknown): boolean {
  if (!isNode(node) || node.declare === true) return false
  switch (node.type) {
    case "TSInterfaceDeclaration":
    case "TSTypeAliasDeclaration":
    case "TSImportEqualsDeclaration":
      return false
    case "TSModuleDeclaration":
      return Boolean(namespaceIdentifier(node.id)) && instantiatesNamespace(node.body)
    case "TSModuleBlock":
      return Array.isArray(node.body) && node.body.some(instantiatesNamespace)
    case "ExportNamedDeclaration":
      if (isNodeType(node.declaration, "TSImportEqualsDeclaration")) {
        return node.exportKind !== "type" && node.declaration.importKind !== "type"
      }
      return node.exportKind !== "type" && (node.declaration
        ? instantiatesNamespace(node.declaration)
        : Array.isArray(node.specifiers) && node.specifiers.some(specifier => isNode(specifier) && specifier.exportKind !== "type"))
    default:
      return true
  }
}

const scopeCreatingTypes = new Set(["BlockStatement", "CatchClause", "ForStatement", "ForInStatement", "ForOfStatement", "SwitchStatement", "ClassDeclaration", "ClassExpression", "StaticBlock"])

function buildScopes(root: unknown): WeakMap<object, Scope> {
  const scopes = new WeakMap<object, Scope>()
  const rootScope: Scope = { functionScope: true, bindings: new Map() }

  function bind(pattern: unknown, scope: Scope, binding: Binding = {}) {
    if (!isNode(pattern)) return
    const inner: Binding = binding.declaration ? { declaration: binding.declaration } : {}
    switch (pattern.type) {
      case "Identifier":
        if (isIdentifier(pattern)) scope.bindings.set(pattern.name, binding)
        break
      case "TSParameterProperty": bind(pattern.parameter, scope, binding); break
      case "RestElement": bind(pattern.argument, scope, inner); break
      case "AssignmentPattern": bind(pattern.left, scope, inner); break
      case "ArrayPattern":
        if (Array.isArray(pattern.elements)) for (const element of pattern.elements) bind(element, scope, inner)
        break
      case "ObjectPattern":
        if (Array.isArray(pattern.properties)) {
          for (const property of pattern.properties) {
            if (isNode(property)) bind(property.type === "RestElement" ? property.argument : property.value, scope, inner)
          }
        }
        break
    }
  }

  function walk(node: unknown, enclosing: Scope, parent?: AstNode, ambient = false) {
    if (!isNode(node)) return
    if (parent) parents.set(node, parent)
    ambient ||= node.declare === true || (node.type === "TSModuleDeclaration" && !namespaceIdentifier(node.id))
    if (node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") bind(node.id, enclosing, { declaration: node })
    if (node.type === "TSModuleDeclaration" && !ambient && instantiatesNamespace(node)) bind(namespaceIdentifier(node.id), enclosing)
    const isFunction = isFunctionNode(node)
    const isModule = node.type === "TSModuleDeclaration" || node.type === "TSModuleBlock"
    const createsScope = isFunction || isModule || scopeCreatingTypes.has(node.type)
    const scope = createsScope ? { parent: enclosing, functionScope: isFunction || isModule || node.type === "StaticBlock", bindings: new Map<string, Binding>() } : enclosing
    scopes.set(node, scope)
    if (isFunction) {
      if (node.type === "FunctionExpression") bind(node.id, scope)
      if (Array.isArray(node.params)) for (const param of node.params) bind(param, scope, { declaration: node })
    }
    if (node.type === "ClassExpression" || node.type === "ClassDeclaration") bind(node.id, scope)
    if (node.type === "CatchClause") bind(node.param, scope)
    if (node.type === "ImportDeclaration" && hasStringValueProperty(node.source) && isOptionalString(node.importKind) && Array.isArray(node.specifiers)) {
      const source = node.source.value
      let valid = true
      const entries: Array<{ local: Identifier, name: string }> = []
      for (const specifier of node.specifiers) {
        if (!isNode(specifier) || !isOptionalString(specifier.importKind) || !isIdentifier(specifier.local)) {
          valid = false
          break
        }
        const imported = specifier.imported
        let importedName: string | undefined
        if (imported !== undefined) {
          if (!isNode(imported) || !isOptionalString(imported.name) || !isOptionalString(imported.value)) {
            valid = false
            break
          }
          importedName = imported.name ?? imported.value
        }
        const name = specifier.type === "ImportDefaultSpecifier" ? "default"
          : specifier.type === "ImportNamespaceSpecifier" ? "*"
            : importedName ?? specifier.local.name
        entries.push({ local: specifier.local, name })
      }
      if (valid) {
        for (const { local, name } of entries) {
          bind(local, scope, { origin: { source, name }, declaration: node })
        }
      }
    }
    if (node.type === "VariableDeclarator") {
      let target = scope
      if (parent?.kind === "var") while (!target.functionScope && target.parent) target = target.parent
      bind(node.id, target, { init: node.init, declaration: node })
    }
    for (const key in node) {
      if (key === "parent" || key === "loc" || key === "range" || key === "start" || key === "end") continue
      const value = node[key]
      if (typeof value !== "object" || value === null) continue
      if (Array.isArray(value)) {
        for (let index = 0; index < value.length; index++) {
          const child = value[index]
          if (typeof child === "object" && child !== null) walk(child, scope, node, ambient)
        }
      }
      else {
        walk(value, scope, node, ambient)
      }
    }
  }
  walk(root, rootScope)
  return scopes
}

export type ScopeIndex = {
  /** The binding that a name resolves to at `node`, or `undefined` for a global or auto-import. */
  lookup(node: AstNode, name: string): Binding | undefined
}

const scopeIndexes = new WeakMap<object, ScopeIndex>()

export function scopeIndex(ctx: RuleContext): ScopeIndex {
  const root = ctx.file.scriptAst
  if (!root) return { lookup: () => undefined }
  const cached = scopeIndexes.get(root)
  if (cached) return cached
  const scopes = buildScopes(root)
  const index: ScopeIndex = {
    lookup(node, name) {
      let scope = scopes.get(node)
      while (scope) {
        const binding = scope.bindings.get(name)
        if (binding) return binding
        scope = scope.parent
      }
    },
  }
  scopeIndexes.set(root, index)
  return index
}

export function isServerFile(path: string): boolean {
  return /(?:^|\/)server\//.test(path)
}

export function isTestFile(path: string): boolean {
  return /(?:^|\/)(?:test|tests|__tests__|fixtures?)\//.test(path) || /\.(?:test|spec|test-d)\.[^/]+$/.test(path)
}

/** A resolved ViteHub export: the module name from `vitehubModule()` and the export name. */
export type ViteHubReference = { module: string, name: string, path: string[] }

export type Resolver = {
  ctx: RuleContext
  scopes: ScopeIndex
  /** Resolves an identifier or member chain to the ViteHub export it reads, following `const` aliases. */
  reference(node: unknown): ViteHubReference | undefined
  /** Resolves the callee of a call or `new` expression. */
  callee(node: unknown): ViteHubReference | undefined
  /** The binding for an identifier at its use. */
  binding(node: unknown): Binding | undefined
}

const resolvers = new WeakMap<object, Resolver>()

export function resolver(ctx: RuleContext): Resolver {
  const root = ctx.file.scriptAst
  const cached = root ? resolvers.get(root) : undefined
  if (cached && cached.ctx.file.path === ctx.file.path) return cached
  const scopes = scopeIndex(ctx)
  const autoImports = ctx.project.framework === "nuxt" && isServerFile(ctx.file.relativePath)
    ? viteHubInventory(ctx).nuxtServerAutoImports
    : undefined

  function binding(node: unknown) {
    const target = unwrap(node)
    return isIdentifier(target) ? scopes.lookup(target, target.name) : undefined
  }

  function originOf(node: Identifier, seen: Set<Binding>): { origin: ImportOrigin, rest: string[] } | undefined {
    const found = scopes.lookup(node, node.name)
    if (!found) {
      const auto = autoImports && Object.hasOwn(autoImports, node.name) ? autoImports[node.name] : undefined
      return auto ? { origin: auto, rest: [] } : undefined
    }
    if (found.origin) return { origin: found.origin, rest: [] }
    if (seen.has(found)) return
    seen.add(found)
    const init = unwrap(found.init)
    if (!isNodeType(found.declaration, "VariableDeclarator") || !isIdentifier(found.declaration.id)) return
    const path = memberPath(init)
    const root = chainRoot(init)
    if (!path || !root || !isIdentifier(unwrap(init)) && !isNodeType(unwrap(init), "MemberExpression")) return
    const resolved = originOf(root, seen)
    return resolved && { origin: resolved.origin, rest: [...resolved.rest, ...path.slice(1)] }
  }

  function reference(node: unknown): ViteHubReference | undefined {
    const target = unwrap(node)
    const path = memberPath(target)
    const root = chainRoot(target)
    if (!path || !root) return
    const resolved = originOf(root, new Set())
    if (!resolved) return
    const module = vitehubModule(resolved.origin.source) ?? (resolved.origin.source.startsWith("#vitehub/") ? resolved.origin.source : undefined)
    if (!module) return
    const full = [...resolved.rest, ...path.slice(1)]
    if (resolved.origin.name === "*") {
      const [name, ...rest] = full
      return name ? { module, name, path: rest } : undefined
    }
    return { module, name: resolved.origin.name, path: full }
  }

  const result: Resolver = {
    ctx,
    scopes,
    reference,
    binding,
    callee(node) {
      const target = unwrap(node)
      if (!isNodeType(target, "CallExpression") && !isNodeType(target, "NewExpression")) return
      return reference(target.callee)
    },
  }
  if (root) resolvers.set(root, result)
  return result
}

/** True when `reference` is the export `name` of one of `modules`, with no member path. */
export function isExport(reference: ViteHubReference | undefined, modules: readonly string[], name: string | readonly string[]): boolean {
  if (!reference || reference.path.length > 0 || !modules.includes(reference.module)) return false
  return typeof name === "string" ? reference.name === name : name.includes(reference.name)
}

/** Visits every script node once, depth first. Use it inside a `Program` visitor only. */
export function walkScript(root: unknown, visit: (node: AstNode) => void): void {
  if (!isNode(root)) return
  visit(root)
  for (const key in root) {
    if (key === "parent" || key === "loc" || key === "range" || key === "start" || key === "end") continue
    const value = root[key]
    if (typeof value !== "object" || value === null) continue
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index++) {
        const child = value[index]
        if (typeof child === "object" && child !== null) walkScript(child, visit)
      }
    }
    else {
      walkScript(value, visit)
    }
  }
}

export function readsAsTuple(resolver: Resolver, target: unknown): boolean {
  if (!isIdentifier(target)) return false
  const binding = resolver.binding(target)
  if (!binding) return false
  let found = false
  walkScript(resolver.ctx.file.scriptAst, (node) => {
    if (found || node === target || !isIdentifier(node, target.name) || resolver.binding(node) !== binding) return
    const { parent, child } = semanticParent(node)
    if (parent?.type === "MemberExpression" && parent.object === child && parent.computed === true && numberValue(parent.property) !== undefined) found = true
    else if (parent?.type === "VariableDeclarator" && parent.init === child && isNodeType(parent.id, "ArrayPattern")) found = true
    else if (parent?.type === "AssignmentExpression" && parent.right === child && isNodeType(parent.left, "ArrayPattern")) found = true
  })
  return found
}

/** The `export default` value of a module, following `export default name` to its `const` initializer. */
export function defaultExport(ctx: RuleContext): { node: AstNode, value: unknown } | undefined {
  const program = ctx.file.scriptAst
  if (!isNode(program) || !Array.isArray(program.body)) return
  for (const statement of program.body) {
    if (isNodeType(statement, "ExportDefaultDeclaration")) {
      const declaration = unwrap(statement.declaration)
      if (isIdentifier(declaration)) {
        const found = scopeIndex(ctx).lookup(statement, declaration.name)
        return { node: statement, value: found?.init ?? found?.declaration ?? declaration }
      }
      return { node: statement, value: declaration }
    }
    if (isNodeType(statement, "ExportNamedDeclaration") && Array.isArray(statement.specifiers)) {
      for (const specifier of statement.specifiers) {
        if (isNode(specifier) && (isIdentifier(specifier.exported, "default") || stringValue(specifier.exported) === "default")) {
          return { node: statement, value: undefined }
        }
      }
    }
  }
}

const handlerFactories = new Set(["defineEventHandler", "eventHandler", "defineHandler", "defineCachedEventHandler", "defineLazyEventHandler"])
const routeDirs = ["api", "routes", "middleware"]

function isRouteFile(ctx: RuleContext): boolean {
  const path = ctx.file.relativePath
  const serverDirs = viteHubInventory(ctx).serverDirs ?? ["server"]
  return serverDirs.some(dir => routeDirs.some(route => path.startsWith(dir ? `${dir}/${route}/` : `${route}/`)))
}

/** True when `fn` handles a request: it is passed to `defineEventHandler()`, or it is the default export of a route file. */
export function isRouteHandler(ctx: RuleContext, fn: AstNode): boolean {
  const { parent } = semanticParent(fn)
  if (parent?.type === "ExportDefaultDeclaration") return isRouteFile(ctx)
  const callee = parent?.type === "CallExpression" ? unwrap(parent.callee) : undefined
  return isIdentifier(callee) && handlerFactories.has(callee.name)
}
