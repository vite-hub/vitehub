"use client";

import { markdownCodeView } from "@vite-hub/ui/markdown/core";
import type { MarkdownCodeView, MarkdownNode } from "@vite-hub/ui/markdown/core";
import { createElement, useMemo } from "react";
import type { CSSProperties, ReactNode } from "react";
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader, CodeBlockLine, CodeBlockTitle } from "../../code-block/react/index.ts";

export interface MarkdownCodeBlockProps {
  language?: string;
  filename?: string;
  numbers?: number | string;
  wrap?: boolean;
  frame?: string;
  __node?: MarkdownNode;
}

const MAX_STYLE_CACHE = 512;
const styleCache = new Map<string, CSSProperties>();

function styleOf(value: string): CSSProperties {
  const cached = styleCache.get(value);
  if (cached) return cached;
  const style: Record<string, string> = {};
  for (const declaration of value.split(";")) {
    const at = declaration.indexOf(":");
    if (at < 1) continue;
    const name = declaration.slice(0, at).trim();
    style[name.startsWith("--") ? name : name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())] = declaration.slice(at + 1).trim();
  }
  // SAFETY: Every key is a custom property or a camelCased CSS name, and every value is a string, which is what CSSProperties holds.
  const parsed = style as CSSProperties;
  if (styleCache.size >= MAX_STYLE_CACHE) {
    const oldest = styleCache.keys().next().value;
    if (oldest !== undefined) styleCache.delete(oldest);
  }
  styleCache.set(value, parsed);
  return parsed;
}

function propsOf(props: Record<string, unknown>, key?: number): Record<string, unknown> {
  const { class: className, style, ...rest } = props;
  return { ...rest, ...(className === undefined ? {} : { className }), ...(typeof style === "string" ? { style: styleOf(style) } : {}), ...(key === undefined ? {} : { key }) };
}

function nodeOf(node: MarkdownNode, key: number): ReactNode {
  if (typeof node === "string") return node;
  if (!Array.isArray(node) || typeof node[0] !== "string") return null;
  const [tag, props, ...children] = node;
  return createElement(tag, propsOf(props, key), ...children.map(nodeOf));
}

function itemsOf(items: MarkdownCodeView["items"]): ReactNode[] {
  return items.map((item, index) => {
    if (item.type === "line") return <CodeBlockLine key={index} kind={item.kind} data-line={item.line}>{item.nodes.map(nodeOf)}</CodeBlockLine>;
    if (item.type === "fold") return createElement("details", propsOf(item.props, index), ...itemsOf(item.items));
    return nodeOf(item.node, index);
  });
}

export default function MarkdownCodeBlock({ language, filename, numbers, wrap = false, frame, __node }: MarkdownCodeBlockProps) {
  const view = useMemo(
    // SAFETY: Comark serializes an element as [tag, props, ...children], so everything after the first two entries is a node.
    () => markdownCodeView(Array.isArray(__node) ? (__node.slice(2) as MarkdownNode[]) : []),
    [__node],
  );
  const title = filename || (frame === "terminal" ? "" : language) || "";
  const copy = <CodeBlockCopyButton value={() => view.copied} copyLabel="Copy code" />;
  return (
    <CodeBlock data-language={language || undefined}>
      {title ? <CodeBlockHeader><CodeBlockTitle>{title}</CodeBlockTitle><CodeBlockActions>{copy}</CodeBlockActions></CodeBlockHeader> : <CodeBlockActions>{copy}</CodeBlockActions>}
      <CodeBlockContent lineNumbers={numbers !== undefined && numbers !== ""} startLine={view.start} wrap={wrap}>{itemsOf(view.items)}</CodeBlockContent>
    </CodeBlock>
  );
}
