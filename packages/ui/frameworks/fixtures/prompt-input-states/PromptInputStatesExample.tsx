import type { ChatStatus } from "ai";
import { useState } from "react";
import { PromptInput } from "../../.generated/react/components/vitehub/prompt-input/index.ts";

export function PromptInputStatesExample() {
  const [status, setStatus] = useState<ChatStatus>("ready");
  const [disabled, setDisabled] = useState(false);
  const [readonly, setReadonly] = useState(false);
  const [log, setLog] = useState("Nothing yet.");

  function stop() {
    setStatus("ready");
    setLog("Stopped.");
  }

  return (
    <div data-slot="example-prompt-input-states" style={{ display: "flex", flexDirection: "column", gap: "0.5rem", maxWidth: "32rem" }}>
      <PromptInput defaultValue="Draft" status={status} disabled={disabled} readonly={readonly} onSubmit={(event) => setLog(`Sent: ${event.text}`)} onStop={stop} />
      <div>
        <button type="button" onClick={() => setDisabled(!disabled)}>Toggle disabled</button>
        <button type="button" onClick={() => setReadonly(!readonly)}>Toggle busy</button>
        <button type="button" onClick={() => setStatus("streaming")}>Stream</button>
      </div>
      <p data-slot="example-prompt-input-states-log" role="status">{log}</p>
    </div>
  );
}
