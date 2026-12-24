import { h, onMounted, onScopeDispose, shallowRef, type ShallowRef, toValue, type MaybeRefOrGetter, type VNode, watch } from "vue";
import { createCodeHighlight, plainCodeLines, type HighlightedLine } from "../internal/highlight-core.ts";

function lineNodes(lines: HighlightedLine[]): VNode[] {
  return lines.map((line) => (line.length === 1 && !line[0]!.style ? h("span", line[0]!.content) : h("span", line.map((token) => h("span", { style: token.style }, token.content)))));
}

/**
 * Highlights `code` with Shiki and returns one node per line for `CodeBlockLine`.
 * The server and first browser render show plain text; colors follow after mount.
 * Use `"ansi"` for terminal output with color escape codes.
 */
export function useHighlightedCode(code: MaybeRefOrGetter<string>, language: MaybeRefOrGetter<string>): ShallowRef<VNode[]> {
  const lines = shallowRef(lineNodes(plainCodeLines(toValue(code), toValue(language))));
  const highlight = createCodeHighlight((next) => {
    lines.value = lineNodes(next);
  });
  onMounted(() => {
    watch([() => toValue(code), () => toValue(language)], ([source, lang]) => highlight.set(source, lang), { immediate: true });
  });
  onScopeDispose(highlight.cancel);
  return lines;
}
