import { createMarkdownParser, parseMarkdown } from "comark/core"
import type { MarkdownDocument } from "comark/core"
import { renderMarkdown } from "comark/render"
import type { ComarkPlugin, ElementNode, Node } from "comark"
import type { NodeHandler, NodeRenderData, State } from "comark/render"

import { assertBindingRoot, isBindingRoot, isJsonLiteral, requireScalar, resolveBoundValue, resolvePathValue, resolveScalarTemplateAttributes, resolveScalarTemplateBinding, resolveTemplateBinding, snapshotTemplateData } from "./bindings.ts"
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

const rejectSplitEachTable: ComarkPlugin = {
  name: "vitehub:each-table",
  markdownItPost({ tokens }) {
    for (const [index, token] of tokens.entries()) {
      if (token.type !== "table_open" || !token.map) continue
      let close = index + 1
      while (close < tokens.length && tokens[close]?.type !== "table_close") close++
      if (tokens[close - 1]?.type !== "thead_close") continue
      const each = tokens[close + 1]
      const paragraph = tokens[close + 2]
      const row = tokens[close + 3]
      if (each?.type === "mdc_block_open" && each.tag === "each" && each.map?.[0] === token.map[1]
        && paragraph?.type === "paragraph_open" && paragraph.map?.[0] === token.map[1] + 1
        && row?.type === "inline" && /^\|(?:[^\\|\n]|\\.)*\|/.test(row.content.trimStart())) {
        throw diagnostics.MARKDOWN_TEMPLATE_EACH_PROPS({ detail: "A table row inside `::each` cannot join a table header outside it. Put the whole table, with its header, inside `::each`." })
      }
    }
  },
}

const MAX_COMPILED_TEMPLATE_CACHE_SIZE = 64
const maxCachedTemplateLength = 256 * 1024

export interface CompiledTemplate {
  prepared: {
    template: string
    restore: (rendered: string) => string
  }
  tree: MarkdownDocument
}

const defaultParseOptions = templateParserOptions([rejectSplitEachTable])
const defaultTemplateParser = createMarkdownParser(defaultParseOptions)
const defaultInsertParser = createMarkdownParser({ ...defaultParseOptions, plugins: templatePlugins(...htmlPlugins) })
export const compiledTemplateCache: Map<string, CompiledTemplate> = new Map()
const cachedHtmlMarkdownChildren = new WeakMap<ElementNode, Node[]>()

async function compileDefaultTemplate(template: string): Promise<CompiledTemplate> {
  const cached = compiledTemplateCache.get(template)
  if (cached !== undefined) {
    compiledTemplateCache.delete(template)
    compiledTemplateCache.set(template, cached)
    return cached
  }
  const prepared = await prepareTemplate(template)
  const tree = await defaultTemplateParser(prepared.template)
  const compiled: CompiledTemplate = { prepared, tree }
  if (template.length > maxCachedTemplateLength) return compiled
  if (compiledTemplateCache.has(template)) {
    compiledTemplateCache.delete(template)
  }
  else if (compiledTemplateCache.size >= MAX_COMPILED_TEMPLATE_CACHE_SIZE) {
    const oldestKey = compiledTemplateCache.keys().next().value
    if (oldestKey !== undefined) compiledTemplateCache.delete(oldestKey)
  }
  compiledTemplateCache.set(template, compiled)
  return compiled
}

export async function renderMarkdownTemplate(template: string, options: RenderMarkdownTemplateOptions = {}): Promise<string> {
  return await renderMarkdownTemplateInternal(template, options)
}

export async function renderMarkdownTemplateInternal(template: string, options: RenderMarkdownTemplateInternalOptions = {}): Promise<string> {
  if (typeof template !== "string") {
    throw diagnostics.MARKDOWN_TEMPLATE_R0014({ message: "[vitehub] Markdown template must be a string." })
  }
  const customPlugins = options.plugins
  const hasCustomPlugins = Boolean(customPlugins?.length)
  const parseOptions = hasCustomPlugins ? templateParserOptions([...(customPlugins ?? []), rejectSplitEachTable]) : undefined
  const compiled = hasCustomPlugins ? undefined : await compileDefaultTemplate(template)
  const prepared = compiled ? compiled.prepared : await prepareTemplate(template)
  const tree = compiled ? compiled.tree : await parseMarkdown(prepared.template, parseOptions)
  const bindingPositions = new WeakMap<ElementNode, Map<ElementNode, number>>()
  const eachScopes = new WeakMap<State, Record<string, unknown>>()
  const data = snapshotTemplateData(options.data ?? {})
  const renderData = (state: State): NodeRenderData => {
    const scope = eachScopes.get(state)
    return scope ? { ...state.renderData, ...scope, data } : { ...state.renderData, data }
  }
  const isRootInScope = (state: State, scope: Record<string, unknown> | undefined, root: string): boolean =>
    isBindingRoot(root) || (scope !== undefined && Object.hasOwn(scope, root)) || Object.hasOwn(state.renderData, root)
  const renderAuthoredHtml = async (node: ElementNode, state: State, parent: ElementNode | undefined, childPolicy: "preserve" | "markdown") => {
    const [tag, attrs, ...children] = node
    const props = resolveScalarTemplateAttributes(attrs, renderData(state))
    const sanitized = await sanitizeUrlAttributes(tag, props, attrs, state.context.svg === true)
    const escaped = Object.fromEntries(Object.entries(sanitized).map(([key, value]) =>
      [key, typeof value === "string" ? value.replaceAll("&", "&amp;") : value]))
    let content: Node[]
    if (childPolicy === "markdown" && hasMarkdownHtmlChildren(node)) {
      if (hasCustomPlugins) {
        content = (await parseMarkdown(children.join(""), parseOptions)).nodes
      }
      else {
        const cachedChildren = cachedHtmlMarkdownChildren.get(node)
        if (cachedChildren !== undefined) {
          content = cachedChildren
        }
        else {
          content = (await defaultTemplateParser(children.join(""))).nodes
          cachedHtmlMarkdownChildren.set(node, content)
        }
      }
    }
    else if (rawBlockTags.has(tag) && attrs.$?.block === 1 && typeof children[0] === "string") {
      content = [children[0].replace(/^\r?\n/, ""), ...children.slice(1)]
    }
    else {
      content = children
    }
    const revert = state.applyContext({ svg: tag.toLowerCase() === "svg" || state.context.svg === true && tag.toLowerCase() !== "foreignobject" })
    try {
      return await state.handlers.html!([tag, { ...escaped, $: attrs.$ }, ...content], state, parent)
    }
    finally {
      state.applyContext(revert)
    }
  }
  const bindingHandler: NodeHandler = async (node, state, parent) => {
    const attrs = node[1]
    const raw = attrs[":value"]
    const scope = eachScopes.get(state)
    let simpleRaw: string | undefined
    let root = ""
    let firstDot = -1
    if (typeof raw === "string") {
      if (!isJsonLiteral(raw)) {
        firstDot = raw.indexOf(".")
        root = firstDot === -1 ? raw : raw.slice(0, firstDot)
        if (!isRootInScope(state, scope, root)) {
          throw diagnostics.MARKDOWN_TEMPLATE_BINDING_OUTSIDE_DATA({ path: raw })
        }
        simpleRaw = raw
        for (const key in attrs) {
          if (key !== ":value" && key.charCodeAt(0) === 58) {
            simpleRaw = undefined
            break
          }
        }
      }
      else {
        assertBindingRoot(raw, name => isRootInScope(state, scope, name))
      }
    }
    const index = parent && bindingIndex(node, parent, bindingPositions)
    rejectLinkDestinationBinding(node, parent, index)
    let value: string
    if (simpleRaw !== undefined) {
      let resolved: unknown
      if (root === "data") {
        resolved = firstDot === -1 ? data : resolvePathValue(data, simpleRaw.slice(firstDot + 1))
      }
      else if (scope !== undefined && Object.hasOwn(scope, root)) {
        resolved = firstDot === -1 ? scope[root] : resolvePathValue(scope[root], simpleRaw.slice(firstDot + 1))
      }
      else {
        resolved = resolvePathValue(state.renderData, simpleRaw)
      }
      value = requireScalar(resolved, simpleRaw)
    }
    else {
      value = resolveScalarTemplateBinding(attrs, renderData(state))
    }
    if (state.context.link !== true && !(parent?.[1].$?.html === 1 && parent[1].$?.block === 1)
      && isAutolinkUrl(value) && isStandaloneBinding(parent, index)) return `<${value}>`
    return state.one(value, state, parent, true)
  }
  const ifHandler: NodeHandler = async (node, state, parent) => {
    const { branches, after } = conditionalBranches(node)
    const rd = renderData(state)
    const selected = branches.find(branch => branch[0] === "else"
      || matchesCondition(branch[1], rd, options.validateConditionPath))
    // SAFETY: Branches are Comark element tuples; entries after tag and attributes are child nodes.
    return await renderNodes([...(selected?.slice(2) as Node[] ?? []), ...after], state, parent)
  }
  const eachHandler: NodeHandler = async (node, state, parent) => {
    if (node[1].$?.html === 1) return await renderAuthoredHtml(node, state, parent, "markdown")
    const name = eachItemName(node[1])
    const path = String(node[1][":items"])
    const rd = renderData(state)
    const items = resolveBoundValue(node[1][":items"], rd)
    if (!Array.isArray(items)) {
      throw diagnostics.MARKDOWN_TEMPLATE_EACH_ITEMS({ path, found: items === undefined || items === null ? "is not defined" : "is not an array" })
    }
    // SAFETY: Comark element tuple entries after the tag and attributes are child nodes.
    const children = node.slice(2) as Node[]
    const singleChild = children.length === 1 ? children[0]! : undefined
    const singleTable = singleChild !== undefined && Array.isArray(singleChild) && singleChild[0] === "table" && singleChild[1].$?.html !== 1
    const parentScope = eachScopes.get(state)
    const scope: Record<string, unknown> = Object.create(null)
    if (parentScope) Object.assign(scope, parentScope)
    const itemState: State = { ...state }
    eachScopes.set(itemState, scope)
    const chunks: string[] = []
    let endsInList = false
    let end = ""
    for (let index = 0; index < items.length; index++) {
      scope[name] = items[index]
      const raw = singleChild !== undefined
        ? await itemState.one(singleChild, itemState, parent, true)
        : await renderNodes(children, itemState, parent)
      let start = 0
      while (start < raw.length && raw.charCodeAt(start) === 10) start++
      let stop = raw.length
      while (stop > start && raw.charCodeAt(stop - 1) === 10) stop--
      if (start === stop) continue
      const block = start === 0 && stop === raw.length ? raw : raw.slice(start, stop)
      end = stop === raw.length ? "" : raw.slice(stop)
      if (singleTable && chunks.length > 0) {
        const firstNl = block.indexOf("\n")
        const secondNl = firstNl === -1 ? -1 : block.indexOf("\n", firstNl + 1)
        if (secondNl !== -1 && secondNl + 1 < block.length) chunks.push("\n", block.slice(secondNl + 1))
        continue
      }
      if (chunks.length > 0) chunks.push(endsInList && listStart.test(block) ? "\n" : "\n\n")
      chunks.push(block)
      if (!singleTable) {
        if (!block.includes("\n\n")) {
          const c0 = block.charCodeAt(0)
          if (c0 !== 32 && c0 !== 9) endsInList = listStart.test(block)
        }
        else {
          const lastBlock = block.split(/\n{2,}/).findLast(chunk => !/^[\t ]/.test(chunk))
          if (lastBlock !== undefined) endsInList = listStart.test(lastBlock)
        }
      }
    }
    if (end) chunks.push(end)
    return chunks.join("")
  }
  const insertHandler: NodeHandler = async (node, state, parent) => {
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
    const fragment = hasCustomPlugins
      ? await parseMarkdown(value, { ...parseOptions, plugins: templatePlugins(...htmlPlugins, ...(customPlugins ?? [])) })
      : await defaultInsertParser(value)
    if (parent && (parent[0] === "p" || state.context.inline)) {
      if (!fragment.nodes.length) return ""
      if (fragment.nodes.length !== 1 || !Array.isArray(fragment.nodes[0]) || fragment.nodes[0][0] !== "p") {
        throw diagnostics.MARKDOWN_TEMPLATE_R0021({ message: "[vitehub] Markdown template fragment cannot contain block Markdown when used inline. Put :insert on its own line, separated by blank lines." })
      }
      // SAFETY: The check above establishes a paragraph element whose remaining tuple entries are child nodes.
      return await renderNodes(fragment.nodes[0].slice(2) as Node[], literalState(state), parent)
    }
    return await renderNodes(fragment.nodes, literalState(state), parent)
  }
  const aHandler: NodeHandler = async (node, state, parent) => {
    rejectBoundStyle(node[1])
    const rd = renderData(state)
    const props = resolveScalarTemplateAttributes(node[1], rd)
    const authoredHtml = node[1].$?.html === 1
    rejectBoundEventHandlers(node[1])
    const sanitized = authoredHtml ? await sanitizeUrlAttributes("a", props, node[1]) : props
    const href = Object.hasOwn(node[1], ":href")
      ? await safeLinkDestination(resolveScalarTemplateBinding({ ":value": node[1][":href"] }, rd), String(node[1][":href"]))
      : authoredHtml ? sanitized.href : undefined
    if (href === undefined) return await renderLink(node, state, parent)
    // SAFETY: Preserve the element tag and children, replacing only its resolved attributes.
    return await renderLink([node[0], { ...sanitized, href }, ...node.slice(2)] as ElementNode, state, parent)
  }
  const imgHandler: NodeHandler = async (node, state, parent) => {
    rejectBoundEventHandlers(node[1])
    if (node[1].$?.html !== 1) return await state.handlers.img!(node, state, parent)
    return await renderAuthoredHtml(node, state, parent, "preserve")
  }
  return prepared.restore((await renderMarkdown(tree, {
    components: {
      binding: bindingHandler,
      Binding: bindingHandler,
      if: ifHandler,
      If: ifHandler,
      each: eachHandler,
      Each: eachHandler,
      else: unexpectedBranch,
      Else: unexpectedBranch,
      "else-if": unexpectedBranch,
      ElseIf: unexpectedBranch,
      insert: insertHandler,
      Insert: insertHandler,
      a: aHandler,
      A: aHandler,
      img: imgHandler,
      Img: imgHandler,
      Html: {
        match: node => node[1].$?.html === 1,
        handler: async (node, state, parent) => renderAuthoredHtml(node, state, parent, "markdown"),
      },
    },
  })).trim())
}

function isAutolinkUrl(value: string): boolean {
  return value.includes(":") && /^(?:(?:https?|ftp):\/\/|mailto:)[^\s<>\\|]+$/i.test(value) && URL.canParse(value)
}

async function renderLink(node: ElementNode, state: State, parent: ElementNode | undefined): Promise<string> {
  const revert = state.applyContext({ link: true })
  try {
    return await state.handlers.a!(node, state, parent)
  }
  finally {
    state.applyContext(revert)
  }
}

function bindingIndex(node: ElementNode, parent: ElementNode, positions: WeakMap<ElementNode, Map<ElementNode, number>>): number | undefined {
  let indexes = positions.get(parent)
  if (!indexes) {
    indexes = new Map()
    for (let index = 2; index < parent.length; index++) {
      const child = parent[index]
      if (Array.isArray(child) && child[0] !== null && !indexes.has(child)) indexes.set(child, index)
    }
    positions.set(parent, indexes)
  }
  return indexes.get(node)
}

function isStandaloneBinding(parent: ElementNode | undefined, index: number | undefined): boolean {
  if (!parent) return true
  if (index === undefined) return false
  const before = index > 2 ? parent[index - 1] : undefined
  if (before !== undefined && !(typeof before === "string" && /[\s([{"'“‘]$/.test(before))
    && !(Array.isArray(before) && before[0] === "br")) return false
  const after = parent[index + 1]
  if (after === undefined || Array.isArray(after) && after[0] === "br") return true
  if (typeof after !== "string") return false
  const boundary = /^[.,!?;:)\]}'"”’]*(\s|$)/.exec(after)
  const next = parent[index + 2]
  return boundary !== null && (boundary[1] !== "" || next === undefined || Array.isArray(next) && next[0] === "br")
}

function rejectLinkDestinationBinding(node: ElementNode, parent: ElementNode | undefined, index: number | undefined): void {
  if (!parent || index === undefined || index < 3) return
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
