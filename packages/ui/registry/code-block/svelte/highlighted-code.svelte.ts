import { createCodeHighlight, plainCodeLines } from "@vite-hub/ui/highlight/core";
import type { HighlightedLine } from "@vite-hub/ui/highlight/core";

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
