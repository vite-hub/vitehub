import type { ChatStatus, UIMessage } from "ai";

type Part = UIMessage["parts"][number];

const inProgressTool = new Set(["approval-requested", "approval-responded", "input-available", "input-streaming"]);

function showsProgress(part: Part): boolean {
  if (part.type === "text" || part.type === "reasoning") return part.state !== "done";
  return "toolCallId" in part && inProgressTool.has(part.state);
}

export function chatActivity(messages: readonly UIMessage[], status: ChatStatus): string | undefined {
  if (status !== "submitted" && status !== "streaming") return undefined;
  const last = messages.at(-1);
  const part = last?.role === "assistant"
    ? last.parts.findLast((item) => !item.type.startsWith("data-") && item.type !== "step-start")
    : undefined;
  return part && showsProgress(part) ? undefined : "Working";
}
