import { describe, expect, it } from "vitest"

import { parseProgram, walk } from "../src/ast.ts"

describe("walk", () => {
  it("visits every AST node depth first with its ancestor chain and skips comment and location metadata", () => {
    const program = parseProgram("/* lead */\nexport function add(a: number, b: number) {\n  return { sum: a + b, list: [a, b] }\n}\n")
    const visited: Array<{ ancestors: string[], type: string }> = []

    walk(program, (node, ancestors) => {
      visited.push({ ancestors: ancestors.map(ancestor => ancestor.type), type: node.type })
    })

    expect(visited[0]).toEqual({ ancestors: [], type: "File" })
    expect(visited.some(entry => entry.type === "CommentBlock" && entry.ancestors.includes("ExportNamedDeclaration"))).toBe(false)
    const binary = visited.find(entry => entry.type === "BinaryExpression")
    expect(binary?.ancestors.slice(-3)).toEqual(["ReturnStatement", "ObjectExpression", "ObjectProperty"])
    const identifiers = visited.filter(entry => entry.type === "Identifier")
    expect(identifiers.length).toBeGreaterThanOrEqual(7)
  })
})
