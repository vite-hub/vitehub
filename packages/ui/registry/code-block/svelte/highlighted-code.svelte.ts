import { createCodeHighlight, plainCodeLines } from "../../../src/internal/highlight-core.ts";
import type { HighlightedLine } from "../../../src/internal/highlight-core.ts";

export function highlightedCode(code: () => string, language: () => string): { readonly lines: HighlightedLine[] } {
  let lines = $state.raw(plainCodeLines(code(), language()));
  const highlight = createCodeHighlight((next) => {
    lines = next;
  });
  $effect(() => {
    highlight.set(code(), language());
    return highlight.cancel;
  });
  return {
    get lines() {
      return lines;
    },
  };
}
