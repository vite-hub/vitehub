import type { UIMessage } from "ai";
import { ChatMessage } from "../../chat-message/react/index.ts";

const question: UIMessage = { id: "user-1", role: "user", parts: [{ type: "text", text: "Is the release ready to ship?" }] };
const answer: UIMessage = {
  id: "assistant-1",
  role: "assistant",
  parts: [
    { type: "tool-run_tests", toolCallId: "call-1", state: "output-available", input: { filter: "ui" }, output: { passed: 42 } },
    { type: "text", state: "done", text: "The build and the **42** focused tests pass. Check the preview at mobile widths before you publish." },
  ],
};

export function ChatMessageExample() {
  return (
    <div data-slot="example-chat-message" style={{ display: "flex", flexDirection: "column", gap: "1.25rem", maxWidth: "36rem" }}>
      <ChatMessage message={question} />
      <ChatMessage message={answer} />
    </div>
  );
}
