"use client";

import { useState } from "react";
import { DropField } from "../../drop-field/react/index.ts";

export function DropFieldExample() {
  const [names, setNames] = useState<string[]>([]);
  return (
    <div data-slot="example-drop-field" style={{ display: "flex", flexDirection: "column", gap: "0.5rem", maxWidth: "24rem" }}>
      <DropField accept="image/*" multiple onSelect={({ files }) => setNames(files.map((file) => file.name))} />
      <p data-slot="example-drop-field-files" style={{ margin: 0, fontSize: "0.75rem" }}>{names.length ? names.join(", ") : "No files yet"}</p>
    </div>
  );
}
