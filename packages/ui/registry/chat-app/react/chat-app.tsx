"use client";

import "../chat-app.css";
import { useEffect, useReducer, useState } from "react";
import { Button } from "../../button/react/index.ts";
import { ChatSession } from "../../chat-session/react/index.ts";
import { PromptInput } from "../../prompt-input/react/index.ts";
import { chatAppStart, createChatApp } from "../demo.ts";

export function ChatApp() {
  const [, render] = useReducer((turn: number) => turn + 1, 0);
  const [{ app, view }] = useState(() => {
    const view = new Proxy(chatAppStart(), {
      set(target, key, value) {
        Reflect.set(target, key, value);
        render();
        return true;
      },
    });
    return { app: createChatApp(view), view };
  });
  useEffect(() => app.stop, [app]);
  const selected = app.selected();
  return (
    <div data-slot="chat-app">
      <div data-slot="chat-app-layout">
        <nav data-slot="chat-app-sessions" aria-label="Chat sessions">
          {view.sessions.map((session) => (
            <Button key={session.id} variant={session.id === view.selectedId ? "soft" : "ghost"} size="sm" aria-current={session.id === view.selectedId ? "page" : undefined} onClick={() => app.select(session.id)}>
              <span data-slot="chat-app-session-title">{session.title}</span>
            </Button>
          ))}
        </nav>
        <ChatSession
          session={selected}
          status={view.status}
          composer={(
            <>
              {selected.messages.length === 0 && <p data-slot="chat-app-empty">Ask a question or attach a log file.</p>}
              <PromptInput
                key={selected.id}
                value={view.input}
                onValueChange={(next) => { view.input = next; }}
                files={view.files}
                onFilesChange={(next) => { view.files = next; }}
                accept="image/*,.txt,.log"
                status={view.status}
                placeholder="Message the Agent…"
                onSubmit={app.submit}
                onStop={app.stop}
              />
            </>
          )}
        />
      </div>
    </div>
  );
}
