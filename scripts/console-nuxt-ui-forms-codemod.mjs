import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"

import { babelParse, parse } from "vue/compiler-sfc"

const root = join(import.meta.dirname, "..")
const consoleDir = join(root, "packages/vite-hub/src/console/runtime")
const componentsDir = join(consoleDir, "components")

const ELEMENT = 1
const ATTRIBUTE = 6
const DIRECTIVE = 7

const usage = `Moves the Nuxt UI form tags of the Console to its form components on ui-sdk parts.

  node scripts/console-nuxt-ui-forms-codemod.mjs <tag...> [--dry]

Tags: UFormField, UInput, UTextarea, USelect, USelectMenu, USwitch, UCheckbox, URadioGroup, and UPopover when its
content holds a form control.
The codemod renames the tag, rewrites the props that differ, and keeps the children and the other attributes as they
are. A tag the codemod cannot map stays as it is and is listed with the reason.`

const camel = name => name.replace(/-(\w)/g, (_, letter) => letter.toUpperCase())
const pascal = name => camel(name).replace(/^\w/, letter => letter.toUpperCase())
const escapeAttribute = value => value.replaceAll("\"", "&quot;")

class Skip extends Error {}

function objectLiteral(prop) {
  if (prop.type !== DIRECTIVE || !prop.exp) throw new Skip(`\`${prop.loc.source}\` is not an object literal`)
  let expression
  try {
    expression = babelParse(`(${prop.exp.content})`, { plugins: ["typescript"] }).program.body[0].expression
  }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    throw new Skip(`\`${prop.loc.source}\` does not parse`)
  }
  if (expression?.type !== "ObjectExpression") throw new Skip(`\`${prop.loc.source}\` is not an object literal`)
  const entries = new Map()
  for (const property of expression.properties) {
    if (property.type !== "ObjectProperty" || property.computed || property.key.type !== "Identifier") throw new Skip(`\`${prop.loc.source}\` has a key the codemod cannot read`)
    const value = property.value
    const code = prop.exp.content.slice(value.start - 1, value.end - 1)
    entries.set(property.key.name, { code, literal: value.type === "StringLiteral" ? value.value : undefined })
  }
  return entries
}

function propName(prop) {
  if (prop.type === ATTRIBUTE) return camel(prop.name)
  if (prop.type === DIRECTIVE && prop.name === "bind" && prop.arg?.isStatic && !prop.modifiers?.length) return camel(prop.arg.content)
  return undefined
}

function valueAttribute(name, entry) {
  return entry.literal === undefined ? `:${name}="${escapeAttribute(entry.code)}"` : `${name}="${escapeAttribute(entry.literal)}"`
}

function invalidFrom(props) {
  const highlight = props.get("highlight")
  const color = props.get("color")
  if (!highlight && !color) return []
  if (!highlight || !color || color.type !== DIRECTIVE || !/\?\s*'error'\s*:\s*undefined$/.test(color.exp?.content ?? "")) {
    throw new Skip("`highlight` and `color` do not come as the error pair")
  }
  props.delete("highlight")
  props.delete("color")
  return [highlight.type === ATTRIBUTE ? "invalid" : `:invalid="${escapeAttribute(highlight.exp.content)}"`]
}

function uiClasses(props, names, drop = []) {
  const ui = props.get("ui")
  if (!ui) return []
  props.delete("ui")
  const attributes = []
  for (const [key, entry] of objectLiteral(ui)) {
    if (drop.includes(key)) continue
    if (!names[key]) throw new Skip(`\`:ui\` key \`${key}\` has no mapping`)
    attributes.push(valueAttribute(names[key], entry))
  }
  return attributes
}

const mappers = {
  UFormField: {
    component: "ConsoleField",
    map(props) {
      props.delete("name")
      return uiClasses(props, {}, ["error"])
    },
  },
  UInput: {
    component: "ConsoleInput",
    map(props) {
      for (const name of ["avatar", "leading", "leadingIcon", "trailing", "trailingIcon", "loading", "loadingIcon"]) {
        if (props.has(name)) throw new Skip(`\`${props.get(name).loc.source}\` has no mapping`)
      }
      return [...invalidFrom(props), ...uiClasses(props, { base: "input-class" })]
    },
  },
  UTextarea: {
    component: "ConsoleTextarea",
    map(props) {
      return [...invalidFrom(props), ...uiClasses(props, { base: "textarea-class" })]
    },
  },
  USelect: {
    component: "ConsoleSelect",
    map(props) {
      const attributes = [...invalidFrom(props), ...uiClasses(props, { content: "content-class" })]
      const content = props.get("content")
      if (content) {
        props.delete("content")
        for (const [key, entry] of objectLiteral(content)) {
          if (key !== "align") throw new Skip(`\`:content\` key \`${key}\` has no mapping`)
          attributes.push(valueAttribute("content-align", entry))
        }
      }
      for (const name of ["valueKey", "labelKey", "descriptionKey"]) {
        if (props.has(name)) throw new Skip(`\`${props.get(name).loc.source}\` has no mapping`)
      }
      return attributes
    },
  },
  USelectMenu: {
    component: "ConsoleSelect",
    map(props) {
      const attributes = [...invalidFrom(props), ...uiClasses(props, { content: "content-class" })]
      const valueKey = props.get("valueKey")
      if (valueKey && (valueKey.type !== ATTRIBUTE || valueKey.value?.content !== "value")) throw new Skip(`\`${valueKey.loc.source}\` has no mapping`)
      props.delete("valueKey")
      const search = props.get("searchInput")
      if (search) {
        props.delete("searchInput")
        const entries = objectLiteral(search)
        if ([...entries.keys()].some(key => key !== "placeholder")) throw new Skip(`\`${search.loc.source}\` has no mapping`)
        attributes.push(entries.has("placeholder") ? valueAttribute("search", entries.get("placeholder")) : "search")
      }
      else attributes.push("search")
      const create = props.get("createItem")
      if (create) {
        if (create.type !== ATTRIBUTE) throw new Skip(`\`${create.loc.source}\` has no mapping`)
        props.delete("createItem")
        attributes.push("create")
      }
      return attributes
    },
  },
  UPopover: {
    component: "ConsolePopover",
    map(props, node) {
      if (!hostsFormControl(node)) throw new Skip("hosts no form control, so it stays for the overlay unit")
      const attributes = uiClasses(props, { content: "content-class" })
      const content = props.get("content")
      if (content) {
        props.delete("content")
        const names = { align: "align", side: "side", sideOffset: "side-offset", collisionPadding: "collision-padding" }
        for (const [key, entry] of objectLiteral(content)) {
          if (!names[key]) throw new Skip(`\`:content\` key \`${key}\` has no mapping`)
          attributes.push(valueAttribute(names[key], entry))
        }
      }
      for (const name of ["mode", "arrow", "modal", "dismissible", "reference", "openDelay", "closeDelay"]) {
        if (props.has(name)) throw new Skip(`\`${props.get(name).loc.source}\` has no mapping`)
      }
      return attributes
    },
  },
  USwitch: { component: "ConsoleSwitch", map: () => [] },
  UCheckbox: { component: "ConsoleCheckbox", map: () => [] },
  URadioGroup: {
    component: "ConsoleRadioGroup",
    map(props) {
      return uiClasses(props, { fieldset: "fieldset-class", item: "item-class" })
    },
  },
}

const FORM_TAGS = new Set(["ConsoleField", "ConsoleInput", "ConsoleTextarea", "ConsoleSelect", "ConsoleSwitch", "ConsoleCheckbox", "ConsoleRadioGroup", "UCommandPalette", ...Object.keys(mappers).filter(tag => tag !== "UPopover")])

function hostsFormControl(node) {
  const content = node.children.find(child => child.type === ELEMENT && child.tag === "template" && child.props.some(prop => prop.type === DIRECTIVE && prop.name === "slot" && prop.arg?.content === "content"))
  const walk = item => item.type === ELEMENT && (FORM_TAGS.has(pascal(item.tag)) || item.children.some(walk))
  return Boolean(content && content.children.some(walk))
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

function startTag(node, source, mapper) {
  const props = new Map()
  for (const prop of node.props) {
    const name = propName(prop)
    if (!name) continue
    if (props.has(name)) throw new Skip(`\`${prop.loc.source}\` is set twice`)
    props.set(name, prop)
  }
  const before = new Set(props.values())
  const added = mapper.map(props, node)
  const kept = new Set(props.values())
  const attributes = []
  let placed = false
  for (const prop of node.props) {
    if (before.has(prop) && !kept.has(prop)) {
      if (!placed) attributes.push(...added)
      placed = true
      continue
    }
    attributes.push(prop.loc.source)
  }
  if (!placed) attributes.push(...added)

  const { end, selfClosing } = startTagEnd(node, source)
  const multiline = source.slice(node.loc.start.offset, end).includes("\n")
  const indent = indentAt(source, node.loc.start.offset)
  const close = selfClosing ? " />" : ">"
  const text = multiline
    ? `<${mapper.component}\n${attributes.map(item => `${indent}  ${item}`).join("\n")}\n${indent}${selfClosing ? "/>" : ">"}`
    : `<${mapper.component}${attributes.map(item => ` ${item}`).join("")}${close}`
  return { end, selfClosing, text }
}

function importsOf(script) {
  const pattern = /^import\b[\s\S]*?from\s*["']([^"']+)["'];?[ \t]*$|^import\s*["']([^"']+)["'];?[ \t]*$/gm
  return [...script.matchAll(pattern)].map(match => ({ end: match.index + match[0].length, source: match[1] ?? match[2], start: match.index, text: match[0] }))
}

function addImports(code, descriptor, components, file) {
  const block = descriptor.scriptSetup
  let script = block.content
  const semicolons = importsOf(script).some(item => item.text.trimEnd().endsWith(";"))
  for (const component of components) {
    const kebab = component.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase()
    const path = relative(dirname(file), join(componentsDir, `${kebab}.vue`)).replace(/^(?!\.)/, "./")
    if (new RegExp(`from\\s*["']${path.replaceAll(".", "\\.")}["']`).test(script)) continue
    const text = `import ${component} from "${path}"${semicolons ? ";" : ""}`
    const imports = importsOf(script)
    const group = imports.filter(item => item.source.startsWith(".") && !item.text.startsWith("import type"))
    const after = group.filter(item => item.source.localeCompare(path) < 0).at(-1)
    const before = group.find(item => item.source.localeCompare(path) > 0)
    if (after) script = `${script.slice(0, after.end)}\n${text}${script.slice(after.end)}`
    else if (before) script = `${script.slice(0, before.start)}${text}\n${script.slice(before.start)}`
    else if (imports.length) {
      const anchor = imports.filter(item => !item.text.startsWith("import type")).at(-1) ?? imports.at(-1)
      script = `${script.slice(0, anchor.end)}\n\n${text}${script.slice(anchor.end)}`
    }
    else script = `\n${text}\n${script}`
  }
  return code.slice(0, block.loc.start.offset) + script + code.slice(block.loc.end.offset)
}

function transformFile(file, tags, report) {
  const code = readFileSync(file, "utf8")
  const { descriptor } = parse(code, { filename: file })
  const template = descriptor.template?.ast
  if (!template) return
  const targets = []
  const walk = (node) => {
    if (node.type !== ELEMENT) return
    if (tags.has(pascal(node.tag))) targets.push(node)
    for (const child of node.children) walk(child)
  }
  for (const child of template.children) walk(child)
  if (!targets.length) return
  if (!descriptor.scriptSetup) {
    for (const node of targets) report.skipped.push({ file, line: node.loc.start.line, tag: pascal(node.tag), reason: "the file has no <script setup>" })
    return
  }

  const edits = []
  const components = new Set()
  for (const node of targets) {
    const tag = pascal(node.tag)
    const mapper = mappers[tag]
    try {
      const start = startTag(node, code, mapper)
      edits.push({ start: node.loc.start.offset, end: start.end, text: start.text })
      if (!start.selfClosing) {
        const closing = code.lastIndexOf(`</${node.tag}`, node.loc.end.offset - 1)
        edits.push({ start: closing, end: closing + 2 + node.tag.length, text: `</${mapper.component}` })
      }
      components.add(mapper.component)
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
  next = addImports(next, parse(next, { filename: file }).descriptor, [...components].sort(), file)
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
for (const [tag, count] of Object.entries(report.converted)) console.log(`${tag}: ${count} converted${report.dry ? " (dry run)" : ""}`)
if (report.files.length) console.log(`${report.files.length} files${report.dry ? " would change" : " changed"}`)
if (report.skipped.length) {
  console.log(`\nSkipped ${report.skipped.length}. Convert these by hand:`)
  for (const item of report.skipped) console.log(`  ${relative(root, item.file)}:${item.line} ${item.tag}: ${item.reason}`)
}
