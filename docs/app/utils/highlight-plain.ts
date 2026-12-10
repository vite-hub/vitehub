export type HighlightLang = "md" | "ts" | "vue";

export const highlightedPreClass = "shiki shiki-themes github-light-default github-dark-default";

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (char) => `&${({ "&": "amp", "<": "lt", ">": "gt", "\"": "quot" })[char]};`);
}

export function langOfPath(path: string): HighlightLang | undefined {
  if (path.endsWith(".vue")) return "vue";
  if (path.endsWith(".md")) return "md";
  if (/\.[cm]?[jt]sx?$/.test(path)) return "ts";
  return undefined;
}

export function plainLines(code: string): string[] {
  return code.split("\n").map(escapeHtml);
}
