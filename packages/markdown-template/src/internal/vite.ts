import { markdownTemplateFileSuffix, markdownTemplateModuleQuery } from "@vite-hub/internal/build/markdown-template"

import { markdownTemplateErrorDiagnostics } from "../error-diagnostics.ts"

export { assertNoBindingsInCode, inferMarkdownTemplateDataType } from "./data-type.ts"
export type { MarkdownTemplateDataType } from "./data-type.ts"
export {
  markdownTemplateFileSuffix,
  markdownTemplateModuleQuery,
  markdownTemplateRuntimeSpecifier,
  parseMarkdownTemplateRequest,
  renderMarkdownTemplateModule,
} from "@vite-hub/internal/build/markdown-template"

export function markdownTemplateMaterializationPath(templatePath: string): string {
  if (!templatePath.startsWith("./") || !templatePath.endsWith(markdownTemplateFileSuffix) || templatePath.includes("\\")) {
    throw markdownTemplateErrorDiagnostics.MARKDOWN_TEMPLATE_B0001({ message: `[vitehub] Markdown materialization requires a relative ${markdownTemplateFileSuffix} path, received ${JSON.stringify(templatePath)}.` })
  }
  const segments = templatePath.slice(2).split("/")
  if (segments.some(segment => !segment || segment === "." || segment === "..")) {
    throw markdownTemplateErrorDiagnostics.MARKDOWN_TEMPLATE_B0002({ message: `[vitehub] Markdown materialization paths cannot escape or contain ambiguous segments, received ${JSON.stringify(templatePath)}.` })
  }
  return templatePath.slice(2, -markdownTemplateFileSuffix.length) + ".md"
}

export function renderMarkdownTemplateTypes(): string {
  return [
    `declare module "*${markdownTemplateFileSuffix}" {`,
    "  const render: (data?: Record<string, unknown>) => Promise<string>",
    "  export default render",
    "}",
    `declare module "*?${markdownTemplateModuleQuery}" {`,
    "  const render: (data?: Record<string, unknown>) => Promise<string>",
    "  export default render",
    "}",
    "",
  ].join("\n")
}
