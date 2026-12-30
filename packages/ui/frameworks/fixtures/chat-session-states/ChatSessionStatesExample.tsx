import { ChatSession } from "../../.generated/react/components/vitehub/chat-session/index.ts";
import type { ChatSessionValue } from "../../.generated/react/components/vitehub/chat-session/index.ts";

const titled: ChatSessionValue = {
  id: "deploy",
  title: "Production deploy failure",
  messages: [{ id: "deploy-1", role: "user", parts: [{ type: "text", text: "Why did the 09:05 deploy fail?" }] }],
};
const untitled: ChatSessionValue = {
  id: "scratch",
  messages: [{ id: "scratch-1", role: "assistant", parts: [{ type: "text", state: "done", text: "Nothing to report yet." }] }],
};

export function ChatSessionStatesExample() {
  return (
    <div data-slot="example-chat-session-states" style={{ display: "grid", gap: "1rem", minWidth: 0 }}>
      <div style={{ height: "16rem", minWidth: 0 }}>
        <ChatSession
          session={titled}
          status="submitted"
          aria-label="Deploy session"
          data-extra="kept"
          header={({ session }) => <p data-slot="states-header">{`${session.title} (own header)`}</p>}
          activity={({ label }) => <p data-slot="states-activity">{`${label} (own activity)`}</p>}
          footer={({ session }) => <p data-slot="states-footer">{`${session.messages.length} message`}</p>}
        />
      </div>
      <div style={{ height: "12rem", minWidth: 0 }}>
        <ChatSession session={untitled} />
      </div>
    </div>
  );
}
