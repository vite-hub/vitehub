import { readFileSync } from "node:fs"

import { keyName, parseProgram, walk } from "@vite-hub/internal/ast"

import type { Node } from "@vite-hub/internal/ast"

function unwrap(node: Node | undefined): Node | undefined {
  while (node?.type === "TSAsExpression" || node?.type === "TSSatisfiesExpression"
    || node?.type === "TSNonNullExpression" || node?.type === "TSTypeAssertion") node = node.expression
  return node
}

export function readDatabaseOptions(file: string, allowSingleCall = false) {
  const source = readFileSync(file, "utf8")
  let program: ReturnType<typeof parseProgram>
  try {
    program = parseProgram(source, { typescript: !/\.(?:c|m)?jsx?$/iu.test(file), jsx: /\.(?:c|m)?[jt]sx$/iu.test(file) })
  }
  catch {
    return
  }
  const exported = unwrap(program.program.body.find(node => node.type === "ExportDefaultDeclaration")?.declaration)
  const calls: Node[] = []
  if (allowSingleCall && exported?.type !== "CallExpression") {
    walk(program, (node) => {
      if (node.type === "CallExpression" && node.callee.type === "Identifier" && node.callee.name === "defineDatabase") calls.push(node)
    })
  }
  const call = calls.length === 1 ? calls[0] : exported
  if (call?.type !== "CallExpression" || call.callee.type !== "Identifier" || call.callee.name !== "defineDatabase") return
  const options = unwrap(call.arguments[0])
  if (options?.type === "ObjectExpression") return options
}

export function databaseProperties(object: Extract<Node, { type: "ObjectExpression" }>) {
  return object.properties.map(property => ({
    key: property.type === "SpreadElement" ? undefined : databasePropertyKey(property.key, property.computed),
    value: property.type === "ObjectProperty" ? unwrap(property.value) : undefined,
  }))
}

function databasePropertyKey(node: Node, computed: boolean): string | undefined {
  const key = unwrap(node)
  if (!key) return
  if (key.type === "NumericLiteral" || key.type === "BigIntLiteral") return String(key.value)
  return keyName(key, computed) ?? databaseString(key)
}

export function databaseString(node: Node | undefined): string | undefined {
  if (node?.type === "StringLiteral") return node.value
  if (node?.type === "TemplateLiteral" && !node.expressions.length) return node.quasis[0]?.value.cooked ?? undefined
}
