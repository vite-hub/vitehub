import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { end, keyName, line, parseProgram, start, walk } from "@vite-hub/internal/ast"
import MagicString from "magic-string"
import { glob } from "tinyglobby"

import { bindingResolver } from "../shared/binding-resolver.ts"
import { unwrapExpression } from "../shared/nuxt-config.ts"

import type { CallExpression, File, Identifier, ObjectExpression, ObjectProperty } from "@babel/types"
import type { Node } from "@vite-hub/internal/ast"
import type { Codemod, CodemodContext, CodemodResult, FileEdit, FollowUp } from "../types.ts"

const sourcePatterns = ["**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"]
const ignoredPatterns = ["**/node_modules/**", "**/.nuxt/**", "**/.output/**", "**/.data/**", "**/.vitehub/**", "**/dist/**", "**/coverage/**"]
const envModule = /^@?vite-hub\/env(?:\/|$)/
const declarationHelpers = new Set(["boolean", "enum", "json", "list", "number"])
const modeValues = new Set(["build", "runtime"])

function envBindings(program: File) {
  const names = new Set<Identifier>()
  const namespaces = new Set<Identifier>()
  for (const statement of program.program.body) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type" || !envModule.test(statement.source.value)) continue
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportSpecifier" && specifier.importKind !== "type" && keyName(specifier.imported) === "env") names.add(specifier.local)
      if (specifier.type === "ImportNamespaceSpecifier") namespaces.add(specifier.local)
    }
  }
  return { names, namespaces }
}

function isDeclarationCall(call: CallExpression, isEnv: (node: Node) => boolean): boolean {
  const callee = call.callee
  if (isEnv(callee)) return true
  if (callee.type !== "MemberExpression") return false
  const name = keyName(callee.property, callee.computed)
  return name !== undefined && declarationHelpers.has(name) && isEnv(callee.object)
}

function modeProperty(object: ObjectExpression): ObjectProperty | undefined {
  for (const entry of object.properties) {
    if (entry.type === "ObjectProperty" && keyName(entry.key, entry.computed) === "mode") return entry
  }
}

function removeMode(output: MagicString, code: string, call: CallExpression, object: ObjectExpression, mode: ObjectProperty) {
  const index = object.properties.indexOf(mode)
  const next = object.properties[index + 1]
  const previous = object.properties[index - 1]
  const beforeStart = previous ? end(previous) : start(object) + 1
  const before = code.slice(beforeStart, start(mode))
  const after = code.slice(end(mode), next ? start(next) : end(object) - 1)
  const commaGap = /^\s*,\s*$/
  if (next && commaGap.test(after)) {
    output.remove(start(mode), start(next))
    return
  }
  if (previous && commaGap.test(before)) {
    output.remove(end(previous), end(mode))
    return
  }
  if (!previous && !next && /^\s*$/.test(before) && /^\s*,?\s*$/.test(after)) {
    if (call.arguments.at(-1) === object && /^\s*\)$/.test(code.slice(end(object), end(call)))) {
      const argumentBefore = call.arguments.at(-2)
      if (!argumentBefore || commaGap.test(code.slice(end(argumentBefore), start(object)))) {
        output.remove(argumentBefore ? end(argumentBefore) : start(object), end(object))
        return
      }
    }
    output.remove(start(object) + 1, end(object) - 1)
    return
  }
  const commaAfter = separatorOffset(after)
  const commaBefore = commaAfter === undefined ? separatorOffset(before) : undefined
  if (commaAfter !== undefined) output.remove(end(mode) + commaAfter, end(mode) + commaAfter + 1)
  else if (commaBefore !== undefined) output.remove(beforeStart + commaBefore, beforeStart + commaBefore + 1)
  output.remove(start(mode), end(mode))
}

function separatorOffset(gap: string): number | undefined {
  const trivia = /^(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\r\n\u2028\u2029]*)*/.exec(gap)?.[0] ?? ""
  return gap[trivia.length] === "," ? trivia.length : undefined
}

async function migrate({ cwd }: CodemodContext): Promise<CodemodResult> {
  const edits: FileEdit[] = []
  const followUps: FollowUp[] = []
  for (const file of (await glob(sourcePatterns, { cwd, ignore: ignoredPatterns })).sort()) {
    const code = await readFile(join(cwd, file), "utf8")
    if (!code.includes("vite-hub/env") || !/\bmode\b/.test(code)) continue
    let program: File
    try {
      program = parseProgram(code, { jsx: /\.[jt]sx$/.test(file), typescript: !/\.(?:c|m)?jsx?$/.test(file) })
    }
    catch (error) {
      followUps.push({ file, message: `The codemod could not parse this file (${error instanceof Error ? error.message : String(error)}). Remove \`mode\` from each \`env()\` declaration by hand.` })
      continue
    }
    const { names, namespaces } = envBindings(program)
    if (!names.size && !namespaces.size) continue
    const resolve = bindingResolver(program)
    const hasBinding = (node: Node, bindings: Set<Identifier>) => {
      if (node.type !== "Identifier") return false
      const binding = resolve(node)
      return binding !== undefined && bindings.has(binding)
    }
    const isEnv = (node: Node) => hasBinding(node, names) || (node.type === "MemberExpression"
      && keyName(node.property, node.computed) === "env" && hasBinding(node.object, namespaces))
    const output = new MagicString(code)
    let changed = false
    walk(program, (node) => {
      if (node.type !== "CallExpression" || !isDeclarationCall(node, isEnv)) return
      const last = node.arguments.at(-1)
      const object = last && unwrapExpression(last)
      if (object?.type !== "ObjectExpression") return
      const mode = modeProperty(object)
      if (!mode) return
      if (mode.value.type !== "StringLiteral" || !modeValues.has(mode.value.value)) {
        followUps.push({ file, line: line(mode), message: "`env()` has no `mode` option now: `env.public` and `env.define` resolve at build, and `env.server` at runtime. Remove `mode`, and move the declaration to the section that matches it." })
        return
      }
      removeMode(output, code, node, object, mode)
      changed = true
    })
    if (changed) edits.push({ path: file, before: code, after: output.toString() })
  }
  return {
    summary: edits.length ? `removed the mode option from env() declarations in ${edits.length} file(s)` : "found no env() declaration with mode",
    edits,
    followUps,
    notes: edits.length ? ["The Env section now sets the mode: `env.public` and `env.define` resolve at build, and `env.server` at runtime."] : [],
    nextSteps: edits.length || followUps.length ? ["Run your typecheck."] : [],
  }
}

export const envMode: Codemod = {
  name: "env-mode",
  description: "Remove `mode` from `env()` declarations: the section sets it",
  usage: "[dir]",
  async detect({ cwd }) {
    const result = await migrate({ cwd })
    const [edit] = result.edits
    if (edit) return { reason: `${edit.path} passes \`mode\` to an \`env()\` declaration` }
    const [followUp] = result.followUps
    return followUp ? { reason: `${followUp.file} passes \`mode\` to an \`env()\` declaration` } : undefined
  },
  run: migrate,
}
