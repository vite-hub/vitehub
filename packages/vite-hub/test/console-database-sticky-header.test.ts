import { readFileSync } from "node:fs"

import { parse } from "vue/compiler-sfc"
import { expect, it } from "vitest"

const source = readFileSync(new URL("../src/console/runtime/components/console-database.vue", import.meta.url), "utf8")
const gridSource = readFileSync(new URL("../src/console/runtime/components/console-database-grid.vue", import.meta.url), "utf8")

type TemplateNode = NonNullable<NonNullable<ReturnType<typeof parse>["descriptor"]["template"]>["ast"]>["children"][number]
type ElementNode = Extract<TemplateNode, { tag: string }>

const elementType = 1
const attributeType = 6

function staticClass(node: ElementNode): string {
  for (const prop of node.props) {
    if (prop.type === attributeType && prop.name === "class") return prop.value?.content ?? ""
  }
  return ""
}

// The elements from the template root to the first element with this tag.
function pathTo(nodes: readonly TemplateNode[], tag: string): ElementNode[] | undefined {
  for (const node of nodes) {
    if (node.type !== elementType) continue
    if (node.tag === tag) return [node]
    const path = pathTo(node.children, tag)
    if (path) return [node, ...path]
  }
}

// The grid sticks its header inside its own root. A scrolling ancestor scrolls the header away with the rows.
it("lets the Database grid root scroll so its sticky header stays in view", () => {
  const path = pathTo(parse(source).descriptor.template?.ast?.children ?? [], "ConsoleDatabaseGrid")
  expect(path).toBeDefined()
  expect(path!.slice(0, -1).filter(node => /\boverflow-(?:auto|scroll|[xy]-auto|[xy]-scroll)\b/.test(staticClass(node))).map(node => node.tag)).toEqual([])

  const grid = parse(gridSource).descriptor.template?.ast?.children ?? []
  const head = pathTo(grid, "thead")!
  expect(staticClass(head[0]!)).toMatch(/\bflex-1\b/)
  expect(staticClass(head[0]!)).toMatch(/\boverflow-auto\b/)
  expect(head.slice(1, -1).filter(node => /\boverflow-/.test(staticClass(node))).map(node => node.tag)).toEqual([])
  expect(staticClass(head.at(-1)!)).toMatch(/\bsticky\b.*\btop-0\b/)
})
