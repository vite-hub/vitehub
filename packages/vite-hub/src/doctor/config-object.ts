import { parseProgram } from "@vite-hub/internal/ast"
import { vitehubConfigFiles } from "@vite-hub/internal/inspect"

export function configProgram(text: string | undefined) {
  if (text === undefined) return
  try {
    return parseProgram(text).program
  }
  catch {
    return undefined
  }
}

export function configObject(text: string | undefined) {
  const program = configProgram(text)
  const exported = program?.body.find(node => node.type === "ExportDefaultDeclaration")?.declaration
  const value = exported?.type === "Identifier"
    ? program?.body.flatMap(node => node.type === "VariableDeclaration" && node.kind === "const" ? node.declarations : [])
      .find(node => node.id.type === "Identifier" && node.id.name === exported.name)?.init
    : exported
  const object = value?.type === "CallExpression" ? value.arguments[0] : value
  if (object?.type === "ObjectExpression") return object
}

/** The options object of the `vitehub.config.*` that the build loads, read from the default export without running it. */
export function vitehubConfigObject(read: (name: string) => string | undefined) {
  for (const name of vitehubConfigFiles) {
    const text = read(name)
    const object = configObject(text)
    if (text !== undefined) return object && { name, object }
  }
}
