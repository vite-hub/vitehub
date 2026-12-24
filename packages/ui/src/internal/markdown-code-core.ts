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

function classesOf(node: ElementNode): string[] {
  const value = node[1].class ?? node[1].className;
  return typeof value === "string" ? value.split(/\s+/) : [];
}

function childrenOf(node: ElementNode): Node[] {
  // SAFETY: Comark serializes an element as [tag, props, ...children], so everything after the first two entries is a node.
  return node.slice(2) as Node[];
}

function isLine(node: Node | undefined): node is ElementNode {
  return isElement(node) && node[0] === "span" && classesOf(node).includes("line");
}

function isFold(node: Node | undefined): node is ElementNode {
  return isElement(node) && node[0] === "details";
}

function kindOf(line: ElementNode): CodeBlockLineKind | undefined {
  return codeLineKind(classesOf(line));
}

function textOf(node: Node): string {
  if (typeof node === "string") return node;
  if (!isElement(node) || node[0] === "summary" || (isLine(node) && kindOf(node) === "removed")) return "";
  return childrenOf(node).map(textOf).join("");
}

function lineOf(line: ElementNode): MarkdownCodeLine {
  const nodes = childrenOf(line).filter(child => typeof child === "string" || isElement(child));
  const last = nodes.at(-1);
  if (typeof last === "string" && last.endsWith("\n")) {
    const rest = last.slice(0, -1);
    nodes.splice(-1, 1, ...(rest ? [rest] : []));
  }
  const number = line[1]["data-line"];
  return { type: "line", kind: kindOf(line), line: number === undefined ? undefined : String(number), nodes };
}

function firstLine(nodes: readonly Node[]): ElementNode | undefined {
  for (const node of nodes) {
    if (isLine(node)) return node;
    if (isFold(node)) {
      const inner = firstLine(childrenOf(node));
      if (inner) return inner;
    }
  }
  return undefined;
}

function itemsOf(nodes: readonly Node[]): MarkdownCodeView["items"] {
  if (!nodes.some(node => isLine(node) || isFold(node))) {
    return nodes.map(textOf).join("").replace(/\n$/, "").split("\n").map((text): MarkdownCodeLine => ({ type: "line", kind: undefined, line: undefined, nodes: [text] }));
  }
  return nodes.flatMap((node): MarkdownCodeView["items"] => {
    if (isLine(node)) return [lineOf(node)];
    if (!isElement(node)) return [];
    if (isFold(node)) {
      const items = childrenOf(node).filter(isElement).map((inner): MarkdownCodeLine | MarkdownCodeNode => (isLine(inner) ? lineOf(inner) : { type: "node", node: inner }));
      return [{ type: "fold", props: node[1], items }];
    }
    return [{ type: "node", node }];
  });
}

/** The lines of a fence, from the children of its `pre` node: the `code` element when there is one, or all of them. */
export function markdownCodeView(children: readonly Node[]): MarkdownCodeView {
  const code = children.find((node): node is ElementNode => isElement(node) && node[0] === "code");
  const nodes = code ? childrenOf(code) : [...children];
  const start = Number(firstLine(nodes)?.[1]["data-line"] ?? 1);
  return {
    items: itemsOf(nodes),
    copied: nodes.map(textOf).join("").replace(/\n$/, ""),
    start: Number.isFinite(start) ? start : 1,
  };
}
