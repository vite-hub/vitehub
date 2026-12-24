"use client";

import { useRef, useState } from "react";
import { Button } from "../../button/react/index.ts";
import { HoldToDelete } from "../../hold-to-delete/react/index.ts";

export function HoldToDeleteExample() {
  const [hidden, setHidden] = useState(false);
  const [file, setFile] = useState("draft.md");
  const [deleted, setDeleted] = useState<string>();
  const row = useRef<HTMLSpanElement>(null);
  return (
    <div data-slot="example-hold-to-delete" style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
      <span ref={row} data-slot="example-hold-to-delete-item" style={hidden ? { display: "none" } : undefined}>{deleted ? `Deleted ${deleted}` : file}</span>
      <HoldToDelete item={() => row.current} commit={() => setDeleted(file)} onDelete={() => setHidden(true)} onUndo={() => setHidden(false)} />
      <HoldToDelete label="" commit={() => {}} />
      <Button size="sm" label="Next file" onClick={() => setFile("notes.md")} />
    </div>
  );
}
