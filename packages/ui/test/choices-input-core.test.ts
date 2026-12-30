import { expect, it, vi } from "vitest";
import { choicesErrorMessage, choicesFieldAria, choicesFieldKeydown, type ChoicesInputModel, choicesStateAttributes, choicesStatusMessage, clearChoices, writeChoicesText } from "../src/internal/choices-input-core.ts";

const model = (state: Partial<Pick<ChoicesInputModel, "error" | "status" | "text">> = {}) => {
  const calls: string[] = [];
  const choices: ChoicesInputModel = {
    error: undefined,
    status: "idle",
    text: "",
    ...state,
    abort: () => void calls.push("abort"),
    clear: () => void calls.push("clear"),
    setText: (text) => void calls.push(`text ${text}`),
    submit: () => void calls.push("submit"),
  };
  return { calls, choices };
};
const key = (name: string, rest: Partial<KeyboardEvent> = {}) => ({ altKey: false, ctrlKey: false, isComposing: false, key: name, metaKey: false, preventDefault: vi.fn(), shiftKey: false, ...rest });

it("marks each part with the state of the search", () => {
  expect(choicesStateAttributes("part", model().choices)).toEqual({ "data-empty": "", "data-error": undefined, "data-loading": undefined, "data-slot": "part" });
  expect(choicesStateAttributes("part", model({ status: "thinking", text: "a" }).choices)).toMatchObject({ "data-empty": undefined, "data-loading": "" });
  expect(choicesStateAttributes("part", model({ status: "error", text: "a" }).choices)).toMatchObject({ "data-error": "" });
});

it("names the input, and points it to the error only while the search has failed", () => {
  expect(choicesFieldAria("thinking", { errorId: "e", label: "Search" })).toEqual({ "aria-busy": "true", "aria-describedby": undefined, "aria-invalid": undefined, "aria-label": "Search" });
  expect(choicesFieldAria("error", { describedBy: "help", errorId: "e", label: "Search", labelledBy: "title" })).toEqual({ "aria-busy": "false", "aria-describedby": "help e", "aria-invalid": "true", "aria-label": undefined });
  expect(choicesFieldAria("ready", { describedBy: "help", errorId: "e", label: "Search" })["aria-describedby"]).toBe("help");
});

it("stops a running search when the text changes", () => {
  const running = model({ status: "thinking", text: "a" });
  writeChoicesText(running.choices, "a");
  writeChoicesText(running.choices, "ab");
  expect(running.calls).toEqual(["text a", "abort", "text ab"]);
  const ready = model({ status: "ready", text: "a" });
  writeChoicesText(ready.choices, "ab");
  expect(ready.calls).toEqual(["text ab"]);
});

it("submits on Enter, but not with a modifier or while an input method composes text", () => {
  const { calls, choices } = model({ text: "a" });
  const enter = key("Enter");
  choicesFieldKeydown(choices, enter);
  choicesFieldKeydown(choices, key("Enter", { shiftKey: true }));
  choicesFieldKeydown(choices, key("Enter", { isComposing: true }));
  expect(calls).toEqual(["submit"]);
  expect(enter.preventDefault).toHaveBeenCalledOnce();
});

it("clears on Escape, stops a running search first, and leaves Escape to the page when there is nothing to clear", () => {
  const running = model({ status: "thinking", text: "a" });
  choicesFieldKeydown(running.choices, key("Escape"));
  expect(running.calls).toEqual(["abort", "clear"]);

  const empty = model();
  const escape = key("Escape");
  choicesFieldKeydown(empty.choices, escape);
  expect(empty.calls).toEqual([]);
  expect(escape.preventDefault).not.toHaveBeenCalled();

  const ready = model({ status: "ready" });
  clearChoices(ready.choices);
  expect(ready.calls).toEqual(["clear"]);
});

it("words the live region and the error", () => {
  expect(choicesStatusMessage({ error: undefined, status: "idle" })).toBe("");
  expect(choicesStatusMessage({ error: undefined, status: "thinking" })).toBe("Thinking");
  expect(choicesStatusMessage({ error: undefined, status: "ready" })).toBe("Ready");
  expect(choicesStatusMessage({ error: new Error("The gateway timed out."), status: "error" })).toBe("The gateway timed out.");
  expect(choicesErrorMessage(undefined)).toBe("Search unavailable");
  expect(choicesErrorMessage(new Error(""))).toBe("Search unavailable");
});
