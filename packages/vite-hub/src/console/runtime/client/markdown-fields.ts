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
