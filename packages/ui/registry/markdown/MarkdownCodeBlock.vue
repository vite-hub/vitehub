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
import { codeLineKind } from "./content.ts";
import type { MarkdownCodeBlockProps } from "./types.ts";

defineOptions({ name: "MarkdownCodeBlock", inheritAttrs: false });
const { language, filename, numbers, wrap = false, frame } = defineProps<MarkdownCodeBlockProps>();
defineSlots<{ default?: () => VNode[] }>();

type Child = VNode | string;

const title = computed(() => filename || (frame === "terminal" ? "" : language) || "");
let latestChildren: Child[] = [];
let cachedCopied: string | undefined;

function getCopied(): string {
  return (cachedCopied ??= latestChildren.map(textOf).join("").replace(/\n$/, ""));
}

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

function lineClassesOfVNode(child: VNode): string[] | undefined {
  if (child.type !== "span") return undefined;
  const raw = normalizeClass(child.props?.class);
  if (!raw.includes("line")) return undefined;
  const classes = raw.split(/\s+/);
  return classes.includes("line") ? classes : undefined;
}

function lineClasses(child: Child): string[] | undefined {
  return typeof child === "string" ? undefined : lineClassesOfVNode(child);
}

function textOf(child: Child): string {
  if (typeof child === "string") return child;
  if (child.type === Text) return String(child.children ?? "");
  if (child.type === "summary") return "";
  const classes = lineClassesOfVNode(child);
  if (classes && codeLineKind(classes) === "removed") return "";
  return flatten(child.children).map(textOf).join("");
}

function isText(child: Child): boolean {
  return typeof child === "string" || child.type === Text;
}

function vnodeOf(child: Child): VNodeChild {
  return typeof child === "string" ? createTextVNode(child) : child;
}

function lineOf(line: VNode, classes: string[]): VNode {
  const parts = flatten(line.children);
  const last = parts.at(-1);
  if (last !== undefined && isText(last) && textOf(last).endsWith("\n")) {
    const rest = textOf(last).slice(0, -1);
    parts.splice(-1, 1, ...(rest ? [rest] : []));
  }
  return h(CodeBlockLine, { kind: codeLineKind(classes), "data-line": line.props?.["data-line"] }, () => parts.map(vnodeOf));
}

function linesOf(children: Child[]): VNodeChild[] {
  if (!children.some(child => Boolean(lineClasses(child)) || (typeof child !== "string" && child.type === "details"))) {
    const plain = children.map(textOf).join("").replace(/\n$/, "");
    cachedCopied = plain;
    return plain.split("\n").map(line => h(CodeBlockLine, null, () => line));
  }
  const result: VNodeChild[] = [];
  for (const child of children) {
    if (typeof child === "string" || isText(child)) continue;
    const classes = lineClassesOfVNode(child);
    if (classes) {
      result.push(lineOf(child, classes));
      continue;
    }
    if (child.type === "details") {
      result.push(h("details", child.props, flatten(child.children).filter(inner => !isText(inner)).map((inner) => {
        if (typeof inner === "string") return vnodeOf(inner);
        const innerClasses = lineClassesOfVNode(inner);
        return innerClasses ? lineOf(inner, innerClasses) : inner;
      })));
      continue;
    }
    result.push(child);
  }
  return result;
}

function firstLine(children: Child[]): VNode | undefined {
  for (const child of children) {
    if (typeof child === "string") continue;
    if (lineClassesOfVNode(child)) return child;
    if (child.type === "details") {
      const inner = firstLine(flatten(child.children));
      if (inner) return inner;
    }
  }
  return undefined;
}

function Body(_props: Record<string, never>, { slots }: { slots: { default?: () => VNode[] } }) {
  const nodes = flatten(slots.default?.() ?? []);
  const code = nodes.find((node): node is VNode => typeof node !== "string" && node.type === "code");
  const children = code ? flatten(code.children) : nodes;
  latestChildren = children;
  cachedCopied = undefined;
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
        <CodeBlockCopyButton :value="getCopied" copy-label="Copy code" />
      </CodeBlockActions>
    </CodeBlockHeader>
    <CodeBlockActions v-else>
      <CodeBlockCopyButton :value="getCopied" copy-label="Copy code" />
    </CodeBlockActions>
    <Body><slot /></Body>
  </CodeBlock>
</template>
