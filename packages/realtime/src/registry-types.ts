import { rm } from "node:fs/promises"
import { writeFileIfChanged } from "@vite-hub/internal/definition-catalog"
import { dirname, relative, resolve } from "node:path"

import type { DiscoveredRealtimeDefinition } from "./types.ts"

const realtimeTypesFile = ".vitehub/realtime.d.ts"
const typeScriptFilePattern = /\.(?:c|m)?ts$/i

function createRealtimeTypes(file: string, definitions: DiscoveredRealtimeDefinition[], importBase: string): string {
  const entries = definitions.map((definition) => {
    if (!typeScriptFilePattern.test(definition.handler)) return `    ${JSON.stringify(definition.name)}: unknown`
    const path = relative(dirname(file), definition.handler)
    const specifier = path.startsWith(".") ? path : `./${path}`
    return `    ${JSON.stringify(definition.name)}: typeof import(${JSON.stringify(specifier)}).default`
  })
  return [
    `import ${JSON.stringify(importBase)}`,
    `declare module ${JSON.stringify(importBase)} {`,
    "  interface RealtimeDefinitions {",
    ...entries,
    "  }",
    "}",
    "",
  ].join("\n")
}

export async function writeRealtimeTypes(root: string, definitions: DiscoveredRealtimeDefinition[], importBase: string): Promise<void> {
  const file = resolve(root, realtimeTypesFile)
  if (definitions.length === 0) {
    await rm(file, { force: true })
    return
  }
  await writeFileIfChanged(file, createRealtimeTypes(file, definitions, importBase))
}
