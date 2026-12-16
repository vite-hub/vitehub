import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"

import postcss from "postcss"

function readTheme(file: string): postcss.Root {
  const css = postcss.parse(readFileSync(file, "utf8"), { from: file })
  css.walkAtRules("import", (rule) => {
    const path = rule.params.match(/^["'](\.[^"']+)["']$/)?.[1]
    if (path) rule.replaceWith(readTheme(resolve(dirname(file), path)).nodes)
  })
  css.walkAtRules("source", (rule) => {
    const path = rule.params.match(/^["'](\.[^"']+)["']$/)?.[1]
    if (path) rule.params = JSON.stringify(resolve(dirname(file), path))
  })
  return css
}

const shadcnTokens = new Set(["--background", "--foreground", "--muted", "--muted-foreground", "--border", "--primary", "--popover", "--ring", "--radius", "--primary-foreground", "--input", "--destructive", "--overlay", "--popover-foreground", "--shadow-popover", "--shadow-dialog"])

/** The shared design system on docs pages inside an app, without changing the app's Tailwind font theme or primary. */
export function docsThemeCss(file: string): string {
  const css = readTheme(file)
  css.walkAtRules("theme", (rule) => {
    rule.replaceWith(postcss.rule({ selector: ":root", nodes: rule.nodes }))
  })
  css.walkRules((rule) => {
    rule.selectors = rule.selectors.map(selector => /^(?:html|:root)\b/.test(selector)
      ? selector.replace(/^(html|:root)/, "$1:where(.vh-docs)")
      : `:where(.vh-docs) ${selector}`)

    const kitTokens: postcss.Declaration[] = []
    const values = new Map<string, string>()
    rule.each((node) => {
      if (node.type === "decl" && shadcnTokens.has(node.prop)) {
        values.set(node.prop, node.value)
        kitTokens.push(node)
        node.remove()
      }
    })
    rule.each((node) => {
      if (node.type === "decl") node.value = node.value.replace(/var\((--[\w-]+)\)/g, (match, name: string) => values.get(name) ?? match)
    })
    if (kitTokens.length) {
      const selector = rule.selectors.map(root => `${root} :where(.vh-docs-root, .vh-docs-workspace, .vh-example-live).ui-sdk`).join(", ")
      rule.before(postcss.rule({ selector, nodes: kitTokens }))
    }
  })
  css.walkDecls(/^--ui-(primary|error)$/, (declaration) => { declaration.remove() })
  return css.toString()
}
