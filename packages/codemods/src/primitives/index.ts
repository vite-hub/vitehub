import { readFile } from "node:fs/promises"
import { join } from "node:path"

import traverse from "@babel/traverse"
import type { NodePath, Visitor } from "@babel/traverse"
import { detectStyle, end, line, parseProgram, quoteString, start } from "@vite-hub/internal/ast"
import type { Node } from "@vite-hub/internal/ast"
import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { durationText, renames } from "@vite-hub/internal/renames"
import type {
  ContextField,
  NumberDuration,
  RemovedExport,
  RemovedMethod,
  RemovedOption,
  RenamedErrorCode,
  RenamedHandleField,
  RenamedMethod,
  RenamedOption,
  RenamedResultField,
  RenameRow,
} from "@vite-hub/internal/renames"
import MagicString from "magic-string"

import { planBlobStores } from "./blob-stores.ts"
import { planRequireCaller } from "./require-caller.ts"
import { findOption, importedFunction, propertyKey } from "./syntax.ts"
import type { Planned } from "./syntax.ts"
import { readCachedFile, readDependencies } from "../shared/detect.ts"
import { listSources } from "../shared/source-files.ts"

import type { CallExpression, File } from "@babel/types"
import type { Codemod, CodemodContext, CodemodResult, FileEdit, FollowUp } from "../types.ts"

const viteHubImportPattern = /vite-hub[/"']/
const viteHubModulePattern = /^(?:@)?vite-hub\/(.+)$/
const ioConcurrency = 32

type ActionableRenameRow = Exclude<RenameRow, { kind: "renamed-error-code" | "tuple-result" | "note" }>

interface IndexedContextField {
  row: ContextField
  keys: readonly string[]
}

interface IndexedDuration {
  kind: "number-duration"
  row: NumberDuration
  optionPaths: readonly string[] | undefined
}

interface IndexedRenamedOption {
  kind: "renamed-option"
  row: RenamedOption
  dotted: boolean
  lastSegment: string
  fromLastSegment: string
  durationRow: NumberDuration | undefined
}

interface IndexedRemovedOption {
  kind: "removed-option"
  row: RemovedOption
}

type IndexedCallRow = IndexedDuration | IndexedRenamedOption | IndexedRemovedOption

interface OrderedEntry {
  order: number
  row: ActionableRenameRow
  contextField?: IndexedContextField
  callRow?: IndexedCallRow
}

interface ActiveIndex {
  removedExportsByModule: Map<string, Map<string, { row: RemovedExport, order: number }[]>>
  renamedMethodsByFrom: Map<string, Map<string, RenamedMethod>>
  handleFieldsByFrom: Map<string, RenamedHandleField[]>
  contextFieldsByFrom: Map<string, IndexedContextField[]>
  resultFieldsByFrom: Map<string, RenamedResultField[]>
  removedMethodsByName: Map<string, RemovedMethod[]>
  directCallRowsByKey: Map<string, IndexedCallRow[]>
  memberCallRowsByProp: Map<string, IndexedCallRow[]>
}

interface CompiledModule {
  entries: readonly OrderedEntry[]
  index: ActiveIndex
  traversalTokenPattern: RegExp | undefined
  alwaysTraverse: boolean
}

interface CompiledRenames {
  errorCodes: Map<string, RenamedErrorCode>
  errorCodePattern: RegExp | undefined
  hasEmptyErrorCode: boolean
  byModule: Map<string, CompiledModule>
}

const emptyActiveIndex: ActiveIndex = {
  removedExportsByModule: new Map(),
  renamedMethodsByFrom: new Map(),
  handleFieldsByFrom: new Map(),
  contextFieldsByFrom: new Map(),
  resultFieldsByFrom: new Map(),
  removedMethodsByName: new Map(),
  directCallRowsByKey: new Map(),
  memberCallRowsByProp: new Map(),
}

const compiledRenamesCache = new WeakMap<readonly RenameRow[], CompiledRenames>()

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function pushToMap<K, V>(map: Map<K, V[]>, key: K, value: V) {
  let list = map.get(key)
  if (!list) {
    list = []
    map.set(key, list)
  }
  list.push(value)
}

function buildActiveIndex(entries: readonly OrderedEntry[]): ActiveIndex {
  const removedExportsByModule = new Map<string, Map<string, { row: RemovedExport, order: number }[]>>()
  const renamedMethodsByFrom = new Map<string, Map<string, RenamedMethod>>()
  const handleFieldsByFrom = new Map<string, RenamedHandleField[]>()
  const contextFieldsByFrom = new Map<string, IndexedContextField[]>()
  const resultFieldsByFrom = new Map<string, RenamedResultField[]>()
  const removedMethodsByName = new Map<string, RemovedMethod[]>()
  const directCallRowsByKey = new Map<string, IndexedCallRow[]>()
  const memberCallRowsByProp = new Map<string, IndexedCallRow[]>()

  for (const entry of entries) {
    const { row } = entry
    switch (row.kind) {
      case "removed-export": {
        let byName = removedExportsByModule.get(row.module)
        if (!byName) {
          byName = new Map()
          removedExportsByModule.set(row.module, byName)
        }
        pushToMap(byName, row.name, { row, order: entry.order })
        break
      }
      case "renamed-method": {
        let byReceiver = renamedMethodsByFrom.get(row.from)
        if (!byReceiver) {
          byReceiver = new Map()
          renamedMethodsByFrom.set(row.from, byReceiver)
        }
        if (!byReceiver.has(row.receiver)) byReceiver.set(row.receiver, row)
        break
      }
      case "renamed-handle-field":
        pushToMap(handleFieldsByFrom, row.from, row)
        break
      case "context-field":
        pushToMap(contextFieldsByFrom, row.from, entry.contextField!)
        break
      case "renamed-result-field":
        pushToMap(resultFieldsByFrom, row.from, row)
        break
      case "removed-method":
        pushToMap(removedMethodsByName, row.name, row)
        break
      case "number-duration":
      case "renamed-option":
      case "removed-option": {
        const dot = row.call.lastIndexOf(".")
        if (dot === -1) pushToMap(directCallRowsByKey, `${row.module}\0${row.call}`, entry.callRow!)
        else pushToMap(memberCallRowsByProp, row.call.slice(dot + 1), entry.callRow!)
        break
      }
    }
  }

  return {
    removedExportsByModule,
    renamedMethodsByFrom,
    handleFieldsByFrom,
    contextFieldsByFrom,
    resultFieldsByFrom,
    removedMethodsByName,
    directCallRowsByKey,
    memberCallRowsByProp,
  }
}

function compileRenames(rows: readonly RenameRow[]): CompiledRenames {
  const cached = compiledRenamesCache.get(rows)
  if (cached) return cached

  const errorCodes = new Map<string, RenamedErrorCode>()
  const rawByModule = new Map<string, { order: number, row: ActionableRenameRow }[]>()

  for (let order = 0; order < rows.length; order++) {
    const row = rows[order]!
    if (row.kind === "renamed-error-code") {
      errorCodes.set(row.from, row)
      continue
    }
    if (row.kind === "tuple-result" || row.kind === "note") continue
    pushToMap(rawByModule, row.module, { order, row })
  }

  const byModule = new Map<string, CompiledModule>()
  for (const [mod, moduleRows] of rawByModule) {
    const renamedOptionsByTarget = new Map<string, RenamedOption[]>()
    const dottedRenamedByTarget = new Map<string, string[]>()
    const firstDurationByOption = new Map<string, NumberDuration>()

    for (const { row } of moduleRows) {
      if (row.kind === "renamed-option") {
        pushToMap(renamedOptionsByTarget, `${row.call}\0${row.to}`, row)
        if (row.from.includes(".")) {
          pushToMap(dottedRenamedByTarget, `${row.call}\0${row.argument ?? 0}\0${row.to}`, row.from)
        }
      }
      else if (row.kind === "number-duration" && row.option !== undefined) {
        const key = `${row.call}\0${row.argument}\0${row.option}`
        if (!firstDurationByOption.has(key)) firstDurationByOption.set(key, row)
      }
    }

    const entries: OrderedEntry[] = moduleRows.map(({ order, row }) => {
      if (row.kind === "context-field") {
        const aliases = renamedOptionsByTarget.get(`${row.call}\0${row.option}`)
        const keys = aliases ? [row.option, ...aliases.map(entry => entry.from)] : [row.option]
        return { order, row, contextField: { row, keys } }
      }
      if (row.kind === "number-duration") {
        const aliases = row.option ? dottedRenamedByTarget.get(`${row.call}\0${row.argument}\0${row.option}`) : undefined
        const optionPaths = row.option ? (aliases ? [row.option, ...aliases] : [row.option]) : undefined
        return { order, row, callRow: { kind: "number-duration", row, optionPaths } }
      }
      if (row.kind === "renamed-option") {
        const dotted = row.from.includes(".")
        const durationRow = dotted ? undefined : firstDurationByOption.get(`${row.call}\0${row.argument ?? 0}\0${row.to}`)
        return {
          order,
          row,
          callRow: {
            kind: "renamed-option",
            row,
            dotted,
            lastSegment: row.to.split(".").at(-1) ?? row.to,
            fromLastSegment: row.from.split(".").at(-1) ?? row.from,
            durationRow,
          },
        }
      }
      if (row.kind === "removed-option") {
        return { order, row, callRow: { kind: "removed-option", row } }
      }
      return { order, row }
    })

    const traversalTokens = new Set<string>()
    let alwaysTraverse = false
    const addToken = (token: string | undefined) => {
      if (!token || token === "*") alwaysTraverse = true
      else traversalTokens.add(token)
    }
    for (const entry of entries) {
      const { row } = entry
      switch (row.kind) {
        case "removed-export":
          break
        case "renamed-option":
          addToken(entry.callRow?.kind === "renamed-option" ? entry.callRow.fromLastSegment : row.from)
          break
        case "removed-option":
        case "removed-method":
          addToken(row.name)
          break
        case "number-duration":
          if (entry.callRow?.kind === "number-duration" && entry.callRow.optionPaths) {
            for (const optionPath of entry.callRow.optionPaths) addToken(optionPath.split(".").at(-1))
          }
          else {
            addToken(row.call.split(".").at(-1))
          }
          break
        case "renamed-result-field":
        case "renamed-method":
        case "renamed-handle-field":
        case "context-field":
          addToken(row.from)
          break
      }
    }
    const traversalTokenPattern = !alwaysTraverse && traversalTokens.size
      ? new RegExp([...traversalTokens].map(escapeRegExp).join("|"))
      : undefined

    byModule.set(mod, { entries, index: buildActiveIndex(entries), traversalTokenPattern, alwaysTraverse })
  }

  const hasEmptyErrorCode = errorCodes.has("")
  const nonEmptyErrorCodes = [...errorCodes.keys()].filter(Boolean)
  const errorCodePattern = nonEmptyErrorCodes.length
    ? new RegExp(nonEmptyErrorCodes.map(escapeRegExp).join("|"))
    : undefined

  const compiled: CompiledRenames = { errorCodes, errorCodePattern, hasEmptyErrorCode, byModule }
  compiledRenamesCache.set(rows, compiled)
  return compiled
}

function viteHubSubpath(source: string): string | undefined {
  if (source.startsWith("@vite-hub/")) return source.slice(10)
  if (source.startsWith("vite-hub/")) return source.slice(9)
  return undefined
}

function viteHubModule(source: string): string | undefined {
  if (source === "vite-hub") return ""
  const subpath = viteHubSubpath(source)
  return subpath ? subpath : undefined
}

function resolveImportedViteHub(path: NodePath, callee: Node): { module: string, name: string } | undefined {
  if (callee.type !== "Identifier") return undefined
  const binding = path.scope.getBinding(callee.name)?.path
  if (!binding?.isImportSpecifier() || binding.node.importKind === "type") return undefined
  const { imported } = binding.node
  const declaration = binding.parentPath
  if (imported.type !== "Identifier" || !declaration.isImportDeclaration() || declaration.node.importKind === "type") return undefined
  const mod = viteHubModule(declaration.node.source.value)
  return mod === undefined ? undefined : { module: mod, name: imported.name }
}

function importedModules(program: File): Set<string> {
  const modules = new Set<string>()
  for (const statement of program.program.body) {
    if (statement.type !== "ImportDeclaration") continue
    if (statement.source.value === "vite-hub") modules.add("")
    const match = viteHubModulePattern.exec(statement.source.value)
    if (!match?.[1]) continue
    const segments = match[1].split("/")
    for (let count = 1; count <= segments.length; count++) modules.add(segments.slice(0, count).join("/"))
  }
  return modules
}

function optionCall(handler: NodePath, keys: readonly string[]): NodePath | undefined {
  const property = handler.isObjectMethod() ? handler : handler.parentPath
  if (!property || !keys.includes(propertyKey(property.node) ?? "") || !property.parentPath?.isObjectExpression()) return undefined
  if (property.isObjectProperty() && property.node.value !== handler.node) return undefined
  const options = property.parentPath
  const call = options.parentPath
  return call.isCallExpression() && call.node.arguments[0] === options.node ? call : undefined
}

function isWorkflowStep(path: NodePath, receiver: string): boolean {
  const binding = path.scope.getBinding(receiver)
  const handler = binding?.scope.path
  if (!binding?.constant || !handler?.isFunction() || handler.node.params[1] !== binding.identifier) return false
  const call = optionCall(handler, ["run"])
  return call?.isCallExpression() === true && importedFunction(call, call.node.callee, "workflow", "defineWorkflow")
}

function isContextReceiver(path: NodePath, object: Node, row: RemovedMethod): boolean {
  const member = object.type === "MemberExpression" && !object.computed && object.property.type === "Identifier" && object.property.name === row.receiver ? object.object : undefined
  const identifier = member ?? object
  if (identifier.type !== "Identifier") return false
  const binding = path.scope.getBinding(identifier.name)
  const handler = binding?.scope.path
  if (!binding?.constant || !handler?.isFunction()) return false
  const context = handler.node.params[1]
  const bound = member
    ? context === binding.identifier
    : context?.type === "ObjectPattern" && context.properties.some(property => property.type === "ObjectProperty" && propertyKey(property) === row.receiver && property.value === binding.identifier)
  const call = bound ? optionCall(handler, ["handler", "run"]) : undefined
  return call?.isCallExpression() === true && importedFunction(call, call.node.callee, row.module, row.definition)
}

function matchContextHandler(handler: NodePath | null | undefined, candidates: readonly IndexedContextField[]): ContextField | undefined {
  if (!handler?.isFunction()) return undefined
  for (const { row, keys } of candidates) {
    const call = optionCall(handler, keys)
    if (call?.isCallExpression() && importedFunction(call, call.node.callee, row.module, row.call)) return row
  }
  return undefined
}

function matchContextParameter(path: NodePath, name: string, candidates: readonly IndexedContextField[]): ContextField | undefined {
  const binding = path.scope.getBinding(name)
  const handler = binding?.scope.path
  return binding?.kind === "param" && handler?.isFunction() && handler.node.params[0] === binding.identifier
    ? matchContextHandler(handler, candidates)
    : undefined
}

function matchesMemberCall(path: NodePath, row: NumberDuration, member: { object: string, property: string }): boolean {
  const receiver = row.module === "workflow" && row.call.startsWith("step.")
    ? isWorkflowStep(path, member.object) && "step"
    : member.object
  return Boolean(receiver) && `${receiver}.${member.property}` === row.call
}

function matchResultField(path: NodePath, receiver: string, candidates: readonly RenamedResultField[]): RenamedResultField | undefined {
  const binding = path.scope.getBinding(receiver)
  if (!binding?.constant || !binding.path.isVariableDeclarator()) return undefined
  const node = binding.path.node
  if (node.id.type !== "ArrayPattern" || node.id.elements[1] !== binding.identifier || node.init?.type !== "AwaitExpression" && node.init?.type !== "CallExpression") return undefined
  const call = node.init.type === "AwaitExpression" ? node.init.argument : node.init
  if (call.type !== "CallExpression" || call.callee.type !== "MemberExpression" || call.callee.computed || call.callee.property.type !== "Identifier") return undefined
  const entry = call.callee.object.type === "CallExpression" ? call.callee.object.callee : call.callee.object
  if (entry.type !== "Identifier") return undefined
  const method = call.callee.property.name
  return candidates.find(row => row.calls.includes(method) && importedFunction(binding.path, entry, row.module, row.use))
}

function isWorkspaceFactoryCall(path: NodePath, node: Node | null | undefined): boolean {
  return node?.type === "CallExpression" && ["useWorkspace", "createWorkspace"].some(name => importedFunction(path, node.callee, "workspace", name))
}

function isWorkspaceHandle(path: NodePath, node: Node): boolean {
  if (isWorkspaceFactoryCall(path, node)) return true
  if (node.type !== "Identifier") return false
  const binding = path.scope.getBinding(node.name)
  return Boolean(binding?.constant && binding.path.isVariableDeclarator() && binding.path.node.id.type === "Identifier"
    && isWorkspaceFactoryCall(binding.path, binding.path.node.init))
}

function workspaceOptionCall(path: NodePath, callee: Node): string | undefined {
  if (callee.type !== "MemberExpression" || callee.computed || callee.property.type !== "Identifier") return
  if (isWorkspaceHandle(path, callee.object)) return `workspace.${callee.property.name}`
  if (callee.object.type === "MemberExpression" && !callee.object.computed && callee.object.property.type === "Identifier"
    && callee.object.property.name === "tools" && isWorkspaceHandle(path, callee.object.object)) return `workspace.tools.${callee.property.name}`
  if (callee.object.type !== "Identifier") return
  const binding = path.scope.getBinding(callee.object.name)
  if (!binding?.constant || !binding.path.isVariableDeclarator()) return
  const { id, init } = binding.path.node
  if (id.type !== "Identifier" && (id.type !== "ArrayPattern" || id.elements[1] !== binding.identifier)) return
  const call = init?.type === "AwaitExpression" ? init.argument : undefined
  if (call?.type !== "CallExpression" || call.callee.type !== "MemberExpression" || call.callee.computed
    || call.callee.property.type !== "Identifier" || call.callee.property.name !== "startSession") return
  if (isWorkspaceHandle(binding.path, call.callee.object)) return `session.${callee.property.name}`
}

function handleReceiver(path: NodePath, node: Node, row: RenamedHandleField, seen = new Set<Node>()): string | undefined {
  if (seen.has(node)) return
  seen.add(node)
  if (node.type === "CallExpression") {
    if (importedFunction(path, node.callee, row.module, row.use)) return ""
    if (node.callee.type !== "MemberExpression" || node.callee.computed || node.callee.property.type !== "Identifier") return
    const owner = handleReceiver(path, node.callee.object, row, seen)
    return owner === undefined ? undefined : [owner, `${node.callee.property.name}()`].filter(Boolean).join(".")
  }
  if (node.type !== "Identifier") return
  const binding = path.scope.getBinding(node.name)
  if (!binding?.constant || !binding.path.isVariableDeclarator()) return
  const { id, init } = binding.path.node
  if (!init) return
  if (id.type === "Identifier") return handleReceiver(binding.path, init, row, seen)
  if (id.type !== "ArrayPattern" || id.elements[1] !== binding.identifier || init.type !== "AwaitExpression") return
  return handleReceiver(binding.path, init.argument, row, seen)
}

function collectRemovedExportFollowUps(
  node: Extract<File["program"]["body"][number], { type: "ImportDeclaration" }>,
  removedExportsByModule: ActiveIndex["removedExportsByModule"],
  followUps: Planned["followUps"],
) {
  const mod = viteHubSubpath(node.source.value)
  if (mod === undefined) return
  const byName = removedExportsByModule.get(mod)
  if (!byName) return
  let matched: { row: RemovedExport, order: number }[] | undefined
  let seenNames: Set<string> | undefined
  for (const specifier of node.specifiers) {
    if (specifier.type !== "ImportSpecifier" || specifier.imported.type !== "Identifier") continue
    const name = specifier.imported.name
    const rowsForName = byName.get(name)
    if (!rowsForName) continue
    if (seenNames?.has(name)) continue
    if (matched) {
      seenNames ??= new Set([matched[0]!.row.name])
      if (seenNames.has(name)) continue
      seenNames.add(name)
      matched.push(...rowsForName)
    }
    else {
      matched = rowsForName.length === 1 ? [rowsForName[0]!] : [...rowsForName]
    }
  }
  if (!matched) return
  if (matched.length > 1) matched.sort((left, right) => left.order - right.order)
  for (const { row } of matched) {
    followUps.push({ line: line(node), message: `\`${row.name}\` no longer exists in \`vite-hub/${row.module}\`. ${row.fix}` })
  }
}

export function planRenames(file: string, code: string, rows: readonly RenameRow[], parse?: () => File): Planned | undefined {
  const compiled = compileRenames(rows)
  const hasErrorCode = compiled.hasEmptyErrorCode || (compiled.errorCodePattern !== undefined && compiled.errorCodePattern.test(code))
  if (!viteHubImportPattern.test(code) && !hasErrorCode) return undefined
  const program = parse ? parse() : parseProgram(code, { jsx: file.endsWith("x"), typescript: /\.[cm]?tsx?$/.test(file) })
  const modules = importedModules(program)
  const matchedModules: CompiledModule[] = []
  for (const mod of modules) {
    const compiledModule = compiled.byModule.get(mod)
    if (compiledModule) matchedModules.push(compiledModule)
  }
  if (!matchedModules.length && !hasErrorCode) return undefined

  const active = matchedModules.length === 0
    ? emptyActiveIndex
    : matchedModules.length === 1
      ? matchedModules[0]!.index
      : buildActiveIndex(matchedModules.flatMap(mod => mod.entries).sort((left, right) => left.order - right.order))

  const needsTraverse = hasErrorCode || /\\[ux]/.test(code) || matchedModules.some(mod => mod.alwaysTraverse || (mod.traversalTokenPattern !== undefined && mod.traversalTokenPattern.test(code)))
  if (!needsTraverse) {
    if (!active.removedExportsByModule.size) return undefined
    const followUps: Planned["followUps"] = []
    for (const statement of program.program.body) {
      if (statement.type === "ImportDeclaration") collectRemovedExportFollowUps(statement, active.removedExportsByModule, followUps)
    }
    return followUps.length ? { after: undefined, followUps } : undefined
  }

  const style = detectStyle(code, program)
  const output = new MagicString(code)
  const followUps: Planned["followUps"] = []
  let changed = false

  function applyCallRows(
    path: NodePath,
    node: CallExpression,
    callRows: readonly IndexedCallRow[],
    member: { object: string, property: string } | undefined,
    getWorkspaceCall: (() => string | undefined) | undefined,
  ) {
    for (const entry of callRows) {
      if (entry.kind === "number-duration") {
        const { row, optionPaths } = entry
        if (getWorkspaceCall !== undefined && (!member ? !importedFunction(path, node.callee, row.module, row.call) : !matchesMemberCall(path, row, member))) continue
        const argument = node.arguments[row.argument]
        if (optionPaths) {
          for (const optionPath of optionPaths) {
            const property = findOption(argument, optionPath)
            const value = property?.type === "ObjectProperty" ? property.value : undefined
            if (value?.type !== "NumericLiteral") continue
            const text = quoteString(durationText(value.value, row.unit), style)
            output.overwrite(start(value), end(value), row.wrap ? `{ ${row.wrap}: ${text} }` : text)
            changed = true
          }
        }
        else if (argument?.type === "NumericLiteral") {
          const text = quoteString(durationText(argument.value, row.unit), style)
          output.overwrite(start(argument), end(argument), row.wrap ? `{ ${row.wrap}: ${text} }` : text)
          changed = true
        }
        continue
      }

      if (getWorkspaceCall !== undefined
        && !importedFunction(path, node.callee, entry.row.module, entry.row.call)
        && (entry.kind !== "renamed-option" || entry.row.module !== "workspace" || getWorkspaceCall() !== entry.row.call)) continue
      const options = node.arguments[entry.kind === "renamed-option" ? entry.row.argument ?? 0 : 0]
      if (options?.type !== "ObjectExpression") continue

      if (entry.kind === "renamed-option") {
        const { row } = entry
        if (entry.dotted) {
          const property = findOption(options, row.from)
          if (property?.type === "ObjectProperty" && !property.computed) {
            output.overwrite(start(property.key), end(property.key), property.shorthand ? `${entry.lastSegment}: ${entry.fromLastSegment}` : entry.lastSegment)
            changed = true
          }
          continue
        }
        for (const property of options.properties) {
          const key = propertyKey(property)
          if (key !== row.from || property.type === "SpreadElement") continue
          if (row.call === "workspace.tools.write") {
            const hasBoth = options.properties.some(option => propertyKey(option) === row.to)
            if (hasBoth || property.computed || options.properties.some(option => propertyKey(option) === undefined)) {
              const message = hasBoth
                ? `Both \`${row.from}\` and \`${row.to}\` are set. Keep only \`${row.to}\`. Keep the tool disabled if either option is false.`
                : `Replace \`${row.from}\` with \`${row.to}\` by hand. Keep the tool disabled if either option is false.`
              followUps.push({ line: line(property), message })
              continue
            }
          }
          const durationRow = entry.durationRow
          if (durationRow) {
            const value = property.type === "ObjectProperty" ? property.value : undefined
            const duration = value?.type === "NumericLiteral" ? durationText(value.value, durationRow.unit) : undefined
            const text = duration && /^\d+(?:\.\d+)?[a-z]+$/.test(duration) ? quoteString(duration, style) : undefined
            const keepsFalse = durationRow.module === "channels/adapters" && durationRow.option === "ackTimeout" && value?.type === "BooleanLiteral" && !value.value
            if (text || keepsFalse) {
              const replacementKey = property.key.type === "StringLiteral" ? quoteString(row.to, style) : row.to
              output.overwrite(start(property.key), end(property.key), replacementKey)
              if (value && text) output.overwrite(start(value), end(value), durationRow.wrap ? `{ ${durationRow.wrap}: ${text} }` : text)
              changed = true
            }
            else {
              followUps.push({ line: line(property), message: `Replace \`${row.from}\` with \`${row.to}\` by hand. \`${row.to}\` takes a duration such as \`"10s"\`, not a bare number.` })
            }
            continue
          }
          if (row.to.includes(".")) {
            followUps.push({ line: line(property), message: `Move \`${row.from}\` to \`${row.to}\` by hand.` })
            continue
          }
          output.overwrite(start(property.key), end(property.key), property.type === "ObjectProperty" && property.shorthand ? `${row.to}: ${row.from}` : row.to)
          changed = true
        }
        continue
      }

      const { row } = entry
      for (const property of options.properties) {
        if (propertyKey(property) === row.name) {
          followUps.push({ line: line(property), message: `\`${row.call}()\` no longer reads \`${row.name}\`. ${row.fix}` })
        }
      }
    }
  }

  const visitor: Visitor = {}

  if (hasErrorCode) {
    visitor.StringLiteral = (path) => {
      const node = path.node
      const row = compiled.errorCodes.get(node.value)
      if (!row) return
      if (row.to.length === 1) {
        output.overwrite(start(node), end(node), quoteString(row.to[0]!, style))
        changed = true
      }
      else {
        followUps.push({ line: line(node), message: `\`vite-hub/${row.module}\` no longer returns or throws \`${row.from}\`. Compare with the code for this case: ${row.to.map(code => `\`${code}\``).join(", ")}.` })
      }
    }
  }

  if (active.removedExportsByModule.size) {
    visitor.ImportDeclaration = (path) => {
      collectRemovedExportFollowUps(path.node, active.removedExportsByModule, followUps)
    }
  }

  if (active.handleFieldsByFrom.size || active.contextFieldsByFrom.size || active.resultFieldsByFrom.size) {
    const visitMember = (path: NodePath) => {
      const node = path.node
      if (node.type !== "MemberExpression" && node.type !== "OptionalMemberExpression") return
      if (node.computed || node.property.type !== "Identifier") return
      const property = node.property
      const fieldName = property.name
      const handleCandidates = active.handleFieldsByFrom.get(fieldName)
      if (handleCandidates) {
        const handleField = handleCandidates.find(row => handleReceiver(path, node.object, row) === row.receiver)
        if (handleField) {
          output.overwrite(start(property), end(property), handleField.to)
          changed = true
          return
        }
      }
      if (node.object.type !== "Identifier") return
      const contextCandidates = active.contextFieldsByFrom.get(fieldName)
      if (contextCandidates) {
        const field = matchContextParameter(path, node.object.name, contextCandidates)
        if (field?.to) {
          output.overwrite(start(property), end(property), field.to)
          changed = true
        }
        else if (field) {
          followUps.push({ line: line(property), message: `The context of \`${field.call}({ ${field.option} })\` no longer has \`${field.from}\`. ${field.fix}` })
        }
      }
      const resultCandidates = active.resultFieldsByFrom.get(fieldName)
      if (resultCandidates) {
        const row = matchResultField(path, node.object.name, resultCandidates)
        if (row) {
          followUps.push({ line: line(property), message: `The result of \`${row.use}()\` no longer has \`${row.from}\`. ${row.fix ?? `Read \`${row.to}\` instead.`}` })
        }
      }
    }
    visitor.MemberExpression = visitMember
    visitor.OptionalMemberExpression = visitMember
  }

  if (active.handleFieldsByFrom.size || active.contextFieldsByFrom.size || active.renamedMethodsByFrom.size) {
    visitor.ObjectProperty = (path) => {
      const node = path.node
      const key = propertyKey(node)
      if (!key) return
      if (path.parentPath?.isObjectPattern()) {
        const pattern = path.parentPath
        const handler = pattern.parentPath
        const handleCandidates = active.handleFieldsByFrom.get(key)
        if (handleCandidates) {
          const declarator = handler?.isVariableDeclarator() && handler.node.id === pattern.node ? handler.node : undefined
          const handleField = declarator?.init ? handleCandidates.find(row => handleReceiver(path, declarator.init!, row) === row.receiver) : undefined
          if (handleField && node.key.type === "Identifier" && !node.computed) {
            output.overwrite(start(node.key), end(node.key), node.shorthand ? `${handleField.to}: ${handleField.from}` : handleField.to)
            changed = true
            return
          }
        }
        const contextCandidates = active.contextFieldsByFrom.get(key)
        if (contextCandidates && handler?.isFunction() && handler.node.params[0] === pattern.node) {
          const field = matchContextHandler(handler, contextCandidates)
          if (field?.to && node.key.type === "Identifier" && !node.computed) {
            output.overwrite(start(node.key), end(node.key), node.shorthand ? `${field.to}: ${field.from}` : field.to)
            changed = true
          }
          else if (field) {
            followUps.push({ line: line(node), message: `The context of \`${field.call}({ ${field.option} })\` no longer has \`${field.from}\`. ${field.fix}` })
          }
        }
        return
      }
      const byReceiver = active.renamedMethodsByFrom.get(key)
      if (!byReceiver || node.key.type !== "Identifier" || node.computed) return
      const owner = path.parentPath?.parentPath?.node
      const receiver = path.parentPath?.isObjectExpression() && owner ? propertyKey(owner) : undefined
      const row = receiver !== undefined ? byReceiver.get(receiver) : undefined
      if (row) {
        output.overwrite(start(node.key), end(node.key), node.shorthand ? `${row.to}: ${row.from}` : row.to)
        changed = true
      }
    }
  }

  if (active.renamedMethodsByFrom.size) {
    visitor.ObjectMethod = (path) => {
      const node = path.node
      if (node.key.type !== "Identifier" || node.computed) return
      const byReceiver = active.renamedMethodsByFrom.get(node.key.name)
      if (!byReceiver) return
      const owner = path.parentPath?.parentPath?.node
      const receiver = path.parentPath?.isObjectExpression() && owner ? propertyKey(owner) : undefined
      const row = receiver !== undefined ? byReceiver.get(receiver) : undefined
      if (row) {
        output.overwrite(start(node.key), end(node.key), row.to)
        changed = true
      }
    }
  }

  if (active.removedMethodsByName.size || active.renamedMethodsByFrom.size || active.directCallRowsByKey.size || active.memberCallRowsByProp.size) {
    visitor.CallExpression = (path) => {
      const node = path.node
      const callee = node.callee
      if (callee.type === "Identifier") {
        if (!active.directCallRowsByKey.size) return
        const imported = resolveImportedViteHub(path, callee)
        if (!imported) return
        const directRows = active.directCallRowsByKey.get(`${imported.module}\0${imported.name}`)
        if (!directRows) return
        applyCallRows(path, node, directRows, undefined, undefined)
        return
      }
      if (callee.type !== "MemberExpression" || callee.computed || callee.property.type !== "Identifier") return
      const propName = callee.property.name
      const removedCandidates = active.removedMethodsByName.get(propName)
      if (removedCandidates) {
        const gone = removedCandidates.find(entry => isContextReceiver(path, callee.object, entry))
        if (gone) followUps.push({ line: line(callee.property), message: `\`${gone.receiver}.${gone.name}()\` no longer exists in \`vite-hub/${gone.module}\`. ${gone.fix}` })
      }
      if (callee.object.type === "MemberExpression" && !callee.object.computed && callee.object.property.type === "Identifier") {
        const row = active.renamedMethodsByFrom.get(propName)?.get(callee.object.property.name)
        if (row) {
          output.overwrite(start(callee.property), end(callee.property), row.to)
          changed = true
        }
      }
      const memberRows = active.memberCallRowsByProp.get(propName)
      if (!memberRows) return
      const member = callee.object.type === "Identifier" ? { object: callee.object.name, property: propName } : undefined
      let workspaceChecked = false
      let workspaceCall: string | undefined
      const getWorkspaceCall = () => {
        if (!workspaceChecked) {
          workspaceChecked = true
          workspaceCall = workspaceOptionCall(path, callee)
        }
        return workspaceCall
      }
      applyCallRows(path, node, memberRows, member, getWorkspaceCall)
    }
  }

  traverse(program, visitor)
  return changed || followUps.length ? { after: changed ? output.toString() : undefined, followUps } : undefined
}

export function planPrimitives(file: string, code: string): Planned | undefined {
  let current = code
  let after: string | undefined
  let cached: { code: string, program: File } | undefined
  const parse = () => {
    if (cached?.code === current) return cached.program
    const program = parseProgram(current, { jsx: file.endsWith("x"), typescript: /\.[cm]?tsx?$/.test(file) })
    cached = { code: current, program }
    return program
  }
  const followUps: Planned["followUps"] = []
  for (const step of [
    (text: string) => planRenames(file, text, renames, parse),
    (text: string) => planRequireCaller(file, text, parse),
    (text: string) => planBlobStores(file, text, parse),
  ]) {
    const planned = step(current)
    if (!planned) continue
    if (planned.after !== undefined) after = current = planned.after
    followUps.push(...planned.followUps)
  }
  return after !== undefined || followUps.length ? { after, followUps } : undefined
}

async function plan(cwd: string): Promise<{ edits: FileEdit[], followUps: FollowUp[] }> {
  const files = await listSources(cwd)
  const planned = await mapWithLimit(files, ioConcurrency, async (file) => {
    const before = await readFile(join(cwd, file), "utf8")
    try {
      const result = planPrimitives(file, before)
      if (!result) return undefined
      return {
        edit: result.after !== undefined ? { path: file, before, after: result.after } : undefined,
        followUps: result.followUps.map(followUp => ({ ...followUp, file })),
      }
    }
    catch (error) {
      return {
        edit: undefined,
        followUps: [{ file, message: `The codemod could not parse this file (${error instanceof Error ? error.message : String(error)}). Check it against the Doctor rule \`vitehub/no-removed-apis\`.` }],
      }
    }
  })
  const edits: FileEdit[] = []
  const followUps: FollowUp[] = []
  for (const entry of planned) {
    if (!entry) continue
    if (entry.edit) edits.push(entry.edit)
    if (entry.followUps.length) followUps.push(...entry.followUps)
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
  description: "Apply the rename tables of the ViteHub primitives: renamed options, renamed methods and number durations",
  usage: "[dir]",
  async detect({ cwd }) {
    if (!(await hasViteHub(cwd))) return undefined
    const files = await listSources(cwd)
    for (let offset = 0; offset < files.length; offset += ioConcurrency) {
      const batch = files.slice(offset, offset + ioConcurrency)
      const contents = await Promise.all(batch.map(file => readCachedFile(join(cwd, file)).catch(() => undefined)))
      for (let index = 0; index < batch.length; index++) {
        const code = contents[index]
        if (code === undefined) continue
        const file = batch[index]!
        try {
          const result = planPrimitives(file, code)
          if (result?.after !== undefined || result?.followUps.length) return { reason: `${file} uses a primitive API that needs migration` }
        }
        catch {
          continue
        }
      }
    }
    return undefined
  },
  run: migrate,
}
