import { pascalCase } from "comark/utils"

import type { Node as ComarkNode } from "comark"

export interface DocsComarkCssAsset {
  file: string
  names: string[]
}

export interface DocsComarkCssManifest {
  file: string
  names: string[]
  base: DocsComarkCssAsset | null
  extra: DocsComarkCssAsset | null
}

export interface DocsComarkCssTiers {
  base: boolean
  extra: boolean
}

const headingTags = new Set(["H1", "H2", "H3", "H4", "H5", "H6"])

const coreComarkComponents = new Set([
  "Pre",
  "LinksStyles",
  "GithubCallout",
  "Note",
  "Tip",
  "Important",
  "Warning",
  "Caution",
  "Callout",
  "Tabs",
  "TabsItem",
  "Card",
  "CardTitle",
  "CardGroup",
  "Columns",
  "Column",
  "Accordion",
  "Disclosure",
  "DisclosureSummary",
  "Steps",
  "Step",
  "Icon",
])

export function comarkCssTiers(
  nodes: readonly ComarkNode[],
  overrides: Readonly<Record<string, unknown>>,
  comarkBlocks: Readonly<Record<string, unknown>>,
): DocsComarkCssTiers {
  let base = false
  let extra = false
  function hasComponent(components: Readonly<Record<string, unknown>>, key: string): boolean {
    return Object.hasOwn(components, key) && Boolean(components[key])
  }
  function resolveKey(tag: string): string | undefined {
    const key = pascalCase(tag)
    if (hasComponent(overrides, `Prose${key}`) || hasComponent(overrides, key)) return ""
    return hasComponent(comarkBlocks, key) ? key : undefined
  }
  const visit = (list: readonly ComarkNode[], parent?: string) => {
    for (const node of list) {
      if (base && extra) return
      if (typeof node === "string" || node[0] === null) continue
      const [tag, attributes, ...children] = node
      if (tag === "comark-html" || (typeof attributes.class === "string" && /(?:^|\s)ccm-(?:ins|del|mark|comment)(?:\s|$)/.test(attributes.class))) {
        extra = true
      }
      if (parent !== "pre") {
        const key = (typeof attributes.as === "string" ? resolveKey(attributes.as) : undefined) ?? resolveKey(tag)
        if (key) {
          if (headingTags.has(key)) {
            if (attributes.anchor) base = true
          }
          else if (coreComarkComponents.has(key)) {
            base = true
          }
          else if (key !== "MotionRuntime") {
            extra = true
            const icon = attributes.icon
            if (key === "FileTreeItem" && typeof icon === "object" && icon && "src" in icon && icon.src) base = true
          }
        }
      }
      if (children.length) visit(children, tag)
    }
  }
  visit(nodes)
  return { base, extra }
}

export interface DocsComarkCssLink {
  key: string
  rel: "stylesheet"
  href: string
  tagPriority: "low"
  [attribute: `data-${string}`]: string
}

function stylesheetLink(key: string, baseUrl: string, asset: DocsComarkCssAsset): DocsComarkCssLink {
  const link: DocsComarkCssLink = {
    key,
    rel: "stylesheet",
    href: `${baseUrl}_docs/${asset.file}`,
    tagPriority: "low",
  }
  for (const name of asset.names) {
    link[`data-comark-${name}`] = ""
  }
  return link
}

export function comarkCssLinks(
  baseUrl: string,
  manifest: DocsComarkCssManifest,
  tiers: DocsComarkCssTiers,
): DocsComarkCssLink[] {
  if (!tiers.base && !tiers.extra) return []
  const normalizedBase = baseUrl.replace(/\/*$/, "/")
  if (manifest.base && manifest.extra) {
    const links: DocsComarkCssLink[] = []
    if (tiers.base) links.push(stylesheetLink("vh-docs-comark-base", normalizedBase, manifest.base))
    if (tiers.extra) links.push(stylesheetLink("vh-docs-comark-extra", normalizedBase, manifest.extra))
    return links
  }
  return [stylesheetLink("vh-docs-comark", normalizedBase, { file: manifest.file, names: manifest.names })]
}
