import type { CodeBlockLineKind } from "../code-block/types.ts";

export function codeLineKind(classes: readonly string[]): CodeBlockLineKind | undefined {
  const diff = classes.includes("diff");
  if (classes.includes("ck-del") || (diff && classes.includes("remove"))) return "removed";
  if (classes.includes("ck-ins") || (diff && classes.includes("add"))) return "added";
  if (classes.includes("highlight") || classes.includes("ck-mark")) return "highlighted";
  return undefined;
}

export function isImageUrl(value: string): boolean {
  if (!value) return false;
  if (/^data:image\/[a-z0-9.+-]+(?:;[^,]*)?,/i.test(value) || value.startsWith("blob:")) return true;
  try {
    const url = new URL(value, "https://vitehub.invalid");
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}
