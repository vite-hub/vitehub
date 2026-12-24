import type { ChatStatus } from "ai";
import { useState } from "react";
import { PromptInput, PromptInputAttach, PromptInputAttachments, PromptInputSubmit, PromptInputTextarea, PromptInputToolbar } from "../../.generated/react/components/vitehub/prompt-input/index.ts";

export function PromptInputStatesExample() {
  const [status, setStatus] = useState<ChatStatus>("ready");
  const [disabled, setDisabled] = useState(false);
  const [readonly, setReadonly] = useState(false);
  const [log, setLog] = useState("Nothing yet.");
  const [attachClicks, setAttachClicks] = useState(0);
  const [sendClicks, setSendClicks] = useState(0);
  const [sendOff, setSendOff] = useState(false);

  function sendClick() {
    setSendClicks(count => count + 1);
    setLog("Send clicked.");
  }

  function stop() {
    setStatus("ready");
    setLog("Stopped.");
  }

  return (
    <div data-slot="example-prompt-input-states" style={{ display: "flex", flexDirection: "column", gap: "0.5rem", maxWidth: "32rem" }}>
      <PromptInput defaultValue="Draft" status={status} disabled={disabled} readonly={readonly} onSubmit={(event) => setLog(`Sent: ${event.text}`)} onStop={stop}>
        <PromptInputAttachments />
        <PromptInputTextarea />
        <PromptInputToolbar>
          <PromptInputAttach onClick={() => setAttachClicks(count => count + 1)} />
          <PromptInputSubmit disabled={sendOff} onClick={sendClick} />
        </PromptInputToolbar>
      </PromptInput>
      <div>
        <button type="button" onClick={() => setDisabled(!disabled)}>Toggle disabled</button>
        <button type="button" onClick={() => setReadonly(!readonly)}>Toggle busy</button>
        <button type="button" onClick={() => setStatus("streaming")}>Stream</button>
        <button type="button" onClick={() => setSendOff(!sendOff)}>Toggle send off</button>
      </div>
      <p data-slot="example-prompt-input-states-log" role="status">{log}</p>
      <p data-slot="example-prompt-input-states-clicks">{`attach ${attachClicks}, send ${sendClicks}`}</p>
    </div>
  );
}
