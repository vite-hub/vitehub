/**
 * How a Markdown code fence becomes lines, without a framework. The React and Svelte code blocks read the Comark node
 * of the `pre` and render what this module returns, so the copied text, the line numbers and the folds come from one
 * walk. The Vue code block reads rendered children, and a test holds both to the same results.
 *
 * A fence with line spans (`showLineNumbers`, `collapse`, highlighted or diff lines) has `span.line` children and
 * `details` folds around them; a plain fence has only text. The removed lines of a diff and the fold summaries are in
 * the DOM but not in the copied text.
 */
import type { ElementNode, Node } from "comark";
import type { CodeBlockLineKind } from "../../registry/code-block/types.ts";
import { codeLineKind } from "../../registry/markdown/content.ts";

export interface MarkdownCodeLine {
  type: "line";
  kind: CodeBlockLineKind | undefined;
  /** The source line number the fence gave this line, as written. */
  line: string | undefined;
  /** The children of the line without its closing newline. */
  nodes: Node[];
}

export interface MarkdownCodeFold {
  type: "fold";
  props: ElementNode[1];
  items: Array<MarkdownCodeLine | MarkdownCodeNode>;
}

export interface MarkdownCodeNode {
  type: "node";
  node: Node;
}

export interface MarkdownCodeView {
  items: Array<MarkdownCodeLine | MarkdownCodeFold | MarkdownCodeNode>;
  /** What Copy puts on the clipboard. */
  copied: string;
  /** The line number to count from: the first line span's own, or 1. */
  start: number;
}

function isElement(node: Node | undefined): node is ElementNode {
  return Array.isArray(node) && typeof node[0] === "string";
}

function childrenOf(node: ElementNode): Node[] {
  // SAFETY: Comark serializes an element as [tag, props, ...children], so everything after the first two entries is a node.
  return node.slice(2) as Node[];
}

function lineClassesOfElement(node: ElementNode): string[] | undefined {
  if (node[0] !== "span") return undefined;
  const value = node[1].class ?? node[1].className;
  if (typeof value !== "string" || !value.includes("line")) return undefined;
  const classes = value.split(/\s+/);
  return classes.includes("line") ? classes : undefined;
}

function lineClasses(node: Node | undefined): string[] | undefined {
  return isElement(node) ? lineClassesOfElement(node) : undefined;
}

function isFold(node: Node | undefined): node is ElementNode {
  return isElement(node) && node[0] === "details";
}

function textOf(node: Node): string {
  if (typeof node === "string") return node;
  if (!isElement(node) || node[0] === "summary") return "";
  const classes = lineClassesOfElement(node);
  if (classes && codeLineKind(classes) === "removed") return "";
  return childrenOf(node).map(textOf).join("");
}

function lineOf(line: ElementNode, classes: string[]): MarkdownCodeLine {
  const nodes = childrenOf(line).filter(child => typeof child === "string" || isElement(child));
  const last = nodes.at(-1);
  if (typeof last === "string" && last.endsWith("\n")) {
    const rest = last.slice(0, -1);
    nodes.splice(-1, 1, ...(rest ? [rest] : []));
  }
  const number = line[1]["data-line"];
  return { type: "line", kind: codeLineKind(classes), line: number === undefined ? undefined : String(number), nodes };
}

function firstLine(nodes: readonly Node[]): ElementNode | undefined {
  for (const node of nodes) {
    if (!isElement(node)) continue;
    if (lineClassesOfElement(node)) return node;
    if (isFold(node)) {
      const inner = firstLine(childrenOf(node));
      if (inner) return inner;
    }
  }
  return undefined;
}

function buildItems(nodes: readonly Node[]): { items: MarkdownCodeView["items"]; plainCopied?: string } {
  if (!nodes.some(node => Boolean(lineClasses(node)) || isFold(node))) {
    const plainCopied = nodes.map(textOf).join("").replace(/\n$/, "");
    return {
      plainCopied,
      items: plainCopied.split("\n").map((text): MarkdownCodeLine => ({ type: "line", kind: undefined, line: undefined, nodes: [text] })),
    };
  }
  const items: MarkdownCodeView["items"] = [];
  for (const node of nodes) {
    if (!isElement(node)) continue;
    const classes = lineClassesOfElement(node);
    if (classes) {
      items.push(lineOf(node, classes));
      continue;
    }
    if (isFold(node)) {
      const foldItems: Array<MarkdownCodeLine | MarkdownCodeNode> = [];
      for (const inner of childrenOf(node)) {
        if (!isElement(inner)) continue;
        const innerClasses = lineClassesOfElement(inner);
        foldItems.push(innerClasses ? lineOf(inner, innerClasses) : { type: "node", node: inner });
      }
      items.push({ type: "fold", props: node[1], items: foldItems });
      continue;
    }
    items.push({ type: "node", node });
  }
  return { items };
}

/** The lines of a fence, from the children of its `pre` node: the `code` element when there is one, or all of them. */
export function markdownCodeView(children: readonly Node[]): MarkdownCodeView {
  const code = children.find((node): node is ElementNode => isElement(node) && node[0] === "code");
  const nodes = code ? childrenOf(code) : [...children];
  const start = Number(firstLine(nodes)?.[1]["data-line"] ?? 1);
  const { items, plainCopied } = buildItems(nodes);
  let copiedText = plainCopied;
  return {
    items,
    get copied() {
      return (copiedText ??= nodes.map(textOf).join("").replace(/\n$/, ""));
    },
    start: Number.isFinite(start) ? start : 1,
  };
}
