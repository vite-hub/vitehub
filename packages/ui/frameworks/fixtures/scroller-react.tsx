import "../../../kit/src/styles/tokens.css";
import type { ChatStatus, UIMessage } from "ai";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { Chat } from "../.generated/react/components/vitehub/chat/index.ts";
import { extend, initial, message, older } from "./scroller-messages.ts";

function App() {
  const [messages, setMessages] = useState<UIMessage[]>(initial);
  const [status, setStatus] = useState<ChatStatus>("ready");
  const [edgeThreshold, setEdgeThreshold] = useState(8);
  Object.assign(window, {
    scroller: {
      grow: (id: string, text: string) => setMessages(list => extend(list, id, text)),
      prepend: (count: number) => setMessages(list => older(list, count)),
      send: (id: string, text: string) => setMessages(list => [...list, message(id, "user", text)]),
      setStatus,
      setEdgeThreshold,
    },
  });
  return (
    <div style={{ height: "20rem", minWidth: 0 }}>
      <Chat edgeThreshold={edgeThreshold} messages={messages} status={status} />
    </div>
  );
}

const app = <App />;
createRoot(document.querySelector("#app")!).render(new URLSearchParams(location.search).get("strict") === "0" ? app : <StrictMode>{app}</StrictMode>);
