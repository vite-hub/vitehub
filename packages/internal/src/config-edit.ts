import MagicString from "magic-string"
import { invariant } from "./invariant.ts"

import { detectStyle, end, indentAt, isReference, keyName, line, listItemRemoval, parseProgram, quoteString, start, walk } from "./ast.ts"

import type { ArrayExpression, CallExpression, Expression, File, ObjectExpression, ObjectMethod, ObjectProperty, SpreadElement } from "@babel/types"
import type { CodeStyle, Node } from "./ast.ts"

export type JsonValue = null | boolean | number | string | readonly JsonValue[] | { readonly [key: string]: JsonValue }
export type ConfigForm = "vite-call" | "nuxt-module-tuple" | "nuxt-config-key" | "config-file"
export type ManualReason = "parse-error" | "no-vitehub" | "multiple-vitehub" | "dynamic-options" | "spread" | "computed-key"
export type ConfigValue = { kind: "literal", value: JsonValue } | { kind: "expression", source: string, line: number }
export interface ConfigLayer {
  keys: Readonly<Record<string, ConfigValue>>
  spread: boolean
  passthrough?: ReadonlySet<string>
}
export interface ViteHubConfigSite {
  form: ConfigForm
  /** Byte range of the options object. Absent when the call or tuple has no options. */
  options?: { start: number, end: number }
  consoleUrl?: string
  keys: Readonly<Record<string, ConfigValue>>
  /** True when a spread can supply keys that are not in `keys`. */
  spread: boolean
  layers: readonly ConfigLayer[]
  /** Top-level Nuxt options used to locate server discovery directories. */
  nuxt?: { keys: Readonly<Record<string, ConfigValue>>, spread: boolean }
  viteRoot?: string | false
}
export type LocateResult = { ok: true, site: ViteHubConfigSite } | { ok: false, reason: ManualReason, line?: number }
export type ConfigEdit = { op: "set", key: string, value: JsonValue } | { op: "delete", key: string }
export type EditResult = { ok: true, code: string } | { ok: false, reason: ManualReason, line?: number }

type Member = ObjectProperty | ObjectMethod | SpreadElement
type Failure = { ok: false, reason: ManualReason, line?: number }

type Container =
  | { kind: "call", node: CallExpression }
  | { kind: "tuple", node: ArrayExpression, head: Node }
  | { kind: "bare", node: Node }
  | { kind: "key" }

interface Located {
  site: ViteHubConfigSite
  object?: ObjectExpression
  container: Container
  program: File
  defaults?: Located
}

const viteModule = "vite-hub"
const nuxtModule = "vite-hub/nuxt"

function fail(reason: ManualReason, at?: Node | number): Failure {
  if (at === undefined) return { ok: false, reason }
  return { ok: false, reason, line: typeof at === "number" ? at : line(at) }
}

function isNuxtFile(file: string): boolean {
  return /(?:^|[/\\])nuxt\.config\.[cm]?[jt]s$/.test(file)
}

function isViteHubConfigFile(file: string): boolean {
  return /(?:^|[/\\])vitehub\.config\.m?[jt]s$/.test(file)
}

function importedNames(program: File, source: string, accept: (imported: string | undefined) => boolean): Set<string> {
  const names = new Set<string>()
  for (const statement of program.program.body) {
    if (statement.type !== "ImportDeclaration" || statement.source.value !== source || statement.importKind === "type") continue
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportNamespaceSpecifier") continue
      if (specifier.type === "ImportSpecifier" && specifier.importKind === "type") continue
      const imported = specifier.type === "ImportDefaultSpecifier"
        ? undefined
        : specifier.imported.type === "Identifier" ? specifier.imported.name : specifier.imported.value
      if (accept(imported)) names.add(specifier.local.name)
    }
  }
  return names
}

function importedNamespaces(program: File, source: string): Set<string> {
  const namespaces = new Set<string>()
  for (const statement of program.program.body) {
    if (statement.type !== "ImportDeclaration" || statement.source.value !== source || statement.importKind === "type") continue
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportNamespaceSpecifier") namespaces.add(specifier.local.name)
    }
  }
  return namespaces
}

function defaultExport(program: File): Node | undefined {
  const exported = program.program.body.find(statement => statement.type === "ExportDefaultDeclaration")
  let declaration: Node | undefined = exported?.type === "ExportDefaultDeclaration" ? exported.declaration : undefined
  if (!declaration) {
    const named = program.program.body.flatMap(statement => statement.type === "ExportNamedDeclaration" && !statement.source && statement.exportKind !== "type" ? statement.specifiers : [])
      .find(specifier => specifier.type === "ExportSpecifier" && specifier.exportKind !== "type" && keyName(specifier.exported) === "default")
    if (named?.type === "ExportSpecifier") declaration = named.local
  }
  if (declaration?.type !== "Identifier") return declaration
  for (const statement of program.program.body) {
    const variables = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement
    if (variables?.type !== "VariableDeclaration" || variables.kind !== "const") continue
    for (const declarator of variables.declarations) {
      if (declarator.id.type === "Identifier" && declarator.id.name === declaration.name && declarator.init) return declarator.init
    }
  }
  return declaration
}

function unwrap(node: Node): Node {
  let current = node
  while (current.type === "TSAsExpression" || current.type === "TSSatisfiesExpression" || current.type === "ParenthesizedExpression" || current.type === "TSNonNullExpression") {
    current = current.expression
  }
  return current
}

function knownProperty(properties: ObjectExpression["properties"], name: string) {
  for (let index = properties.length - 1; index >= 0; index--) {
    const member = properties[index]!
    if (member.type === "SpreadElement") return
    const key = keyName(member.key, member.computed)
    if (key === undefined) return
    if (key === name) return member.type === "ObjectProperty" && !member.shorthand ? unwrap(member.value) : undefined
  }
}

function literalOf(node: Node, skips?: (node: Node) => boolean): { value: JsonValue } | undefined {
  switch (node.type) {
    case "NullLiteral": return { value: null }
    case "BooleanLiteral":
    case "StringLiteral": return { value: node.value }
    case "NumericLiteral": return { value: node.value }
    case "TemplateLiteral": {
      const quasi = node.quasis[0]
      return node.expressions.length === 0 && quasi?.value.cooked != null ? { value: quasi.value.cooked } : undefined
    }
    case "UnaryExpression":
      if (node.operator === "-" && node.argument.type === "NumericLiteral") return { value: -node.argument.value }
      return undefined
    case "ArrayExpression": {
      const items: JsonValue[] = []
      for (const element of node.elements) {
        const item = element && element.type !== "SpreadElement" ? literalOf(unwrap(element), skips) : undefined
        if (!item) return undefined
        items.push(item.value)
      }
      return { value: items }
    }
    case "ObjectExpression": {
      const object: Record<string, JsonValue> = {}
      for (const property of node.properties) {
        if (property.type !== "ObjectProperty" || property.shorthand) return undefined
        const key = keyName(property.key, property.computed)
        if (key !== undefined && skips?.(unwrap(property.value))) {
          delete object[key]
          continue
        }
        const value = literalOf(unwrap(property.value), skips)
        if (key === undefined || key === "__proto__" || !value) return undefined
        object[key] = value.value
      }
      return { value: object }
    }
    default: return undefined
  }
}

function readKeys(code: string, object: Pick<ObjectExpression, "properties">, skips?: (node: Node) => boolean): ConfigLayer | Failure {
  const keys: Record<string, ConfigValue> = {}
  const passthrough = new Set<string>()
  let spread = false
  for (const member of object.properties) {
    if (member.type === "SpreadElement") {
      spread = true
      passthrough.clear()
      for (const key of Object.keys(keys)) keys[key] = { kind: "expression", source: code.slice(start(member), end(member)), line: line(member) }
      continue
    }
    const key = keyName(member.key, member.computed)
    if (key === undefined) return fail("computed-key", member)
    const value = member.type === "ObjectProperty" ? member.value : member
    if (skips?.(unwrap(value))) {
      delete keys[key]
      passthrough.add(key)
      continue
    }
    passthrough.delete(key)
    const literal = member.type === "ObjectProperty" && !member.shorthand ? literalOf(unwrap(member.value), skips) : undefined
    keys[key] = literal
      ? { kind: "literal", value: literal.value }
      : { kind: "expression", source: code.slice(start(value), end(value)), line: line(value) }
  }
  return { keys, spread, ...(passthrough.size ? { passthrough } : {}) }
}

function siteFor(code: string, form: ConfigForm, options: Node | undefined, container: Container, program: File): Located | Failure {
  if (!options) return { site: { form, keys: {}, spread: false, layers: [] }, container, program }
  const object = unwrap(options)
  if (object.type !== "ObjectExpression") return fail("dynamic-options", options)
  const read = readKeys(code, object)
  if ("ok" in read) return read
  return { site: { form, options: { start: start(object), end: end(object) }, ...read, layers: [] }, object, container, program }
}

function locateVite(code: string, program: File): Located | Failure {
  const names = importedNames(program, viteModule, imported => imported === undefined || imported === "vitehub")
  const namespaces = importedNamespaces(program, viteModule)
  const isViteHubCall = (node: Node): node is CallExpression => node.type === "CallExpression" && (
    (node.callee.type === "Identifier" && names.has(node.callee.name))
    || (node.callee.type === "MemberExpression" && node.callee.object.type === "Identifier" && namespaces.has(node.callee.object.name) && keyName(node.callee.property, node.callee.computed) === "vitehub")
  )
  const root = defaultExport(program)
  if ((!names.size && !namespaces.size) || !root) return fail("no-vitehub")
  const calls: Array<CallExpression> = []
  let conditional: CallExpression | undefined
  walk(root, (node, ancestors) => {
    if (isViteHubCall(node)) {
      calls.push(node)
      if (ancestors.some(parent => parent.type === "ConditionalExpression" || parent.type === "LogicalExpression" || parent.type === "IfStatement" || parent.type === "SwitchCase")) conditional = node
    }
  })
  if (conditional) return fail("dynamic-options", conditional)
  const [call, second] = calls
  if (!call) {
    let factored: CallExpression | undefined
    walk(program, (node) => {
      if (isViteHubCall(node)) factored = node
    })
    return factored ? fail("dynamic-options", factored) : fail("no-vitehub")
  }
  if (second) return fail("multiple-vitehub", second)
  const argument = call.arguments[0]
  if (argument && (argument.type === "SpreadElement" || argument.type === "ArgumentPlaceholder")) return fail("dynamic-options", argument)
  const located = siteFor(code, "vite-call", argument, { kind: "call", node: call }, program)
  if ("ok" in located) return located
  const exported = unwrap(root)
  const config = exported.type === "CallExpression" && exported.arguments[0] ? unwrap(exported.arguments[0]) : exported
  if (config.type !== "ObjectExpression") return { ...located, site: { ...located.site, viteRoot: false } }
  const keys = readKeys(code, config)
  const value = "ok" in keys ? undefined : keys.keys.root
  const viteRoot = "ok" in keys || keys.spread || (value && (value.kind !== "literal" || typeof value.value !== "string"))
    ? false
    : value?.value
  return { ...located, site: { ...located.site, ...(typeof viteRoot === "string" || viteRoot === false ? { viteRoot } : {}) } }
}

function configFileOptions(program: File): Node | undefined {
  const exported = program.program.body.find(statement => statement.type === "ExportDefaultDeclaration")?.declaration
  if (!exported) return
  const root = unwrap(exported)
  if (root.type !== "CallExpression") return root
  const { callee } = root
  const names = importedNames(program, viteModule, imported => imported === "defineVitehubConfig")
  const namespaces = importedNamespaces(program, viteModule)
  if ((callee.type === "Identifier" && names.has(callee.name))
    || (callee.type === "MemberExpression" && callee.object.type === "Identifier" && namespaces.has(callee.object.name)
      && keyName(callee.property, callee.computed) === "defineVitehubConfig")) return root.arguments[0] ?? root
  return root
}

export function staticViteHubConfigObject(code: string): ObjectExpression | undefined {
  const program = parse(code)
  if ("ok" in program) return
  const options = configFileOptions(program)
  const object = options && unwrap(options)
  if (object?.type === "ObjectExpression") return object
}

/** Resolves the config root option without evaluating the framework config. False means unknown. */
export function staticViteHubConfigRoot(file: string, code: string): string | false {
  const program = parse(code)
  if ("ok" in program) return false
  const exported = defaultExport(program)
  if (!exported) return false
  const root = unwrap(exported)
  const object = root.type === "CallExpression" && root.arguments[0] ? unwrap(root.arguments[0]) : root
  if (object.type !== "ObjectExpression") return false
  const read = readKeys(code, object)
  if ("ok" in read) return false
  const value = read.keys[isNuxtFile(file) ? "rootDir" : "root"]
  if (value) return value.kind === "literal" && typeof value.value === "string" ? value.value : false
  return read.spread ? false : "."
}

function findMember(object: ObjectExpression, name: string): ObjectProperty | undefined {
  let found: ObjectProperty | undefined
  for (const member of object.properties) {
    if (member.type === "ObjectProperty" && keyName(member.key, member.computed) === name) found = member
  }
  return found
}

function locateNuxt(code: string, program: File): Located | Failure {
  const names = importedNames(program, nuxtModule, () => true)
  const namespaces = importedNamespaces(program, nuxtModule)
  let mentioned = names.size > 0 || namespaces.size > 0
  walk(program, (node) => {
    if (node.type === "StringLiteral" && node.value === nuxtModule) mentioned = true
  })
  const exported = defaultExport(program)
  if (!exported) return fail("no-vitehub")
  let root = unwrap(exported)
  if (root.type === "CallExpression" && root.arguments[0]) root = unwrap(root.arguments[0])
  if (root.type !== "ObjectExpression") return fail("dynamic-options", root)
  const nuxt = readKeys(code, root)
  if ("ok" in nuxt) return nuxt
  if (!mentioned) {
    const extended = nuxt.keys.extends
    if (extended && !(extended.kind === "literal" && Array.isArray(extended.value) && extended.value.length === 0)) return fail("dynamic-options", root)
    return fail("no-vitehub")
  }
  const located = locateNuxtOptions(code, program, root, names, namespaces)
  return "ok" in located ? located : { ...located, site: { ...located.site, nuxt } }
}

function locateNuxtOptions(code: string, program: File, root: ObjectExpression, names: Set<string>, namespaces: Set<string>): Located | Failure {
  const modulesProperty = findMember(root, "modules")
  const keyProperty = findMember(root, "vitehub")
  const lastSpread = root.properties.findLast(member => member.type === "SpreadElement")
  if (lastSpread && [modulesProperty, keyProperty].some(property => !property || start(property) < start(lastSpread))) return fail("spread", lastSpread)
  if (!modulesProperty) return fail("no-vitehub")
  const modules = unwrap(modulesProperty.value)
  if (modules.type !== "ArrayExpression") return fail("dynamic-options", modules)
  const dynamicEntry = modules.elements.find(element => element?.type === "SpreadElement" || element?.type === "ConditionalExpression" || element?.type === "LogicalExpression")
  if (dynamicEntry) return fail("dynamic-options", dynamicEntry)
  const isHead = (node: Node | null | undefined) => Boolean(node && (
    (node.type === "StringLiteral" && node.value === nuxtModule)
    || (node.type === "Identifier" && names.has(node.name))
    || (node.type === "MemberExpression" && node.object.type === "Identifier" && namespaces.has(node.object.name) && keyName(node.property, node.computed) === "default")
  ))
  const entries = modules.elements.filter((element): element is Expression => {
    if (!element || element.type === "SpreadElement") return false
    return element.type === "ArrayExpression" ? isHead(element.elements[0]) : isHead(element)
  })
  const [entry, second] = entries
  if (!entry) return fail("no-vitehub")
  if (second) return fail("multiple-vitehub", second)
  const tupleOptions = entry.type === "ArrayExpression" ? entry.elements[1] : undefined
  if (tupleOptions && tupleOptions.type === "SpreadElement") return fail("dynamic-options", tupleOptions)
  if (keyProperty && !tupleOptions) return siteFor(code, "nuxt-config-key", keyProperty.value, { kind: "key" }, program)
  const container: Container = entry.type === "ArrayExpression"
    ? { kind: "tuple", node: entry, head: entry.elements[0] ?? entry }
    : { kind: "bare", node: entry }
  const located = siteFor(code, "nuxt-module-tuple", tupleOptions ?? undefined, container, program)
  if ("ok" in located || !keyProperty) return located
  const defaults = siteFor(code, "nuxt-config-key", keyProperty.value, { kind: "key" }, program)
  if ("ok" in defaults) return defaults
  const merged = readKeys(code, { properties: [...(defaults.object?.properties ?? []), ...(located.object?.properties ?? [])] })
  if ("ok" in merged) return merged
  return { ...located, defaults, site: { ...located.site, ...merged } }
}

function parse(code: string): File | Failure {
  try {
    return parseProgram(code)
  }
  catch (error) {
    const at = typeof error === "object" && error !== null && "loc" in error && typeof error.loc === "object" && error.loc !== null
      && "line" in error.loc && typeof error.loc.line === "number"
      ? error.loc.line
      : undefined
    return fail("parse-error", at)
  }
}

function locate(file: string, code: string): Located | Failure {
  const program = parse(code)
  if ("ok" in program) return program
  let commonjs: Node | undefined
  walk(program, (node) => {
    if (node.type !== "AssignmentExpression" || node.left.type !== "MemberExpression") return
    const { object, property, computed } = node.left
    if (object.type === "Identifier" && object.name === "module" && keyName(property, computed) === "exports") commonjs = node
  })
  if (commonjs) return fail("dynamic-options", commonjs)
  if (isViteHubConfigFile(file)) {
    const options = configFileOptions(program)
    return options ? siteFor(code, "config-file", options, { kind: "key" }, program) : fail("dynamic-options")
  }
  return isNuxtFile(file) ? locateNuxt(code, program) : locateVite(code, program)
}

/** Finds the ViteHub options in a `vite.config`, `nuxt.config`, or `vitehub.config` file without evaluating it. */
export function locateViteHubConfig(file: string, code: string): LocateResult {
  const located = locate(file, code)
  if ("ok" in located) return located
  let shadowed = false
  walk(located.program, (node, ancestors) => {
    if (node.type === "Identifier" && node.name === "undefined" && !isReference(node, ancestors.at(-1))) shadowed = true
  })
  const skips = (node: Node) => (!shadowed && node.type === "Identifier" && node.name === "undefined") || (node.type === "UnaryExpression" && node.operator === "void")
  const layers = [located.defaults?.object, located.object].flatMap((object) => {
    if (!object) return []
    const read = readKeys(code, object, skips)
    return "ok" in read ? [] : [read]
  })
  const options = knownProperty([...(located.defaults?.object?.properties ?? []), ...(located.object?.properties ?? [])], "console")
  const url = options?.type === "ObjectExpression" ? knownProperty(options.properties, "url") : undefined
  const value = url && literalOf(url)?.value
  return { ok: true, site: { ...located.site, layers, ...(typeof value === "string" ? { consoleUrl: value } : {}) } }
}

function propertyKey(name: string, style: CodeStyle): string {
  if (name === "__proto__") return `[${quoteString(name, style)}]`
  return /^[A-Za-z_$][\w$]*$/.test(name) ? name : quoteString(name, style)
}

function serialize(value: JsonValue, style: CodeStyle): string {
  if (value === null) return "null"
  if (typeof value === "string") return quoteString(value, style)
  if (typeof value === "number") {
    invariant(Number.isFinite(value), `ViteHub writes only finite numbers to a config file (${value})`)
    return Object.is(value, -0) ? "0" : String(value)
  }
  if (typeof value === "boolean") return String(value)
  if (isArray(value)) return `[${value.map(item => serialize(item, style)).join(", ")}]`
  const entries = Object.entries(value)
  if (!entries.length) return "{}"
  return `{ ${entries.map(([key, item]) => `${propertyKey(key, style)}: ${serialize(item, style)}`).join(", ")} }`
}

function isArray(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value)
}

function lineBreakAfter(code: string, position: number): number {
  const index = code.indexOf("\n", position)
  if (index === -1) return code.length
  return code[index - 1] === "\r" ? index - 1 : index
}

function skipBlanks(code: string, position: number): number {
  let cursor = position
  while (cursor < code.length && /[ \t]/.test(code[cursor] ?? "")) cursor++
  return cursor
}

function appendMember(output: MagicString, code: string, object: ObjectExpression, text: string, style: CodeStyle): void {
  appendItem(output, code, object, object.properties.at(-1), text, style, " ")
}

function appendItem(output: MagicString, code: string, list: Node, last: Node | undefined, text: string, style: CodeStyle, pad: string): void {
  const closing = end(list) - 1
  if (!last) {
    const inner = code.slice(start(list) + 1, closing)
    if (!inner) output.appendLeft(closing, `${pad}${text}${pad}`)
    else if (/^\s*$/.test(inner)) output.overwrite(start(list) + 1, closing, `${pad}${text}${pad}`)
    else output.appendLeft(start(list) + 1, `${pad}${text},`)
    return
  }
  const afterLast = skipBlanks(code, end(last))
  const trailing = code[afterLast] === ","
  const afterComma = trailing ? afterLast + 1 : end(last)
  const lineBreak = lineBreakAfter(code, afterComma)
  if (lineBreak >= closing) {
    output.appendLeft(afterComma, trailing ? ` ${text},` : `, ${text}`)
    return
  }
  const newline = code.includes("\r\n") ? "\r\n" : "\n"
  if (!trailing) output.appendLeft(end(last), ",")
  output.appendLeft(lineBreak, `${newline}${indentAt(code, start(last)) || style.indent}${text}${trailing ? "," : ""}`)
}

function removeMember(output: MagicString, code: string, object: ObjectExpression, member: Member): void {
  const index = object.properties.indexOf(member)
  const previous = index > 0 ? object.properties[index - 1] : undefined
  const own = previous
    ? { ...member, leadingComments: (member.leadingComments ?? []).filter(comment => (comment.start ?? 0) > lineBreakAfter(code, end(previous))) }
    : member
  const [from, to] = listItemRemoval(code, own)
  output.remove(from, to)
  const isLast = index === object.properties.length - 1
  if (isLast && previous && code[from] !== "," && code[skipBlanks(code, end(member))] !== ",") {
    const comma = skipBlanks(code, end(previous))
    if (code[comma] === ",") output.remove(comma, comma + 1)
  }
}

function sameValue(left: ConfigValue | undefined, right: ConfigValue | undefined): boolean {
  if (!left || !right || left.kind !== right.kind) return false
  if (left.kind === "expression" && right.kind === "expression") return left.source === right.source
  return left.kind === "literal" && right.kind === "literal" && JSON.stringify(left.value) === JSON.stringify(right.value)
}

function sameKeys(actual: Readonly<Record<string, ConfigValue>>, expected: Readonly<Record<string, ConfigValue>>): boolean {
  const names = Object.keys(expected)
  if (Object.keys(actual).length !== names.length) return false
  return names.every(name => sameValue(actual[name], expected[name]))
}

function applyEdit(code: string, located: Located, edit: ConfigEdit): string | Failure {
  const { site, object, container } = located
  const style = detectStyle(code, located.program)
  const output = new MagicString(code)
  const members = object?.properties ?? []
  const matches = members.filter((member): member is ObjectProperty | ObjectMethod => member.type !== "SpreadElement" && keyName(member.key, member.computed) === edit.key)

  if (edit.op === "delete") {
    if (site.spread) return fail("spread", object)
    if (!matches.length) return code
    if (!object) return code
    if (matches.length === members.length) {
      const hasComments = located.program.comments?.some((comment) => {
        const from = comment.start ?? -1
        const to = comment.end ?? -1
        return from > start(object) && to < end(object)
          && !matches.some(member => from >= start(member) && to <= end(member))
      })
      if (hasComments) {
        for (const member of matches) {
          let from = start(member)
          let to = end(member)
          const comma = skipBlanks(code, to)
          if (code[comma] === ",") {
            to = comma + 1
            if (code.slice(start(object) + 1, from) === " ") from = start(object) + 1
          }
          output.remove(from, to)
        }
        return output.toString()
      }
      if (container.kind === "call") {
        const argument = container.node.arguments[0]
        const next = container.node.arguments[1]
        if (argument) output.remove(start(argument), next ? start(next) : end(container.node) - 1)
      }
      else if (container.kind === "tuple") {
        output.overwrite(start(container.node), end(container.node), code.slice(start(container.head), end(container.head)))
      }
      else {
        output.remove(start(object) + 1, end(object) - 1)
      }
      return output.toString()
    }
    for (const match of matches) removeMember(output, code, object, match)
    return output.toString()
  }

  const text = `${propertyKey(edit.key, style)}: ${serialize(edit.value, style)}`
  if (!object) {
    if (container.kind === "call") output.appendLeft(end(container.node) - 1, `{ ${text} }`)
    else if (container.kind === "tuple") output.appendLeft(end(container.head), `, { ${text} }`)
    else if (container.kind === "bare") output.overwrite(start(container.node), end(container.node), `[${code.slice(start(container.node), end(container.node))}, { ${text} }]`)
    return output.toString()
  }
  const match = matches.at(-1)
  const lastSpread = members.findLastIndex(member => member.type === "SpreadElement")
  if (match && members.indexOf(match) > lastSpread) {
    if (match.type === "ObjectProperty" && !match.shorthand) output.overwrite(start(match.value), end(match.value), serialize(edit.value, style))
    else output.overwrite(start(match), end(match), text)
    return output.toString()
  }
  for (const old of matches) removeMember(output, code, object, old)
  appendMember(output, code, object, text, style)
  return output.toString()
}

/** Sets or deletes top-level ViteHub options. Edits only the options and keeps the rest of the file byte for byte. */
export function editViteHubConfig(file: string, code: string, edits: readonly ConfigEdit[]): EditResult {
  if (!edits.length) return { ok: true, code }
  let current = code
  let located = locate(file, current)
  if ("ok" in located) return located
  for (const edit of edits) {
    const expected: Record<string, ConfigValue> = { ...located.site.keys }
    if (edit.op === "set") expected[edit.key] = { kind: "literal", value: edit.value }
    else delete expected[edit.key]
    if (edit.op === "delete" && located.defaults) {
      const next = applyEdit(current, located.defaults, edit)
      if (typeof next !== "string") return next
      if (next !== current) {
        current = next
        const reloc = locate(file, current)
        if ("ok" in reloc) return reloc
        located = reloc
      }
    }
    const next = applyEdit(current, located, edit)
    if (typeof next !== "string") return next
    if (next === current && sameKeys(located.site.keys, expected)) continue
    const after = locate(file, next)
    if ("ok" in after || !sameKeys(after.site.keys, expected)) return fail("parse-error")
    current = next
    located = after
  }
  return { ok: true, code: current }
}

/**
 * Registers ViteHub with `options` in a config that has no ViteHub yet: `vitehub()` in the Vite `plugins` and its
 * import, or `"vite-hub/nuxt"` in the Nuxt `modules` and a `vitehub` key. Keeps the rest of the file byte for byte.
 * A config that already registers ViteHub comes back unchanged.
 */
export function insertViteHubConfig(file: string, code: string, options: { readonly [key: string]: JsonValue }): EditResult {
  const located = locate(file, code)
  if (!("ok" in located)) return { ok: true, code }
  if (located.reason !== "no-vitehub") return located
  const program = parse(code)
  if ("ok" in program) return program
  const exported = defaultExport(program)
  if (!exported) return fail("no-vitehub")
  let root = unwrap(exported)
  if (root.type === "CallExpression" && root.arguments[0]) root = unwrap(root.arguments[0])
  if (root.type !== "ObjectExpression") return fail("dynamic-options", root)

  const nuxt = isNuxtFile(file)
  if (nuxt) {
    const existing = root.properties.find(member => member.type !== "SpreadElement" && keyName(member.key, member.computed) === "vitehub")
    if (existing) return fail("dynamic-options", existing)
  }
  const style = detectStyle(code, program)
  const imported = importedNames(program, viteModule, name => name === "vitehub")
  const local = [...imported][0] ?? "vitehub"
  const item = nuxt ? quoteString(nuxtModule, style) : `${local}(${serialize(options, style)})`
  const key = nuxt ? "modules" : "plugins"
  const output = new MagicString(code)

  const property = findMember(root, key)
  if (property) {
    for (const member of root.properties.slice(root.properties.indexOf(property) + 1)) {
      if (member.type === "SpreadElement") return fail("spread", member)
      const name = keyName(member.key, member.computed)
      if (name === undefined) return fail("computed-key", member)
      if (name === key) return fail("dynamic-options", member)
    }
    const list = unwrap(property.value)
    if (list.type !== "ArrayExpression") return fail("dynamic-options", list)
    appendItem(output, code, list, list.elements.findLast(element => element !== null) ?? undefined, item, style, "")
  }
  else {
    appendMember(output, code, root, `${key}: [${item}]`, style)
  }

  if (!nuxt && !imported.size) {
    const semicolon = style.semicolons ? ";" : ""
    const statement = `import { ${local} } from ${quoteString(viteModule, style)}${semicolon}`
    const imports = program.program.body.filter(node => node.type === "ImportDeclaration")
    const lastImport = imports.at(-1)
    if (lastImport) output.appendLeft(end(lastImport), `${code.includes("\r\n") ? "\r\n" : "\n"}${statement}`)
    else output.prepend(`${statement}\n\n`)
  }

  let next = output.toString()
  if (nuxt) {
    const edited = parse(next)
    if ("ok" in edited) return edited
    const config = unwrap(defaultExport(edited)!)
    const object = config.type === "CallExpression" ? unwrap(config.arguments[0]!) : config
    if (object.type !== "ObjectExpression") return fail("parse-error")
    const keyed = new MagicString(next)
    appendMember(keyed, next, object, `vitehub: ${serialize(options, style)}`, style)
    next = keyed.toString()
  }
  const after = locate(file, next)
  if ("ok" in after || !sameKeys(after.site.keys, Object.fromEntries(Object.entries(options).map(([name, value]) => [name, { kind: "literal", value }])))) return fail("parse-error")
  return { ok: true, code: next }
}
