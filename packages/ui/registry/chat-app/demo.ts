import type { ChatStatus, FileUIPart, UIMessage } from "ai";
import type { ChatSessionValue } from "../chat-session/types.ts";
import type { PromptInputSubmitEvent } from "../prompt-input/types.ts";

export interface ChatAppView {
  sessions: ChatSessionValue[];
  selectedId: string;
  input: string;
  files: readonly FileUIPart[];
  status: ChatStatus;
}

export function chatAppStart(): ChatAppView {
  return {
    sessions: [
      {
        id: "deploy",
        title: "Production deploy failure",
        messages: [
          { id: "deploy-1", role: "user", parts: [{ type: "text", text: "Why did the 09:05 deploy fail?" }] },
          {
            id: "deploy-2",
            role: "assistant",
            parts: [
              { type: "reasoning", state: "done", text: "Read the build log before answering." },
              { type: "text", state: "done", text: "The build ran out of memory while it generated **4,000 pages**. Raise the memory limit or split the prerender step." },
            ],
          },
        ],
      },
      {
        id: "release",
        title: "Release readiness",
        messages: [
          { id: "release-1", role: "user", parts: [{ type: "text", text: "Is the release ready to ship?" }] },
          { id: "release-2", role: "assistant", parts: [{ type: "text", state: "done", text: "The build and focused tests pass. Check the preview at mobile widths before you publish." }] },
        ],
      },
      { id: "new", title: "New session", messages: [] },
    ],
    selectedId: "deploy",
    input: "",
    files: [],
    status: "ready",
  };
}

export function createChatApp(view: ChatAppView): {
  selected: () => ChatSessionValue;
  select: (id: string) => void;
  submit: (event: PromptInputSubmitEvent) => void;
  stop: () => void;
} {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let nextId = 0;
  const append = (id: string, message: UIMessage) => {
    view.sessions = view.sessions.map((session) => session.id === id ? { ...session, messages: [...session.messages, message] } : session);
  };
  const stop = () => {
    clearTimeout(timeout);
    view.status = "ready";
  };
  return {
    selected: () => view.sessions.find((session) => session.id === view.selectedId) ?? view.sessions[0]!,
    select(id) {
      stop();
      view.selectedId = id;
      view.input = "";
      view.files = [];
    },
    submit({ text, files }) {
      if (view.status !== "ready") return;
      const sessionId = view.selectedId;
      const id = ++nextId;
      append(sessionId, { id: `${sessionId}-user-${id}`, role: "user", parts: [...(text ? [{ type: "text" as const, text }] : []), ...files] });
      view.input = "";
      view.files = [];
      view.status = "submitted";
      timeout = setTimeout(() => {
        append(sessionId, { id: `${sessionId}-reply-${id}`, role: "assistant", parts: [{ type: "text", state: "done", text: "This preview does not run a model. Connect `useChat()` to send real messages." }] });
        view.status = "ready";
      }, 600);
    },
    stop,
  };
}
