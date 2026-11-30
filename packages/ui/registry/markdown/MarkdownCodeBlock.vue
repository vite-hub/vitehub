<script setup lang="ts">
import { Comment, computed, createTextVNode, Fragment, h, isVNode, normalizeClass, Text, type VNode, type VNodeChild } from "vue";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
  type CodeBlockLineKind,
} from "../code-block/index.ts";
import type { MarkdownCodeBlockProps } from "./types.ts";

defineOptions({ name: "MarkdownCodeBlock", inheritAttrs: false });
const { language, filename, numbers, wrap = false, frame } = defineProps<MarkdownCodeBlockProps>();
const slots = defineSlots<{ default?: () => VNode[] }>();

type Child = VNode | string;

const title = computed(() => filename || (frame === "terminal" ? "" : language) || "");
let copied = "";

function flatten(children: unknown): Child[] {
  if (typeof children === "string" || typeof children === "number") return [String(children)];
  if (!Array.isArray(children)) return [];
  return children.flatMap((child): Child[] => {
    if (Array.isArray(child)) return flatten(child);
    if (typeof child === "string" || typeof child === "number") return [String(child)];
    if (!isVNode(child) || child.type === Comment) return [];
    return child.type === Fragment ? flatten(child.children) : [child];
  });
}

function textOf(child: Child): string {
  if (typeof child === "string") return child;
  if (child.type === Text) return String(child.children ?? "");
  if (child.type === "summary" || (isLine(child) && kindOf(child) === "removed")) return "";
  return flatten(child.children).map(textOf).join("");
}

function classesOf(node: VNode): string[] {
  return normalizeClass(node.props?.class).split(/\s+/);
}

function isLine(child: Child): child is VNode & { type: "span" } {
  return typeof child !== "string" && child.type === "span" && classesOf(child).includes("line");
}

function isText(child: Child): boolean {
  return typeof child === "string" || child.type === Text;
}

function kindOf(line: VNode): CodeBlockLineKind | undefined {
  const classes = classesOf(line);
  const diff = classes.includes("diff");
  if (classes.includes("ck-del") || (diff && classes.includes("remove"))) return "removed";
  if (classes.includes("ck-ins") || (diff && classes.includes("add"))) return "added";
  if (classes.includes("highlight") || classes.includes("ck-mark")) return "highlighted";
  return undefined;
}

function vnodeOf(child: Child): VNodeChild {
  return typeof child === "string" ? createTextVNode(child) : child;
}

function lineOf(line: VNode): VNode {
  const parts = flatten(line.children);
  const last = parts.at(-1);
  if (last !== undefined && isText(last) && textOf(last).endsWith("\n")) {
    const rest = textOf(last).slice(0, -1);
    parts.splice(-1, 1, ...(rest ? [rest] : []));
  }
  return h(CodeBlockLine, { kind: kindOf(line), "data-line": line.props?.["data-line"] }, () => parts.map(vnodeOf));
}

function linesOf(children: Child[]): VNodeChild[] {
  if (!children.some(child => isLine(child) || (typeof child !== "string" && child.type === "details"))) {
    return children.map(textOf).join("").replace(/\n$/, "").split("\n").map(line => h(CodeBlockLine, null, () => line));
  }
  return children.flatMap((child): VNodeChild[] => {
    if (isLine(child)) return [lineOf(child)];
    if (typeof child === "string" || isText(child)) return [];
    if (child.type === "details") return [h("details", child.props, flatten(child.children).filter(inner => !isText(inner)).map(inner => (isLine(inner) ? lineOf(inner) : vnodeOf(inner))))];
    return [child];
  });
}

function firstLine(children: Child[]): VNode | undefined {
  for (const child of children) {
    if (isLine(child)) return child;
    if (typeof child !== "string" && child.type === "details") {
      const inner = firstLine(flatten(child.children));
      if (inner) return inner;
    }
  }
  return undefined;
}

function Body() {
  const nodes = flatten(slots.default?.() ?? []);
  const code = nodes.find((node): node is VNode => typeof node !== "string" && node.type === "code");
  const children = code ? flatten(code.children) : nodes;
  copied = children.map(textOf).join("").replace(/\n$/, "");
  const numbered = numbers !== undefined && numbers !== "";
  const start = Number(firstLine(children)?.props?.["data-line"] ?? 1);
  return h(CodeBlockContent, { lineNumbers: numbered, startLine: Number.isFinite(start) ? start : 1, wrap }, () => linesOf(children));
}
</script>

<template>
  <CodeBlock :data-language="language || undefined">
    <CodeBlockHeader v-if="title">
      <CodeBlockTitle>{{ title }}</CodeBlockTitle>
      <CodeBlockActions>
        <CodeBlockCopyButton :value="() => copied" copy-label="Copy code" />
      </CodeBlockActions>
    </CodeBlockHeader>
    <CodeBlockActions v-else>
      <CodeBlockCopyButton :value="() => copied" copy-label="Copy code" />
    </CodeBlockActions>
    <Body />
  </CodeBlock>
</template>
