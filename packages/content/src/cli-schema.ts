import type { ViteHubCliStreams } from "@vite-hub/internal/cli"
import type { ContentDevSchemaResult } from "./results.ts"

export function writeSchema(result: ContentDevSchemaResult, context: ViteHubCliStreams): void {
  const width = Math.max(0, ...result.fields.map(field => field.name.length))
  const typeWidth = Math.max(0, ...result.fields.map(field => field.type.length))
  const lines = result.fields.map((field) => {
    const notes = [field.required ? "required" : "optional", ...(field.references ? [`references ${field.references}`] : []), ...(field.default === undefined ? [] : [`default ${JSON.stringify(field.default)}`]), ...(field.description ? [field.description] : [])]
    return `${field.name.padEnd(width)}  ${field.type.padEnd(typeWidth)}  ${notes.join(", ")}`
  })
  lines.push(
    `\n${result.name}  ${result.kind}  ${result.format}`,
    `  Path: ${result.paths.join(", ")}`,
    ...(result.url ? [`  URL: ${result.url}`] : []),
    ...(result.titleField ? [`  Title field: ${result.titleField}`] : []),
    ...(result.sort ? [`  Sorted by: ${result.sort.field} ${result.sort.direction}`] : []),
    ...(result.locales ? [`  Locales: ${result.locales.join(", ")}`] : []),
  )
  if (result.components) {
    lines.push("\nComark components")
    for (const [tag, component] of Object.entries(result.components)) {
      const marker = component.kind === "inline" ? ":" : "::"
      lines.push([`${marker}${tag}`, component.label, component.description].filter(Boolean).join("  "))
      for (const [name, prop] of Object.entries(component.props ?? {})) {
        lines.push(`  ${name}  ${prop.type}${prop.default === undefined ? "" : `, default ${JSON.stringify(prop.default)}`}`)
      }
    }
  }
  context.stdout.write(`${lines.join("\n")}\n`)
}
