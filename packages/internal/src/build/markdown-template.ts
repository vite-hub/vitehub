export const markdownTemplateFileSuffix = ".template.md"
export const markdownTemplateModuleQuery = "markdown-template"
export const markdownTemplateRuntimeSpecifier = "@vite-hub/markdown-template"

export function parseMarkdownTemplateRequest(id: string): { path: string } | undefined {
  if (id.includes("#")) return
  const queryIndex = id.indexOf("?")
  if (queryIndex === -1) return id.endsWith(markdownTemplateFileSuffix) ? { path: id } : undefined
  return id.slice(queryIndex + 1) === markdownTemplateModuleQuery ? { path: id.slice(0, queryIndex) } : undefined
}

export function renderMarkdownTemplateModule(template: string, runtimeSpecifier: string = markdownTemplateRuntimeSpecifier): string {
  return [
    `import { renderMarkdownTemplate as vitehubRenderMarkdownTemplate } from ${JSON.stringify(runtimeSpecifier)}`,
    `const vitehubMarkdownTemplate = ${JSON.stringify(template)}`,
    "export default function render(data = {}) {",
    "  return vitehubRenderMarkdownTemplate(vitehubMarkdownTemplate, { data })",
    "}",
    "",
  ].join("\n")
}
