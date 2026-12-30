import { useState } from "react";
import { Calendar } from "../../calendar/react/index.ts";

export function CalendarExample() {
  const [day, setDay] = useState<string | null>("2026-11-16");
  return (
    <div data-slot="example-calendar" style={{ display: "flex", gap: "0.75rem" }}>
      <Calendar value={day} onValueChange={setDay} min="2026-11-02" />
    </div>
  );
}
