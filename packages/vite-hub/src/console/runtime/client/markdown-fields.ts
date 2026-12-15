/*
 * Connects Markdown fields, including nested fields, to their document editor.
 * The document can commit mounted fields before it reads or leaves the draft.
 */
import type { InjectionKey } from "vue";

export interface ConsoleMarkdownFieldEditor {
  commit: () => Promise<void>;
  pending: () => boolean;
}

export const consoleMarkdownFieldsKey: InjectionKey<Set<ConsoleMarkdownFieldEditor>> = Symbol("consoleMarkdownFields");

/** Splits a stored file into its frontmatter block, delimiters included, and the Markdown body after it. */
export function splitConsoleFrontmatter(text: string): { body: string, frontmatter: string } {
  const match = /^---\r?\n(?:[\s\S]*?\r?\n)?---(?:\r?\n|$)/.exec(text);
  return match ? { body: text.slice(match[0].length), frontmatter: match[0] } : { body: text, frontmatter: "" };
}
