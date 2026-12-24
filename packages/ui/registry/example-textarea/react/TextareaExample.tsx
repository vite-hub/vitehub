import { useState } from "react";
import { Textarea } from "../../textarea/react/index.ts";

export function TextareaExample() {
  const [notes, setNotes] = useState("");
  return (
    <div data-slot="example-textarea" style={{ display: "flex", flexDirection: "column", gap: "0.75rem", maxWidth: "24rem" }}>
      <Textarea value={notes} onValueChange={setNotes} aria-label="Notes" placeholder="What changed?" />
      <Textarea aria-label="Reason" invalid />
    </div>
  );
}
