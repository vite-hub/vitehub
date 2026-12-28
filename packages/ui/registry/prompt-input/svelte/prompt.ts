import type { ChatStatus, FileUIPart } from "ai";
import { getContext, setContext } from "svelte";
import type { PromptFiles } from "../core.ts";

export interface PromptInputContext {
  text: string;
  readonly files: readonly FileUIPart[];
  readonly status: ChatStatus;
  readonly disabled: boolean;
  readonly readonly: boolean;
  readonly placeholder: string | undefined;
  readonly accept: string | undefined;
  readonly single: boolean;
  readonly submitLabel: string | undefined;
  readonly label: string;
  readonly canSubmit: boolean;
  readonly preparing: boolean;
  readonly takesFiles: boolean;
  addAttach: () => () => void;
  addFiles: PromptFiles["add"];
  removeFile: (index: number) => void;
  requestSubmit: () => void;
  press: () => void;
}

const key = Symbol("ViteHubPromptInput");

export function setPromptInput(context: PromptInputContext): void {
  setContext(key, context);
}

export function getPromptInput(): PromptInputContext | undefined {
  return getContext(key);
}
