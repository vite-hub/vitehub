import "../../core/vitehub.css";
import "../code-block.css";
import { isValidElement } from "react";
import type { HTMLAttributes, ReactNode } from "react";
import { CopyButton } from "../../copy-button/react/index.ts";
import type { CopyButtonProps } from "../../copy-button/react/index.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { CodeBlockContentProps as ContentContract, CodeBlockContentSlots, CodeBlockLineProps as LineContract, CodeBlockLineSlots, CodeBlockProps as RootContract, CodeBlockSlots } from "../types.ts";

type Part = Omit<HTMLAttributes<HTMLElement>, "children"> & { children?: ReactNode };

export type CodeBlockProps = ReactProps<RootContract, never, CodeBlockSlots> & Part;
export type CodeBlockLineProps = ReactProps<LineContract, never, CodeBlockLineSlots> & Part;
export type CodeBlockContentProps = ReactProps<ContentContract, never, CodeBlockContentSlots> & Part;
export type CodeBlockCopyButtonProps = CopyButtonProps;

export function CodeBlock({ size = "md", tone = "neutral", children, ...rest }: CodeBlockProps) {
  return <div {...rest} data-slot="code-block" data-size={size} data-tone={tone}>{children}</div>;
}

export function CodeBlockHeader({ children, ...rest }: Part) {
  return <div {...rest} data-slot="code-block-header">{children}</div>;
}

export function CodeBlockTitle({ children, ...rest }: Part) {
  return <div {...rest} data-slot="code-block-title">{children}</div>;
}

export function CodeBlockActions({ children, ...rest }: Part) {
  return <div {...rest} data-slot="code-block-actions">{children}</div>;
}

export function CodeBlockFooter({ children, ...rest }: Part) {
  return <div {...rest} data-slot="code-block-footer">{children}</div>;
}

function isEmpty(node: ReactNode): boolean {
  if (node == null || typeof node === "boolean" || node === "") return true;
  if (Array.isArray(node)) return node.every(isEmpty);
  if (!isValidElement<{ children?: ReactNode }>(node) || typeof node.type !== "string") return false;
  const inner = node.props.children;
  return inner == null || inner === "" || (Array.isArray(inner) && inner.length === 0);
}

export function CodeBlockLine({ kind, children, ...rest }: CodeBlockLineProps) {
  return <span {...rest} data-slot="code-block-line" data-kind={kind}><span data-slot="code-block-line-content">{isEmpty(children) ? "\n" : children}</span></span>;
}

function textOf(node: ReactNode): string | undefined {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (!Array.isArray(node)) return undefined;
  let text = "";
  for (const child of node) {
    const inner = textOf(child);
    if (inner === undefined) return undefined;
    text += inner;
  }
  return text;
}

export function CodeBlockContent({ lineNumbers = false, startLine = 1, wrap = false, style, children, ...rest }: CodeBlockContentProps) {
  const text = lineNumbers ? textOf(children) : undefined;
  const lines = text === undefined ? children : text.replace(/\n$/, "").split("\n").map((line, index) => <CodeBlockLine key={index}>{line}</CodeBlockLine>);
  return <pre {...rest} data-slot="code-block-content" data-focus-inset="" data-numbered={lineNumbers ? "" : undefined} data-wrap={wrap ? "" : undefined} dir="ltr" style={{ ...style, counterReset: `line ${startLine - 1}` }} tabIndex={0}><code data-slot="code-block-code">{lines}</code></pre>;
}

export function CodeBlockCopyButton({ variant = "ghost", size = "xs", ...rest }: CodeBlockCopyButtonProps) {
  return <CopyButton {...rest} variant={variant} size={size} />;
}
