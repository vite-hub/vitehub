import type { FileUIPart } from "ai";
import { afterEach, expect, it, vi } from "vitest";
import { canSubmitPrompt, createPromptFiles, pressAction, submitView } from "../registry/prompt-input/core.ts";
import * as attachments from "../registry/prompt-input/files.ts";

const part = (filename: string): FileUIPart => ({ filename, mediaType: "text/plain", type: "file", url: `data:text/plain,${filename}` });
const file = (name: string) => new File(["x"], name, { type: "text/plain" });

function host(single = false) {
  const state: { files: readonly FileUIPart[]; preparing: boolean[]; errors: unknown[] } = { files: [], preparing: [], errors: [] };
  const reader = createPromptFiles({
    disabled: () => false,
    single: () => single,
    files: () => state.files,
    filterFiles: () => undefined,
    setPreparing: (value) => state.preparing.push(value),
    setFiles: (next) => {
      state.files = next;
    },
    error: ({ error }) => state.errors.push(error),
  });
  return { reader, state };
}

afterEach(() => vi.restoreAllMocks());

it("adds overlapping batches once, in the order they were picked", async () => {
  const waiting = new Map<string, (value: FileUIPart) => void>();
  vi.spyOn(attachments, "fileToUIPart").mockImplementation((input) => new Promise((resolve) => waiting.set(input.name, resolve)));
  const { reader, state } = host();
  const first = reader.add([file("a.txt")]);
  const second = reader.add([file("b.txt")]);
  waiting.get("b.txt")?.(part("b.txt"));
  await second;
  expect(state.files).toEqual([]);
  waiting.get("a.txt")?.(part("a.txt"));
  await first;
  expect(state.files.map((entry) => entry.filename)).toEqual(["a.txt", "b.txt"]);
  expect(state.preparing).toEqual([true, true, true, false]);
});

it("drops a read that ends after the cleanup and reads again after a new connect", async () => {
  vi.spyOn(attachments, "fileToUIPart").mockImplementation(async (input) => part(input.name));
  const { reader, state } = host(true);
  reader.connect()();
  await reader.add([file("late.txt")]);
  expect(state.files).toEqual([]);
  reader.connect();
  await reader.add([file("a.txt"), file("b.txt")]);
  expect(state.files.map((entry) => entry.filename)).toEqual(["b.txt"]);
});

it("reports a failed read and keeps the files", async () => {
  const failure = new Error("unreadable");
  vi.spyOn(attachments, "fileToUIPart").mockRejectedValue(failure);
  const { reader, state } = host();
  await reader.add([file("a.txt")]);
  expect(state).toMatchObject({ errors: [failure], files: [] });
});

it("decides what the send button does from the status", () => {
  const ready = { disabled: false, files: [], preparing: false, readonly: false, status: "ready", text: " " } as const;
  expect(canSubmitPrompt(ready)).toBe(false);
  expect(canSubmitPrompt({ ...ready, text: "hi" })).toBe(true);
  expect(canSubmitPrompt({ ...ready, readonly: true, text: "hi" })).toBe(false);
  expect((["ready", "submitted", "streaming", "error"] as const).map(pressAction)).toEqual(["submit", "stop", "stop", "retry"]);
  expect(submitView({ canSubmit: false, disabled: false, preparing: false, readonly: true, status: "ready", submitLabel: "Send" })).toEqual({ inactive: true, label: "Send", loading: true, variant: "soft" });
  expect(submitView({ canSubmit: false, disabled: true, preparing: false, readonly: false, status: "streaming", submitLabel: "Send" })).toEqual({ inactive: false, label: "Stop response", loading: false, variant: "solid" });
});
