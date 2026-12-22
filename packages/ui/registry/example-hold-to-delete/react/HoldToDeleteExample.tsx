"use client";

import { useRef, useState } from "react";
import { HoldToDelete } from "../../hold-to-delete/react/index.ts";

export function HoldToDeleteExample() {
  const [hidden, setHidden] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const row = useRef<HTMLSpanElement>(null);
  return (
    <div data-slot="example-hold-to-delete" style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
      <span ref={row} data-slot="example-hold-to-delete-item" style={hidden ? { display: "none" } : undefined}>{deleted ? "Deleted" : "draft.md"}</span>
      <HoldToDelete item={() => row.current} commit={() => setDeleted(true)} onDelete={() => setHidden(true)} onUndo={() => setHidden(false)} />
      <HoldToDelete label="" commit={() => {}} />
    </div>
  );
}
