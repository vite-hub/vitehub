import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { detectStyle, end, findProperty, isReference, keyName, line, listItemRemoval, parseProgram, quoteString, start, walk } from "@vite-hub/internal/ast"
import { normalizeNitroPreset } from "@vite-hub/internal/deployment"
import { findOwnerPlugin, vitehubOptionHint } from "@vite-hub/internal/owner-plugins"
import MagicString from "magic-string"

import packageJson from "../../package.json" with { type: "json" }
import { readDependencies } from "../shared/detect.ts"
import { editPackageJson } from "../shared/package-json.ts"
import { staticOptionsObject, unwrapExpression } from "../shared/nuxt-config.ts"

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
  calls: Call[]
}

function parseConfig(file: string, code: string): File {
  return parseProgram(code, { typescript: /\.m?ts$/.test(file), createParenthesizedExpressions: true })
}

async function readConfigs(cwd: string): Promise<Config[]> {
  const configs: Config[] = []
  for (const file of configFiles) {
    if (!existsSync(join(cwd, file))) continue
    const code = await readFile(join(cwd, file), "utf8")
    if (!/\bhub[A-Z]/.test(code)) continue
    let program: File
    try {
      program = parseConfig(file, code)
    }
    catch {
      continue
    }
    const imports = new Map<string, { name: string, plugin: OwnerPlugin }>()
    for (const statement of program.program.body) {
      if (statement.type !== "ImportDeclaration" || statement.importKind === "type") continue
      for (const specifier of statement.specifiers) {
        if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") continue
        const name = keyName(specifier.imported) ?? specifier.local.name
        const plugin = findOwnerPlugin(statement.source.value, name)
        if (plugin) imports.set(specifier.local.name, { name, plugin })
      }
    }
    if (!imports.size) continue
    const calls: Call[] = []
    walk(program, (node) => {
      if (node.type !== "CallExpression" || node.callee.type !== "Identifier") return
      const imported = imports.get(node.callee.name)
      if (imported) calls.push({ name: imported.name, plugin: imported.plugin, node })
    })
    if (calls.length) configs.push({ file, code, program, calls })
  }
  return configs
}

function configObject(program: File): ObjectExpression | undefined {
  const declaration = program.program.body.find(statement => statement.type === "ExportDefaultDeclaration")
  let value = declaration?.type === "ExportDefaultDeclaration" ? unwrapExpression(declaration.declaration) : undefined
  if (value?.type === "CallExpression" && value.arguments[0]) value = unwrapExpression(value.arguments[0])
  return value?.type === "ObjectExpression" ? value : undefined
}

function pluginsArray(root: ObjectExpression | undefined): ArrayExpression | undefined {
  const plugins = root && findProperty(root, "plugins")
  const list = plugins ? unwrapExpression(plugins.value) : undefined
  return list?.type === "ArrayExpression" ? list : undefined
}

function pluginBindings(program: File, source: string, name: string): Set<string> {
  const locals = new Set<string>()
  for (const statement of program.program.body) {
    if (statement.type !== "ImportDeclaration" || statement.source.value !== source || statement.importKind === "type") continue
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportSpecifier" && specifier.importKind !== "type" && keyName(specifier.imported) === name) locals.add(specifier.local.name)
    }
  }
  return locals
}

function vitehubCall(list: ArrayExpression | undefined, locals: Set<string>): CallExpression | undefined {
  for (const element of list?.elements ?? []) {
    const call = element ? unwrapExpression(element) : undefined
    if (call?.type === "CallExpression" && call.callee.type === "Identifier" && locals.has(call.callee.name)) return call
  }
  return undefined
}

const presetHosts = new Map([
  ["cloudflare-module", "cloudflare"],
  ["deno-server", "deno"],
  ["netlify", "netlify"],
  ["node-server", "node"],
  ["vercel", "vercel"],
])

function nitroHost(program: File, root: ObjectExpression): string | null | undefined {
  const configurations: Node[] = []
  const declaration = findProperty(root, "nitro")
  if (declaration) configurations.push(declaration.value)
  const nitroBindings = pluginBindings(program, "nitro/vite", "nitro")
  walk(program, (node) => {
    if (node.type === "CallExpression" && node.callee.type === "Identifier" && nitroBindings.has(node.callee.name)) {
      configurations.push(...node.arguments)
    }
  })
  let host: string | undefined
  for (const configuration of configurations) {
    const options = staticOptionsObject(configuration)
    if (!options) return null
    const preset = findProperty(options, "preset")?.value
    if (!preset) continue
    const candidate = preset.type === "StringLiteral" ? presetHosts.get(normalizeNitroPreset(preset.value)) : undefined
    if (!candidate || (host && host !== candidate)) return null
    host = candidate
  }
  return host
}

function option(call: Call, code: string): { property: string | null } | { reason: string } {
  const { plugin, node, name } = call
  const args = node.arguments
  if (args.length > 1 || args.some(arg => arg.type === "SpreadElement" || arg.type === "ArgumentPlaceholder")) {
    return { reason: `\`${name}()\` gets more than one argument, which \`vitehub()\` sets itself.` }
  }
  const arg = args[0]
  const text = arg ? code.slice(start(arg), end(arg)) : undefined
  if (name === "hubForms") return { reason: "Automatic Forms activation can require Database even when all forms use `store: false`." }
  if (name === "hubRateLimit" && arg) {
    const options = staticOptionsObject(arg)
    if (!options || findProperty(options, "namespace")) return { reason: "`vitehub()` sets the Rate Limit namespace from the deployment name. Check existing counters before moving these options." }
  }
  if (!plugin.key) {
    return text === undefined ? { property: null } : { reason: `\`${name}()\` has options, and \`vitehub()\` adds it without options.` }
  }
  const nest = (value: string) => plugin.nested ? `${plugin.key}: { ${plugin.nested}: ${value} }` : `${plugin.key}: ${value}`
  if (text === undefined) {
    if (plugin.form === "off-or-object") return { property: null }
    return { property: nest(plugin.form === "object" && !plugin.nested ? "{}" : "true") }
  }
  if (plugin.form === "boolean" && arg?.type !== "BooleanLiteral") {
    return { reason: `\`vitehub({ ${plugin.key} })\` takes only \`true\` or \`false\`, and \`${name}()\` gets \`${text}\`.` }
  }
  return { property: arg?.type === "Identifier" && arg.name === plugin.key && !plugin.nested ? plugin.key : nest(text) }
}

function removeImports(code: string, program: File, moved: ReadonlySet<string>): MagicString {
  const output = new MagicString(code)
  const stillUsed = new Set<string>()
  walk(program, (node, ancestors) => {
    if (isReference(node, ancestors.at(-1))) stillUsed.add(node.name)
  })
  const byDeclaration = new Map<ImportDeclaration, Node[]>()
  for (const declaration of program.program.body) {
    if (declaration.type !== "ImportDeclaration" || declaration.importKind === "type") continue
    for (const specifier of declaration.specifiers) {
      if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") continue
      const { name } = specifier.local
      if (!moved.has(name) || stillUsed.has(name)) continue
      byDeclaration.set(declaration, [...byDeclaration.get(declaration) ?? [], specifier])
    }
  }
  for (const [declaration, specifiers] of byDeclaration) {
    if (specifiers.length === declaration.specifiers.length) {
      const to = end(declaration)
      output.remove(start(declaration), code[to] === "\n" ? to + 1 : to)
    }
    else {
      for (const [from, to] of removalRanges(code, declaration.specifiers, new Set(specifiers))) output.remove(from, to)
    }
  }
  return output
}

function addVitehubImport(program: File, output: MagicString, style: CodeStyle, local: string) {
  const last = program.program.body.findLast(statement => statement.type === "ImportDeclaration")
  const binding = local === "vitehub" ? local : `vitehub as ${local}`
  const statement = `import { ${binding} } from ${quoteString("vite-hub", style)}${style.semicolons ? ";" : ""}`
  if (last) output.appendRight(end(last), `\n${statement}`)
  else output.prepend(`${statement}\n`)
}

function unusedVitehubBinding(program: File): string {
  const names = new Set<string>()
  walk(program, (node) => {
    if (node.type === "Identifier") names.add(node.name)
  })
  if (!names.has("vitehub")) return "vitehub"
  let suffix = 2
  while (names.has(`vitehub${suffix}`)) suffix++
  return `vitehub${suffix}`
}

function insertOptions(output: MagicString, call: CallExpression, options: ObjectExpression | undefined, properties: string[]) {
  const list = properties.join(", ")
  const last = options?.properties.at(-1)
  if (last) output.appendLeft(end(last), `, ${list}`)
  else if (options) output.overwrite(start(options), end(options), `{ ${list} }`)
  else output.appendLeft(end(call) - 1, `{ ${list} }`)
}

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
    if (element && items.has(element)) {
      run.push(element)
      continue
    }
    flush(previous)
    previous = element ?? undefined
  }
  flush(previous)
  return ranges
}

function usesNetlifyQueueDriver(call: Call): boolean {
  const arg = call.node.arguments[0]
  if (!arg) return true
  const options = staticOptionsObject(arg)
  const driver = options && findProperty(options, "driver")?.value
  return Boolean(options) && (!driver || (driver.type === "StringLiteral" && driver.value === "netlify"))
}

function migrateConfig(config: Config): { edit?: FileEdit, followUps: FollowUp[], moved: number } {
  const followUps: FollowUp[] = []
  const at = (node: Node, message: string) => followUps.push({ file: config.file, line: line(node), message })
  if (config.file.startsWith("nuxt.config")) {
    for (const call of config.calls) at(call.node, `Remove \`${call.name}()\` from \`vite.plugins\` and set its options in the \`vitehub\` key, as ${vitehubOptionHint(call.name, call.plugin)} shows. The codemod moves owner plugins only in vite.config.`)
    return { followUps, moved: 0 }
  }
  const manual = (reason: string) => {
    for (const call of config.calls) at(call.node, `${reason} Move \`${call.name}()\` by hand using ${vitehubOptionHint(call.name, call.plugin)}.`)
    return { followUps, moved: 0 } as const
  }
  const root = configObject(config.program)
  const list = pluginsArray(root)
  if (!root || !list) return manual("The codemod needs a direct `plugins` array.")
  if (!staticOptionsObject(root)) return manual("The codemod needs explicit config keys to preserve the Nitro setup.")
  const elements = new Map(list.elements.flatMap(element => element ? [[unwrapExpression(element), element] as const] : []))
  const bindings = pluginBindings(config.program, "vite-hub", "vitehub")
  const target = vitehubCall(list, bindings)
  if (!target && bindings.size) return manual("The existing `vitehub()` configuration is not a direct item of the `plugins` array.")
  const targetArg = target?.arguments[0] && staticOptionsObject(target.arguments[0])
  if (target && (target.arguments.length > 1 || (target.arguments.length && !targetArg))) {
    return manual("The codemod edits only a `vitehub()` call with no argument or with an object literal with explicit keys.")
  }
  const host = nitroHost(config.program, root)
  const configuredHost = targetArg && findProperty(targetArg, "host")?.value
  if (host === null || (host && configuredHost && (configuredHost.type !== "StringLiteral" || configuredHost.value !== host))) {
    return manual("The codemod cannot preserve the Nitro preset. Match it to the `vitehub({ host })` option.")
  }
  if ((host === "netlify" || (configuredHost?.type === "StringLiteral" && configuredHost.value === "netlify")) && config.calls.some(call => call.plugin.key === "queue" && !usesNetlifyQueueDriver(call))) {
    return manual("`vitehub()` supports only the netlify Queue driver on Netlify.")
  }
  const existing = new Set(targetArg?.properties.flatMap(property => property.type === "ObjectProperty" ? [keyName(property.key, property.computed)] : []))
  const output = new MagicString(config.code)
  const style = detectStyle(config.code, config.program)
  const properties: string[] = []
  const moved = new Set<string>()
  const removed: Node[] = []
  for (const call of config.calls) {
    const element = elements.get(call.node)
    if (!element) {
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
    removed.push(element)
  }
  if (!removed.length) return { followUps, moved: 0 }
  if (host && !configuredHost) properties.unshift(`host: ${quoteString(host, style)}`)
  const local = target ? undefined : unusedVitehubBinding(config.program)
  const [first] = removed
  if (local && first) output.overwrite(start(first), end(first), `${local}(${properties.length ? `{ ${properties.join(", ")} }` : ""})`)
  if (target && properties.length) insertOptions(output, target, targetArg, properties)
  for (const [from, to] of removalRanges(config.code, list.elements, new Set(local ? removed.slice(1) : removed))) output.remove(from, to)
  try {
    const rewritten = output.toString()
    const cleaned = removeImports(rewritten, parseConfig(config.file, rewritten), moved).toString()
    const program = parseConfig(config.file, cleaned)
    const result = new MagicString(cleaned)
    if (local) addVitehubImport(program, result, style, local)
    const after = result.toString()
    parseConfig(config.file, after)
    return { edit: { path: config.file, before: config.code, after }, followUps, moved: removed.length }
  }
  catch {
    return manual("The rewrite did not produce a valid Vite config.")
  }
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
  if (moved) nextSteps.push("Register `vite-hub/doctor` in your Vite Doctor config, then run `pnpm vite-doctor . --config doctor.config.ts`.")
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
