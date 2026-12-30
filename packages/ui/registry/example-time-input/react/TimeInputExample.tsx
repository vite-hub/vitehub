import { useState } from "react";
import { TimeInput } from "../../time-input/react/index.ts";

export function TimeInputExample() {
  const [at, setAt] = useState<string | null>("09:30");
  return (
    <div data-slot="example-time-input" style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: "0.75rem" }}>
      <TimeInput value={at} onValueChange={setAt} hourCycle={24} aria-label="Run at" />
      <TimeInput granularity="second" size="sm" aria-label="Timeout" />
    </div>
  );
}
