export type ChoicesInputState = "idle" | "thinking" | "ready" | "error";

/** A choices search as plain values: what the input shows now, and how to change it. */
export interface ChoicesInputModel {
  readonly text: string;
  readonly status: ChoicesInputState;
  readonly error: Error | undefined;
  setText: (text: string) => void;
  abort: () => void;
  clear: () => void;
  submit: () => Promise<void> | void;
}

type ChoicesInputKey = Pick<KeyboardEvent, "altKey" | "ctrlKey" | "isComposing" | "key" | "metaKey" | "preventDefault" | "shiftKey">;

const statusMessages: Record<ChoicesInputState, string> = {
  error: "Search unavailable",
  idle: "",
  ready: "Ready",
  thinking: "Thinking",
};

/** The state attributes that every part carries, for CSS. */
export function choicesStateAttributes(slot: string, { status, text }: Pick<ChoicesInputModel, "status" | "text">) {
  return {
    "data-empty": text === "" ? "" : undefined,
    "data-error": status === "error" ? "" : undefined,
    "data-loading": status === "thinking" ? "" : undefined,
    "data-slot": slot,
  };
}

/** The ARIA attributes of the input. The error text joins the caller's own description while the search has failed. */
export function choicesFieldAria(status: ChoicesInputState, field: { describedBy?: string; errorId: string; label: string; labelledBy?: string }) {
  const failed = status === "error";
  return {
    "aria-busy": status === "thinking" ? "true" : "false",
    "aria-describedby": failed ? [field.describedBy, field.errorId].filter(Boolean).join(" ") : field.describedBy,
    "aria-invalid": failed ? "true" : undefined,
    "aria-label": field.labelledBy ? undefined : field.label,
  } as const;
}

/** Takes typed text. A change while a search runs stops that search, so its result cannot replace newer text. */
export function writeChoicesText(model: ChoicesInputModel, text: string): void {
  if (model.status === "thinking" && text !== model.text) model.abort();
  model.setText(text);
}

/** Clears the text and the result, and stops a running search first. */
export function clearChoices(model: ChoicesInputModel): void {
  if (model.status === "thinking") model.abort();
  model.clear();
}

/** Enter submits and Escape clears. It leaves Escape to the page when there is nothing to clear. */
export function choicesFieldKeydown(model: ChoicesInputModel, event: ChoicesInputKey): void {
  if (event.isComposing) return;
  if (event.key === "Enter") {
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    void model.submit();
  }
  else if (event.key === "Escape") {
    if (model.status === "idle" && model.text === "") return;
    event.preventDefault();
    clearChoices(model);
  }
}

/** The text of the error part. */
export function choicesErrorMessage(error: Error | undefined): string {
  return error?.message || statusMessages.error;
}

/** The text of the live region. */
export function choicesStatusMessage({ error, status }: Pick<ChoicesInputModel, "error" | "status">): string {
  return status === "error" ? choicesErrorMessage(error) : statusMessages[status];
}
