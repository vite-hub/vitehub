import { readFile } from "node:fs/promises"
import { join } from "node:path"

import traverse from "@babel/traverse"
import type { NodePath } from "@babel/traverse"
import { detectStyle, end, line, parseProgram, quoteString, start } from "@vite-hub/internal/ast"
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
    if (statement.source.value === "vite-hub") modules.add("")
    const match = /^(?:@)?vite-hub\/(.+)$/.exec(statement.source.value)
    if (!match?.[1]) continue
    const segments = match[1].split("/")
    for (let count = 1; count <= segments.length; count++) modules.add(segments.slice(0, count).join("/"))
  }
  return modules
}

function propertyKey(node: Node): string | undefined {
  if (node.type !== "ObjectProperty" && node.type !== "ObjectMethod") return undefined
  if (node.key.type === "Identifier" && !node.computed) return node.key.name
  if (node.key.type === "StringLiteral") return node.key.value
  return undefined
}

function findOption(node: Node | undefined, path: string): Node | undefined {
  const [head = "", ...rest] = path.split(".")
  if (node?.type !== "ObjectExpression") return undefined
  const property = node.properties.findLast(entry => propertyKey(entry) === head)
  if (!rest.length) return property
  return property?.type === "ObjectProperty" ? findOption(property.value, rest.join(".")) : undefined
}

function importedFunction(path: NodePath, callee: Node, module: string, name: string): boolean {
  const [exported, member] = name.split(".")
  if (member !== undefined) {
    return callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier" && callee.property.name === member
      && importedFunction(path, callee.object, module, exported!)
  }
  if (callee.type !== "Identifier") return false
  const binding = path.scope.getBinding(callee.name)?.path
  if (!binding?.isImportSpecifier() || binding.node.importKind === "type") return false
  const { imported } = binding.node
  const declaration = binding.parentPath
  return imported.type === "Identifier" && imported.name === name && declaration.isImportDeclaration()
    && declaration.node.importKind !== "type" && (module ? [`vite-hub/${module}`, `@vite-hub/${module}`] : ["vite-hub"]).includes(declaration.node.source.value)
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

function isContextReceiver(path: NodePath, object: Node, row: Extract<RenameRow, { kind: "removed-method" }>): boolean {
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

function contextRows(handler: NodePath | null | undefined, present: readonly RenameRow[]): Extract<RenameRow, { kind: "context-field" }>[] {
  if (!handler?.isFunction()) return []
  return present.filter((row): row is Extract<RenameRow, { kind: "context-field" }> => {
    if (row.kind !== "context-field") return false
    const keys = [row.option, ...present.flatMap(entry => entry.kind === "renamed-option" && entry.module === row.module && entry.call === row.call && entry.to === row.option ? [entry.from] : [])]
    const call = optionCall(handler, keys)
    return call?.isCallExpression() === true && importedFunction(call, call.node.callee, row.module, row.call)
  })
}

function contextParameterRows(path: NodePath, name: string, present: readonly RenameRow[]): Extract<RenameRow, { kind: "context-field" }>[] {
  const binding = path.scope.getBinding(name)
  const handler = binding?.scope.path
  return binding?.kind === "param" && handler?.isFunction() && handler.node.params[0] === binding.identifier ? contextRows(handler, present) : []
}

function matchesMemberCall(path: NodePath, row: Extract<RenameRow, { kind: "number-duration" }>, member: { object: string, property: string }): boolean {
  const receiver = row.module === "workflow" && row.call.startsWith("step.")
    ? isWorkflowStep(path, member.object) && "step"
    : member.object
  return Boolean(receiver) && `${receiver}.${member.property}` === row.call
}

function resultRows(path: NodePath, receiver: string, present: readonly RenameRow[]): Extract<RenameRow, { kind: "renamed-result-field" }>[] {
  const binding = path.scope.getBinding(receiver)
  if (!binding?.constant || !binding.path.isVariableDeclarator()) return []
  const node = binding.path.node
  if (node.id.type !== "ArrayPattern" || node.id.elements[1] !== binding.identifier || node.init?.type !== "AwaitExpression" && node.init?.type !== "CallExpression") return []
  const call = node.init.type === "AwaitExpression" ? node.init.argument : node.init
  if (call.type !== "CallExpression" || call.callee.type !== "MemberExpression" || call.callee.computed || call.callee.property.type !== "Identifier") return []
  const entry = call.callee.object.type === "CallExpression" ? call.callee.object.callee : call.callee.object
  if (entry.type !== "Identifier") return []
  const method = call.callee.property.name
  return present.filter((row): row is Extract<RenameRow, { kind: "renamed-result-field" }> => row.kind === "renamed-result-field" && row.calls.includes(method) && importedFunction(binding.path, entry, row.module, row.use))
}

function memberCall(node: Node): { object: string, property: string } | undefined {
  if (node.type !== "CallExpression" || node.callee.type !== "MemberExpression" || node.callee.computed) return undefined
  const { object, property } = node.callee
  return object.type === "Identifier" && property.type === "Identifier" ? { object: object.name, property: property.name } : undefined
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

type HandleFieldRow = Extract<RenameRow, { kind: "renamed-handle-field" }>

function handleReceiver(path: NodePath, node: Node, row: HandleFieldRow, seen = new Set<Node>()): string | undefined {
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

function handleFieldRow(path: NodePath, owner: Node | null | undefined, field: string | undefined, present: readonly RenameRow[]): HandleFieldRow | undefined {
  if (!owner || !field) return
  return present.find((row): row is HandleFieldRow => row.kind === "renamed-handle-field" && row.from === field && handleReceiver(path, owner, row) === row.receiver)
}

export function planRenames(file: string, code: string, rows: readonly RenameRow[]): Planned | undefined {
  const errorCodes = new Map(rows.flatMap(row => row.kind === "renamed-error-code" && code.includes(row.from) ? [[row.from, row] as const] : []))
  if (!/vite-hub[/"']/.test(code) && !errorCodes.size) return undefined
  const program = parseProgram(code, { jsx: file.endsWith("x"), typescript: /\.[cm]?tsx?$/.test(file) })
  const modules = importedModules(program)
  const present = rows.filter(row => row.kind !== "renamed-error-code" && modules.has(row.module))
  if (!present.length && !errorCodes.size) return undefined
  const style = detectStyle(code, program)
  const output = new MagicString(code)
  const followUps: Planned["followUps"] = []
  let changed = false
  function visit(path: NodePath) {
    const node = path.node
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
    if (node.type === "MemberExpression" || node.type === "OptionalMemberExpression") {
      const handleField = !node.computed && node.property.type === "Identifier" ? handleFieldRow(path, node.object, node.property.name, present) : undefined
      if (handleField) {
        output.overwrite(start(node.property), end(node.property), handleField.to)
        changed = true
        return
      }
      if (node.computed || node.object.type !== "Identifier" || node.property.type !== "Identifier") return
      const property = node.property
      const field = contextParameterRows(path, node.object.name, present).find(entry => entry.from === property.name)
      if (field?.to) {
        output.overwrite(start(property), end(property), field.to)
        changed = true
      }
      else if (field) followUps.push({ line: line(property), message: `The context of \`${field.call}({ ${field.option} })\` no longer has \`${field.from}\`. ${field.fix}` })
      const row = resultRows(path, node.object.name, present).find(entry => entry.from === property.name)
      if (row) followUps.push({ line: line(property), message: `The result of \`${row.use}()\` no longer has \`${row.from}\`. Read \`${row.to}\` instead.` })
      return
    }
    if (node.type === "ObjectProperty" && path.parentPath?.isObjectPattern()) {
      const pattern = path.parentPath
      const handler = pattern.parentPath
      const key = propertyKey(node)
      const declarator = handler?.isVariableDeclarator() && handler.node.id === pattern.node ? handler.node : undefined
      const handleField = handleFieldRow(path, declarator?.init, key, present)
      if (handleField && node.key.type === "Identifier" && !node.computed) {
        output.overwrite(start(node.key), end(node.key), node.shorthand ? `${handleField.to}: ${handleField.from}` : handleField.to)
        changed = true
        return
      }
      const field = handler?.isFunction() && handler.node.params[0] === pattern.node ? contextRows(handler, present).find(entry => entry.from === key) : undefined
      if (field?.to && node.key.type === "Identifier" && !node.computed) {
        output.overwrite(start(node.key), end(node.key), node.shorthand ? `${field.to}: ${field.from}` : field.to)
        changed = true
      }
      else if (field) followUps.push({ line: line(node), message: `The context of \`${field.call}({ ${field.option} })\` no longer has \`${field.from}\`. ${field.fix}` })
      return
    }
    if (node.type === "ObjectProperty" || node.type === "ObjectMethod") {
      const owner = path.parentPath?.parentPath?.node
      const receiver = path.parentPath?.isObjectExpression() && owner ? propertyKey(owner) : undefined
      const row = present.find(entry => entry.kind === "renamed-method" && entry.receiver === receiver && entry.from === propertyKey(node))
      if (row?.kind === "renamed-method" && node.key.type === "Identifier" && !node.computed) {
        output.overwrite(start(node.key), end(node.key), node.type === "ObjectProperty" && node.shorthand ? `${row.to}: ${row.from}` : row.to)
        changed = true
      }
      return
    }
    if (node.type === "ImportDeclaration") {
      for (const row of present) {
        if (row.kind !== "removed-export") continue
        const imported = node.specifiers.some(specifier => specifier.type === "ImportSpecifier" && specifier.imported.type === "Identifier" && specifier.imported.name === row.name)
        if (imported && new RegExp(`^(?:@)?vite-hub/${row.module}$`).test(node.source.value)) {
          followUps.push({ line: line(node), message: `\`${row.name}\` no longer exists in \`vite-hub/${row.module}\`. ${row.fix}` })
        }
      }
      return
    }
    if (node.type !== "CallExpression") return
    const callee = node.callee
    if (callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier") {
      const name = callee.property.name
      const gone = present.find(entry => entry.kind === "removed-method" && entry.name === name && isContextReceiver(path, callee.object, entry))
      if (gone?.kind === "removed-method") followUps.push({ line: line(callee.property), message: `\`${gone.receiver}.${gone.name}()\` no longer exists in \`vite-hub/${gone.module}\`. ${gone.fix}` })
    }
    if (callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier" && callee.object.type === "MemberExpression" && !callee.object.computed && callee.object.property.type === "Identifier") {
      const receiver = callee.object.property.name
      const method = callee.property
      const row = present.find(entry => entry.kind === "renamed-method" && entry.receiver === receiver && entry.from === method.name)
      if (row?.kind === "renamed-method") {
        output.overwrite(start(method), end(method), row.to)
        changed = true
      }
    }
    for (const row of present) {
      if (row.kind === "number-duration") {
        const member = memberCall(node)
        if (!member ? !importedFunction(path, node.callee, row.module, row.call) : !matchesMemberCall(path, row, member)) continue
        const argument = node.arguments[row.argument]
        const paths = [row.option, ...present.flatMap(entry => entry.kind === "renamed-option" && entry.from.includes(".")
          && entry.module === row.module && entry.call === row.call && (entry.argument ?? 0) === row.argument && entry.to === row.option ? [entry.from] : [])]
        const values = row.option
          ? paths.flatMap((path) => {
              const property = path ? findOption(argument, path) : undefined
              return property?.type === "ObjectProperty" ? [property.value] : []
            })
          : [argument]
        for (const value of values) {
          if (value?.type !== "NumericLiteral") continue
          const text = quoteString(durationText(value.value, row.unit), style)
          output.overwrite(start(value), end(value), row.wrap ? `{ ${row.wrap}: ${text} }` : text)
          changed = true
        }
        continue
      }
      if (row.kind === "removed-export" || row.kind === "renamed-result-field" || row.kind === "renamed-error-code" || row.kind === "renamed-method" || row.kind === "renamed-handle-field" || row.kind === "context-field" || row.kind === "removed-method" || row.kind === "tuple-result" || row.kind === "note") continue
      if (!importedFunction(path, node.callee, row.module, row.call)
        && (row.kind !== "renamed-option" || row.module !== "workspace" || workspaceOptionCall(path, callee) !== row.call)) continue
      const options = node.arguments[row.kind === "renamed-option" ? row.argument ?? 0 : 0]
      if (options?.type !== "ObjectExpression") continue
      if (row.kind === "renamed-option" && row.from.includes(".")) {
        const property = findOption(options, row.from)
        if (property?.type === "ObjectProperty" && !property.computed) {
          const to = row.to.split(".").at(-1) ?? row.to
          output.overwrite(start(property.key), end(property.key), property.shorthand ? `${to}: ${row.from.split(".").at(-1)}` : to)
          changed = true
        }
        continue
      }
      for (const property of options.properties) {
        const key = propertyKey(property)
        if (row.kind === "renamed-option" && key === row.from && property.type !== "SpreadElement") {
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
          const durationRow = present.find(entry => entry.kind === "number-duration" && entry.module === row.module && entry.call === row.call && entry.argument === (row.argument ?? 0) && entry.option === row.to)
          if (durationRow?.kind === "number-duration") {
            const value = property.type === "ObjectProperty" ? property.value : undefined
            const duration = value?.type === "NumericLiteral" ? durationText(value.value, durationRow.unit) : undefined
            const text = duration && /^\d+(?:\.\d+)?[a-z]+$/.test(duration) ? quoteString(duration, style) : undefined
            const keepsFalse = durationRow.module === "channels/adapters" && durationRow.option === "ackTimeout" && value?.type === "BooleanLiteral" && !value.value
            if (text || keepsFalse) {
              const key = property.key.type === "StringLiteral" ? quoteString(row.to, style) : row.to
              output.overwrite(start(property.key), end(property.key), key)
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
        else if (row.kind === "removed-option" && key === row.name) {
          followUps.push({ line: line(property), message: `\`${row.call}()\` no longer reads \`${row.name}\`. ${row.fix}` })
        }
      }
    }
  }
  traverse(program, { enter: visit })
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
  description: "Apply the rename tables of the ViteHub primitives: renamed options, renamed methods and number durations",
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
