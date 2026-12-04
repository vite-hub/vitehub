import { parseMarkdown } from "comark"
import alert from "comark/plugins/alert"
import attributes from "comark/plugins/attributes"
import components from "comark/plugins/components"
import frontmatter from "comark/plugins/frontmatter"
import html from "comark/plugins/html"
import taskList from "comark/plugins/task-list"

export { renderMarkdownTemplateInternal } from "@vite-hub/markdown-template/internal/composition"

export async function parseInstructionMarkdown(content: string) {
  return await parseMarkdown(content, {
    autoClose: false,
    autoUnwrap: false,
    registerDefaultPlugins: false,
    plugins: [frontmatter(), html(), alert(), taskList(), components(), attributes()],
  })
}
