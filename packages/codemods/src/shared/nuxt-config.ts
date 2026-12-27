import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { findProperty, keyName, parseProgram } from "@vite-hub/internal/ast"
import { createJiti } from "jiti"

import { codemodError, isCodemodError } from "../error-diagnostics.ts"
import { getDetectCache } from "./detect.ts"

import type { ArrayExpression, File, Node, ObjectExpression, ObjectProperty } from "@babel/types"

/** A value that a codemod can read from source without running it. */
export type LiteralValue = boolean | number | string

const configNames = ["nuxt.config.ts", "nuxt.config.mts", "nuxt.config.js", "nuxt.config.mjs", "nuxt.config.cjs"]

export interface NuxtConfigFile {
  path: string
  fileName: string
  code: string
  program: File
  /** The object passed to `defineNuxtConfig()` or exported by default. */
  root: ObjectExpression
}

/** The file name of the project's nuxt.config, or `undefined` when it has none. */
export function findNuxtConfigName(cwd: string): string | undefined {
  return configNames.find(name => existsSync(join(cwd, name)))
}

export async function readNuxtConfig(cwd: string): Promise<NuxtConfigFile> {
  const cache = getDetectCache()
  if (cache) {
    let pending = cache.nuxtConfigs.get(cwd)
    if (!pending) {
      const fileName = findNuxtConfigName(cwd)
      pending = fileName
        ? readConfigFile(cwd, fileName, "defineNuxtConfig")
        : Promise.reject(codemodError(`Cannot find nuxt.config in ${cwd}. Pass the Nuxt app directory as the first argument.`))
      pending.catch(() => undefined)
      cache.nuxtConfigs.set(cwd, pending)
    }
    return await pending
  }
  const fileName = findNuxtConfigName(cwd)
  if (!fileName) throw codemodError(`Cannot find nuxt.config in ${cwd}. Pass the Nuxt app directory as the first argument.`)
  return readConfigFile(cwd, fileName, "defineNuxtConfig")
}

/** Reads a config file whose default export is an object literal, or a call such as `helper({ ... })` on one. */
export async function readConfigFile(cwd: string, fileName: string, helper: string): Promise<NuxtConfigFile> {
  const path = join(cwd, fileName)
  const code = await readFile(path, "utf8")
  let program: File
  try {
    program = parseProgram(code)
  }
  catch (error) {
    throw codemodError(`Cannot parse ${fileName}: ${error instanceof Error ? error.message : String(error)}`)
  }
  const root = findConfigObject(program)
  if (!root) throw codemodError(`${fileName} must export an object literal, for example \`export default ${helper}({ ... })\`.`)
  return { path, fileName, code, program, root }
}

export function unwrapExpression(node: Node): Node {
  let current = node
  while (current.type === "TSAsExpression" || current.type === "TSSatisfiesExpression" || current.type === "ParenthesizedExpression" || current.type === "TSNonNullExpression" || current.type === "TSTypeAssertion") {
    current = current.expression
  }
  return current
}

/** Reads an object with explicit, unique property names. Its values may still be expressions. */
export function staticOptionsObject(node: Node): ObjectExpression | undefined {
  const object = unwrapExpression(node)
  if (object.type !== "ObjectExpression") return undefined
  const keys = new Set<string>()
  for (const property of object.properties) {
    if (property.type !== "ObjectProperty") return undefined
    const key = keyName(property.key, property.computed)
    if (key === undefined || keys.has(key)) return undefined
    keys.add(key)
  }
  return object
}

function findConfigObject(program: File): ObjectExpression | undefined {
  const exported = program.program.body.find(statement => statement.type === "ExportDefaultDeclaration")
  if (!exported) return undefined
  let value = unwrapExpression(exported.declaration)
  if (value.type === "Identifier") {
    const name = value.name
    for (const statement of program.program.body) {
      if (statement.type !== "VariableDeclaration") continue
      for (const declarator of statement.declarations) {
        if (declarator.id.type === "Identifier" && declarator.id.name === name && declarator.init) value = unwrapExpression(declarator.init)
      }
    }
  }
  if (value.type === "CallExpression") {
    const [argument] = value.arguments
    if (!argument) return undefined
    value = unwrapExpression(argument)
  }
  return value.type === "ObjectExpression" ? value : undefined
}

export function objectProperty(object: ObjectExpression, name: string): ObjectExpression | undefined {
  const property = findProperty(object, name)
  const value = property ? unwrapExpression(property.value) : undefined
  return value?.type === "ObjectExpression" ? value : undefined
}

export function literalValue(node: Node): LiteralValue | undefined {
  const value = unwrapExpression(node)
  if (value.type === "StringLiteral" || value.type === "NumericLiteral" || value.type === "BooleanLiteral") return value.value
  if (value.type === "TemplateLiteral" && !value.expressions.length) return value.quasis[0]?.value.cooked ?? undefined
  if (value.type === "UnaryExpression" && value.operator === "-" && value.argument.type === "NumericLiteral") return -value.argument.value
  return undefined
}

/** The entry of a module in `modules`, as a string or as a `[name, options]` tuple. */
export interface ModuleEntry {
  modules: ArrayExpression
  element: Node
  inlineOptions?: Node
}

export function findModuleEntry(config: NuxtConfigFile, moduleName: string): ModuleEntry | undefined {
  const modulesProperty = findProperty(config.root, "modules")
  const modules = modulesProperty ? unwrapExpression(modulesProperty.value) : undefined
  if (modules?.type !== "ArrayExpression") return undefined
  for (const element of modules.elements) {
    if (!element) continue
    if (literalValue(element) === moduleName) return { modules, element }
    const tuple = unwrapExpression(element)
    if (tuple.type === "ArrayExpression" && tuple.elements[0] && literalValue(tuple.elements[0]) === moduleName) {
      return { modules, element, inlineOptions: tuple.elements[1] ?? undefined }
    }
  }
  return undefined
}

/** The default export of a module namespace, or the value itself. */
export function defaultExport(module: unknown): unknown {
  return typeof module === "object" && module !== null && "default" in module ? module.default : module
}

const previousHelpers = new WeakMap<object, PropertyDescriptor>()

/** Runs nuxt.config with a `defineNuxtConfig` stub and returns the exported object. */
export async function loadNuxtConfig(path: string): Promise<Record<string, unknown>> {
  return loadConfigFile(path, "defineNuxtConfig")
}

/** Runs a config file with a stub for the global `key` helper, such as `defineNitroConfig`, and returns the exported object. */
export async function loadConfigFile(path: string, key: string): Promise<Record<string, unknown>> {
  const current: unknown = Reflect.get(globalThis, key)
  const helper = typeof current === "function" && "count" in current && typeof current.count === "number"
    ? current as { count: number }
    : Object.assign((config: unknown) => config, { count: 0 })
  if (helper !== current) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    if (previous) previousHelpers.set(helper, previous)
    Reflect.set(globalThis, key, helper)
  }
  helper.count++
  try {
    const jiti = createJiti(path, { moduleCache: false, fsCache: false, interopDefault: false })
    const loaded = defaultExport(await jiti.import(path))
    const value: unknown = typeof loaded === "function" ? await Reflect.apply(loaded, undefined, []) : loaded
    if (typeof value !== "object" || value === null) throw codemodError(`${path} did not export a config object.`)
    return Object.fromEntries(Object.entries(value))
  }
  catch (error) {
    if (isCodemodError(error)) throw error
    throw codemodError(`Cannot load ${path} to read the $schema: ${error instanceof Error ? error.message : String(error)}`)
  }
  finally {
    if (--helper.count === 0 && Reflect.get(globalThis, key) === helper) {
      const previous = previousHelpers.get(helper)
      if (previous) Object.defineProperty(globalThis, key, previous)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
}

export function nitroPreset(config: NuxtConfigFile): { value?: string, property?: ObjectProperty } {
  const nitro = objectProperty(config.root, "nitro")
  const property = nitro ? findProperty(nitro, "preset") : undefined
  const value = property ? literalValue(property.value) : undefined
  return { value: typeof value === "string" ? value : undefined, property }
}
