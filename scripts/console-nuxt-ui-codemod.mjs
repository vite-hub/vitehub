import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"

import { babelParse, parse } from "vue/compiler-sfc"

const root = join(import.meta.dirname, "..")
const consoleDir = join(root, "packages/vite-hub/src/console/runtime")
const iconFile = join(consoleDir, "components/console-icon.vue")
const tooltipFile = join(consoleDir, "components/console-tooltip.vue")
const emptyFile = join(consoleDir, "components/console-empty.vue")

const ELEMENT = 1
const ATTRIBUTE = 6
const DIRECTIVE = 7
const STRUCTURAL = new Set(["if", "else-if", "else", "for", "show", "memo", "once"])

const usage = `Moves Nuxt UI tags of the Console to ui-sdk parts and kit markup.

  node scripts/console-nuxt-ui-codemod.mjs <tag...> [--dry]

Tags: UButton, UTooltip, USkeleton, UEmpty. A tag the codemod cannot map stays as it is and is listed with the reason.`

const camel = name => name.replace(/-(\w)/g, (_, letter) => letter.toUpperCase())
const pascal = name => camel(name).replace(/^\w/, letter => letter.toUpperCase())
const quote = value => `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`
const paren = code => /^[\w.$?!]+$/.test(code) ? code : `(${code})`
const escapeText = text => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll("{{", "{{ '{{' }}")
const escapeAttribute = value => value.replaceAll("\"", "&quot;")
const hasLiteral = code => /'[^']*'|"[^"]*"|`/.test(code)

class Skip extends Error {}

function readProps(node) {
  const props = new Map()
  const rest = []
  const add = (name, value) => {
    if (props.has(name)) throw new Skip(`\`${value.raw}\` is set twice`)
    props.set(name, value)
  }
  for (const prop of node.props) {
    if (prop.type === ATTRIBUTE) {
      add(camel(prop.name), { bound: false, code: prop.value ? quote(prop.value.content) : "true", raw: prop.name, source: prop.loc.source, value: prop.value?.content })
    }
    else if (prop.type === DIRECTIVE && prop.name === "bind" && prop.arg?.isStatic && !prop.modifiers?.length) {
      const code = prop.exp?.loc.source ?? camel(prop.arg.content)
      add(prop.arg.content === "class" ? ":class" : camel(prop.arg.content), { bound: true, code, raw: prop.arg.content, source: prop.loc.source })
    }
    else rest.push(prop)
  }
  return { props, rest }
}

function attribute(name, prop) {
  if (!prop.bound && prop.value === undefined) return name
  return prop.bound ? `:${name}="${escapeAttribute(prop.code)}"` : `${name}="${escapeAttribute(prop.value)}"`
}

function codeAttribute(name, code) {
  const literal = /^'([^'\\]*)'$/.exec(code)
  if (literal) return `${name}="${escapeAttribute(literal[1])}"`
  if (code === "true") return name
  return `:${name}="${escapeAttribute(code)}"`
}

function linkTag(to, href, external) {
  if (href) return "a"
  const forceExternal = external && (!external.bound || external.code === "true")
  if (external?.bound && !forceExternal && external.code !== "false") throw new Skip("cannot classify bound `external`")

  let destination = to.value
  if (to.bound) {
    let expression
    try {
      expression = babelParse(`(${to.code})`, { plugins: ["typescript"] }).program.body[0].expression
    }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error
      throw new Skip("cannot classify bound `to`")
    }
    if (expression?.type === "ObjectExpression") {
      if (forceExternal) throw new Skip("route object with `external`")
      return "RouterLink"
    }
    if (expression?.type === "StringLiteral") destination = expression.value
    else if (!forceExternal) throw new Skip("cannot classify bound `to`")
  }
  if (forceExternal || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(destination ?? "")) return "a"
  if (!destination) throw new Skip("empty `to`")
  return "RouterLink"
}

function slotsOf(node, source) {
  const named = new Map()
  const defaults = []
  for (const child of node.children) {
    if (child.type === ELEMENT && child.tag === "template") {
      const slot = child.props.find(prop => prop.type === DIRECTIVE && prop.name === "slot")
      if (slot) {
        if (slot.exp) throw new Skip(`#${slot.arg?.content ?? "default"} takes slot props`)
        const name = slot.arg?.content ?? "default"
        const inner = child.children.length ? source.slice(child.children[0].loc.start.offset, child.children.at(-1).loc.end.offset) : ""
        if (name === "default") defaults.push(inner)
        else named.set(name, inner)
        continue
      }
    }
    defaults.push(child.loc.source)
  }
  const defaultSource = node.children.some(child => !(child.type === ELEMENT && child.tag === "template"))
    ? sliceDefaults(node, source)
    : defaults.join("")
  return { defaultSource: defaultSource.trim(), named }
}

function sliceDefaults(node, source) {
  let text = source.slice(node.children[0].loc.start.offset, node.children.at(-1).loc.end.offset)
  for (const child of node.children) {
    if (child.type === ELEMENT && child.tag === "template") text = text.replace(child.loc.source, "")
  }
  return text
}

function startTagEnd(node, source) {
  const searchFrom = node.props.length ? node.props.at(-1).loc.end.offset : node.loc.start.offset + 1 + node.tag.length
  const end = source.indexOf(">", searchFrom)
  return { end: end + 1, selfClosing: source[end - 1] === "/" }
}

function indentAt(source, offset) {
  const lineStart = source.lastIndexOf("\n", offset - 1) + 1
  return /^[ \t]*/.exec(source.slice(lineStart))[0]
}

function renderElement({ tag, attributes, children, multiline, indent, selfClosing }) {
  if (selfClosing) return multiline && attributes.length ? `<${tag}\n${attributes.map(item => `${indent}  ${item}`).join("\n")}\n${indent}/>` : `<${tag}${attributes.map(item => ` ${item}`).join("")} />`
  if (!multiline) return `<${tag}${attributes.map(item => ` ${item}`).join("")}>${children.join("")}</${tag}>`
  const inner = `${indent}  `
  const open = attributes.length ? `<${tag}\n${attributes.map(item => `${inner}${item}`).join("\n")}\n${indent}>` : `<${tag}>`
  return `${open}\n${children.map(child => `${inner}${child}`).join("\n")}\n${indent}</${tag}>`
}

function buttonMapper(node, context) {
  const { props, rest } = readProps(node)
  const take = name => {
    const prop = props.get(name)
    props.delete(name)
    return prop
  }
  for (const name of ["leading", "trailing", "leadingIcon", "loadingIcon", "loadingAuto", "activeColor", "avatar", "as", "exact", "exactQuery", "exactHash", "replace", "noRel", "activeClass", "inactiveClass"]) {
    if (props.has(name)) throw new Skip(`\`${props.get(name).raw}\` has no mapping`)
  }
  for (const prop of rest) {
    if (prop.type === DIRECTIVE && prop.name === "bind") throw new Skip(prop.arg ? `dynamic \`${prop.loc.source}\`` : `\`${prop.loc.source}\` spreads props`)
    if (prop.type === DIRECTIVE && !["on", "if", "else-if", "else", "for", "show", "memo", "once"].includes(prop.name)) throw new Skip(`\`${prop.loc.source}\` has no mapping`)
  }

  const variantProp = take("variant")
  const colorProp = take("color")
  const sizeProp = take("size")
  const labelProp = take("label")
  const iconProp = take("icon")
  const trailingIconProp = take("trailingIcon")
  const loadingProp = take("loading")
  const disabledProp = take("disabled")
  const squareProp = take("square")
  const blockProp = take("block")
  const toProp = take("to")
  const hrefProp = take("href")
  const externalProp = take("external")
  const targetProp = take("target")
  const relProp = take("rel")
  const uiProp = take("ui")
  const activeProp = take("active")
  const activeVariantProp = take("activeVariant")
  const typeProp = take("type")
  const classProp = take("class")
  const boundClassProp = take(":class")
  const slotProp = take("dataSlot")
  if (toProp && hrefProp) throw new Skip("both `to` and `href`")

  let labelClass
  if (uiProp) {
    const match = /^\{\s*label:\s*'([^']*)'\s*\}$/.exec(uiProp.code)
    if (!uiProp.bound || !match) throw new Skip(`\`${uiProp.source}\` has no mapping`)
    labelClass = match[1]
  }

  let variant = variantProp ? variantProp.code : "'solid'"
  if (activeProp && activeVariantProp) variant = `${paren(activeProp.code)} ? ${activeVariantProp.code} : ${variant}`
  else if (activeVariantProp) throw new Skip("`active-variant` without `active`")
  if (colorProp && !colorProp.bound && !["neutral", "error", "primary"].includes(colorProp.value)) throw new Skip(`color \`${colorProp.value}\` has no mapping`)

  const { defaultSource, named } = slotsOf(node, context.source)
  for (const name of named.keys()) {
    if (name !== "trailing") throw new Skip(`#${name} slot has no mapping`)
  }

  const destination = toProp ?? hrefProp
  const isLink = Boolean(destination)
  if (isLink && (loadingProp || disabledProp)) throw new Skip("a link with `loading` or `disabled`")
  const tag = isLink ? linkTag(toProp, hrefProp, externalProp) : undefined
  const loading = loadingProp?.code
  const icon = context.icon()
  const leadingIcon = iconProp
  const iconName = prop => prop.bound ? `:name="${escapeAttribute(prop.code)}"` : `name="${escapeAttribute(prop.value)}"`
  const mayBeEmpty = prop => prop.bound && !hasLiteral(prop.code)
  const children = []
  if (loading) {
    children.push(`<${icon} v-if="${escapeAttribute(loading)}" name="i-lucide-loader-circle" data-slot="spinner" />`)
    if (leadingIcon) children.push(`<${icon} ${mayBeEmpty(leadingIcon) ? `v-else-if="${escapeAttribute(leadingIcon.code)}"` : "v-else"} ${iconName(leadingIcon)} data-slot="leadingIcon" />`)
  }
  else if (leadingIcon) {
    children.push(`<${icon} ${mayBeEmpty(leadingIcon) ? `v-if="${escapeAttribute(leadingIcon.code)}" ` : ""}${iconName(leadingIcon)} data-slot="leadingIcon" />`)
  }

  let square = squareProp ? "true" : undefined
  if (defaultSource) children.push(defaultSource)
  else if (labelProp) {
    const labelAttributes = labelClass ? ` class="${labelClass}"` : ""
    if (labelProp.bound && /[?:]\s*undefined\b|\?\.\w+$/.test(labelProp.code)) {
      children.push(`<span v-if="${escapeAttribute(paren(labelProp.code))} != null" data-slot="label"${labelAttributes}>{{ ${labelProp.code} }}</span>`)
      square ??= `${paren(labelProp.code)} == null || undefined`
    }
    else if (labelProp.bound) children.push(`<span data-slot="label"${labelAttributes}>{{ ${labelProp.code} }}</span>`)
    else children.push(`<span data-slot="label"${labelAttributes}>${escapeText(labelProp.value ?? "")}</span>`)
  }
  else square ??= "true"

  if (named.has("trailing")) children.push(named.get("trailing").trim())
  else if (trailingIconProp) {
    children.push(`<${icon} ${mayBeEmpty(trailingIconProp) ? `v-if="${escapeAttribute(trailingIconProp.code)}" ` : ""}${iconName(trailingIconProp)} data-slot="trailingIcon"${blockProp ? " class=\"ms-auto\"" : ""} />`)
  }

  const structural = []
  const events = []
  for (const prop of rest) {
    if (prop.name === "on") events.push(prop.loc.source)
    else if (STRUCTURAL.has(prop.name)) structural.push(prop.loc.source)
  }
  const key = take("key")
  if (key) structural.push(attribute("key", key))
  const ref = take("ref")
  if (ref) structural.push(attribute("ref", ref))

  const attributes = [...structural]
  if (isLink) attributes.push("data-slot=\"button\"")
  if (slotProp) attributes.push(attribute("data-part", slotProp))
  const classes = [classProp?.value, blockProp ? "w-full justify-center" : undefined, FIELD_GROUP[node.fieldGroup]].filter(Boolean).join(" ")
  if (boundClassProp) attributes.push(attribute("class", boundClassProp))
  if (classes) attributes.push(`class="${escapeAttribute(classes)}"`)
  for (const prop of props.values()) attributes.push(prop.source)
  attributes.push(codeAttribute("data-variant", variant))
  if (colorProp && !(colorProp.value === "neutral")) attributes.push(attribute("data-color", colorProp))
  attributes.push(sizeProp ? attribute("data-size", sizeProp) : "data-size=\"sm\"")
  if (square) attributes.push(codeAttribute("data-square", square))

  if (tag) {
    attributes.push(attribute(tag === "a" ? "href" : "to", destination))
    if (targetProp) attributes.push(attribute("target", targetProp))
    if (relProp) attributes.push(attribute("rel", relProp))
    else if (targetProp || (tag === "a" && toProp)) attributes.push("rel=\"noopener noreferrer\"")
    attributes.push(...events)
    return { tag, attributes, children }
  }

  if (targetProp || relProp || externalProp) throw new Skip("`target`, `rel` or `external` without a link")
  if (typeProp) attributes.push(attribute("type", typeProp))
  if (loading) {
    attributes.push(codeAttribute("disabled", disabledProp ? `${paren(disabledProp.code)} || ${paren(loading)}` : loading))
    attributes.push(codeAttribute("aria-busy", `${paren(loading)} || undefined`))
  }
  else if (disabledProp) attributes.push(attribute("disabled", disabledProp))
  attributes.push(...events)
  return { tag: context.button(), attributes, children }
}

function tooltipMapper(node, context) {
  const { props, rest } = readProps(node)
  for (const prop of rest) {
    if (prop.type === DIRECTIVE && prop.name === "bind") throw new Skip(prop.arg ? `dynamic \`${prop.loc.source}\`` : `\`${prop.loc.source}\` spreads props`)
    if (prop.type === DIRECTIVE && !STRUCTURAL.has(prop.name)) throw new Skip(`\`${prop.loc.source}\` has no mapping`)
  }
  const attributes = rest.map(prop => prop.loc.source)
  for (const [name, prop] of props) {
    if (["text", "kbds", "disabled", "key", "class", ":class"].includes(name)) attributes.push(prop.source)
    else if (name === "delayDuration") attributes.push(attribute("delay", { bound: true, code: prop.bound ? prop.code : prop.value }))
    else if (name === "content") {
      const match = prop.bound && /^\{\s*side:\s*'(top|right|bottom|left)'\s*(?:,\s*sideOffset:\s*(\d+)\s*)?\}$/.exec(prop.code)
      if (!match) throw new Skip(`\`${prop.source}\` has no mapping`)
      if (match[1] !== "bottom") attributes.push(`side="${match[1]}"`)
      if (match[2]) attributes.push(`:side-offset="${match[2]}"`)
    }
    else throw new Skip(`\`${prop.source}\` has no mapping`)
  }
  for (const child of node.children) {
    if (child.type === ELEMENT && child.tag === "template") throw new Skip(child.props.some(prop => prop.type === DIRECTIVE && prop.name === "slot") ? "a named slot has no mapping" : "a <template> child")
  }
  const elements = node.children.filter(child => child.type === ELEMENT)
  const chained = elements.slice(1).every(child => child.props.some(prop => prop.type === DIRECTIVE && (prop.name === "else-if" || prop.name === "else")))
  if (!elements.length || !chained || node.children.some(child => child.type === 2 && child.content.trim())) throw new Skip("the default slot is not one element")
  return { tag: context.tooltip(), attributes, keepChildren: true }
}

function rejectDirectives(rest) {
  for (const prop of rest) {
    if (prop.type === DIRECTIVE && prop.name === "bind") throw new Skip(prop.arg ? `dynamic \`${prop.loc.source}\`` : `\`${prop.loc.source}\` spreads props`)
    if (!(prop.type === DIRECTIVE && STRUCTURAL.has(prop.name))) throw new Skip(`\`${prop.loc.source}\` has no mapping`)
  }
}

function skeletonMapper(node) {
  const { props, rest } = readProps(node)
  rejectDirectives(rest)
  if (node.children.some(child => child.type !== 3 && !(child.type === 2 && !child.content.trim()))) throw new Skip("a skeleton with children")
  const attributes = rest.map(prop => prop.loc.source)
  for (const name of ["key", "ref"]) {
    if (props.has(name)) attributes.push(props.get(name).source)
    props.delete(name)
  }
  attributes.push("data-slot=\"skeleton\"", "aria-hidden=\"true\"")
  for (const [name, prop] of props) {
    if (!["class", ":class", "style"].includes(name)) throw new Skip(`\`${prop.source}\` has no mapping`)
    attributes.push(prop.source)
  }
  return { tag: "div", attributes, children: [], selfClosing: true }
}

function emptyMapper(node, context) {
  const { props, rest } = readProps(node)
  rejectDirectives(rest)
  for (const [name, prop] of props) {
    if (["avatar", "ui", "loading", "as"].includes(name)) throw new Skip(`\`${prop.source}\` has no mapping`)
    if (name === "variant" && !(!prop.bound && ["outline", "naked"].includes(prop.value))) throw new Skip(`\`${prop.source}\` has no mapping`)
    if (name === "size" && !(!prop.bound && ["xs", "sm"].includes(prop.value))) throw new Skip(`\`${prop.source}\` has no mapping`)
  }
  for (const child of node.children) {
    const slot = child.type === ELEMENT && child.tag === "template" && child.props.find(prop => prop.type === DIRECTIVE && prop.name === "slot")
    if (slot) {
      if (slot.exp) throw new Skip(`#${slot.arg?.content ?? "default"} takes slot props`)
      if (!["description", "body", "actions"].includes(slot.arg?.content)) throw new Skip(`#${slot.arg?.content ?? "default"} slot has no mapping`)
    }
    else if (child.type !== 3 && !(child.type === 2 && !child.content.trim())) throw new Skip("the default slot has no mapping")
  }
  return { tag: context.empty(), attributes: node.props.map(prop => prop.loc.source), keepChildren: true }
}

const mappers = { UButton: buttonMapper, UTooltip: tooltipMapper, USkeleton: skeletonMapper, UEmpty: emptyMapper }
const WRAPPERS = new Set(["UTooltip", "UEmpty"])
const TRANSPARENT = new Set(["UTooltip", "ConsoleTooltip", "UDropdownMenu", "UPopover", "UContextMenu"])
const FIELD_GROUP = {
  horizontal: "not-only:first:rounded-e-none not-only:last:rounded-s-none not-last:not-first:rounded-none focus-visible:z-[1]",
  vertical: "not-only:first:rounded-b-none not-only:last:rounded-t-none not-last:not-first:rounded-none focus-visible:z-[1]",
}

function importsOf(script) {
  const pattern = /^import\b[\s\S]*?from\s*["']([^"']+)["'];?[ \t]*$|^import\s*["']([^"']+)["'];?[ \t]*$/gm
  return [...script.matchAll(pattern)].map(match => ({ end: match.index + match[0].length, source: match[1] ?? match[2], start: match.index, text: match[0] }))
}

function addImports(code, descriptor, wanted, iconImport, tooltipImport, emptyImport) {
  const block = descriptor.scriptSetup
  let script = block.content
  const additions = []
  if (wanted.button && !/import\s*\{[^}]*\bButton\b[^}]*\}\s*from\s*["']@ui-sdk\/vue\/button["']/.test(script)) additions.push({ source: "@ui-sdk/vue/button", text: `import { ${wanted.button === "Button" ? "Button" : `Button as ${wanted.button}`} } from "@ui-sdk/vue/button";` })
  if (wanted.icon && !iconImport.existing) additions.push({ source: iconImport.path, text: `import ${wanted.icon} from "${iconImport.path}";` })
  if (wanted.tooltip && !tooltipImport.existing) additions.push({ source: tooltipImport.path, text: `import ${wanted.tooltip} from "${tooltipImport.path}";` })
  if (wanted.empty && !emptyImport.existing) additions.push({ source: emptyImport.path, text: `import ${wanted.empty} from "${emptyImport.path}";` })
  const semicolons = importsOf(script).some(item => item.text.trimEnd().endsWith(";"))
  for (const addition of additions) {
    const text = semicolons ? addition.text : addition.text.replace(/;$/, "")
    const imports = importsOf(script)
    const relativeSource = addition.source.startsWith(".")
    const group = imports.filter(item => item.source.startsWith(".") === relativeSource && !item.text.startsWith("import type"))
    const after = group.filter(item => item.source.localeCompare(addition.source) < 0).at(-1)
    const before = group.find(item => item.source.localeCompare(addition.source) > 0)
    if (after) script = `${script.slice(0, after.end)}\n${text}${script.slice(after.end)}`
    else if (before) script = `${script.slice(0, before.start)}${text}\n${script.slice(before.start)}`
    else if (imports.length) {
      const anchor = relativeSource ? imports.at(-1) : imports[0]
      script = relativeSource ? `${script.slice(0, anchor.end)}\n\n${text}${script.slice(anchor.end)}` : `${script.slice(0, anchor.start)}${text}\n\n${script.slice(anchor.start)}`
    }
    else script = `\n${text}\n${script}`
  }
  return code.slice(0, block.loc.start.offset) + script + code.slice(block.loc.end.offset)
}

function scriptNames(descriptor) {
  return `${descriptor.script?.content ?? ""}\n${descriptor.scriptSetup?.content ?? ""}`
}

function transformFile(file, tags, report) {
  const code = readFileSync(file, "utf8")
  const { descriptor } = parse(code, { filename: file })
  const template = descriptor.template?.ast
  if (!template) return
  const targets = []
  const walk = (node, group) => {
    if (node.type !== ELEMENT) return
    if (tags.has(pascal(node.tag))) targets.push(Object.assign(node, { fieldGroup: group }))
    const tag = pascal(node.tag)
    const next = tag === "UFieldGroup" ? (readProps(node).props.get("orientation")?.value ?? "horizontal") : node.tag === "template" || TRANSPARENT.has(tag) ? group : undefined
    for (const child of node.children) walk(child, next)
  }
  for (const child of template.children) walk(child, undefined)
  if (!targets.length) return

  const names = scriptNames(descriptor)
  const iconPath = relative(dirname(file), iconFile).replace(/^(?!\.)/, "./")
  const existingIcon = new RegExp(`import\\s+(\\w+)\\s+from\\s*["']${iconPath.replaceAll(".", "\\.")}["']`).exec(names)
  const tooltipPath = relative(dirname(file), tooltipFile).replace(/^(?!\.)/, "./")
  const existingTooltip = new RegExp(`import\\s+(\\w+)\\s+from\\s*["']${tooltipPath.replaceAll(".", "\\.")}["']`).exec(names)
  const emptyPath = relative(dirname(file), emptyFile).replace(/^(?!\.)/, "./")
  const existingEmpty = new RegExp(`import\\s+(\\w+)\\s+from\\s*["']${emptyPath.replaceAll(".", "\\.")}["']`).exec(names)
  const wanted = {}
  const context = {
    source: code,
    button: () => (wanted.button ??= (/import\s*\{[^}]*\bButton\b[^}]*\}\s*from\s*["']@ui-sdk\/vue\/button["']/.test(names) || !/\bButton\b/.test(names) ? "Button" : "UiButton")),
    icon: () => (wanted.icon ??= existingIcon?.[1] ?? (/\bIcon\b/.test(names) ? "ConsoleIcon" : "Icon")),
    tooltip: () => (wanted.tooltip ??= existingTooltip?.[1] ?? "ConsoleTooltip"),
    empty: () => (wanted.empty ??= existingEmpty?.[1] ?? "ConsoleEmpty"),
  }
  if (!descriptor.scriptSetup) {
    for (const node of targets) report.skipped.push({ file, line: node.loc.start.line, tag: pascal(node.tag), reason: "the file has no <script setup>" })
    return
  }

  const edits = []
  for (const node of targets) {
    const tag = pascal(node.tag)
    if (targets.some(other => other !== node && !WRAPPERS.has(pascal(other.tag)) && other.loc.start.offset < node.loc.start.offset && other.loc.end.offset > node.loc.end.offset)) {
      report.skipped.push({ file, line: node.loc.start.line, tag, reason: "inside another tag of this run; run the codemod again" })
      continue
    }
    try {
      const result = mappers[tag](node, context)
      const { selfClosing, end } = startTagEnd(node, code)
      if (result.keepChildren) {
        const close = code.lastIndexOf("</", node.loc.end.offset - 1)
        const attributes = result.attributes.map(item => ` ${item}`).join("")
        const open = code.slice(node.loc.start.offset, end).includes("\n")
          ? `<${result.tag}${result.attributes.map(item => `\n${indentAt(code, node.loc.start.offset)}  ${item}`).join("")}\n${indentAt(code, node.loc.start.offset)}>`
          : `<${result.tag}${attributes}>`
        edits.push({ start: node.loc.start.offset, end, text: selfClosing ? `${open.slice(0, -1)} />` : open })
        if (!selfClosing) edits.push({ start: close, end: node.loc.end.offset, text: `</${result.tag}>` })
        report.converted[tag] = (report.converted[tag] ?? 0) + 1
        continue
      }
      const multiline = code.slice(node.loc.start.offset, end).includes("\n") || (!selfClosing && code.slice(end, node.loc.end.offset).includes("\n"))
      const text = renderElement({ ...result, multiline, indent: indentAt(code, node.loc.start.offset) })
      edits.push({ start: node.loc.start.offset, end: node.loc.end.offset, text })
      report.converted[tag] = (report.converted[tag] ?? 0) + 1
    }
    catch (error) {
      if (!(error instanceof Skip)) throw error
      report.skipped.push({ file, line: node.loc.start.line, tag, reason: error.message })
    }
  }
  if (!edits.length) return
  let next = code
  for (const edit of edits.sort((a, b) => b.start - a.start)) next = next.slice(0, edit.start) + edit.text + next.slice(edit.end)
  const { descriptor: reparsed, errors } = parse(next, { filename: file })
  if (errors.length) throw new Error(`Cannot rewrite ${relative(root, file)}: ${errors.join("; ")}`)
  next = addImports(next, reparsed, wanted, { existing: Boolean(existingIcon), path: iconPath }, { existing: Boolean(existingTooltip), path: tooltipPath }, { existing: Boolean(existingEmpty), path: emptyPath })
  if (!report.dry) writeFileSync(file, next)
  report.files.push(relative(root, file))
}

const args = process.argv.slice(2)
const tags = new Set(args.filter(arg => !arg.startsWith("--")))
if (!tags.size || args.includes("--help") || [...tags].some(tag => !mappers[tag])) {
  console.log(usage)
  process.exit(tags.size && !args.includes("--help") ? 1 : 0)
}
const report = { converted: {}, dry: args.includes("--dry"), files: [], skipped: [] }
for (const entry of readdirSync(consoleDir, { recursive: true, withFileTypes: true })) {
  if (entry.isFile() && entry.name.endsWith(".vue")) transformFile(join(entry.parentPath, entry.name), tags, report)
}
if (!report.files.length) console.log(`No ${[...tags].join(", ")} tags to convert.`)
for (const [tag, count] of Object.entries(report.converted)) console.log(`${tag}: ${count} converted in ${report.files.length} files${report.dry ? " (dry run)" : ""}`)
if (report.skipped.length) {
  console.log(`\nSkipped ${report.skipped.length}. Convert these by hand:`)
  for (const item of report.skipped) console.log(`  ${relative(root, item.file)}:${item.line} ${item.tag}: ${item.reason}`)
}
