import { parseMarkdown } from "comark"
import { renderMarkdown } from "comark/render"
import type { ElementNode, Node } from "comark"
import type { NodeHandler, NodeRenderData, State } from "comark/render"

import { assertBindingRoot, isBindingRoot, renderDataScope, resolveTemplateAttributes, resolveTemplateBinding, resolveScalarTemplateBinding, resolveScalarTemplateAttributes, snapshotTemplateData } from "./bindings.ts"
import { matchesCondition } from "./condition.ts"
import { markdownTemplateErrorDiagnostics as diagnostics } from "./error-diagnostics.ts"
import { hasMarkdownHtmlChildren, htmlPlugins, templateParserOptions, templatePlugins } from "./parser.ts"
import { prepareTemplate } from "./prepare.ts"
import { safeLinkDestination } from "./links.ts"
import type { RenderMarkdownTemplateInternalOptions, RenderMarkdownTemplateOptions } from "./types.ts"

const rawBlockTags = new Set(["script", "style", "textarea"])
const urlAttributesByTag = new Map([
  ["a", new Set(["href"])],
  ["area", new Set(["href"])],
  ["audio", new Set(["src"])],
  ["base", new Set(["href"])],
  ["blockquote", new Set(["cite"])],
  ["button", new Set(["formaction"])],
  ["del", new Set(["cite"])],
  ["embed", new Set(["src"])],
  ["form", new Set(["action"])],
  ["iframe", new Set(["src"])],
  ["img", new Set(["src"])],
  ["input", new Set(["formaction", "src"])],
  ["ins", new Set(["cite"])],
  ["link", new Set(["href"])],
  ["object", new Set(["data"])],
  ["q", new Set(["cite"])],
  ["script", new Set(["src"])],
  ["source", new Set(["src"])],
  ["track", new Set(["src"])],
  ["video", new Set(["poster", "src"])],
])
const svgUrlAttributes = new Set(["a", "animate", "feimage", "image", "use"])

export async function renderMarkdownTemplate(template: string, options: RenderMarkdownTemplateOptions = {}): Promise<string> {
  return await renderMarkdownTemplateInternal(template, options)
}

export async function renderMarkdownTemplateInternal(template: string, options: RenderMarkdownTemplateInternalOptions = {}): Promise<string> {
  if (typeof template !== "string") {
    throw diagnostics.MARKDOWN_TEMPLATE_R0014({ message: "[vitehub] Markdown template must be a string." })
  }
  const prepared = await prepareTemplate(template)
  const parseOptions = templateParserOptions(options.plugins)
  const tree = await parseMarkdown(prepared.template, parseOptions)
  const bindingPositions = new WeakMap<ElementNode, Map<ElementNode, number>>()
  const data = snapshotTemplateData(options.data ?? {})
  const renderData = (state: State): NodeRenderData => ({ ...state.renderData, data })
  const renderAuthoredHtml = async (node: ElementNode, state: State, parent: ElementNode | undefined, childPolicy: "preserve" | "markdown") => {
    const [tag, attrs, ...children] = node
    const props = resolveScalarTemplateAttributes(attrs, renderData(state))
    const sanitized = await sanitizeUrlAttributes(tag, props, attrs, state.context.svg === true)
    const escaped = Object.fromEntries(Object.entries(sanitized).map(([key, value]) =>
      [key, typeof value === "string" ? value.replaceAll("&", "&amp;") : value]))
    const content = childPolicy === "markdown" && hasMarkdownHtmlChildren(node)
      ? (await parseMarkdown(children.join(""), parseOptions)).nodes
      : rawBlockTags.has(tag) && attrs.$?.block === 1 && typeof children[0] === "string"
        ? [children[0].replace(/^\r?\n/, ""), ...children.slice(1)]
        : children
    const revert = state.applyContext({ svg: tag.toLowerCase() === "svg" || state.context.svg === true && tag.toLowerCase() !== "foreignobject" })
    try {
      return await state.handlers.html!([tag, { ...escaped, $: attrs.$ }, ...content], state, parent)
    }
    finally {
      state.applyContext(revert)
    }
  }
  return prepared.restore((await renderMarkdown(tree, {
    components: {
      Binding: async (node, state, parent) => {
        if (typeof node[1][":value"] === "string") assertBindingRoot(node[1][":value"], renderDataScope(renderData(state)))
        rejectLinkDestinationBinding(node, parent, bindingPositions)
        return state.one(resolveScalarTemplateBinding(node[1], renderData(state)), state, parent, true)
      },
      If: async (node, state, parent) => {
        const { branches, after } = conditionalBranches(node)
        const selected = branches.find(branch => branch[0] === "else"
          || matchesCondition(branch[1], renderData(state), options.validateConditionPath))
        // SAFETY: Branches are Comark element tuples; entries after tag and attributes are child nodes.
        return await renderNodes([...(selected?.slice(2) as Node[] ?? []), ...after], state, parent)
      },
      Each: async (node, state, parent) => {
        const name = eachItemName(node[1])
        const path = String(node[1][":items"])
        const items = resolveTemplateAttributes({ ":items": node[1][":items"] }, renderData(state)).items
        if (!Array.isArray(items)) {
          throw diagnostics.MARKDOWN_TEMPLATE_EACH_ITEMS({ path, found: items === undefined || items === null ? "is not defined" : "is not an array" })
        }
        // SAFETY: Comark element tuple entries after the tag and attributes are child nodes.
        const children = node.slice(2) as Node[]
        if (children.some(child => Array.isArray(child) && child[0] === "p" && typeof child[2] === "string" && child[2].trimStart().startsWith("|"))) {
          throw diagnostics.MARKDOWN_TEMPLATE_EACH_PROPS({ detail: "A table row inside `::each` cannot join a table header outside it. Put the whole table, with its header, inside `::each`." })
        }
        let rendered = ""
        let end = ""
        for (let index = 0; index < items.length; index++) {
          const raw = await renderNodes(children, { ...state, renderData: { ...state.renderData, [name]: items[index] } }, parent)
          const block = raw.replace(/^\n+|\n+$/g, "")
          if (!block) continue
          end = /\n*$/.exec(raw)![0]
          rendered = rendered ? joinRepeatedBlocks(rendered, block) : block
        }
        return rendered + end
      },
      Else: unexpectedBranch,
      ElseIf: unexpectedBranch,
      Insert: async (node, state, parent) => {
        if (!Object.hasOwn(node[1], ":markdown")) {
          throw diagnostics.MARKDOWN_TEMPLATE_R0020({ message: '[vitehub] Markdown template Insert requires a markdown prop. Use :insert{:markdown="data.summary"}.' })
        }
        const path = node[1][":markdown"]
        if (options.validateFragmentPath && (typeof path !== "string" || !path.startsWith("data.") || !options.validateFragmentPath(path.slice(5)))) {
          throw diagnostics.MARKDOWN_TEMPLATE_R0020({ message: `[vitehub] Markdown template fragment "${String(path)}" must use an allowed data path.` })
        }
        const value = resolveTemplateBinding(node[1], renderData(state), "markdown")
        if (typeof value !== "string") {
          throw diagnostics.MARKDOWN_TEMPLATE_R0020({ message: `[vitehub] Markdown template Insert markdown prop "${String(path ?? "markdown")}" must resolve to a string.` })
        }
        const fragment = await parseMarkdown(value, { ...parseOptions, plugins: templatePlugins(...htmlPlugins, ...(options.plugins ?? [])) })
        if (parent && (parent[0] === "p" || state.context.inline)) {
          if (!fragment.nodes.length) return ""
          if (fragment.nodes.length !== 1 || !Array.isArray(fragment.nodes[0]) || fragment.nodes[0][0] !== "p") {
            throw diagnostics.MARKDOWN_TEMPLATE_R0021({ message: "[vitehub] Markdown template fragment cannot contain block Markdown when used inline. Put :insert on its own line, separated by blank lines." })
          }
          // SAFETY: The check above establishes a paragraph element whose remaining tuple entries are child nodes.
          return await renderNodes(fragment.nodes[0].slice(2) as Node[], literalState(state), parent)
        }
        return await renderNodes(fragment.nodes, literalState(state), parent)
      },
      A: async (node, state, parent) => {
        rejectBoundStyle(node[1])
        const props = resolveScalarTemplateAttributes(node[1], renderData(state))
        const authoredHtml = node[1].$?.html === 1
        rejectBoundEventHandlers(node[1])
        const sanitized = authoredHtml ? await sanitizeUrlAttributes("a", props, node[1]) : props
        const href = Object.hasOwn(node[1], ":href")
          ? await safeLinkDestination(resolveScalarTemplateBinding({ ":value": node[1][":href"] }, renderData(state)), String(node[1][":href"]))
          : authoredHtml ? sanitized.href : undefined
        if (href === undefined) return await state.handlers.a!(node, state, parent)
        // SAFETY: Preserve the element tag and children, replacing only its resolved attributes.
        return await state.handlers.a!([node[0], { ...sanitized, href }, ...node.slice(2)] as ElementNode, state, parent)
      },
      Img: async (node, state, parent) => {
        rejectBoundEventHandlers(node[1])
        if (node[1].$?.html !== 1) return await state.handlers.img!(node, state, parent)
        return await renderAuthoredHtml(node, state, parent, "preserve")
      },
      Html: {
        match: node => node[1].$?.html === 1,
        handler: async (node, state, parent) => renderAuthoredHtml(node, state, parent, "markdown"),
      },
    },
  })).trim())
}

function rejectLinkDestinationBinding(node: ElementNode, parent: ElementNode | undefined, positions: WeakMap<ElementNode, Map<ElementNode, number>>): void {
  if (!parent || parent.length < 5) return
  let indexes = positions.get(parent)
  if (!indexes) {
    indexes = new Map()
    for (let index = 2; index < parent.length; index++) {
      const child = parent[index]
      if (Array.isArray(child) && child[0] !== null && !indexes.has(child)) indexes.set(child, index)
    }
    positions.set(parent, indexes)
  }
  const index = indexes.get(node)
  if (index === undefined || index < 3) return
  const before = parent[index - 1]
  const after = parent[index + 1]
  if (typeof before !== "string" || typeof after !== "string") return
  const destination = before.match(/\]\(\s*$/)
  if (!destination || !/^(?:\s+(?:"[\s\S]*"|'[\s\S]*'|\([\s\S]*\)))?\s*\)/.test(after)) return
  const text = parent.slice(2, index).map(sibling => typeof sibling === "string" ? sibling : "x").join("")
  const labelText = text.slice(0, text.length - destination[0].length + 1)
  const label = labelStart(labelText)
  if (label === undefined || text[label - 1] === "!") return
  const path = String(node[1][":value"])
  throw diagnostics.MARKDOWN_TEMPLATE_R0033({ message: `[vitehub] Markdown template binding "{{ ${path} }}" cannot be a Markdown link destination. Use [label](){:href="${path}"}.` })
}

function labelStart(text: string): number | undefined {
  let depth = 0
  for (let index = text.length - 1; index >= 0; index--) {
    const character = text[index]
    if ((character !== "[" && character !== "]") || isEscaped(text, index)) continue
    if (character === "]") {
      depth++
      continue
    }
    if (depth === 0) return undefined
    depth--
    if (depth === 0) return index
  }
  const opener = text.lastIndexOf("[")
  return opener >= 0 && !isEscaped(text, opener) ? opener : undefined
}

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0
  for (let cursor = index - 1; cursor >= 0 && text[cursor] === "\\"; cursor--) backslashes++
  return backslashes % 2 === 1
}

function rejectBoundEventHandlers(source: Record<string, unknown>): void {
  for (const key of Object.keys(source)) {
    if (!key.startsWith(":")) continue
    const attribute = key.slice(1).toLowerCase()
    if (attribute.startsWith("on") && attribute !== "once") {
      throw diagnostics.MARKDOWN_TEMPLATE_R0031({ message: `[vitehub] Markdown template binding "${String(source[key])}" cannot target an HTML event-handler attribute.` })
    }
  }
}

async function sanitizeUrlAttributes(tag: string, props: Record<string, unknown>, source: Record<string, unknown>, svgContext = false): Promise<Record<string, unknown>> {
  for (const key of Object.keys(source)) {
    if (key.startsWith(":") && key.slice(1).toLowerCase() === "srcdoc") {
      throw diagnostics.MARKDOWN_TEMPLATE_R0030({ message: `[vitehub] Markdown template binding "${String(source[key])}" cannot target the HTML srcdoc sink.` })
    }
  }
  rejectBoundEventHandlers(source)
  rejectBoundStyle(source)
  const sanitized = { ...props }
  for (const [key, value] of Object.entries(props)) {
    const attribute = key.toLowerCase()
    const isUrl = urlAttributesByTag.get(tag.toLowerCase())?.has(attribute)
      || (attribute === "href" || attribute === "xlink:href")
        && (svgUrlAttributes.has(tag.toLowerCase()) || tag.toLowerCase() === "img" && svgContext)
    if (typeof value !== "string" || !isUrl) continue
    const binding = source[`:${key}`]
    sanitized[key] = await safeLinkDestination(value, String(binding ?? key), { decoded: binding === undefined })
  }
  return sanitized
}

function rejectBoundStyle(source: Record<string, unknown>): void {
  for (const key of Object.keys(source)) {
    if (key.startsWith(":") && key.slice(1).toLowerCase() === "style") {
      throw diagnostics.MARKDOWN_TEMPLATE_R0032({ message: `[vitehub] Markdown template binding "${String(source[key])}" cannot target a style attribute.` })
    }
  }
}

function literalState(state: State): State {
  return { ...state, context: { ...state.context, handlers: {}, conditionalHandlers: [] } }
}

async function renderNodes(nodes: Node[], state: State, parent?: ElementNode): Promise<string> {
  let rendered = ""
  for (const node of nodes) rendered += await state.one(node, state, parent, !rendered || rendered.endsWith("\n"))
  return rendered
}

const listStart = /^(?:[-*+]|\d+[.)])[\t ]/
const tableDelimiter = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?$/

function tableCells(line: string | undefined): string | undefined {
  return line?.split("|").map(cell => cell.trim()).join("|")
}

function joinRepeatedBlocks(before: string, block: string): string {
  const chunks = before.split(/\n{2,}/)
  const lastLines = chunks.at(-1)!.split("\n")
  const lines = block.split("\n")
  if (lastLines[0]?.startsWith("|") && tableDelimiter.test(lastLines[1] ?? "") && tableCells(lines[0]) === tableCells(lastLines[0]) && tableDelimiter.test(lines[1] ?? "")) {
    const rows = lines.slice(2).join("\n")
    return rows ? `${before}\n${rows}` : before
  }
  const lastBlock = chunks.filter(chunk => !/^[\t ]/.test(chunk)).at(-1) ?? ""
  return `${before}${listStart.test(lastBlock) && listStart.test(block) ? "\n" : "\n\n"}${block}`
}

function eachItemName(attributes: Record<string, unknown>): string {
  if (typeof attributes[":items"] !== "string") {
    throw diagnostics.MARKDOWN_TEMPLATE_EACH_PROPS({ detail: Object.hasOwn(attributes, "items") ? "The `::each` items prop must be bound: write `:items` in place of `items`." : "`::each` needs a bound `:items` prop." })
  }
  for (const key of Object.keys(attributes)) {
    if (key !== "$" && key !== ":items" && key !== "as") {
      throw diagnostics.MARKDOWN_TEMPLATE_EACH_PROPS({ detail: `\`::each\` does not accept the "${key}" prop.` })
    }
  }
  const name = attributes.as ?? "item"
  if (typeof name !== "string" || !/^[A-Za-z_]\w*$/.test(name) || isBindingRoot(name)) {
    throw diagnostics.MARKDOWN_TEMPLATE_EACH_PROPS({ detail: `The \`::each\` name "${String(name)}" is not a plain identifier, or it is a reserved name.` })
  }
  return name
}

const unexpectedBranch: NodeHandler = (node) => {
  throw diagnostics.MARKDOWN_TEMPLATE_R0015({ message: `[vitehub] Markdown template ${node[0]} block must follow an if block.` })
}

function conditionalBranches(node: ElementNode): { branches: ElementNode[], after: Node[] } {
  const branches: ElementNode[] = []
  const after: Node[] = []
  const visit = ([tag, attrs, ...children]: ElementNode) => {
    if (tag === "else" && Object.keys(attrs).length) {
      throw diagnostics.MARKDOWN_TEMPLATE_R0022({ message: "[vitehub] Markdown template else block does not accept a condition." })
    }
    const branch: ElementNode = [tag, attrs]
    branches.push(branch)
    let hasNextBranch = false
    for (const child of children) {
      if (Array.isArray(child) && (child[0] === "else-if" || child[0] === "else")) {
        if (branches.at(-1)?.[0] === "else") {
          throw diagnostics.MARKDOWN_TEMPLATE_R0023({ message: "[vitehub] Markdown template else block cannot be followed by another branch." })
        }
        visit(child)
        hasNextBranch = true
      }
      else if (hasNextBranch) after.push(child)
      else branch.push(child)
    }
  }
  visit(node)
  return { branches, after }
}
