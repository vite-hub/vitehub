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

function envBindings(program: File): Set<Identifier> {
  const names = new Set<Identifier>()
  for (const statement of program.program.body) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type" || !envModule.test(statement.source.value)) continue
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportSpecifier" && specifier.importKind !== "type" && keyName(specifier.imported) === "env") names.add(specifier.local)
    }
  }
  return names
}

function isDeclarationCall(call: CallExpression, isEnv: (node: Node) => boolean): boolean {
  const callee = call.callee
  if (isEnv(callee)) return true
  return callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier"
    && declarationHelpers.has(callee.property.name) && isEnv(callee.object)
}

function modeProperty(object: ObjectExpression): ObjectProperty | undefined {
  for (const entry of object.properties) {
    if (entry.type === "ObjectProperty" && keyName(entry.key, entry.computed) === "mode") return entry
  }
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
    const names = envBindings(program)
    if (!names.size) continue
    const resolve = bindingResolver(program)
    const isEnv = (node: Node) => {
      if (node.type !== "Identifier") return false
      const binding = resolve(node)
      return binding !== undefined && names.has(binding)
    }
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
      const index = object.properties.indexOf(mode)
      const next = object.properties[index + 1]
      const previous = object.properties[index - 1]
      const argumentBefore = node.arguments.at(-2)
      if (next) output.remove(start(mode), start(next))
      else if (previous) output.remove(end(previous), end(mode))
      else if (last !== object) output.remove(start(mode), end(object) - 1)
      else if (argumentBefore) output.remove(end(argumentBefore), end(object))
      else output.remove(start(object), end(object))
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
