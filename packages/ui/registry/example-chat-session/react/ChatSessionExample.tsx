import { ChatSession } from "../../chat-session/react/index.ts";
import type { ChatSessionValue } from "../../chat-session/react/index.ts";

const session: ChatSessionValue = {
  id: "release",
  title: "Release readiness",
  messages: [
    { id: "release-1", role: "user", parts: [{ type: "text", text: "Is the release ready to ship?" }] },
    { id: "release-2", role: "assistant", parts: [{ type: "text", state: "done", text: "The build and focused tests pass. Check the preview at mobile widths before you publish." }] },
  ],
};

export function ChatSessionExample() {
  return (
    <div data-slot="example-chat-session" style={{ height: "22rem", minWidth: 0 }}>
      <ChatSession session={session} />
    </div>
  );
}
