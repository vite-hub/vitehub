import type { FileUIPart, UIMessage } from "ai";
import { useState } from "react";
import { Chat } from "../../chat/react/index.ts";
import { PromptInput } from "../../prompt-input/react/index.ts";
import type { PromptInputSubmitEvent } from "../../prompt-input/react/index.ts";

const initial: UIMessage[] = [
  { id: "user-1", role: "user", parts: [{ type: "text", text: "Why did the 09:05 deploy fail?" }] },
  { id: "assistant-1", role: "assistant", parts: [{ type: "text", state: "done", text: "The build ran out of memory while it generated **4,000 pages**. Raise the memory limit or split the prerender step." }] },
];

export function ChatExample() {
  const [input, setInput] = useState("");
  const [files, setFiles] = useState<readonly FileUIPart[]>([]);
  const [messages, setMessages] = useState<UIMessage[]>(initial);

  function submit({ text, files: attached }: PromptInputSubmitEvent) {
    const parts: UIMessage["parts"] = text ? [{ type: "text", text }, ...attached] : [...attached];
    setMessages((current) => [...current, { id: `user-${current.length + 1}`, role: "user", parts }]);
    setInput("");
    setFiles([]);
  }

  return (
    <div data-slot="example-chat" style={{ height: "24rem", minWidth: 0 }}>
      <Chat messages={messages} composer={<PromptInput value={input} onValueChange={setInput} files={files} onFilesChange={setFiles} placeholder="Ask the Agent…" onSubmit={submit} />} />
    </div>
  );
}
