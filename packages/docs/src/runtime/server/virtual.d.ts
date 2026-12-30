declare module "#docs/manifest" {
  const manifest: import("../../types.ts").DocsManifest
  export default manifest
}

declare module "#docs/content" {
  export const content: import("@vite-hub/internal/content-host").ContentHost<import("../../draft.ts").DocsContentRuntime> | undefined
}

declare module "#docs/parser" {
  const parser: import("../../markdown.ts").DocsParserOptions
  export default parser
  export const githubRepo: string | null
}

declare module "#docs/example-sources" {
  const examples: Record<string, string>
  export default examples
}

declare module "#docs/image-sizes" {
  const sizes: import("../../markdown.ts").DocsImageSizes
  export default sizes
}

declare module "#docs/agent" {
  const agent: { llms: Omit<import("../../nuxt.ts").DocsLlmsOptions, "report">, report?: string | null }
  export default agent
}

declare module "#docs/files" {
  const files: import("../../files.ts").DocsFiles
  export default files
}
