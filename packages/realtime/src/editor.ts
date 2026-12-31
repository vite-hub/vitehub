import { createDocument, getSchema } from "@tiptap/core"
import Blockquote from "@tiptap/extension-blockquote"
import Code from "@tiptap/extension-code"
import Image from "@tiptap/extension-image"
import Document from "@tiptap/extension-document"
import { TableKit } from "@tiptap/extension-table"
import { Markdown, MarkdownManager } from "@tiptap/markdown"
import StarterKit from "@tiptap/starter-kit"
import { Marked } from "marked"

import type { JSONContent } from "@tiptap/core"
import type { RealtimeEditor } from "./types.ts"
import { Frontmatter } from "./frontmatter.ts"

const RealtimeDocument = Document.extend({
  content: "frontmatter? block+",
  renderMarkdown(node, helpers, context) {
    const [frontmatter, paragraph] = node.content ?? []
    const content = node.content?.length === 2 && frontmatter?.type === "frontmatter"
      && paragraph?.type === "paragraph" && !paragraph.content?.length
      ? [frontmatter]
      : node.content
    return this.parent?.({ ...node, content }, helpers, context) ?? ""
  },
})
const RealtimeCode = Code.extend({ excludes: "" })

const escapedAlertMarker = /^> \\\[!(note|tip|important|warning|caution)\\\](?=\n|$)/i

const RealtimeBlockquote = Blockquote.extend({
  renderMarkdown(node, helpers, context) {
    return (this.parent?.(node, helpers, context) ?? "").replace(escapedAlertMarker, "> [!$1]")
  },
})

const emptyRealtimeEditorDocument: JSONContent = { type: "doc", content: [{ type: "paragraph" }] }

function createMarked(): typeof import("marked").marked {
  const instance: unknown = new Marked()
  // SAFETY: A Marked instance implements the parser surface @tiptap/markdown calls (lexer, parser, use); a
  // private instance keeps the frontmatter tokenizer off the shared `marked` defaults.
  return instance as typeof import("marked").marked
}

export function createRealtimeEditorExtensions(options: { collaborative?: boolean } = {}) {
  return [
    StarterKit.configure({ blockquote: false, code: false, document: false, trailingNode: options.collaborative === true ? false : undefined, undoRedo: false }),
    RealtimeBlockquote,
    RealtimeCode,
    RealtimeDocument,
    Image,
    TableKit,
    Frontmatter,
    Markdown.configure({ marked: createMarked() }),
  ]
}

/** Declares an editor schema and Markdown codec that the server and the browser share. */
export function defineRealtimeEditor(editor: RealtimeEditor): RealtimeEditor {
  return editor
}

let markdownCodec: { manager: MarkdownManager, schema: ReturnType<typeof getSchema> } | undefined

function getMarkdownCodec() {
  if (!markdownCodec) {
    const extensions = createRealtimeEditorExtensions()
    markdownCodec = {
      manager: new MarkdownManager({ extensions, marked: createMarked() }),
      schema: getSchema(extensions),
    }
  }
  return markdownCodec
}

/**
 * The built-in Markdown kit: StarterKit, images, tables, and raw YAML frontmatter as an
 * atom node, parsed and printed by `@tiptap/markdown`. It runs headless on the server.
 */
export const realtimeMarkdownEditor: RealtimeEditor = defineRealtimeEditor({
  extensions: createRealtimeEditorExtensions,
  fromMarkdown(markdown) {
    const { manager, schema } = getMarkdownCodec()
    let content: JSONContent | string = emptyRealtimeEditorDocument
    if (markdown) {
      const parsed = manager.parse(markdown)
      content = parsed.content?.length ? parsed : markdown
    }
    const document: JSONContent = createDocument(content, schema).toJSON()
    if (document.content?.length === 1 && document.content[0]?.type === "frontmatter") {
      document.content.push({ type: "paragraph", attrs: {} })
    }
    return structuredClone(document)
  },
  toMarkdown(document) {
    const { manager, schema } = getMarkdownCodec()
    return manager.serialize(createDocument(document, schema).toJSON())
  },
})

export { readRealtimeStatus, realtimeDocumentLayout } from "./layout.ts"
