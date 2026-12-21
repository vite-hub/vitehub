/**
 * Marks each block of a parsed Markdown body with its source path, for the page of a Console draft preview. The path is
 * the one that `@vite-hub/ui/editor-preview` reads: the index of the block among its parent's blocks, joined with dots,
 * such as `2` for the third top-level block and `2.1` for the second item of a list there. The Console body editor
 * counts blocks the same way, so a block in the page and its block in the editor find each other.
 *
 * It descends into lists, list items, and quotes. A component, table, or code block gets one path, and the blocks inside
 * it link to it. It runs as the first Comark plugin, before any plugin changes the tree, and only for the parse of a
 * preview frame, so a published page keeps its HTML.
 */
import type { ComarkPlugin, MarkdownDocument } from "comark"

type Node = MarkdownDocument["nodes"][number]

/** The attribute that carries the source path of a block. */
export const contentSourcePathAttribute = "data-source-path"

const inlineTags = new Set(["a", "abbr", "b", "br", "code", "del", "em", "i", "img", "input", "ins", "kbd", "mark", "s", "span", "strong", "sub", "sup", "u"])

function markBlocks(nodes: readonly Node[], parent: string, listItem: boolean): void {
  let slot = 0
  let counted = false
  let run = false
  for (const node of nodes) {
    if (typeof node === "string" || (node[0] !== null && inlineTags.has(node[0]))) {
      if (!run && (typeof node !== "string" || node.trim())) {
        run = true
        counted = true
        slot++
      }
      continue
    }
    run = false
    if (!counted && listItem && node[0] !== "p") slot++
    counted = true
    const index = slot++
    if (node[0] === null) continue
    const path = parent ? `${parent}.${index}` : String(index)
    node[1][contentSourcePathAttribute] = path
    const [, , ...children] = node
    if (node[0] === "ul" || node[0] === "ol") markItems(children, path)
    else if (node[0] === "blockquote") markBlocks(children, path, false)
  }
}

function markItems(items: readonly Node[], parent: string): void {
  let index = 0
  for (const item of items) {
    if (typeof item === "string" || item[0] === null) continue
    const path = `${parent}.${index++}`
    item[1][contentSourcePathAttribute] = path
    const [, , ...children] = item
    markBlocks(children, path, true)
  }
}

/** Marks the top-level blocks of the tree, and the lists and quotes inside them, with `data-source-path`. */
export const contentBlockMarks: ComarkPlugin = {
  name: "vitehub-content-block-marks",
  post({ tree }) {
    markBlocks(tree.nodes, "", false)
  },
}
