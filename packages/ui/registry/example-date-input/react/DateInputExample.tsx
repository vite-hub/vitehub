import { useState } from "react";
import { DateInput } from "../../date-input/react/index.ts";

export function DateInputExample() {
  const [start, setStart] = useState<string | null>("2026-11-02");
  return (
    <div data-slot="example-date-input" style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: "0.75rem" }}>
      <DateInput value={start} onValueChange={setStart} aria-label="Start date" />
      <DateInput size="sm" aria-label="End date" />
      <DateInput defaultValue="2026-13-40" aria-label="Expiry" invalid />
    </div>
  );
}
