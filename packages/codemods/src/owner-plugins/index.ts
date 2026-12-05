import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { detectStyle, end, findProperty, keyName, line, listItemRemoval, parseProgram, quoteString, start, walk } from "@vite-hub/internal/ast"
import { findOwnerPlugin, vitehubOptionHint } from "@vite-hub/internal/owner-plugins"
import MagicString from "magic-string"

import packageJson from "../../package.json" with { type: "json" }
import { readDependencies } from "../shared/detect.ts"
import { editPackageJson } from "../shared/package-json.ts"
import { unwrapExpression } from "../shared/nuxt-config.ts"

import type { ArrayExpression, CallExpression, File, ImportDeclaration, ObjectExpression } from "@babel/types"
import type { CodeStyle, Node } from "@vite-hub/internal/ast"
import type { OwnerPlugin } from "@vite-hub/internal/owner-plugins"
import type { Codemod, CodemodContext, CodemodResult, FileEdit, FollowUp } from "../types.ts"

const configFiles = ["vite.config.ts", "vite.config.mts", "vite.config.js", "vite.config.mjs", "nuxt.config.ts", "nuxt.config.mts", "nuxt.config.js", "nuxt.config.mjs"]

interface Call {
  name: string
  plugin: OwnerPlugin
  node: CallExpression
}

interface Config {
  file: string
  code: string
  program: File
  imports: Map<string, { name: string, plugin: OwnerPlugin, declaration: ImportDeclaration, specifier: Node }>
  calls: Call[]
}

async function readConfigs(cwd: string): Promise<Config[]> {
  const configs: Config[] = []
  for (const file of configFiles) {
    if (!existsSync(join(cwd, file))) continue
    const code = await readFile(join(cwd, file), "utf8")
    if (!/\bhub[A-Z]/.test(code)) continue
    let program: File
    try {
      program = parseProgram(code, { typescript: /\.m?ts$/.test(file) })
    }
    catch {
      continue
    }
    const imports: Config["imports"] = new Map()
    for (const statement of program.program.body) {
      if (statement.type !== "ImportDeclaration" || statement.importKind === "type") continue
      for (const specifier of statement.specifiers) {
        if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") continue
        const name = keyName(specifier.imported) ?? specifier.local.name
        const plugin = findOwnerPlugin(statement.source.value, name)
        if (plugin) imports.set(specifier.local.name, { name, plugin, declaration: statement, specifier })
      }
    }
    if (!imports.size) continue
    const calls: Call[] = []
    walk(program, (node) => {
      if (node.type !== "CallExpression" || node.callee.type !== "Identifier") return
      const imported = imports.get(node.callee.name)
      if (imported) calls.push({ name: imported.name, plugin: imported.plugin, node })
    })
    if (calls.length) configs.push({ file, code, program, imports, calls })
  }
  return configs
}

/** The `plugins` array of the default export, also through `defineConfig()`. */
function pluginsArray(program: File): ArrayExpression | undefined {
  const declaration = program.program.body.find(statement => statement.type === "ExportDefaultDeclaration")
  let value = declaration?.type === "ExportDefaultDeclaration" ? unwrapExpression(declaration.declaration) : undefined
  if (value?.type === "CallExpression" && value.arguments[0]) value = unwrapExpression(value.arguments[0])
  if (value?.type !== "ObjectExpression") return undefined
  const plugins = findProperty(value, "plugins")
  const list = plugins ? unwrapExpression(plugins.value) : undefined
  return list?.type === "ArrayExpression" ? list : undefined
}

function vitehubCall(program: File, list: ArrayExpression): CallExpression | undefined {
  const locals = new Set<string>()
  for (const statement of program.program.body) {
    if (statement.type !== "ImportDeclaration" || statement.source.value !== "vite-hub") continue
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportSpecifier" && keyName(specifier.imported) === "vitehub") locals.add(specifier.local.name)
    }
  }
  for (const element of list.elements) {
    const call = element ? unwrapExpression(element) : undefined
    if (call?.type === "CallExpression" && call.callee.type === "Identifier" && locals.has(call.callee.name)) return call
  }
  return undefined
}

/** The `vitehub()` entry for one owner plugin call: a property, `null` to drop the call, or a reason it cannot move. */
function option(call: Call, code: string): { property: string | null } | { reason: string } {
  const { plugin, node, name } = call
  const args = node.arguments
  if (args.length > 1 || args.some(arg => arg.type === "SpreadElement" || arg.type === "ArgumentPlaceholder")) {
    return { reason: `\`${name}()\` gets more than one argument, which \`vitehub()\` sets itself.` }
  }
  const arg = args[0]
  const text = arg ? code.slice(start(arg), end(arg)) : undefined
  if (!plugin.key) {
    return text === undefined ? { property: null } : { reason: `\`${name}()\` has options, and \`vitehub()\` adds it without options.` }
  }
  if (text === undefined) {
    if (plugin.form === "off-or-object") return { property: null }
    return { property: `${plugin.key}: ${plugin.form === "object" ? "{}" : "true"}` }
  }
  if (plugin.form === "boolean" && arg?.type !== "BooleanLiteral") {
    return { reason: `\`vitehub({ ${plugin.key} })\` takes only \`true\` or \`false\`, and \`${name}()\` gets \`${text}\`.` }
  }
  return { property: arg?.type === "Identifier" && arg.name === plugin.key ? plugin.key : `${plugin.key}: ${text}` }
}

/** Removes the imports of the moved plugins and returns the declarations that it removed whole. */
function removeImports(config: Config, output: MagicString, moved: ReadonlySet<string>): Set<ImportDeclaration> {
  const removed = new Set<ImportDeclaration>()
  const stillUsed = new Set(config.calls.filter(call => !moved.has(call.node.callee.type === "Identifier" ? call.node.callee.name : "")).map(call => call.name))
  const byDeclaration = new Map<ImportDeclaration, Node[]>()
  for (const [local, entry] of config.imports) {
    if (!moved.has(local) || stillUsed.has(entry.name)) continue
    byDeclaration.set(entry.declaration, [...byDeclaration.get(entry.declaration) ?? [], entry.specifier])
  }
  for (const [declaration, specifiers] of byDeclaration) {
    if (specifiers.length === declaration.specifiers.length) {
      const to = end(declaration)
      output.remove(start(declaration), config.code[to] === "\n" ? to + 1 : to)
      removed.add(declaration)
    }
    else {
      for (const [from, to] of removalRanges(config.code, declaration.specifiers, new Set(specifiers))) output.remove(from, to)
    }
  }
  return removed
}

function addVitehubImport(config: Config, output: MagicString, style: CodeStyle, removed: ReadonlySet<ImportDeclaration>) {
  const last = config.program.program.body.findLast(statement => statement.type === "ImportDeclaration" && !removed.has(statement))
  const statement = `import { vitehub } from ${quoteString("vite-hub", style)}${style.semicolons ? ";" : ""}`
  if (last) output.appendRight(end(last), `\n${statement}`)
  else output.prepend(`${statement}\n`)
}

/** Adds `properties` to the `vitehub()` call, or returns a new call when the config has none. */
function insertOptions(output: MagicString, call: CallExpression | undefined, options: ObjectExpression | undefined, properties: string[]): string | undefined {
  const list = properties.join(", ")
  if (!call) return `vitehub({ ${list} })`
  const last = options?.properties.at(-1)
  if (last) output.appendLeft(end(last), `, ${list}`)
  else if (options) output.overwrite(start(options), end(options), `{ ${list} }`)
  else output.appendLeft(end(call) - 1, `{ ${list} }`)
  return undefined
}

/** The ranges that remove each run of adjacent `items` from `elements`, with the commas between them. */
function removalRanges(code: string, elements: ReadonlyArray<Node | null>, items: ReadonlySet<Node>): [number, number][] {
  const ranges: [number, number][] = []
  let run: Node[] = []
  const flush = (previous: Node | undefined) => {
    const [head, last] = [run[0], run.at(-1)]
    run = []
    if (!head || !last) return
    const trailingComma = /^\s*,/.test(code.slice(end(last)))
    ranges.push([trailingComma || !previous ? listItemRemoval(code, head)[0] : end(previous), listItemRemoval(code, last)[1]])
  }
  let previous: Node | undefined
  for (const element of elements) {
    const node = element ? unwrapExpression(element) : undefined
    if (node && items.has(node)) {
      run.push(node)
      continue
    }
    flush(previous)
    previous = element ?? undefined
  }
  flush(previous)
  return ranges
}

function migrateConfig(config: Config): { edit?: FileEdit, followUps: FollowUp[], moved: number } {
  const followUps: FollowUp[] = []
  const at = (node: Node, message: string) => followUps.push({ file: config.file, line: line(node), message })
  if (config.file.startsWith("nuxt.config")) {
    for (const call of config.calls) at(call.node, `Remove \`${call.name}()\` from \`vite.plugins\` and set its options in the \`vitehub\` key, as ${vitehubOptionHint(call.name, call.plugin)} shows. The codemod moves owner plugins only in vite.config.`)
    return { followUps, moved: 0 }
  }
  const list = pluginsArray(config.program)
  const elements = new Set(list?.elements.flatMap(element => element ? [unwrapExpression(element)] : []))
  const target = list ? vitehubCall(config.program, list) : undefined
  const targetArg = target?.arguments[0]
  if (target && (target.arguments.length > 1 || (targetArg && targetArg.type !== "ObjectExpression"))) {
    for (const call of config.calls) at(call.node, `Move \`${call.name}()\` into ${vitehubOptionHint(call.name, call.plugin)} by hand. The codemod edits only a \`vitehub()\` call with no argument or with an object literal.`)
    return { followUps, moved: 0 }
  }
  const existing = new Set(targetArg?.type === "ObjectExpression"
    ? targetArg.properties.flatMap(property => property.type === "ObjectProperty" || property.type === "ObjectMethod" ? [keyName(property.key, property.computed)] : [])
    : [])
  const output = new MagicString(config.code)
  const style = detectStyle(config.code, config.program)
  const properties: string[] = []
  const moved = new Set<string>()
  const removed: CallExpression[] = []
  for (const call of config.calls) {
    if (!elements.has(call.node)) {
      at(call.node, `\`${call.name}()\` is not a direct item of the \`plugins\` array. Remove it and use ${vitehubOptionHint(call.name, call.plugin)}.`)
      continue
    }
    const result = option(call, config.code)
    if ("reason" in result) {
      at(call.node, `${result.reason} Remove it and use ${vitehubOptionHint(call.name, call.plugin)}.`)
      continue
    }
    if (call.plugin.key && existing.has(call.plugin.key)) {
      at(call.node, `\`vitehub()\` already sets \`${call.plugin.key}\`. Merge the options of \`${call.name}()\` into it, then remove \`${call.name}()\`.`)
      continue
    }
    if (result.property) properties.push(result.property)
    if (call.plugin.key) existing.add(call.plugin.key)
    moved.add(call.node.callee.type === "Identifier" ? call.node.callee.name : call.name)
    removed.push(call.node)
  }
  if (!removed.length) return { followUps, moved: 0 }
  const replacement = properties.length || !target ? insertOptions(output, target, targetArg?.type === "ObjectExpression" ? targetArg : undefined, properties) : undefined
  const [first] = removed
  if (replacement && first) output.overwrite(start(first), end(first), properties.length ? replacement : "vitehub()")
  for (const [from, to] of removalRanges(config.code, list?.elements ?? [], new Set(replacement ? removed.slice(1) : removed))) output.remove(from, to)
  const removedImports = removeImports(config, output, moved)
  if (replacement) addVitehubImport(config, output, style, removedImports)
  return { edit: { path: config.file, before: config.code, after: output.toString() }, followUps, moved: removed.length }
}

async function migrate({ cwd }: CodemodContext): Promise<CodemodResult> {
  const configs = await readConfigs(cwd)
  const edits: FileEdit[] = []
  const followUps: FollowUp[] = []
  let moved = 0
  for (const config of configs) {
    const result = migrateConfig(config)
    if (result.edit) edits.push(result.edit)
    followUps.push(...result.followUps)
    moved += result.moved
  }
  const nextSteps: string[] = []
  if (moved && !(await readDependencies(cwd)).has("vite-hub")) {
    const packageResult = await editPackageJson(cwd, packageJson.version, { remove: [], add: ["vite-hub"] })
    if (packageResult.edit) edits.push(packageResult.edit)
    followUps.push(...packageResult.followUps)
    nextSteps.push(`Run \`${packageResult.installCommand}\` to install ${packageResult.installs}.`)
  }
  if (moved) nextSteps.push("Run `npx vite-hub doctor` to check that no owner plugin is left.")
  return {
    summary: moved ? `moved ${moved} owner plugin(s) into vitehub()` : followUps.length ? "left owner plugins that need a manual move" : "found no owner plugin in the Vite config",
    edits,
    followUps,
    notes: moved ? ["`vitehub()` includes Nitro. If the config also calls `nitro()`, keep it only when the app sets Nitro options there."] : [],
    nextSteps,
  }
}

export const ownerPlugins: Codemod = {
  name: "owner-plugins",
  description: "Move owner Vite plugins, such as hubKV() from @vite-hub/kv/vite, into vitehub({ kv })",
  usage: "[dir]",
  async detect({ cwd }) {
    const [config] = await readConfigs(cwd)
    const [call] = config?.calls ?? []
    return config && call ? { reason: `${config.file} calls ${call.name}() from an owner plugin package` } : undefined
  },
  run: migrate,
}
