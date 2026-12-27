import type { FileUIPart } from "ai";
import { useState } from "react";
import { PromptInput } from "../../prompt-input/react/index.ts";

export function PromptInputExample() {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<readonly FileUIPart[]>([]);
  const [sent, setSent] = useState("");
  return (
    <div data-slot="example-prompt-input" style={{ display: "flex", flexDirection: "column", gap: "0.5rem", maxWidth: "32rem" }}>
      <PromptInput value={text} onValueChange={setText} files={files} onFilesChange={setFiles} accept="image/*,.txt" placeholder="Ask the Agent…" onSubmit={(event) => setSent(event.text)} />
      <p data-slot="example-prompt-input-sent" role="status">{sent ? `Sent: ${sent}` : "Nothing sent yet."}</p>
    </div>
  );
}
