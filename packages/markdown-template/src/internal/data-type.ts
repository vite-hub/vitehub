import { parseMarkdown } from "comark/core"
import type { ElementNode, Node } from "comark"

import { assertBindingRoot } from "../bindings.ts"
import { markdownTemplateErrorDiagnostics as diagnostics } from "../error-diagnostics.ts"
import { hasMarkdownHtmlChildren, literalHtmlTags, parserOptions } from "../parser.ts"
import { prepareTemplate } from "../prepare.ts"
import { mapTemplateTextBindings } from "../text.ts"

type DataUse = "condition" | "markdown" | "scalar"

interface DataField {
  children: Map<string, DataField>
  item?: DataField
  required: boolean
  use?: DataUse
}

/** The `data` type that a template reads, as TypeScript source. `required` is true when `data` must be passed. */
export interface MarkdownTemplateDataType {
  required: boolean
  type: string
}

const usePriority: Record<DataUse, number> = { condition: 0, scalar: 1, markdown: 2 }
const typeByUse: Record<DataUse, string> = { condition: "unknown", markdown: "string", scalar: "string | number | boolean" }
const conditionTags = new Set(["if", "else-if", "else"])
const bindingTags = new Set(["a", "binding", "insert", ...conditionTags])

function emptyField(): DataField {
  return { children: new Map(), required: false }
}

type Scope = ReadonlyMap<string, DataField>
type RequiredRoots = ReadonlySet<DataField>
const optionalRoots: RequiredRoots = new Set()

function dataPath(value: unknown): string[] | undefined {
  if (typeof value !== "string" || !value.startsWith("data.")) return
  const parts = value.slice("data.".length).split(".")
  return parts.every(Boolean) ? parts : undefined
}

function scopedPath(root: DataField, scope: Scope, value: unknown): { field: DataField, parts: string[] } | undefined {
  const parts = dataPath(value)
  if (parts) return { field: root, parts }
  if (typeof value !== "string") return
  const [name, ...rest] = value.split(".")
  const field = scope.get(name!)
  return field && rest.every(Boolean) ? { field, parts: rest } : undefined
}

function fieldAt(root: DataField, parts: string[], required: boolean): DataField {
  let field = root
  for (const part of parts) {
    let child = field.children.get(part)
    if (!child) field.children.set(part, child = emptyField())
    child.required ||= required
    field = child
  }
  return field
}

function addPath(root: DataField, parts: string[], use: DataUse, required: boolean): void {
  const field = fieldAt(root, parts, required)
  if (!field.use || usePriority[use] > usePriority[field.use]) field.use = use
}

function addAttributes(root: DataField, [tag, attributes]: ElementNode, required: RequiredRoots, scope: Scope): void {
  const condition = conditionTags.has(tag)
  const resolvesBindings = bindingTags.has(tag) || attributes.$?.html === 1
  for (const [key, value] of Object.entries(attributes)) {
    if (!key.startsWith(":")) continue
    if (resolvesBindings && typeof value === "string") assertBindingRoot(value, name => scope.has(name))
    const path = scopedPath(root, scope, value)
    if (!path) continue
    if (condition) addPath(path.field, path.parts, "condition", false)
    else addPath(path.field, path.parts, tag === "insert" && key === ":markdown" ? "markdown" : "scalar", required.has(path.field))
  }
}

async function visitCondition(root: DataField, [tag, attributes, ...children]: ElementNode, required: RequiredRoots, scope: Scope): Promise<void> {
  addAttributes(root, [tag, attributes], optionalRoots, scope)
  let afterBranch = false
  for (const child of children) {
    if (Array.isArray(child) && (child[0] === "else-if" || child[0] === "else")) {
      await visitCondition(root, child, required, scope)
      afterBranch = true
    }
    else await visit(root, [child], afterBranch ? required : optionalRoots, scope)
  }
}

async function visitEach(root: DataField, node: ElementNode, required: RequiredRoots, scope: Scope): Promise<void> {
  const items = node[1][":items"]
  if (typeof items === "string") assertBindingRoot(items, name => scope.has(name))
  const path = scopedPath(root, scope, items)
  const name = typeof node[1].as === "string" ? node[1].as : "item"
  const list = path ? fieldAt(path.field, path.parts, required.has(path.field)) : undefined
  const item = list ? list.item ??= emptyField() : emptyField()
  await visit(root, await templateChildren(node), new Set([...required, item]), new Map([...scope, [name, item]]))
}

async function visit(root: DataField, nodes: Node[], required: RequiredRoots, scope: Scope = new Map()): Promise<void> {
  for (const node of nodes) {
    if (!Array.isArray(node) || node[0] === null) continue
    if (node[0] === "if") {
      await visitCondition(root, node, required, scope)
      continue
    }
    if (node[0] === "each" && node[1].$?.html !== 1) {
      await visitEach(root, node, required, scope)
      continue
    }
    addAttributes(root, node, required, scope)
    await visit(root, await templateChildren(node), required, scope)
  }
}

async function templateChildren(node: ElementNode): Promise<Node[]> {
  // SAFETY: Comark element tuple entries after the tag and attributes are child nodes.
  const children = node.slice(2) as Node[]
  return hasMarkdownHtmlChildren(node) ? (await parseMarkdown(children.join(""), parserOptions)).nodes : children
}

function renderOptional(field: DataField, type: string): string {
  return field.required || type === "unknown" ? type : `${type} | null`
}

function renderField(field: DataField, indent: string): string {
  if (field.item) return `Array<${renderField(field.item, indent)}>`
  if (!field.children.size) return typeByUse[field.use ?? "condition"]
  const inner = `${indent}  `
  const entries = [...field.children].map(([key, child]) => `${inner}${JSON.stringify(key)}${child.required ? "" : "?"}: ${renderOptional(child, renderField(child, inner))}`)
  return `{\n${entries.join("\n")}\n${indent}}`
}

/**
 * Infers the `data` type of a template from its `data.*` bindings. A value read only inside an `::if` branch is
 * optional and takes `null`, and a condition value is optional `unknown`.
 */
export async function inferMarkdownTemplateDataType(template: string, { indent = "", text }: { indent?: string, text?: string } = {}): Promise<MarkdownTemplateDataType> {
  const prepared = await prepareTemplate(template)
  const root = emptyField()
  await visit(root, (await parseMarkdown(prepared.template, parserOptions)).nodes, new Set([root]))
  if (text !== undefined) {
    mapTemplateTextBindings(text, (path) => {
      const parts = dataPath(path)
      if (parts) addPath(root, parts, "scalar", true)
    })
  }
  if (!root.children.size) return { required: false, type: "Record<string, never>" }
  return { required: [...root.children.values()].some(field => field.required), type: renderField(root, indent) }
}

function bindingInText(text: string): string | undefined {
  let offset = 0
  while (offset < text.length) {
    const start = text.indexOf("{{", offset)
    if (start === -1) return
    const end = text.indexOf("}}", start + 2)
    if (end === -1) return
    const path = text.slice(start + 2, end).split("||", 1)[0]?.trim()
    if (path) return path
    offset = end + 2
  }
}

async function findBindingInCode(nodes: Node[], restore: (text: string) => string, literal = false): Promise<string | undefined> {
  for (const node of nodes) {
    if (typeof node === "string") {
      const path = literal ? bindingInText(restore(node)) : undefined
      if (path) return path
      continue
    }
    if (node[0] === null) continue
    const found = await findBindingInCode(await templateChildren(node), restore, literal || literalHtmlTags.has(node[0]))
    if (found) return found
  }
  return undefined
}

/**
 * Rejects a `{{ ... }}` binding inside inline code or a code block. The renderer keeps it as text, which suits a
 * page that documents the syntax, but a template file such as an Email template expects the value there.
 */
export async function assertNoBindingsInCode(template: string): Promise<void> {
  const prepared = await prepareTemplate(template)
  const path = await findBindingInCode((await parseMarkdown(prepared.template, parserOptions)).nodes, prepared.restore)
  if (path) throw diagnostics.MARKDOWN_TEMPLATE_BINDING_IN_CODE({ path })
}
