import type { ChatStatus, FileUIPart } from "ai";
import { fileToUIPart, nextPromptFiles, touchOnly } from "./files.ts";
import type { PromptInputProps } from "./types.ts";

export interface PromptState {
  status: ChatStatus;
  disabled: boolean;
  readonly: boolean;
  preparing: boolean;
  text: string;
  files: readonly FileUIPart[];
}

export function canSubmitPrompt({ status, disabled, readonly, preparing, text, files }: PromptState): boolean {
  return status === "ready" && !disabled && !readonly && !preparing && (text.trim().length > 0 || files.length > 0);
}

export function pressAction(status: ChatStatus): "stop" | "retry" | "submit" {
  if (status === "streaming" || status === "submitted") return "stop";
  return status === "error" ? "retry" : "submit";
}

export function promptLabel(label: unknown): string {
  return typeof label === "string" ? label : "Message";
}

function submitLabelOf(status: ChatStatus): string {
  if (status === "ready") return "Send prompt";
  return status === "error" ? "Retry prompt" : "Stop response";
}

export interface SubmitState {
  status: ChatStatus;
  canSubmit: boolean;
  preparing: boolean;
  readonly: boolean;
  disabled: boolean;
  submitLabel: string | undefined;
}

export interface SubmitView {
  label: string;
  loading: boolean;
  inactive: boolean;
  variant: "soft" | "solid";
}

export function submitView({ status, canSubmit, preparing, readonly, disabled, submitLabel }: SubmitState): SubmitView {
  const idle = status === "ready" && !canSubmit;
  return {
    label: (status === "ready" && submitLabel) || submitLabelOf(status),
    loading: status === "ready" && (preparing || readonly),
    inactive: idle || (status === "error" && disabled),
    variant: idle ? "soft" : "solid",
  };
}

export function sendsOnEnter(event: KeyboardEvent): boolean {
  return event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing && !touchOnly();
}

export function pastedFiles(clipboard: DataTransfer): File[] {
  const hasText = clipboard.getData("text/plain").length > 0;
  return Array.from(clipboard.files).filter((file) => file.type.startsWith("image/") || !hasText);
}

export function openFilePicker(field: HTMLInputElement, trusted: boolean): void {
  if (trusted && typeof field.showPicker === "function") field.showPicker();
  else field.click();
}

export interface PromptFilesHost {
  disabled: () => boolean;
  single: () => boolean;
  files: () => readonly FileUIPart[];
  filterFiles: () => PromptInputProps["filterFiles"];
  setPreparing: (preparing: boolean) => void;
  setFiles: (files: readonly FileUIPart[]) => void;
  error: (event: { error: unknown }) => void;
}

export interface PromptFiles {
  add: (input: FileList | Iterable<File>, onAccepted?: () => void) => Promise<void>;
  connect: () => () => void;
}

export function createPromptFiles(host: PromptFilesHost): PromptFiles {
  let disposed = false;
  let nextBatch = 0;
  let pending = 0;
  const read = new Map<number, readonly FileUIPart[]>();
  return {
    connect: () => {
      disposed = false;
      return () => {
        disposed = true;
      };
    },
    add: async (input, onAccepted) => {
      if (host.disabled()) return;
      const batch = nextBatch++;
      pending++;
      host.setPreparing(true);
      try {
        const picked = Array.from(input);
        const accepted = host.filterFiles()?.(picked) ?? picked;
        if (accepted.length === 0) return;
        onAccepted?.();
        const parts = await Promise.all(Array.from(accepted, fileToUIPart));
        if (!disposed) read.set(batch, parts);
      }
      catch (error) {
        if (!disposed) host.error({ error });
      }
      finally {
        pending--;
        host.setPreparing(pending > 0);
        if (!disposed && pending === 0 && read.size > 0) {
          const parts = [...read].sort(([first], [second]) => first - second).flatMap(([, batchParts]) => batchParts);
          read.clear();
          host.setFiles(nextPromptFiles(host.files(), parts, host.single()));
        }
      }
    },
  };
}
